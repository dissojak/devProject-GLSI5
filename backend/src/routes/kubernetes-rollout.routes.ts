import {
  Router,
  type RequestHandler,
} from 'express';

import type {
  KubernetesRolloutService,
} from '../services/kubernetes-rollout/kubernetes-rollout.service.js';

import {
  getKubernetesRolloutHandler,
  getLatestKubernetesRolloutHandler,
  portForwardActionHandler,
  startKubernetesRolloutHandler,
} from '../controllers/kubernetes-rollout.controller.js';

const BASE = '/:projectId/plans/:planId/deployments';

/**
 * Route order: literal `/deployments/latest` (and the history router's
 * `/deployments/history`, mounted BEFORE this router) must win over
 * `/deployments/:deploymentId`.
 */
export function createKubernetesRolloutRouter(
  service: KubernetesRolloutService,
  requireAuth: RequestHandler,
): Router {
  const router = Router();

  router.post(`${BASE}`, requireAuth, startKubernetesRolloutHandler(service));
  router.get(`${BASE}/latest`, requireAuth, getLatestKubernetesRolloutHandler(service));
  router.get(`${BASE}/:deploymentId`, requireAuth, getKubernetesRolloutHandler(service));
  router.post(`${BASE}/:deploymentId/port-forward/start`, requireAuth, portForwardActionHandler(service.startPortForward, 'Port forwarding started'));
  router.post(`${BASE}/:deploymentId/port-forward/stop`, requireAuth, portForwardActionHandler(service.stopPortForward, 'Port forwarding stopped'));
  router.post(`${BASE}/:deploymentId/port-forward/restart`, requireAuth, portForwardActionHandler(service.restartPortForward, 'Port forwarding restarted'));

  return router;
}
