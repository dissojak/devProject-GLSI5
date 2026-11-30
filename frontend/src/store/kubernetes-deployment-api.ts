import {
  apiSlice,
} from "@/store/api";

import type {
  KubernetesRolloutParams,
  KubernetesRolloutResponse,
  PortForwardActionParams,
} from "@/types/kubernetes-rollout";

function rolloutTag(planId: string) {
  return { type: "DeploymentPlans" as const, id: `${planId}-rollout` };
}

function historyTag(planId: string) {
  return { type: "DeploymentPlans" as const, id: `${planId}-deployment-history` };
}

export const kubernetesDeploymentApi =
  apiSlice.injectEndpoints({
    endpoints: (build) => ({
      startKubernetesRollout: build.mutation<
        KubernetesRolloutResponse,
        KubernetesRolloutParams
      >({
        query: ({ projectId, planId }) => ({
          url: `/projects/${projectId}/plans/${planId}/deployments`,
          method: "POST",
          body: { confirm: true },
        }),
        invalidatesTags: (_result, _error, { planId }) => [
          rolloutTag(planId),
          historyTag(planId),
        ],
      }),

      getLatestKubernetesRollout: build.query<
        KubernetesRolloutResponse,
        KubernetesRolloutParams
      >({
        query: ({ projectId, planId }) =>
          `/projects/${projectId}/plans/${planId}/deployments/latest`,
        providesTags: (_result, _error, { planId }) => [rolloutTag(planId)],
      }),

      runPortForwardAction: build.mutation<
        KubernetesRolloutResponse,
        PortForwardActionParams
      >({
        query: ({ projectId, planId, deploymentId, action }) => ({
          url: `/projects/${projectId}/plans/${planId}/deployments/${deploymentId}/port-forward/${action}`,
          method: "POST",
        }),
        invalidatesTags: (_result, _error, { planId }) => [rolloutTag(planId)],
      }),
    }),
  });

export const {
  useStartKubernetesRolloutMutation,
  useGetLatestKubernetesRolloutQuery,
  useRunPortForwardActionMutation,
} = kubernetesDeploymentApi;
