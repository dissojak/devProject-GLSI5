import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';

import {
  KubernetesDeploymentAttempt,
  type AttemptOutcome,
} from '../../src/models/entities/kubernetes-deployment-attempt.model.js';
import {
  KubernetesDeploymentAttemptRepository,
} from '../../src/repositories/kubernetes-deployment-attempt.repository.js';
import { connectTestingModule, disconnectTestingModule } from '../integration/test-database.js';

const PROJECT = new Types.ObjectId();
const PLAN = new Types.ObjectId();
const repository = new KubernetesDeploymentAttemptRepository();

const outcome: AttemptOutcome = {
  output: 'deployment.apps/web created',
  resources: {
    deployments: [{
      name: 'web', images: ['ghcr.io/x/web:1'], desiredReplicas: 1,
      readyReplicas: 1, availableReplicas: 1, containerPorts: [80],
    }],
    services: [{ name: 'web', type: 'ClusterIP', ports: [{ port: 80, targetPort: '80', protocol: 'TCP' }] }],
    inspectedAt: new Date(),
  },
  exposures: [{ componentName: 'web', serviceName: 'web', servicePort: 80, primary: true }],
};

function begin() {
  return repository.create({
    project: PROJECT,
    plan: PLAN,
    planVersion: 1,
    triggeredBy: new Types.ObjectId(),
    cluster: 'minikube',
    namespace: 'deploymentplanner-dev',
    status: 'STARTED',
    startedAt: new Date(),
  });
}

beforeAll(async () => {
  await connectTestingModule('kubernetes_attempt_test');
  await KubernetesDeploymentAttempt.init();
});

afterAll(async () => {
  await disconnectTestingModule();
});

beforeEach(async () => {
  await KubernetesDeploymentAttempt.collection.deleteMany({});
});

describe('KubernetesDeploymentAttempt status machine', () => {
  it('walks the automated phases up to RUNNING and stores resources + exposures', async () => {
    const attempt = await begin();

    await attempt.advanceTo('CHECKING_CLUSTER');
    await attempt.advanceTo('PREPARING_NAMESPACE');
    await attempt.advanceTo('VALIDATING_MANIFESTS');
    await attempt.advanceTo('DEPLOYING');
    await attempt.advanceTo('WAITING_FOR_READY');
    await attempt.advanceTo('STARTING_PORT_FORWARD');
    await attempt.markRunning(outcome);

    const stored = await repository.findLatestForPlan(String(PROJECT), String(PLAN));
    expect(stored?.status).toBe('RUNNING');
    expect(stored?.finishedAt).toBeInstanceOf(Date);
    expect(stored?.exposures[0]?.serviceName).toBe('web');
    expect(stored?.resources?.deployments[0]?.readyReplicas).toBe(1);
  });

  it('keeps the legacy STARTED -> APPLIED transition', async () => {
    const attempt = await begin();

    await expect(attempt.markApplied('ok')).resolves.toMatchObject({ status: 'APPLIED' });
  });

  it('rejects skipping phases (manifests applied != application running)', async () => {
    const attempt = await begin();
    await attempt.advanceTo('CHECKING_CLUSTER');

    await expect(attempt.markRunning(outcome)).rejects.toThrow(/Invalid state transition/);
  });

  it('records DEGRADED with its reason', async () => {
    const attempt = await begin();
    for (const phase of ['CHECKING_CLUSTER', 'PREPARING_NAMESPACE', 'VALIDATING_MANIFESTS', 'DEPLOYING', 'WAITING_FOR_READY', 'STARTING_PORT_FORWARD'] as const) {
      await attempt.advanceTo(phase);
    }

    await attempt.markDegraded(outcome, 'web: no answer');

    expect(attempt.status).toBe('DEGRADED');
    expect(attempt.errorMessage).toBe('web: no answer');
  });

  it('finds the in-progress attempt of a project', async () => {
    const attempt = await begin();
    await attempt.advanceTo('CHECKING_CLUSTER');

    const found = await repository.findInProgressForProject(String(PROJECT));
    expect(String(found?._id)).toBe(String(attempt._id));

    await attempt.markFailed('boom');
    expect(await repository.findInProgressForProject(String(PROJECT))).toBeNull();
  });
});
