# Kubernetes deployment — automated pipeline & manual runbook

Clicking **Deploy** in DeploymentPlanner AI runs the whole chain with no manual
command. This page explains what the backend does and how to reproduce or
diagnose each step by hand (Windows PowerShell; Bash is identical unless noted).

## 1. What the backend automates

`POST /api/v1/projects/:projectId/plans/:planId/deployments` (`{ "confirm": true }`)
answers **202** with a `deploymentId` right away; the pipeline then runs in the
background and the UI follows it with
`GET .../deployments/latest` (polled every 2 s while running).

| Status | What happens | Code |
|---|---|---|
| `CHECKING_CLUSTER` | `minikube version`, `kubectl version --client`, `minikube status` | `services/kubernetes-cluster/cluster-guard.ts` |
| `STARTING_CLUSTER` | only if stopped: `minikube start -p <profile> --keep-context=true` (never switches your global context; concurrent deploys share one start) | same |
| — | `kubectl wait --for=condition=Ready nodes --all --timeout=180s` | same |
| `PREPARING_NAMESPACE` | `get namespace` → `create namespace` only when absent; AlreadyExists = OK; Forbidden / unreachable reported distinctly; refuses a Terminating namespace; never deletes | `kubectl-deployment.client.ts#ensureNamespace` |
| `VALIDATING_MANIFESTS` | ownership, approved plan, manifest integrity, then `apply --dry-run=server --validate=true` | `kubernetes-deployment.service.ts` |
| `DEPLOYING` | `apply --validate=true` | same |
| `WAITING_FOR_READY` | `rollout status deployment/<name> --timeout=180s` per approved Deployment; on failure pods are inspected (ImagePullBackOff, CrashLoopBackOff, Unschedulable, NotReady…) | `kubernetes-rollout/workload-readiness.ts` |
| `STARTING_PORT_FORWARD` | for each FRONTEND/BACKEND component with a Service: `kubectl port-forward --address 127.0.0.1 service/<svc> :<port>` (kubectl picks a free local port), then an HTTP probe | `kubernetes-port-forward/port-forward.manager.ts` |
| `RUNNING` | workloads Ready **and** every URL answers | |
| `DEGRADED` | workloads Ready but a URL could not be opened | |
| `FAILED` | reason stored in `errorMessage` (also when the backend restarted mid-deployment) | |

The legacy synchronous `POST .../plans/:planId/deploy` (status `APPLIED`) still works.

### Port forwarding lifecycle (no human action needed)

- A tunnel that dies is restarted automatically with backoff (1 s → 30 s, 5 tries,
  budget refreshed after 60 s of stability) and first tries to keep the **same port**.
- Every status read probes the URL; a URL that stopped answering is never shown as
  active — the tunnel is restarted instead.
- After a backend restart, tunnels are reopened the next time the deployment page
  is opened (`GET .../deployments/latest`).
- On backend shutdown every kubectl child is killed.
- Databases / workers are never exposed. At most `KUBE_PORT_FORWARD_MAX` tunnels.
- Manual actions: `POST .../deployments/:deploymentId/port-forward/{start|stop|restart}`.

### Configuration (`backend/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `KUBE_CLUSTER_PROVIDER` | `minikube` | `remote` = never start a cluster, only check it answers |
| `KUBE_CONTEXT` | `minikube` | kubectl context passed explicitly to every command |
| `KUBE_MINIKUBE_PROFILE` | `minikube` | profile checked / started |
| `KUBE_NAMESPACE` | `deploymentplanner-dev` | target namespace (created automatically) |
| `KUBE_PORT_FORWARD_ENABLED` | `true` | set `false` when the backend is not on the browser's machine (container, server) — no localhost URL is then produced |
| `KUBE_APP_URL_HOST` | `localhost` | host written in the URL |
| `KUBE_PORT_FORWARD_MAX` | `10` | max simultaneous tunnels |

## 2. Prerequisites (once)

```powershell
minikube version
kubectl version --client
docker version          # Docker Desktop must be running (default driver)
```

## 3. Manual runbook (same steps the backend runs)

```powershell
# Cluster
minikube status -p minikube
minikube start -p minikube --keep-context=true
kubectl --context minikube cluster-info
kubectl --context minikube get nodes
kubectl --context minikube wait --for=condition=Ready nodes --all --timeout=180s

# Namespace (idempotent)
kubectl --context minikube get namespace deploymentplanner-dev
kubectl --context minikube create namespace deploymentplanner-dev

# Validate + deploy
kubectl --context minikube -n deploymentplanner-dev apply --dry-run=server --validate=true -f manifests.yaml
kubectl --context minikube -n deploymentplanner-dev apply --validate=true -f manifests.yaml

# Readiness
kubectl --context minikube -n deploymentplanner-dev get deployments
kubectl --context minikube -n deploymentplanner-dev rollout status deployment/<deployment-name> --timeout=180s
kubectl --context minikube -n deploymentplanner-dev get pods -l app=<deployment-name>

# Resources
kubectl --context minikube -n deploymentplanner-dev get deployments -o json
kubectl --context minikube -n deploymentplanner-dev get services -o json

# Port forwarding (Ctrl+C stops it)
kubectl --context minikube -n deploymentplanner-dev port-forward --address 127.0.0.1 service/<service-name> 18080:<service-port>

# HTTP test (PowerShell)
Invoke-WebRequest http://localhost:18080 -UseBasicParsing | Select-Object StatusCode
# Bash: curl -I http://localhost:18080
```

### Stop a stray port-forward

```powershell
# Only kubectl port-forward processes, not your other kubectl commands
Get-CimInstance Win32_Process -Filter "Name='kubectl.exe'" |
  Where-Object CommandLine -match 'port-forward' |
  ForEach-Object { Stop-Process -Id $_.ProcessId }
# Bash: pkill -f "kubectl.*port-forward"
```

## 4. Diagnosis

```powershell
kubectl --context minikube -n deploymentplanner-dev get events --sort-by=.metadata.creationTimestamp
kubectl --context minikube -n deploymentplanner-dev describe deployment <deployment-name>
kubectl --context minikube -n deploymentplanner-dev describe pod <pod-name>
kubectl --context minikube -n deploymentplanner-dev logs <pod-name>
kubectl --context minikube -n deploymentplanner-dev logs <pod-name> --previous
```

| Symptom shown in the UI | Likely cause / fix |
|---|---|
| `Minikube is not installed` / `kubectl is not installed` | install it and make sure it is on `PATH` for the shell that runs `npm run dev` |
| `Minikube could not be started … PROVIDER_DOCKER_NOT_RUNNING` | start Docker Desktop |
| `ImagePullBackOff` | wrong tag, or private GHCR image without `imagePullSecrets` (not generated yet — see limitations) |
| `CrashLoopBackOff` | the app crashes: `logs --previous` |
| `Unschedulable … Insufficient cpu/memory` | `minikube start --cpus=4 --memory=6g` or lower plan resources |
| `NotReady` | readiness probe failing or the app does not listen on its container port |
| `does not answer HTTP on its service port` | service port ≠ the port the app listens on |
| `Interrupted: the backend restarted…` | redeploy |

### Restart Minikube

```powershell
minikube stop -p minikube
minikube start -p minikube --keep-context=true
```

## 5. Known limitations

- `localhost` URLs only work when the browser runs on the backend's machine; for a
  remote/containerized backend set `KUBE_PORT_FORWARD_ENABLED=false` (Ingress /
  LoadBalancer exposure is the planned extension).
- Full-stack apps: the backend URL is exposed too, but a frontend that has its API
  URL baked in at build time must point to that URL (or call the backend through
  its Kubernetes Service from a server-side proxy).
- The namespace is shared: two projects with the same component names overwrite
  each other's resources. Per-project namespaces are a future option.
- kubectl processes orphaned by a hard crash of the backend are not reaped
  automatically; they cannot block new tunnels (ephemeral ports) — stop them with
  the command above.
