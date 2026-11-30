import type {
  KubernetesRolloutStatus,
  RolloutStepRow,
  RolloutStepState,
} from "@/types/kubernetes-rollout";

const IN_PROGRESS: readonly KubernetesRolloutStatus[] = [
  "STARTED",
  "CHECKING_CLUSTER",
  "STARTING_CLUSTER",
  "PREPARING_NAMESPACE",
  "VALIDATING_MANIFESTS",
  "DEPLOYING",
  "WAITING_FOR_READY",
  "STARTING_PORT_FORWARD",
];

const LIVE: readonly KubernetesRolloutStatus[] = ["RUNNING", "DEGRADED"];

const POLL_IN_PROGRESS_MS = 2000;
const POLL_LIVE_MS = 15000;

export function isRolloutInProgress(status: KubernetesRolloutStatus | undefined): boolean {
  return status !== undefined && IN_PROGRESS.includes(status);
}

export function isRolloutLive(status: KubernetesRolloutStatus | undefined): boolean {
  return status !== undefined && LIVE.includes(status);
}

export function rolloutPollingInterval(status: KubernetesRolloutStatus | undefined): number {
  if (isRolloutInProgress(status)) {
    return POLL_IN_PROGRESS_MS;
  }
  return isRolloutLive(status) ? POLL_LIVE_MS : 0;
}

export function rolloutStepStates(
  steps: readonly RolloutStepRow[],
  status: KubernetesRolloutStatus,
): RolloutStepState[] {
  if (isRolloutLive(status)) {
    return steps.map(() => "done");
  }

  const current = steps.findIndex((step) => step.status === status);
  const started = status === "STARTED" ? 0 : current;

  return steps.map((_step, index) => {
    if (started < 0 || index > started) {
      return "pending";
    }
    return index === started ? "current" : "done";
  });
}
