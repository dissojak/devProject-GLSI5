import {
  ConflictError,
  NotFoundError,
} from '../../domain/errors/index.js';

import {
  KUBERNETES_ATTEMPT_IN_PROGRESS,
  type AttemptExposure,
  type AttemptOutcome,
  type KubernetesDeploymentAttemptDocument,
} from '../../models/entities/kubernetes-deployment-attempt.model.js';

import {
  KubernetesDeploymentAttemptRepository,
} from '../../repositories/kubernetes-deployment-attempt.repository.js';

import {
  ProjectRepository,
} from '../../repositories/project.repository.js';

import type {
  ClusterGuard,
} from '../kubernetes-cluster/cluster-guard.js';

import type {
  KubernetesDeploymentService,
} from '../kubernetes-deployment/kubernetes-deployment.service.js';

import type {
  KubernetesDeploymentHistoryService,
} from '../kubernetes-deployment-history/kubernetes-deployment-history.service.js';

import type {
  PortForwardManager,
  PortForwardSpec,
  PortForwardStatus,
} from '../kubernetes-port-forward/port-forward.manager.js';

import {
  planApplicationExposures,
} from './application-exposure.js';

import type {
  WorkloadInspector,
} from './workload-inspector.js';

import type {
  WorkloadReadiness,
} from './workload-readiness.js';

export interface KubernetesRolloutDeps {
  deployment: KubernetesDeploymentService;
  history: KubernetesDeploymentHistoryService;
  cluster: ClusterGuard;
  readiness: WorkloadReadiness;
  inspector: WorkloadInspector;
  portForwards: PortForwardManager;
  /** false when the browser cannot reach this machine (e.g. containerized backend). */
  exposeApplications: boolean;
  /** Background pipelines have no HTTP caller: failures are reported here. */
  onBackgroundError?: (error: unknown) => void;
}

export interface ApplicationUrl {
  componentName: string;
  url: string;
  primary: boolean;
}

export interface PortForwardView {
  componentName: string;
  serviceName: string;
  primary: boolean;
  status: PortForwardStatus['status'];
  localPort: number | null;
  targetPort: number;
  url: string | null;
  restarts: number;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export type DeploymentSelector = { latest: true } | { deploymentId: string };

const INTERRUPTED =
  'Interrupted: the backend restarted while this deployment was running. Deploy again.';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Kubernetes deployment failed';
}

function isInProgress(attempt: KubernetesDeploymentAttemptDocument): boolean {
  return KUBERNETES_ATTEMPT_IN_PROGRESS.includes(attempt.status);
}

function isSettledLive(attempt: KubernetesDeploymentAttemptDocument): boolean {
  return attempt.status === 'RUNNING' || attempt.status === 'DEGRADED';
}

function toPortForwardView(status: PortForwardStatus): PortForwardView {
  return {
    componentName: status.componentName,
    serviceName: status.serviceName,
    primary: status.primary,
    status: status.status,
    localPort: status.localPort,
    targetPort: status.servicePort,
    url: status.url,
    restarts: status.restarts,
    lastError: status.lastError,
    lastCheckedAt: status.lastCheckedAt,
  };
}

/** Shape returned to the frontend: recorded state + LIVE tunnel state. */
export function toDeploymentView(
  attempt: KubernetesDeploymentAttemptDocument,
  live: readonly PortForwardStatus[],
) {
  const portForward = live.map(toPortForwardView);
  const applicationUrls: ApplicationUrl[] = portForward
    .filter((item) => item.status === 'ACTIVE' && item.url !== null)
    .map((item) => ({
      componentName: item.componentName,
      url: item.url as string,
      primary: item.primary,
    }));

  return {
    deploymentId: String(attempt._id),
    status: attempt.status,
    context: attempt.cluster,
    namespace: attempt.namespace,
    planVersion: attempt.planVersion,
    startedAt: attempt.startedAt.toISOString(),
    finishedAt: attempt.finishedAt?.toISOString() ?? null,
    errorMessage: attempt.errorMessage ?? null,
    output: attempt.output ?? null,
    resources: attempt.resources ?? null,
    exposures: attempt.exposures.map((item) => ({
      componentName: item.componentName,
      serviceName: item.serviceName,
      servicePort: item.servicePort,
      primary: item.primary,
    })),
    applicationUrl:
      applicationUrls.find((item) => item.primary)?.url ??
      applicationUrls[0]?.url ??
      null,
    applicationUrls,
    portForward,
  };
}

export type DeploymentView = ReturnType<typeof toDeploymentView>;

export function createKubernetesRolloutService(
  deps: KubernetesRolloutDeps,
  attempts = new KubernetesDeploymentAttemptRepository(),
  projects = new ProjectRepository(),
) {
  // Pipelines executing in THIS process. A DB row "in progress" that is not
  // in here was interrupted by a backend restart.
  const running = new Set<string>();

  function specsOf(
    attempt: KubernetesDeploymentAttemptDocument,
    exposures: readonly AttemptExposure[],
  ): PortForwardSpec[] {
    return exposures.map((exposure) => ({
      ownerId: String(attempt.triggeredBy),
      projectId: String(attempt.project),
      planId: String(attempt.plan),
      deploymentId: String(attempt._id),
      componentName: exposure.componentName,
      serviceName: exposure.serviceName,
      servicePort: exposure.servicePort,
      primary: exposure.primary,
    }));
  }

  async function openTunnels(
    attempt: KubernetesDeploymentAttemptDocument,
    exposures: readonly AttemptExposure[],
  ): Promise<PortForwardStatus[]> {
    const settled = await Promise.allSettled(
      specsOf(attempt, exposures).map(deps.portForwards.startPortForward),
    );

    return settled.flatMap((item) => (item.status === 'fulfilled' ? [item.value] : []));
  }

  async function exposeAndFinish(
    attempt: KubernetesDeploymentAttemptDocument,
    outcome: AttemptOutcome,
  ): Promise<void> {
    if (outcome.exposures.length === 0) {
      await attempt.markRunning(outcome);
      return;
    }

    await attempt.advanceTo('STARTING_PORT_FORWARD');
    const tunnels = await openTunnels(attempt, outcome.exposures);
    const failed = outcome.exposures.filter((exposure) =>
      !tunnels.some((t) => t.serviceName === exposure.serviceName && t.status === 'ACTIVE'));

    if (failed.length === 0) {
      await attempt.markRunning(outcome);
      return;
    }

    const reasons = failed.map((exposure) => {
      const tunnel = tunnels.find((t) => t.serviceName === exposure.serviceName);
      return `${exposure.componentName}: ${tunnel?.lastError ?? 'port forwarding failed'}`;
    });

    await attempt.markDegraded(
      outcome,
      `Workloads are Ready but not every URL could be opened. ${reasons.join('; ')}`,
    );
  }

  async function executePipeline(
    attempt: KubernetesDeploymentAttemptDocument,
    userId: string,
  ): Promise<void> {
    await attempt.advanceTo('CHECKING_CLUSTER');
    await deps.cluster.ensureClusterReady(async () => {
      await attempt.advanceTo('STARTING_CLUSTER');
    });

    const applied = await deps.deployment.deploy(
      userId,
      String(attempt.project),
      String(attempt.plan),
      { onPhase: async (phase) => { await attempt.advanceTo(phase); } },
    );

    const names = (kind: string): string[] => applied.manifests
      .filter((file) => file.kind === kind)
      .map((file) => file.componentName);

    await attempt.advanceTo('WAITING_FOR_READY');
    await deps.readiness.waitForDeployments(names('K8S_DEPLOYMENT'));

    const resources = await deps.inspector.inspect(
      names('K8S_DEPLOYMENT'),
      names('K8S_SERVICE'),
    );

    await exposeAndFinish(attempt, {
      output: applied.output,
      resources,
      exposures: deps.exposeApplications
        ? planApplicationExposures(applied.components, applied.manifests)
        : [],
    });
  }

  async function recordFailure(
    attempt: KubernetesDeploymentAttemptDocument,
    error: unknown,
  ): Promise<void> {
    try {
      await attempt.markFailed(messageOf(error));
    } catch (recordError) {
      deps.onBackgroundError?.(recordError);
    }
  }

  /** Never rejects: it runs detached from any HTTP request. */
  async function runPipeline(
    attempt: KubernetesDeploymentAttemptDocument,
    userId: string,
  ): Promise<void> {
    const projectId = String(attempt.project);

    try {
      await executePipeline(attempt, userId);
    } catch (error) {
      deps.onBackgroundError?.(error);
      await recordFailure(attempt, error);
    } finally {
      running.delete(projectId);
    }
  }

  /** Marks a pipeline orphaned by a backend restart as FAILED. */
  async function settleIfInterrupted(
    attempt: KubernetesDeploymentAttemptDocument,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    if (!isInProgress(attempt) || running.has(String(attempt.project))) {
      return attempt;
    }
    return attempt.markFailed(INTERRUPTED);
  }

  async function assertNoDeploymentRunning(projectId: string): Promise<void> {
    if (running.has(projectId)) {
      throw new ConflictError('A deployment of this project is already in progress');
    }

    const stale = await attempts.findInProgressForProject(projectId);
    if (stale) {
      await settleIfInterrupted(stale);
    }
  }

  /**
   * Starts the full pipeline and returns at once with the deployment id;
   * the client follows the progress with `getDeployment`.
   */
  async function startDeployment(
    userId: string,
    projectId: string,
    planId: string,
  ): Promise<DeploymentView> {
    await assertNoDeploymentRunning(projectId);
    // Reserve synchronously after the check so two clicks cannot both pass.
    if (running.has(projectId)) {
      throw new ConflictError('A deployment of this project is already in progress');
    }
    running.add(projectId);

    let attempt: KubernetesDeploymentAttemptDocument;
    try {
      // begin() enforces project ownership + approved plan.
      attempt = await deps.history.begin(userId, projectId, planId);
    } catch (error) {
      running.delete(projectId);
      throw error;
    }

    void runPipeline(attempt, userId);

    return toDeploymentView(attempt, []);
  }

  async function loadOwned(
    userId: string,
    projectId: string,
    planId: string,
    selector: DeploymentSelector,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    const project = await projects.findByIdForOwner(projectId, userId);

    const attempt = project
      ? 'latest' in selector
        ? await attempts.findLatestForPlan(projectId, planId)
        : await attempts.findByIdForPlan(selector.deploymentId, projectId, planId)
      : null;

    if (!attempt) {
      throw new NotFoundError('Deployment not found');
    }

    return settleIfInterrupted(attempt);
  }

  async function assertLatest(
    attempt: KubernetesDeploymentAttemptDocument,
  ): Promise<void> {
    const latest = await attempts.findLatestForPlan(
      String(attempt.project),
      String(attempt.plan),
    );

    if (String(latest?._id) !== String(attempt._id)) {
      throw new ConflictError('Only the latest deployment of this plan can be exposed');
    }
  }

  function assertExposable(attempt: KubernetesDeploymentAttemptDocument): void {
    if (!isSettledLive(attempt) || attempt.exposures.length === 0) {
      throw new ConflictError('This deployment has no running application to expose');
    }
  }

  async function view(
    attempt: KubernetesDeploymentAttemptDocument,
  ): Promise<DeploymentView> {
    const live = await deps.portForwards.getPortForwardStatus(String(attempt._id));
    return toDeploymentView(attempt, live);
  }

  /**
   * Read + self-heal: when the latest live deployment has no tunnel in this
   * backend instance (restart) or a tunnel FAILED, it is reopened here, so
   * visiting the page is enough to get a working URL back.
   */
  async function getDeployment(
    userId: string,
    projectId: string,
    planId: string,
    selector: DeploymentSelector,
  ): Promise<DeploymentView> {
    const attempt = await loadOwned(userId, projectId, planId, selector);

    const recover =
      isSettledLive(attempt) &&
      attempt.exposures.length > 0 &&
      deps.portForwards.needsRecovery(String(attempt._id));

    if (recover && 'latest' in selector) {
      await openTunnels(attempt, attempt.exposures);
    }

    return view(attempt);
  }

  async function startPortForward(
    userId: string, projectId: string, planId: string, deploymentId: string,
  ): Promise<DeploymentView> {
    const attempt = await loadOwned(userId, projectId, planId, { deploymentId });
    assertExposable(attempt);
    await assertLatest(attempt);
    await openTunnels(attempt, attempt.exposures);
    return view(attempt);
  }

  async function stopPortForward(
    userId: string, projectId: string, planId: string, deploymentId: string,
  ): Promise<DeploymentView> {
    const attempt = await loadOwned(userId, projectId, planId, { deploymentId });
    deps.portForwards.stopPortForward(String(attempt._id));
    return view(attempt);
  }

  async function restartPortForward(
    userId: string, projectId: string, planId: string, deploymentId: string,
  ): Promise<DeploymentView> {
    const attempt = await loadOwned(userId, projectId, planId, { deploymentId });
    assertExposable(attempt);
    await assertLatest(attempt);
    await deps.portForwards.restartPortForward(specsOf(attempt, attempt.exposures));
    return view(attempt);
  }

  return {
    startDeployment,
    getDeployment,
    startPortForward,
    stopPortForward,
    restartPortForward,
  };
}

export type KubernetesRolloutService =
  ReturnType<typeof createKubernetesRolloutService>;
