import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';

import {
  createPortForwardManager,
  type PortForwardSpec,
} from '../../src/services/kubernetes-port-forward/port-forward.manager.js';

/** Minimal stand-in for a `kubectl port-forward` child process. */
class FakeForward extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  killed = false;

  constructor(readonly args: readonly string[]) {
    super();
  }

  announce(port: number): void {
    this.stdout.write(`Forwarding from 127.0.0.1:${port} -> 80\n`);
  }

  crash(message: string): void {
    this.stderr.write(message);
    this.exitCode = 1;
    this.emit('exit', 1);
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    this.emit('exit', null);
    return true;
  }
}

interface Harness {
  spawned: FakeForward[];
  /** Port kubectl "picks" for the next spawn; null = crash instead. */
  nextPorts: (number | null)[];
}

function managerWith(probe = vi.fn(async () => true), maxSessions = 10) {
  const harness: Harness = { spawned: [], nextPorts: [] };
  let auto = 40000;

  const manager = createPortForwardManager({
    context: 'minikube',
    namespace: 'deploymentplanner-dev',
    urlHost: 'localhost',
    maxSessions,
    readyTimeoutMs: 1000,
    probe,
    spawnForward: (args) => {
      const child = new FakeForward(args);
      harness.spawned.push(child);
      const port = harness.nextPorts.length > 0 ? harness.nextPorts.shift() : (auto += 1);
      setImmediate(() => (port === null || port === undefined
        ? child.crash('unable to listen on port: address already in use')
        : child.announce(port)));
      return child as unknown as ChildProcess;
    },
  });

  return { manager, harness, probe };
}

function spec(serviceName: string, deploymentId = 'dep-1', primary = true): PortForwardSpec {
  return {
    ownerId: 'user-1', projectId: 'project-1', planId: 'plan-1', deploymentId,
    componentName: serviceName, serviceName, servicePort: 80, primary,
  };
}

describe('Port forward manager', () => {
  it('starts a forward on 127.0.0.1 with a kubectl-chosen port and returns its URL', async () => {
    const { manager, harness } = managerWith();
    harness.nextPorts.push(18080);

    const status = await manager.startPortForward(spec('web'));

    expect(status).toMatchObject({ status: 'ACTIVE', localPort: 18080, url: 'http://localhost:18080' });
    expect(harness.spawned[0]?.args).toEqual([
      '--context', 'minikube', '--namespace', 'deploymentplanner-dev',
      'port-forward', '--address', '127.0.0.1', 'service/web', ':80',
    ]);
  });

  it('never announces a URL the application does not answer on', async () => {
    const { manager } = managerWith(vi.fn(async () => false));

    const status = await manager.startPortForward(spec('web'));

    expect(status.status).toBe('FAILED');
    expect(status.url).toBeNull();
    expect(status.lastError).toMatch(/does not answer HTTP/);
  }, 20_000);

  it('reports a local port conflict as a failure, not as active', async () => {
    const { manager, harness } = managerWith();
    harness.nextPorts.push(null);

    const status = await manager.startPortForward(spec('web'));

    expect(status.status).toBe('FAILED');
    expect(status.lastError).toMatch(/address already in use/);
  });

  it('runs several applications at once without port conflicts or duplicates', async () => {
    const { manager, harness } = managerWith();

    const [web, api, again] = await Promise.all([
      manager.startPortForward(spec('web', 'dep-1')),
      manager.startPortForward(spec('api', 'dep-2')),
      manager.startPortForward(spec('web', 'dep-1')),
    ]);

    expect(harness.spawned).toHaveLength(2); // the duplicate reused the tunnel
    expect(web.localPort).not.toBe(api.localPort);
    expect(again.localPort).toBe(web.localPort);
  });

  it('enforces the maximum number of active forwards', async () => {
    const { manager } = managerWith(undefined, 1);
    await manager.startPortForward(spec('web', 'dep-1'));

    await expect(manager.startPortForward(spec('api', 'dep-2'))).rejects.toThrow(/Too many/);
  });

  it('restarts a tunnel that dies unexpectedly, keeping its port', async () => {
    const { manager, harness } = managerWith();
    harness.nextPorts.push(18080, 18080);
    await manager.startPortForward(spec('web'));

    harness.spawned[0]?.crash('lost connection to pod');
    const during = await manager.getPortForwardStatus('dep-1');
    expect(during[0]?.status).toBe('RESTARTING'); // never shown as active while down
    expect(during[0]?.url).toBeNull();

    await vi.waitFor(async () => {
      const [after] = await manager.getPortForwardStatus('dep-1');
      expect(after?.status).toBe('ACTIVE');
    }, { timeout: 5000 });

    expect(harness.spawned).toHaveLength(2);
    expect(harness.spawned[1]?.args.at(-1)).toBe('18080:80');
  });

  it('restarts a tunnel whose URL stopped answering', async () => {
    const probe = vi.fn(async () => true);
    const { manager, harness } = managerWith(probe);
    await manager.startPortForward(spec('web'));

    probe.mockResolvedValueOnce(false);
    const [status] = await manager.getPortForwardStatus('dep-1');

    expect(status?.status).toBe('RESTARTING');
    expect(harness.spawned[0]?.killed).toBe(true);
  });

  it('restarts on demand and stops cleanly', async () => {
    const { manager, harness } = managerWith();
    await manager.startPortForward(spec('web'));

    const [restarted] = await manager.restartPortForward([spec('web')]);
    expect(restarted?.status).toBe('ACTIVE');
    expect(harness.spawned[0]?.killed).toBe(true);
    expect(harness.spawned).toHaveLength(2);

    const [stopped] = manager.stopPortForward('dep-1');
    expect(stopped?.status).toBe('STOPPED');
    expect(harness.spawned[1]?.killed).toBe(true);

    await sleep(1100); // a stopped tunnel is never revived by the supervisor
    expect(harness.spawned).toHaveLength(2);
    expect(manager.needsRecovery('dep-1')).toBe(false);
  });

  it('needs recovery after a backend restart (no tunnel known in memory)', () => {
    const { manager } = managerWith();

    expect(manager.needsRecovery('dep-1')).toBe(true);
  });

  it('replaces the tunnel of a previous deployment on redeploy', async () => {
    const { manager, harness } = managerWith();
    await manager.startPortForward(spec('web', 'dep-1'));

    await manager.startPortForward(spec('web', 'dep-2'));

    expect(harness.spawned[0]?.killed).toBe(true);
    expect((await manager.getPortForwardStatus('dep-2'))[0]?.status).toBe('ACTIVE');
  });

  it('kills every child on shutdown', async () => {
    const { manager, harness } = managerWith();
    await manager.startPortForward(spec('web', 'dep-1'));
    await manager.startPortForward(spec('api', 'dep-2'));

    manager.stopAll();

    expect(harness.spawned.every((child) => child.killed)).toBe(true);
  });
});
