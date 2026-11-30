"use client";

import { useEffect } from "react";

import { useAppDispatch } from "@/hooks/redux";
import { apiSlice } from "@/store/api";
import {
  useGetLatestKubernetesRolloutQuery,
  useRunPortForwardActionMutation,
  useStartKubernetesRolloutMutation,
} from "@/store/kubernetes-deployment-api";
import type { PortForwardAction } from "@/types/kubernetes-rollout";
import { isRolloutInProgress, rolloutPollingInterval } from "@/utils/kubernetes-rollout";

function httpStatusOf(error: unknown): number | undefined {
  return (error as { status?: number } | undefined)?.status;
}

export function rolloutErrorMessage(error: unknown, fallback: string): string {
  const response = error as { data?: { error?: { message?: string } } } | undefined;
  return response?.data?.error?.message ?? fallback;
}

export function useKubernetesRollout(projectId: string, planId: string) {
  const dispatch = useAppDispatch();
  const params = { projectId, planId };
  const query = useGetLatestKubernetesRolloutQuery(params, { refetchOnMountOrArgChange: true });
  const pollingInterval = rolloutPollingInterval(query.data?.data.status);

  useGetLatestKubernetesRolloutQuery(params, {
    pollingInterval,
    skip: pollingInterval === 0,
    skipPollingIfUnfocused: true,
  });

  const [startMutation, startState] = useStartKubernetesRolloutMutation();
  const [actionMutation, actionState] = useRunPortForwardActionMutation();

  const rollout = query.data?.data;
  const status = rollout?.status;
  const inProgress = isRolloutInProgress(status);

  useEffect(() => {
    if (status !== undefined && !inProgress) {
      dispatch(apiSlice.util.invalidateTags([
        { type: "DeploymentPlans", id: `${planId}-deployment-history` },
      ]));
    }
  }, [dispatch, inProgress, planId, status]);

  async function start(): Promise<void> {
    await startMutation({ projectId, planId }).unwrap();
  }

  async function runAction(action: PortForwardAction): Promise<void> {
    if (!rollout) {
      return;
    }
    await actionMutation({ projectId, planId, deploymentId: rollout.deploymentId, action }).unwrap();
  }

  return {
    rollout,
    inProgress,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    notDeployedYet: query.isError && httpStatusOf(query.error) === 404,
    loadFailed: query.isError && httpStatusOf(query.error) !== 404,
    refresh: query.refetch,
    start,
    starting: startState.isLoading,
    runAction,
    actionPending: actionState.isLoading,
  };
}
