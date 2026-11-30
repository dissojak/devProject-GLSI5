import { ROLLOUT_TONE_CLASSES } from "@/data/kubernetes-rollout";
import type { RolloutTone } from "@/types/kubernetes-rollout";
import { cn } from "@/utils/class-names";

interface KubernetesRolloutStatusChipProps {
  label: string;
  tone: RolloutTone;
}

export function KubernetesRolloutStatusChip({ label, tone }: KubernetesRolloutStatusChipProps) {
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center rounded-full border px-2.5 py-0.5 text-body-sm font-semibold",
        ROLLOUT_TONE_CLASSES[tone],
      )}
    >
      {label}
    </span>
  );
}
