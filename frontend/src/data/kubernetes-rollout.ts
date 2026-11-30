import type {
  KubernetesRolloutStatus,
  PortForwardActionRow,
  PortForwardStatus,
  RolloutStepRow,
  RolloutTone,
} from "@/types/kubernetes-rollout";

export const KUBERNETES_ROLLOUT_TEXT = {
  title: "Deploy to Kubernetes",
  description:
    "One click runs everything: Minikube is checked (and started if stopped), the namespace is created if missing, the approved manifests are validated and applied, the pods are awaited until Ready and the application URL is opened for you.",
  deploy: "Deploy",
  redeploy: "Redeploy",
  deploying: "Deployment in progress...",
  confirm:
    "Deploy the approved manifests to Kubernetes? This creates or updates real resources in the cluster.",
  eligibility: "An approved plan and locally validated manifests are required.",
  loading: "Loading deployment status...",
  notDeployed: "This plan has not been deployed yet.",
  loadFailed: "Unable to load the deployment status.",
  startFailed: "The deployment could not be started.",
  progress: "Deployment progress",
  access: "Application access",
  openApplication: "Open Application",
  copyUrl: "Copy URL",
  copied: "Copied",
  refresh: "Refresh status",
  urlUnavailable:
    "No URL is available right now. It is reopened automatically while this page is open, or use Start port forwarding.",
  urlLocalOnly: "The URL works on the machine that runs the DeploymentPlanner backend.",
  resources: "Kubernetes resources",
  deployments: "Deployments",
  services: "Services",
  cluster: "Cluster",
  namespace: "Namespace",
  planVersion: "Plan version",
  startedAt: "Started",
  replicas: "Ready replicas",
  image: "Image",
  ports: "Ports",
  restarts: "Automatic restarts",
} as const;

export const ROLLOUT_STEPS: readonly RolloutStepRow[] = [
  { status: "CHECKING_CLUSTER", label: "Check Minikube and kubectl" },
  { status: "STARTING_CLUSTER", label: "Start Minikube when it is stopped" },
  { status: "PREPARING_NAMESPACE", label: "Create the namespace if missing" },
  { status: "VALIDATING_MANIFESTS", label: "Validate the approved manifests" },
  { status: "DEPLOYING", label: "Apply the manifests" },
  { status: "WAITING_FOR_READY", label: "Wait for the pods to be Ready" },
  { status: "STARTING_PORT_FORWARD", label: "Open the application URL" },
  { status: "RUNNING", label: "Application running" },
];

export const ROLLOUT_STATUS: Record<KubernetesRolloutStatus, { label: string; tone: RolloutTone }> = {
  STARTED: { label: "Starting", tone: "progress" },
  CHECKING_CLUSTER: { label: "Checking cluster", tone: "progress" },
  STARTING_CLUSTER: { label: "Starting Minikube", tone: "progress" },
  PREPARING_NAMESPACE: { label: "Preparing namespace", tone: "progress" },
  VALIDATING_MANIFESTS: { label: "Validating manifests", tone: "progress" },
  DEPLOYING: { label: "Deploying", tone: "progress" },
  WAITING_FOR_READY: { label: "Waiting for pods", tone: "progress" },
  STARTING_PORT_FORWARD: { label: "Opening URL", tone: "progress" },
  RUNNING: { label: "Running", tone: "success" },
  DEGRADED: { label: "Running without URL", tone: "warning" },
  APPLIED: { label: "Applied", tone: "success" },
  FAILED: { label: "Failed", tone: "danger" },
};

export const PORT_FORWARD_STATUS: Record<PortForwardStatus, { label: string; tone: RolloutTone }> = {
  STARTING: { label: "Starting", tone: "progress" },
  ACTIVE: { label: "Active", tone: "success" },
  RESTARTING: { label: "Reconnecting", tone: "warning" },
  STOPPED: { label: "Stopped", tone: "warning" },
  FAILED: { label: "Failed", tone: "danger" },
};

export const ROLLOUT_TONE_CLASSES: Record<RolloutTone, string> = {
  progress: "border-champagne/40 bg-champagne/10 text-champagne",
  success: "border-mint/40 bg-mint/10 text-mint",
  warning: "border-orange/40 bg-orange/10 text-orange",
  danger: "border-crimson/40 bg-crimson/10 text-crimson",
};

export const PORT_FORWARD_ACTIONS: readonly PortForwardActionRow[] = [
  { action: "start", label: "Start port forwarding", variant: "teal" },
  { action: "restart", label: "Restart port forwarding", variant: "champagne" },
  { action: "stop", label: "Stop port forwarding", variant: "danger" },
];
