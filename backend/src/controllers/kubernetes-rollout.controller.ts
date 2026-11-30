import type {
  RequestHandler,
} from 'express';

import {
  parseOrThrow,
} from '../shared/validation/request-validation.js';

import {
  rolloutConfirmationSchema,
  rolloutDeploymentParamsSchema,
  rolloutParamsSchema,
} from '../services/kubernetes-rollout/kubernetes-rollout.schema.js';

import type {
  DeploymentView,
  KubernetesRolloutService,
} from '../services/kubernetes-rollout/kubernetes-rollout.service.js';

type PortForwardAction = (
  userId: string,
  projectId: string,
  planId: string,
  deploymentId: string,
) => Promise<DeploymentView>;

export function startKubernetesRolloutHandler(
  service: KubernetesRolloutService,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const { projectId, planId } = parseOrThrow(
        rolloutParamsSchema,
        req.params,
        'Invalid Kubernetes deployment parameters',
      );

      parseOrThrow(
        rolloutConfirmationSchema,
        req.body,
        'Explicit deployment confirmation is required',
      );

      const data = await service.startDeployment(
        res.locals.userId as string,
        projectId,
        planId,
      );

      res.status(202).json({
        message: 'Kubernetes deployment started',
        data,
      });
    } catch (error) {
      next(error);
    }
  };
}

export function getLatestKubernetesRolloutHandler(
  service: KubernetesRolloutService,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const { projectId, planId } = parseOrThrow(
        rolloutParamsSchema,
        req.params,
        'Invalid Kubernetes deployment parameters',
      );

      const data = await service.getDeployment(
        res.locals.userId as string,
        projectId,
        planId,
        { latest: true },
      );

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ message: 'Kubernetes deployment retrieved', data });
    } catch (error) {
      next(error);
    }
  };
}

export function getKubernetesRolloutHandler(
  service: KubernetesRolloutService,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const { projectId, planId, deploymentId } = parseOrThrow(
        rolloutDeploymentParamsSchema,
        req.params,
        'Invalid Kubernetes deployment parameters',
      );

      const data = await service.getDeployment(
        res.locals.userId as string,
        projectId,
        planId,
        { deploymentId },
      );

      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ message: 'Kubernetes deployment retrieved', data });
    } catch (error) {
      next(error);
    }
  };
}

/** One factory for the three port-forward actions (start/stop/restart). */
export function portForwardActionHandler(
  action: PortForwardAction,
  message: string,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const { projectId, planId, deploymentId } = parseOrThrow(
        rolloutDeploymentParamsSchema,
        req.params,
        'Invalid port forwarding parameters',
      );

      const data = await action(
        res.locals.userId as string,
        projectId,
        planId,
        deploymentId,
      );

      res.status(200).json({ message, data });
    } catch (error) {
      next(error);
    }
  };
}
