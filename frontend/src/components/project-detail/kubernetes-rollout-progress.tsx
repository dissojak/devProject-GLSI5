import { KUBERNETES_ROLLOUT_TEXT, ROLLOUT_STEPS } from "@/data/kubernetes-rollout";
import type { KubernetesRolloutStatus, RolloutStepState } from "@/types/kubernetes-rollout";
import { cn } from "@/utils/class-names";
import { rolloutStepStates } from "@/utils/kubernetes-rollout";

const STEP_CLASSES: Record<RolloutStepState, string> = {
  done: "border-mint/50 bg-mint/15 text-mint",
  current: "animate-pulse border-champagne/60 bg-champagne/15 text-champagne",
  pending: "border-steel/50 text-mist",
};

const STEP_MARKS: Record<RolloutStepState, string> = {
  done: "✓",
  current: "…",
  pending: "",
};

interface KubernetesRolloutProgressProps {
  status: KubernetesRolloutStatus;
}

export function KubernetesRolloutProgress({ status }: KubernetesRolloutProgressProps) {
  const states = rolloutStepStates(ROLLOUT_STEPS, status);

  return (
    <section aria-label={KUBERNETES_ROLLOUT_TEXT.progress} className="mt-4">
      <ol className="grid gap-2">
        {ROLLOUT_STEPS.map((step, index) => {
          const state = states[index] ?? "pending";
          return (
            <li key={step.status} className="flex items-center gap-3 text-body-sm">
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-bold",
                  STEP_CLASSES[state],
                )}
              >
                {STEP_MARKS[state]}
              </span>
              <span className={state === "pending" ? "text-mist" : "text-foam"}>{step.label}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
