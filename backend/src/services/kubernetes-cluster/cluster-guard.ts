import { ConflictError } from '../../domain/errors/index.js';

import {
  isMissingExecutable,
  runCommand,
  type CommandOutcome,
  type CommandRunner,
} from './command-runner.js';

export interface ClusterReadiness {
  /** true when this call had to start the cluster itself. */
  started: boolean;
}

/**
 * Makes sure the target cluster can receive a deployment. One guard per
 * cluster target, built once in the composition root.
 */
export interface ClusterGuard {
  ensureClusterReady(
    onStarting?: () => Promise<void>,
  ): Promise<ClusterReadiness>;
}

export interface MinikubeTarget {
  /** Minikube profile; minikube names its kubectl context after it. */
  profile: string;
  context: string;
}

const VERSION_TIMEOUT_MS = 20_000;
const STATUS_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 10 * 60_000;
const NODE_WAIT_SECONDS = 180;
const RUNNING_FIELDS = ['Host', 'Kubelet', 'APIServer'] as const;

function reasonOf(outcome: CommandOutcome): string {
  return outcome.stderr || outcome.stdout || 'unknown error';
}

function parseStatus(stdout: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Running only when host, kubelet AND api-server all report Running. */
export function isMinikubeRunning(statusJson: string): boolean {
  const status = parseStatus(statusJson);
  return RUNNING_FIELDS.every((field) => status[field] === 'Running');
}

export function createMinikubeClusterGuard(
  target: MinikubeTarget,
  run: CommandRunner = runCommand,
): ClusterGuard {
  // Single-flight: concurrent deploys share ONE check/start of the cluster.
  let inFlight: Promise<ClusterReadiness> | null = null;

  async function checkMinikubeInstallation(): Promise<void> {
    const outcome = await run('minikube', ['version'], {
      timeoutMs: VERSION_TIMEOUT_MS,
    });

    if (isMissingExecutable(outcome)) {
      throw new ConflictError(
        'Minikube is not installed or not on PATH. Install Minikube, then retry the deployment.',
      );
    }
  }

  async function checkKubectlInstallation(): Promise<void> {
    const outcome = await run('kubectl', ['version', '--client', '-o', 'json'], {
      timeoutMs: VERSION_TIMEOUT_MS,
    });

    if (isMissingExecutable(outcome)) {
      throw new ConflictError(
        'kubectl is not installed or not on PATH. Install kubectl, then retry the deployment.',
      );
    }
  }

  async function getClusterStatus(): Promise<boolean> {
    // `minikube status` exits non-zero when stopped but still prints JSON.
    const outcome = await run(
      'minikube',
      ['status', '-p', target.profile, '-o', 'json'],
      { timeoutMs: STATUS_TIMEOUT_MS },
    );

    return isMinikubeRunning(outcome.stdout);
  }

  async function startMinikube(): Promise<void> {
    // --keep-context: never switch the user's global kubectl context.
    const outcome = await run(
      'minikube',
      ['start', '-p', target.profile, '--keep-context=true'],
      { timeoutMs: START_TIMEOUT_MS },
    );

    if (!outcome.ok) {
      throw new ConflictError(
        `Minikube could not be started (is the driver, e.g. Docker Desktop, running?): ${reasonOf(outcome)}`,
      );
    }
  }

  async function waitForClusterReady(): Promise<void> {
    const outcome = await run(
      'kubectl',
      [
        '--context',
        target.context,
        'wait',
        '--for=condition=Ready',
        'nodes',
        '--all',
        `--timeout=${NODE_WAIT_SECONDS}s`,
      ],
      { timeoutMs: (NODE_WAIT_SECONDS + 20) * 1000 },
    );

    if (!outcome.ok) {
      throw new ConflictError(
        `The Kubernetes API of context "${target.context}" is not reachable or its nodes are not Ready: ${reasonOf(outcome)}`,
      );
    }
  }

  async function ensure(
    onStarting?: () => Promise<void>,
  ): Promise<ClusterReadiness> {
    await checkMinikubeInstallation();
    await checkKubectlInstallation();

    const running = await getClusterStatus();

    if (!running) {
      await onStarting?.();
      await startMinikube();
    }

    await waitForClusterReady();

    return { started: !running };
  }

  async function ensureClusterReady(
    onStarting?: () => Promise<void>,
  ): Promise<ClusterReadiness> {
    inFlight ??= ensure(onStarting);

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return { ensureClusterReady };
}

/**
 * Guard for clusters this backend must never start itself (remote/cloud):
 * it only proves the API server answers on the configured context.
 */
export function createRemoteClusterGuard(
  context: string,
  run: CommandRunner = runCommand,
): ClusterGuard {
  async function ensureClusterReady(): Promise<ClusterReadiness> {
    const outcome = await run('kubectl', ['--context', context, 'cluster-info'], {
      timeoutMs: STATUS_TIMEOUT_MS,
    });

    if (isMissingExecutable(outcome)) {
      throw new ConflictError('kubectl is not installed or not on PATH.');
    }

    if (!outcome.ok) {
      throw new ConflictError(
        `The Kubernetes cluster of context "${context}" is not reachable: ${reasonOf(outcome)}`,
      );
    }

    return { started: false };
  }

  return { ensureClusterReady };
}
