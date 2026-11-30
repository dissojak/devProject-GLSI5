import { ConflictError } from '../../domain/errors/index.js';

import type {
  KubectlDeploymentClient,
} from '../kubernetes-deployment/kubectl-deployment.client.js';

/** Human explanation per Kubernetes waiting/scheduling reason (data, not branches). */
const REASON_HINTS: Readonly<Record<string, string>> = {
  ImagePullBackOff:
    'the image cannot be pulled: check the tag exists and, for a private GHCR image, that an imagePullSecret is configured',
  ErrImagePull:
    'the image cannot be pulled: check the tag exists and, for a private GHCR image, that an imagePullSecret is configured',
  InvalidImageName: 'the image reference is invalid',
  CrashLoopBackOff:
    'the container keeps crashing: inspect `kubectl logs <pod> --previous`',
  CreateContainerConfigError:
    'a ConfigMap or Secret referenced by the container is missing',
  ContainerCreating:
    'the container is still being created (a large image may still be downloading)',
  Unschedulable:
    'not enough CPU/memory in the cluster to schedule the pod (Insufficient resources)',
  NotReady:
    'the container runs but is not Ready (readiness probe failing or app not listening on its port)',
  Pending: 'the pod is still Pending',
};

interface PodJson {
  metadata?: { name?: string };
  status?: {
    phase?: string;
    conditions?: { type?: string; status?: string; reason?: string; message?: string }[];
    containerStatuses?: {
      ready?: boolean;
      state?: { waiting?: { reason?: string; message?: string } };
    }[];
  };
}

export interface PodDiagnosis {
  pod: string;
  reason: string;
  hint: string;
  message?: string;
}

function waitingReason(pod: PodJson): FoundReason | null {
  const waiting = (pod.status?.containerStatuses ?? [])
    .map((container) => container.state?.waiting)
    .find((state) => state?.reason);

  return waiting?.reason
    ? { reason: waiting.reason, ...(waiting.message ? { message: waiting.message } : {}) }
    : null;
}

function schedulingReason(pod: PodJson): FoundReason | null {
  const condition = (pod.status?.conditions ?? []).find(
    (item) => item.type === 'PodScheduled' && item.status === 'False',
  );

  return condition
    ? { reason: condition.reason ?? 'Pending', ...(condition.message ? { message: condition.message } : {}) }
    : null;
}

interface FoundReason {
  reason: string;
  message?: string;
}

function notReadyReason(pod: PodJson): FoundReason | null {
  const containers = pod.status?.containerStatuses ?? [];
  const running = pod.status?.phase === 'Running';
  return running && containers.some((c) => c.ready !== true) ? { reason: 'NotReady' } : null;
}

/** Explains why a pod is not Ready, from `kubectl get pods -o json`. */
export function diagnosePods(podsJson: unknown): PodDiagnosis[] {
  const items = (podsJson as { items?: PodJson[] } | null)?.items ?? [];

  return items.flatMap((pod) => {
    const found: FoundReason | null =
      waitingReason(pod) ??
      schedulingReason(pod) ??
      notReadyReason(pod) ??
      (pod.status?.phase === 'Pending' ? { reason: 'Pending' } : null);

    if (!found) {
      return [];
    }

    return [{
      pod: pod.metadata?.name ?? 'unknown',
      reason: found.reason,
      hint: REASON_HINTS[found.reason] ?? found.reason,
      ...(found.message ? { message: found.message.slice(0, 300) } : {}),
    }];
  });
}

function describeDiagnoses(name: string, diagnoses: PodDiagnosis[], fallback: string): string {
  if (diagnoses.length === 0) {
    return `Deployment "${name}" did not become available: ${fallback}`;
  }

  const details = diagnoses
    .map((item) => `${item.pod}: ${item.reason} - ${item.hint}`)
    .join('; ');

  return `Deployment "${name}" did not become available: ${details}`;
}

export function createWorkloadReadiness(
  kubectl: KubectlDeploymentClient,
  timeoutSeconds = 180,
) {
  /** `kubectl apply` succeeding is not enough: wait for the rollout. */
  async function waitForDeployment(name: string): Promise<void> {
    const rollout = await kubectl.rolloutStatus(name, timeoutSeconds);

    if (rollout.success) {
      return;
    }

    const diagnoses = diagnosePods(await kubectl.listPodsJson(name));
    throw new ConflictError(describeDiagnoses(name, diagnoses, rollout.output));
  }

  async function waitForDeployments(names: readonly string[]): Promise<void> {
    await Promise.all(names.map(waitForDeployment));
  }

  return { waitForDeployment, waitForDeployments };
}

export type WorkloadReadiness = ReturnType<typeof createWorkloadReadiness>;
