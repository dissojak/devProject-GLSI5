import { describe, expect, it, vi } from 'vitest';

import {
  createMinikubeClusterGuard,
  createRemoteClusterGuard,
  isMinikubeRunning,
} from '../../src/services/kubernetes-cluster/cluster-guard.js';

import type {
  CommandOutcome,
  CommandRunner,
} from '../../src/services/kubernetes-cluster/command-runner.js';

const OK: CommandOutcome = { ok: true, stdout: '', stderr: '', code: 0 };
const RUNNING = JSON.stringify({ Host: 'Running', Kubelet: 'Running', APIServer: 'Running' });
const STOPPED = JSON.stringify({ Host: 'Stopped', Kubelet: 'Stopped', APIServer: 'Stopped' });

type Script = Record<string, CommandOutcome>;

/** Fake runner: answers by "<file> <first args>" prefix, records every call. */
function runnerFor(script: Script) {
  const calls: string[] = [];
  const run: CommandRunner = vi.fn(async (file, args) => {
    const line = `${file} ${args.join(' ')}`;
    calls.push(line);
    const key = Object.keys(script).find((prefix) => line.startsWith(prefix));
    return key ? script[key] as CommandOutcome : OK;
  });
  return { run, calls };
}

const target = { profile: 'minikube', context: 'minikube' };

describe('Minikube cluster guard', () => {
  it('continues without restarting when Minikube is already running', async () => {
    const { run, calls } = runnerFor({
      'minikube status': { ...OK, stdout: RUNNING },
    });

    const result = await createMinikubeClusterGuard(target, run).ensureClusterReady();

    expect(result.started).toBe(false);
    expect(calls.some((line) => line.startsWith('minikube start'))).toBe(false);
    expect(calls).toContain(
      'kubectl --context minikube wait --for=condition=Ready nodes --all --timeout=180s',
    );
  });

  it('starts a stopped Minikube without touching the global kube context', async () => {
    const { run, calls } = runnerFor({
      // `minikube status` exits non-zero when stopped but still prints JSON.
      'minikube status': { ok: false, stdout: STOPPED, stderr: '', code: 7 },
    });
    const onStarting = vi.fn(async () => undefined);

    const result = await createMinikubeClusterGuard(target, run).ensureClusterReady(onStarting);

    expect(result.started).toBe(true);
    expect(onStarting).toHaveBeenCalledOnce();
    expect(calls).toContain('minikube start -p minikube --keep-context=true');
  });

  it('reports an explicit error when Minikube is not installed', async () => {
    const { run } = runnerFor({
      'minikube version': { ok: false, stdout: '', stderr: 'spawn minikube ENOENT', code: 'ENOENT' },
    });

    await expect(createMinikubeClusterGuard(target, run).ensureClusterReady())
      .rejects.toThrow(/Minikube is not installed/);
  });

  it('reports an explicit error when kubectl is not installed', async () => {
    const { run } = runnerFor({
      'kubectl version': { ok: false, stdout: '', stderr: '', code: 'ENOENT' },
    });

    await expect(createMinikubeClusterGuard(target, run).ensureClusterReady())
      .rejects.toThrow(/kubectl is not installed/);
  });

  it('surfaces the driver error when Minikube cannot start', async () => {
    const { run } = runnerFor({
      'minikube status': { ok: false, stdout: STOPPED, stderr: '', code: 7 },
      'minikube start': { ok: false, stdout: '', stderr: 'PROVIDER_DOCKER_NOT_RUNNING', code: 1 },
    });

    await expect(createMinikubeClusterGuard(target, run).ensureClusterReady())
      .rejects.toThrow(/PROVIDER_DOCKER_NOT_RUNNING/);
  });

  it('fails clearly when the cluster API is unreachable', async () => {
    const { run } = runnerFor({
      'minikube status': { ...OK, stdout: RUNNING },
      'kubectl --context minikube wait': {
        ok: false, stdout: '', stderr: 'Unable to connect to the server', code: 1,
      },
    });

    await expect(createMinikubeClusterGuard(target, run).ensureClusterReady())
      .rejects.toThrow(/not reachable/);
  });

  it('shares ONE start between concurrent deployments', async () => {
    const { run, calls } = runnerFor({
      'minikube status': { ok: false, stdout: STOPPED, stderr: '', code: 7 },
    });
    const guard = createMinikubeClusterGuard(target, run);

    await Promise.all([guard.ensureClusterReady(), guard.ensureClusterReady()]);

    expect(calls.filter((line) => line.startsWith('minikube start'))).toHaveLength(1);
  });

  it('parses minikube status JSON strictly', () => {
    expect(isMinikubeRunning(RUNNING)).toBe(true);
    expect(isMinikubeRunning(STOPPED)).toBe(false);
    expect(isMinikubeRunning('Profile "minikube" not found')).toBe(false);
  });
});

describe('Remote cluster guard', () => {
  it('never starts anything and only checks the API', async () => {
    const { run, calls } = runnerFor({});

    await createRemoteClusterGuard('prod', run).ensureClusterReady();

    expect(calls).toEqual(['kubectl --context prod cluster-info']);
  });
});
