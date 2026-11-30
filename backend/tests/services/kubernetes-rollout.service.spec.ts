import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';

import {
  ConflictError,
} from '../../src/domain/errors/index.js';

import type {
  AttemptOutcome,
  KubernetesAttemptStatus,
} from '../../src/models/entities/kubernetes-deployment-attempt.model.js';

import type {
  KubernetesDeploymentAttemptRepository,
} from '../../src/repositories/kubernetes-deployment-attempt.repository.js';

import type {
  ProjectRepository,
} from '../../src/repositories/project.repository.js';

import type {
  PlanComponent,
} from '../../src/models/entities/deployment-plan.model.js';

import type {
  ManifestOutput,
} from '../../src/services/kubernetes-manifests/kubernetes-manifest.builder.js';

import {
  createKubernetesRolloutService,
  type KubernetesRolloutDeps,
} from '../../src/services/kubernetes-rollout/kubernetes-rollout.service.js';

import type {
  PortForwardStatus,
} from '../../src/services/kubernetes-port-forward/port-forward.manager.js';

const IDS = {
  user: '64b000000000000000000001',
  other: '64b000000000000000000002',
  project: '64b000000000000000000010',
  plan: '64b000000000000000000020',
  attempt: '64b000000000000000000030',
};

/** In-memory attempt mirroring the model's behavior methods. */
function fakeAttempt(status: KubernetesAttemptStatus = 'STARTED') {
  const trail: KubernetesAttemptStatus[] = [];
  const attempt = {
    _id: IDS.attempt,
    project: IDS.project,
    plan: IDS.plan,
    triggeredBy: IDS.user,
    planVersion: 3,
    cluster: 'minikube',
    namespace: 'deploymentplanner-dev',
    status,
    exposures: [] as AttemptOutcome['exposures'],
    resources: undefined as AttemptOutcome['resources'] | undefined,
    errorMessage: undefined as string | undefined,
    output: undefined as string | undefined,
    startedAt: new Date('2026-11-30T10:00:00Z'),
    finishedAt: undefined as Date | undefined,
    trail,
    move(next: KubernetesAttemptStatus) {
      attempt.status = next;
      trail.push(next);
      return attempt;
    },
    advanceTo: vi.fn(async (phase: KubernetesAttemptStatus) => attempt.move(phase)),
    markRunning: vi.fn(async (outcome: AttemptOutcome) => {
      attempt.exposures = outcome.exposures;
      attempt.resources = outcome.resources;
      return attempt.move('RUNNING');
    }),
    markDegraded: vi.fn(async (outcome: AttemptOutcome, message: string) => {
      attempt.exposures = outcome.exposures;
      attempt.errorMessage = message;
      return attempt.move('DEGRADED');
    }),
    markFailed: vi.fn(async (message: string) => {
      attempt.errorMessage = message;
      return attempt.move('FAILED');
    }),
  };
  return attempt;
}

type FakeAttempt = ReturnType<typeof fakeAttempt>;

const manifests = [
  { kind: 'K8S_DEPLOYMENT', componentName: 'web' },
  { kind: 'K8S_SERVICE', componentName: 'web' },
  { kind: 'K8S_DEPLOYMENT', componentName: 'mongo' },
  { kind: 'K8S_SERVICE', componentName: 'mongo' },
] as ManifestOutput[];

const components = [
  { name: 'web', type: 'FRONTEND', containerPort: 80 },
  { name: 'mongo', type: 'DATABASE', containerPort: 27017 },
] as PlanComponent[];

function activeTunnel(serviceName: string, port: number): PortForwardStatus {
  return {
    key: `deploymentplanner-dev/${serviceName}`, context: 'minikube', namespace: 'deploymentplanner-dev',
    ownerId: IDS.user, projectId: IDS.project, planId: IDS.plan, deploymentId: IDS.attempt,
    componentName: serviceName, serviceName, servicePort: 80, primary: true,
    status: 'ACTIVE', localPort: port, url: `http://localhost:${port}`,
    restarts: 0, lastError: null, lastCheckedAt: null,
  };
}

function setup(options: {
  attempt?: FakeAttempt;
  ownsProject?: boolean;
  deployError?: Error;
  readyError?: Error;
  tunnel?: PortForwardStatus;
  inProgress?: FakeAttempt | null;
} = {}) {
  const attempt = options.attempt ?? fakeAttempt();
  const tunnel = options.tunnel ?? activeTunnel('web', 18080);
  let tunnels: PortForwardStatus[] = [];

  const deps = {
    history: {
      begin: vi.fn(async () => attempt),
    },
    cluster: {
      ensureClusterReady: vi.fn(async (onStarting?: () => Promise<void>) => {
        await onStarting?.();
        return { started: true };
      }),
    },
    deployment: {
      deploy: vi.fn(async (_u: string, _p: string, _pl: string, hooks?: { onPhase?(phase: string): Promise<void> }) => {
        await hooks?.onPhase?.('PREPARING_NAMESPACE');
        await hooks?.onPhase?.('VALIDATING_MANIFESTS');
        if (options.deployError) {
          throw options.deployError;
        }
        await hooks?.onPhase?.('DEPLOYING');
        return {
          status: 'APPLIED', context: 'minikube', namespace: 'deploymentplanner-dev',
          planVersion: 3, appliedAt: '', output: 'deployment.apps/web created', manifests, components,
        };
      }),
    },
    readiness: {
      waitForDeployments: vi.fn(async () => {
        if (options.readyError) {
          throw options.readyError;
        }
      }),
      waitForDeployment: vi.fn(),
    },
    inspector: {
      inspect: vi.fn(async () => ({ deployments: [], services: [], inspectedAt: new Date() })),
    },
    portForwards: {
      startPortForward: vi.fn(async () => {
        tunnels = [tunnel];
        return tunnel;
      }),
      stopPortForward: vi.fn(() => {
        tunnels = tunnels.map((t) => ({ ...t, status: 'STOPPED' as const, url: null, localPort: null }));
        return tunnels;
      }),
      restartPortForward: vi.fn(async () => [tunnel]),
      getPortForwardStatus: vi.fn(async () => tunnels),
      needsRecovery: vi.fn(() => tunnels.length === 0),
      stopAll: vi.fn(),
    },
    exposeApplications: true,
  };

  const attempts = {
    findInProgressForProject: vi.fn(async () => options.inProgress ?? null),
    findLatestForPlan: vi.fn(async () => attempt),
    findByIdForPlan: vi.fn(async () => attempt),
  } as unknown as KubernetesDeploymentAttemptRepository;

  const projects = {
    findByIdForOwner: vi.fn(async (_id: string, owner: string) =>
      (options.ownsProject ?? true) && owner === IDS.user ? { _id: IDS.project } : null),
  } as unknown as ProjectRepository;

  const service = createKubernetesRolloutService(
    deps as unknown as KubernetesRolloutDeps,
    attempts,
    projects,
  );

  return { service, deps, attempt };
}

async function settle(attempt: FakeAttempt): Promise<void> {
  await vi.waitFor(() => {
    expect(['RUNNING', 'DEGRADED', 'FAILED']).toContain(attempt.status);
  }, { timeout: 2000 });
}

describe('Kubernetes rollout service', () => {
  it('returns immediately, then walks every phase up to RUNNING with a URL', async () => {
    const { service, attempt, deps } = setup();

    const started = await service.startDeployment(IDS.user, IDS.project, IDS.plan);
    expect(started.deploymentId).toBe(IDS.attempt);

    await settle(attempt);

    expect(attempt.trail).toEqual([
      'CHECKING_CLUSTER', 'STARTING_CLUSTER', 'PREPARING_NAMESPACE',
      'VALIDATING_MANIFESTS', 'DEPLOYING', 'WAITING_FOR_READY',
      'STARTING_PORT_FORWARD', 'RUNNING',
    ]);
    expect(deps.readiness.waitForDeployments).toHaveBeenCalledWith(['web', 'mongo']);
    // Only the frontend is exposed - never the database.
    expect(deps.portForwards.startPortForward).toHaveBeenCalledOnce();

    const view = await service.getDeployment(IDS.user, IDS.project, IDS.plan, { latest: true });
    expect(view.status).toBe('RUNNING');
    expect(view.applicationUrl).toBe('http://localhost:18080');
    expect(view.applicationUrls).toEqual([
      { componentName: 'web', url: 'http://localhost:18080', primary: true },
    ]);
  });

  it('records FAILED with the reason when Kubernetes rejects the manifests', async () => {
    const { service, attempt } = setup({
      deployError: new ConflictError('Kubernetes server validation failed: invalid manifest'),
    });

    await service.startDeployment(IDS.user, IDS.project, IDS.plan);
    await settle(attempt);

    expect(attempt.status).toBe('FAILED');
    expect(attempt.errorMessage).toMatch(/invalid manifest/);
  });

  it('records FAILED when pods never become Ready (e.g. ImagePullBackOff)', async () => {
    const { service, attempt, deps } = setup({
      readyError: new ConflictError('Deployment "web" did not become available: ImagePullBackOff'),
    });

    await service.startDeployment(IDS.user, IDS.project, IDS.plan);
    await settle(attempt);

    expect(attempt.errorMessage).toMatch(/ImagePullBackOff/);
    expect(deps.portForwards.startPortForward).not.toHaveBeenCalled();
  });

  it('marks DEGRADED (not RUNNING) when the URL cannot be opened', async () => {
    const failedTunnel = { ...activeTunnel('web', 1), status: 'FAILED' as const, url: null, lastError: 'no answer' };
    const { service, attempt } = setup({ tunnel: failedTunnel });

    await service.startDeployment(IDS.user, IDS.project, IDS.plan);
    await settle(attempt);

    expect(attempt.status).toBe('DEGRADED');
    expect(attempt.errorMessage).toMatch(/web: no answer/);
  });

  it('propagates the approved-plan check of history.begin', async () => {
    const { service, deps } = setup();
    deps.history.begin.mockRejectedValueOnce(new ConflictError('An approved deployment plan is required'));

    await expect(service.startDeployment(IDS.user, IDS.project, IDS.plan))
      .rejects.toThrow(/approved deployment plan/);
  });

  it('refuses a second deployment of the same project while one runs', async () => {
    const { service, attempt } = setup();

    await service.startDeployment(IDS.user, IDS.project, IDS.plan);
    await expect(service.startDeployment(IDS.user, IDS.project, IDS.plan))
      .rejects.toThrow(/already in progress/);
    await settle(attempt);
  });

  it('settles a deployment interrupted by a backend restart as FAILED', async () => {
    const orphan = fakeAttempt('WAITING_FOR_READY');
    const { service } = setup({ attempt: orphan });

    const view = await service.getDeployment(IDS.user, IDS.project, IDS.plan, { latest: true });

    expect(view.status).toBe('FAILED');
    expect(view.errorMessage).toMatch(/backend restarted/);
  });

  it('reopens the URL on page visit after a backend restart', async () => {
    const running = fakeAttempt('RUNNING');
    running.exposures = [{ componentName: 'web', serviceName: 'web', servicePort: 80, primary: true }];
    const { service, deps } = setup({ attempt: running });

    const view = await service.getDeployment(IDS.user, IDS.project, IDS.plan, { latest: true });

    expect(deps.portForwards.startPortForward).toHaveBeenCalledOnce();
    expect(view.applicationUrl).toBe('http://localhost:18080');
  });

  it('does not show a URL once port forwarding is stopped', async () => {
    const running = fakeAttempt('RUNNING');
    running.exposures = [{ componentName: 'web', serviceName: 'web', servicePort: 80, primary: true }];
    const { service } = setup({ attempt: running });
    await service.getDeployment(IDS.user, IDS.project, IDS.plan, { latest: true });

    const view = await service.stopPortForward(IDS.user, IDS.project, IDS.plan, IDS.attempt);

    expect(view.applicationUrl).toBeNull();
    expect(view.portForward[0]?.status).toBe('STOPPED');
  });

  it('hides another user\'s deployment as not found', async () => {
    const { service } = setup();

    await expect(service.getDeployment(IDS.other, IDS.project, IDS.plan, { latest: true }))
      .rejects.toThrow(/Deployment not found/);
    await expect(service.startPortForward(IDS.other, IDS.project, IDS.plan, IDS.attempt))
      .rejects.toThrow(/Deployment not found/);
  });

  it('refuses to expose a deployment that is not running', async () => {
    const { service } = setup({ attempt: fakeAttempt('FAILED') });

    await expect(service.startPortForward(IDS.user, IDS.project, IDS.plan, IDS.attempt))
      .rejects.toThrow(/no running application/);
    await sleep(0);
  });
});
