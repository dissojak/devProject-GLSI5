import { describe, expect, it, vi } from 'vitest';

import {
  classifyKubectlFailure,
  createKubectlDeploymentClient,
} from '../../src/services/kubernetes-deployment/kubectl-deployment.client.js';

import type {
  CommandOutcome,
  CommandRunner,
} from '../../src/services/kubernetes-cluster/command-runner.js';

const NS = 'deploymentplanner-dev';
const ok = (stdout = ''): CommandOutcome => ({ ok: true, stdout, stderr: '', code: 0 });
const fail = (stderr: string): CommandOutcome => ({ ok: false, stdout: '', stderr, code: 1 });

function clientWith(answers: Record<string, CommandOutcome>) {
  const calls: string[] = [];
  const run: CommandRunner = vi.fn(async (_file, args) => {
    const line = args.join(' ');
    calls.push(line);
    const key = Object.keys(answers).find((part) => line.includes(part));
    return key ? answers[key] as CommandOutcome : ok();
  });
  const client = createKubectlDeploymentClient({ context: 'minikube', namespace: NS }, run);
  return { client, calls };
}

describe('kubectl ensureNamespace', () => {
  it('continues when the namespace already exists', async () => {
    const { client, calls } = clientWith({
      [`get namespace ${NS} -o name`]: ok(`namespace/${NS}`),
      'jsonpath': ok('Active'),
    });

    await expect(client.ensureNamespace()).resolves.toEqual({ created: false });
    expect(calls.some((line) => line.includes('create namespace'))).toBe(false);
  });

  it('creates the namespace when it is absent', async () => {
    const { client, calls } = clientWith({
      [`get namespace ${NS} -o name`]: fail(`Error from server (NotFound): namespaces "${NS}" not found`),
      'jsonpath': ok('Active'),
    });

    await expect(client.ensureNamespace()).resolves.toEqual({ created: true });
    expect(calls).toContain(`--context minikube create namespace ${NS}`);
  });

  it('treats a concurrent creation (AlreadyExists) as success', async () => {
    const { client } = clientWith({
      [`get namespace ${NS} -o name`]: fail(`Error from server (NotFound): namespaces "${NS}" not found`),
      'create namespace': fail(`Error from server (AlreadyExists): namespaces "${NS}" already exists`),
      'jsonpath': ok('Active'),
    });

    await expect(client.ensureNamespace()).resolves.toEqual({ created: true });
  });

  it('distinguishes a permission error from an absent namespace', async () => {
    const { client, calls } = clientWith({
      [`get namespace ${NS} -o name`]: fail('Error from server (Forbidden): namespaces is forbidden: User "dev" cannot get'),
    });

    await expect(client.ensureNamespace()).rejects.toThrow(/permission denied/);
    expect(calls.some((line) => line.includes('create namespace'))).toBe(false);
  });

  it('distinguishes an unreachable cluster from an absent namespace', async () => {
    const { client } = clientWith({
      [`get namespace ${NS} -o name`]: fail('Unable to connect to the server: dial tcp 127.0.0.1:8443'),
    });

    await expect(client.ensureNamespace()).rejects.toThrow(/could not be reached/);
  });

  it('refuses a namespace that is still Terminating', async () => {
    const { client } = clientWith({
      [`get namespace ${NS} -o name`]: ok(`namespace/${NS}`),
      'jsonpath': ok('Terminating'),
    });

    await expect(client.ensureNamespace()).rejects.toThrow(/not usable/);
  });

  it('classifies kubectl failures from data patterns', () => {
    expect(classifyKubectlFailure('Error from server (NotFound): x')).toBe('NOT_FOUND');
    expect(classifyKubectlFailure('Error from server (AlreadyExists): x')).toBe('ALREADY_EXISTS');
    expect(classifyKubectlFailure('Error from server (Forbidden): x')).toBe('FORBIDDEN');
    expect(classifyKubectlFailure('kubectl executable not found')).toBe('OTHER');
  });
});
