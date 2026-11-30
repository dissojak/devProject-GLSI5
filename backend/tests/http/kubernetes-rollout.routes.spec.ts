import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NotFoundError, UnauthorizedError } from '../../src/domain/errors/index.js';
import { errorHandler } from '../../src/middleware/error-handler.js';
import { createKubernetesRolloutRouter } from '../../src/routes/kubernetes-rollout.routes.js';
import { createKubernetesDeploymentHistoryRouter } from '../../src/routes/kubernetes-deployment-history.routes.js';
import { createLogger } from '../../src/shared/logging/logger.js';
import type { KubernetesRolloutService } from '../../src/services/kubernetes-rollout/kubernetes-rollout.service.js';
import type { KubernetesDeploymentHistoryService } from '../../src/services/kubernetes-deployment-history/kubernetes-deployment-history.service.js';

const userId = '507f1f77bcf86cd799439011';
const projectId = '507f191e810c19729de860ea';
const planId = '507f191e810c19729de860eb';
const deploymentId = '507f191e810c19729de860ec';
const base = `/api/v1/projects/${projectId}/plans/${planId}/deployments`;

const view = {
  deploymentId,
  status: 'RUNNING',
  applicationUrl: 'http://localhost:18080',
  applicationUrls: [{ componentName: 'web', url: 'http://localhost:18080', primary: true }],
};

const service = {
  startDeployment: vi.fn(async () => ({ ...view, status: 'STARTED', applicationUrl: null })),
  getDeployment: vi.fn(async () => view),
  startPortForward: vi.fn(async () => view),
  stopPortForward: vi.fn(async () => ({ ...view, applicationUrl: null })),
  restartPortForward: vi.fn(async () => view),
};

const history = {
  list: vi.fn(async () => ({ items: [], page: 1, limit: 10, total: 0, pageCount: 0 })),
};

const requireAuth: RequestHandler = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer test-token') {
    next(new UnauthorizedError('Bearer token required'));
    return;
  }
  res.locals.userId = userId;
  next();
};

function app() {
  const server = express();
  server.use(express.json());
  // Same mount order as the composition root: history BEFORE rollout.
  server.use('/api/v1/projects', createKubernetesDeploymentHistoryRouter(
    history as unknown as KubernetesDeploymentHistoryService, requireAuth,
  ));
  server.use('/api/v1/projects', createKubernetesRolloutRouter(
    service as unknown as KubernetesRolloutService, requireAuth,
  ));
  server.use(errorHandler(createLogger('silent')));
  return server;
}

const auth = { Authorization: 'Bearer test-token' };

describe('Kubernetes rollout routes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires authentication', async () => {
    const response = await request(app()).get(`${base}/latest`);
    expect(response.status).toBe(401);
  });

  it('starts a deployment asynchronously (202 + deployment id)', async () => {
    const response = await request(app()).post(base).set(auth).send({ confirm: true });

    expect(response.status).toBe(202);
    expect(response.body.data.deploymentId).toBe(deploymentId);
    expect(service.startDeployment).toHaveBeenCalledWith(userId, projectId, planId);
  });

  it('requires an explicit confirmation to deploy', async () => {
    const response = await request(app()).post(base).set(auth).send({});
    expect(response.status).toBe(400);
  });

  it('returns the latest deployment with its application URL', async () => {
    const response = await request(app()).get(`${base}/latest`).set(auth);

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data.applicationUrl).toBe('http://localhost:18080');
    expect(service.getDeployment).toHaveBeenCalledWith(userId, projectId, planId, { latest: true });
  });

  it('keeps /deployments/history served by the history router', async () => {
    const response = await request(app()).get(`${base}/history`).set(auth);

    expect(response.status).toBe(200);
    expect(history.list).toHaveBeenCalledOnce();
    expect(service.getDeployment).not.toHaveBeenCalled();
  });

  it('rejects a malformed deployment id', async () => {
    const response = await request(app()).get(`${base}/not-an-id`).set(auth);
    expect(response.status).toBe(400);
  });

  it('hides a foreign deployment as 404', async () => {
    service.getDeployment.mockRejectedValueOnce(new NotFoundError('Deployment not found'));

    const response = await request(app()).get(`${base}/${deploymentId}`).set(auth);
    expect(response.status).toBe(404);
  });

  it.each([
    ['start', 'startPortForward'],
    ['stop', 'stopPortForward'],
    ['restart', 'restartPortForward'],
  ] as const)('runs the %s port-forward action', async (action, method) => {
    const response = await request(app())
      .post(`${base}/${deploymentId}/port-forward/${action}`)
      .set(auth);

    expect(response.status).toBe(200);
    expect(service[method]).toHaveBeenCalledWith(userId, projectId, planId, deploymentId);
  });
});
