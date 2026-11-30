import {
  mkdtemp,
  writeFile,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  ConflictError,
} from '../../domain/errors/index.js';

import {
  runCommand,
  type CommandOutcome,
  type CommandRunner,
} from '../kubernetes-cluster/command-runner.js';

export interface DeploymentCommandResult {
  success: boolean;
  output: string;
}

export interface KubectlDeploymentOptions {
  context: string;
  namespace: string;
}

const DEFAULT_TIMEOUT_MS = 45_000;

type KubectlFailureKind = 'NOT_FOUND' | 'ALREADY_EXISTS' | 'FORBIDDEN' | 'OTHER';

// Failure classification as data (first match wins).
const FAILURE_PATTERNS: readonly (readonly [RegExp, KubectlFailureKind])[] = [
  [/\(AlreadyExists\)/, 'ALREADY_EXISTS'],
  [/\(NotFound\)/, 'NOT_FOUND'],
  [/\(Forbidden\)|forbidden/i, 'FORBIDDEN'],
];

export function classifyKubectlFailure(message: string): KubectlFailureKind {
  const match = FAILURE_PATTERNS.find(([pattern]) => pattern.test(message));
  return match ? match[1] : 'OTHER';
}

function describeFailure(outcome: CommandOutcome): string {
  if (outcome.code === 'ENOENT') {
    return 'kubectl executable not found';
  }

  return (outcome.stderr || outcome.stdout || 'Kubernetes command failed').slice(0, 2000);
}

export function createKubectlDeploymentClient(
  options: KubectlDeploymentOptions,
  runner: CommandRunner = runCommand,
) {
  const clusterPrefix = ['--context', options.context];
  const prefix = [...clusterPrefix, '--namespace', options.namespace];

  async function runRaw(
    args: string[],
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<DeploymentCommandResult> {
    const outcome = await runner('kubectl', args, { timeoutMs });

    return outcome.ok
      ? { success: true, output: outcome.stdout }
      : { success: false, output: describeFailure(outcome) };
  }

  function run(
    args: string[],
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<DeploymentCommandResult> {
    return runRaw([...prefix, ...args], timeoutMs);
  }

  async function namespaceExists(): Promise<boolean> {
    const result = await run([
      'get',
      'namespace',
      options.namespace,
      '-o',
      'name',
    ]);

    return result.success;
  }

  function namespaceFailure(action: string, output: string): ConflictError {
    const kind = classifyKubectlFailure(output);
    const reason = kind === 'FORBIDDEN'
      ? 'permission denied for the configured Kubernetes user'
      : 'the cluster could not be reached';

    return new ConflictError(
      `Namespace "${options.namespace}" could not be ${action}: ${reason} (${output})`,
    );
  }

  async function createNamespace(): Promise<void> {
    const created = await runRaw([
      ...clusterPrefix,
      'create',
      'namespace',
      options.namespace,
    ]);

    // A concurrent creation by another deploy is a success, not a failure.
    if (
      !created.success &&
      classifyKubectlFailure(created.output) !== 'ALREADY_EXISTS'
    ) {
      throw namespaceFailure('created', created.output);
    }
  }

  async function assertNamespaceActive(): Promise<void> {
    const phase = await runRaw([
      ...clusterPrefix,
      'get',
      'namespace',
      options.namespace,
      '-o',
      'jsonpath={.status.phase}',
    ]);

    if (!phase.success) {
      throw namespaceFailure('verified', phase.output);
    }

    if (phase.output !== 'Active') {
      throw new ConflictError(
        `Namespace "${options.namespace}" is not usable (phase: ${phase.output || 'unknown'}). Wait for it to finish terminating, then retry.`,
      );
    }
  }

  /**
   * Idempotent: creates the namespace only when it is absent, never deletes
   * one, and distinguishes "absent" from "forbidden" and "unreachable".
   */
  async function ensureNamespace(): Promise<{ created: boolean }> {
    const existing = await runRaw([
      ...clusterPrefix,
      'get',
      'namespace',
      options.namespace,
      '-o',
      'name',
    ]);

    const absent =
      !existing.success &&
      classifyKubectlFailure(existing.output) === 'NOT_FOUND';

    if (!existing.success && !absent) {
      throw namespaceFailure('checked', existing.output);
    }

    if (absent) {
      await createNamespace();
    }

    await assertNamespaceActive();

    return { created: absent };
  }

  async function withManifestFile(
    content: string,
    command: (path: string) => Promise<DeploymentCommandResult>,
  ): Promise<DeploymentCommandResult> {
    const directory = await mkdtemp(
      join(tmpdir(), 'deploymentplanner-deploy-'),
    );

    const path = join(directory, 'manifests.yaml');

    try {
      await writeFile(
        path,
        content,
        {
          encoding: 'utf8',
          mode: 0o600,
        },
      );

      return await command(path);
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      });
    }
  }

  async function dryRun(
    content: string,
  ): Promise<DeploymentCommandResult> {
    return withManifestFile(
      content,
      (path) =>
        run([
          'apply',
          '--dry-run=server',
          '--validate=true',
          '-f',
          path,
        ]),
    );
  }

  async function apply(
    content: string,
  ): Promise<DeploymentCommandResult> {
    return withManifestFile(
      content,
      (path) =>
        run([
          'apply',
          '--validate=true',
          '-f',
          path,
        ]),
    );
  }

  function rolloutStatus(
    deploymentName: string,
    timeoutSeconds: number,
  ): Promise<DeploymentCommandResult> {
    return run(
      [
        'rollout',
        'status',
        `deployment/${deploymentName}`,
        `--timeout=${timeoutSeconds}s`,
      ],
      (timeoutSeconds + 15) * 1000,
    );
  }

  async function getJson(
    resource: 'deployment' | 'service',
    name: string,
  ): Promise<unknown> {
    const result = await run(['get', resource, name, '-o', 'json']);
    return result.success ? (JSON.parse(result.output) as unknown) : null;
  }

  async function listPodsJson(appLabel: string): Promise<unknown> {
    const result = await run(['get', 'pods', '-l', `app=${appLabel}`, '-o', 'json']);
    return result.success ? (JSON.parse(result.output) as unknown) : null;
  }

  return {
    target: { context: options.context, namespace: options.namespace },
    namespaceExists,
    ensureNamespace,
    dryRun,
    apply,
    rolloutStatus,
    getJson,
    listPodsJson,
  };
}

export type KubectlDeploymentClient =
  ReturnType<typeof createKubectlDeploymentClient>;
