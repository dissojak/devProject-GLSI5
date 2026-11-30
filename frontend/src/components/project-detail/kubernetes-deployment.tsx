"use client";

import { useState } from "react";

import { KubernetesApplicationAccess } from "@/components/project-detail/kubernetes-application-access";
import { KubernetesRolloutProgress } from "@/components/project-detail/kubernetes-rollout-progress";
import { KubernetesRolloutResources } from "@/components/project-detail/kubernetes-rollout-resources";
import { KubernetesRolloutStatusChip } from "@/components/project-detail/kubernetes-rollout-status-chip";
import { KUBERNETES_ROLLOUT_TEXT, ROLLOUT_STATUS } from "@/data/kubernetes-rollout";
import { rolloutErrorMessage, useKubernetesRollout } from "@/hooks/use-kubernetes-rollout";
import { Button } from "@/shared/button";
import type { PortForwardAction } from "@/types/kubernetes-rollout";
import { isRolloutLive } from "@/utils/kubernetes-rollout";

interface KubernetesDeploymentProps {
  projectId: string;
  planId: string;
  eligible: boolean;
}

export function KubernetesDeployment({ projectId, planId, eligible }: KubernetesDeploymentProps) {
  const state = useKubernetesRollout(projectId, planId);
  const [error, setError] = useState<string | null>(null);
  const rollout = state.rollout;
  const busy = state.inProgress || state.starting;

  async function handleDeploy(): Promise<void> {
    if (!eligible || busy || !window.confirm(KUBERNETES_ROLLOUT_TEXT.confirm)) {
      return;
    }
    setError(null);
    try {
      await state.start();
    } catch (failure) {
      setError(rolloutErrorMessage(failure, KUBERNETES_ROLLOUT_TEXT.startFailed));
    }
  }

  async function handleAction(action: PortForwardAction): Promise<void> {
    setError(null);
    try {
      await state.runAction(action);
    } catch (failure) {
      setError(rolloutErrorMessage(failure, KUBERNETES_ROLLOUT_TEXT.loadFailed));
    }
  }

  const failure = error ?? (rollout && !state.inProgress ? rollout.errorMessage : null);

  return (
    <div className="rounded-xl border border-steel/50 bg-basin p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 className="font-display text-body-md font-semibold text-foam">{KUBERNETES_ROLLOUT_TEXT.title}</h4>
        {rollout ? (
          <KubernetesRolloutStatusChip
            label={ROLLOUT_STATUS[rollout.status].label}
            tone={ROLLOUT_STATUS[rollout.status].tone}
          />
        ) : null}
      </div>

      <p className="mt-2 text-body-sm text-mist">{KUBERNETES_ROLLOUT_TEXT.description}</p>

      <div className="mt-4">
        <Button disabled={!eligible || busy} onClick={() => void handleDeploy()} className="min-h-10 px-5">
          {busy
            ? KUBERNETES_ROLLOUT_TEXT.deploying
            : rollout
              ? KUBERNETES_ROLLOUT_TEXT.redeploy
              : KUBERNETES_ROLLOUT_TEXT.deploy}
        </Button>
      </div>

      {!eligible ? <p className="mt-3 text-body-sm text-champagne">{KUBERNETES_ROLLOUT_TEXT.eligibility}</p> : null}

      {state.isLoading ? <p className="mt-3 text-body-sm text-mist">{KUBERNETES_ROLLOUT_TEXT.loading}</p> : null}
      {state.notDeployedYet ? <p className="mt-3 text-body-sm text-mist">{KUBERNETES_ROLLOUT_TEXT.notDeployed}</p> : null}
      {state.loadFailed ? (
        <p role="alert" className="mt-3 text-body-sm text-crimson">{KUBERNETES_ROLLOUT_TEXT.loadFailed}</p>
      ) : null}

      {failure ? (
        <div role="alert" className="mt-4 rounded-lg border border-crimson/40 p-3">
          <p className="break-words text-body-sm text-crimson">{failure}</p>
        </div>
      ) : null}

      {rollout ? (
        <div aria-live="polite">
          <KubernetesRolloutProgress status={rollout.status} />
          {isRolloutLive(rollout.status) && rollout.portForward.length + rollout.applicationUrls.length > 0 ? (
            <KubernetesApplicationAccess
              rollout={rollout}
              pending={state.actionPending}
              refreshing={state.isFetching}
              onAction={(action) => void handleAction(action)}
              onRefresh={() => void state.refresh()}
            />
          ) : null}
          {isRolloutLive(rollout.status) ? <KubernetesRolloutResources rollout={rollout} /> : null}
        </div>
      ) : null}
    </div>
  );
}
