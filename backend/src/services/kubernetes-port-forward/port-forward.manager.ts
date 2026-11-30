import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { ConflictError } from '../../domain/errors/index.js';

/**
 * Owns every `kubectl port-forward` child process of this backend instance.
 *
 * - Built ONCE by the composition root and injected (never a module singleton).
 * - A session is alive only while its child process is alive: the in-memory
 *   map is the single source of truth, MongoDB never is.
 * - Local ports are chosen by kubectl itself (`:<servicePort>`), so two apps
 *   can never collide on a port; a restart first tries to keep the same port
 *   so links already opened keep working.
 * - Children run WITHOUT a shell and listen on 127.0.0.1 only.
 */

export interface PortForwardSpec {
  ownerId: string;
  projectId: string;
  planId: string;
  deploymentId: string;
  componentName: string;
  serviceName: string;
  servicePort: number;
  primary: boolean;
}

export type PortForwardState =
  | 'STARTING'
  | 'ACTIVE'
  | 'RESTARTING'
  | 'STOPPED'
  | 'FAILED';

export interface PortForwardStatus extends PortForwardSpec {
  key: string;
  context: string;
  namespace: string;
  status: PortForwardState;
  localPort: number | null;
  url: string | null;
  restarts: number;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export type SpawnForward = (args: readonly string[]) => ChildProcess;
export type ProbeUrl = (url: string) => Promise<boolean>;

export interface PortForwardManagerOptions {
  context: string;
  namespace: string;
  /** Host written into URLs shown to the browser (kubectl binds 127.0.0.1). */
  urlHost: string;
  maxSessions?: number;
  readyTimeoutMs?: number;
  maxAutoRestarts?: number;
  spawnForward?: SpawnForward;
  probe?: ProbeUrl;
}

interface Session {
  spec: PortForwardSpec;
  key: string;
  child: ChildProcess | null;
  exited: boolean;
  state: PortForwardState;
  localPort: number | null;
  restarts: number;
  lastError: string | null;
  lastCheckedAt: Date | null;
  activeSince: number | null;
  restartTimer: NodeJS.Timeout | null;
  pending: Promise<void> | null;
}

const FORWARD_PATTERN = /Forwarding from 127\.0\.0\.1:(\d+)/;
const TAIL = 500;
const POLL_MS = 100;
const PROBE_ATTEMPTS = 5;
const ALIVE: readonly PortForwardState[] = ['STARTING', 'ACTIVE', 'RESTARTING'];
/** A tunnel that stayed up this long earns a fresh restart budget. */
const STABLE_MS = 60_000;

const defaultSpawn: SpawnForward = (args) =>
  spawn('kubectl', [...args], {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const defaultProbe: ProbeUrl = async (url) => {
  try {
    // ANY HTTP answer proves the tunnel + app listen; 404/500 still count.
    await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
};

export function portForwardKey(namespace: string, serviceName: string): string {
  return `${namespace}/${serviceName}`;
}

export function createPortForwardManager(options: PortForwardManagerOptions) {
  const sessions = new Map<string, Session>();
  const maxSessions = options.maxSessions ?? 10;
  const readyTimeoutMs = options.readyTimeoutMs ?? 20_000;
  const maxAutoRestarts = options.maxAutoRestarts ?? 5;
  const spawnForward = options.spawnForward ?? defaultSpawn;
  const probe = options.probe ?? defaultProbe;

  function urlOf(port: number): string {
    return `http://${options.urlHost}:${port}`;
  }

  function snapshot(session: Session): PortForwardStatus {
    const active = session.state === 'ACTIVE' && session.localPort !== null;

    return {
      ...session.spec,
      key: session.key,
      context: options.context,
      namespace: options.namespace,
      status: session.state,
      localPort: active ? session.localPort : null,
      url: active && session.localPort !== null ? urlOf(session.localPort) : null,
      restarts: session.restarts,
      lastError: session.lastError,
      lastCheckedAt: session.lastCheckedAt?.toISOString() ?? null,
    };
  }

  function argsFor(spec: PortForwardSpec, localPort: number | null): string[] {
    return [
      '--context', options.context,
      '--namespace', options.namespace,
      'port-forward',
      '--address', '127.0.0.1',
      `service/${spec.serviceName}`,
      `${localPort ?? ''}:${spec.servicePort}`,
    ];
  }

  function capture(session: Session, child: ChildProcess): void {
    let stdout = '';

    // Always drain both pipes: kubectl logs every connection, and a full
    // pipe would block the tunnel.
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString()).slice(-TAIL);
      const match = FORWARD_PATTERN.exec(stdout);
      if (match && session.child === child && session.localPort === null) {
        session.localPort = Number(match[1]);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (session.child === child) {
        session.lastError = chunk.toString().trim().slice(-TAIL) || session.lastError;
      }
    });
  }

  function watchExit(session: Session, child: ChildProcess): void {
    const onGone = (reason: string): void => {
      if (session.child !== child || session.exited) {
        return;
      }
      session.exited = true;
      session.localPort = session.state === 'ACTIVE' ? session.localPort : null;
      session.lastError = session.lastError ?? reason;
      handleUnexpectedExit(session);
    };

    child.on('exit', (code) => onGone(`kubectl port-forward exited (code ${String(code)})`));
    child.on('error', (error) => onGone(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'kubectl executable not found'
        : error.message,
    ));
  }

  async function waitForPort(session: Session): Promise<number> {
    const deadline = Date.now() + readyTimeoutMs;

    while (Date.now() < deadline) {
      if (session.localPort !== null) {
        return session.localPort;
      }
      if (session.exited) {
        throw new ConflictError(
          `Port forwarding for ${session.spec.serviceName} stopped: ${session.lastError ?? 'unknown error'}`,
        );
      }
      await sleep(POLL_MS);
    }

    throw new ConflictError(`Port forwarding for ${session.spec.serviceName} timed out`);
  }

  async function probeWithRetries(port: number): Promise<boolean> {
    for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt += 1) {
      if (await probe(`http://127.0.0.1:${port}/`)) {
        return true;
      }
      await sleep(500 * (attempt + 1));
    }
    return false;
  }

  function kill(session: Session): void {
    const child = session.child;
    session.child = null;
    if (child && child.exitCode === null) {
      child.kill();
    }
  }

  async function launchOnce(session: Session, preferredPort: number | null): Promise<void> {
    session.state = session.state === 'RESTARTING' ? 'RESTARTING' : 'STARTING';
    session.exited = false;
    session.localPort = null;

    const child = spawnForward(argsFor(session.spec, preferredPort));
    session.child = child;
    capture(session, child);
    watchExit(session, child);

    const port = await waitForPort(session);

    if (!(await probeWithRetries(port))) {
      kill(session);
      throw new ConflictError(
        `${session.spec.componentName} does not answer HTTP on its service port ${session.spec.servicePort}`,
      );
    }

    session.state = 'ACTIVE';
    session.lastError = null;
    session.lastCheckedAt = new Date();
    session.activeSince = Date.now();
  }

  async function launch(session: Session, preferredPort: number | null): Promise<void> {
    try {
      await launchOnce(session, preferredPort);
    } catch (error) {
      kill(session);
      if (preferredPort === null) {
        throw error;
      }
      // The previous port is taken: let kubectl pick a free one.
      await launchOnce(session, null);
    }
  }

  async function relaunch(session: Session, preferredPort: number | null): Promise<void> {
    try {
      await launch(session, preferredPort);
    } catch (error) {
      kill(session);
      session.lastError = error instanceof Error ? error.message : String(error);
      scheduleRestart(session, preferredPort);
    }
  }

  function scheduleRestart(session: Session, preferredPort: number | null): void {
    if (session.restarts >= maxAutoRestarts) {
      session.state = 'FAILED';
      return;
    }

    session.state = 'RESTARTING';
    session.restarts += 1;
    const delay = Math.min(1000 * 2 ** (session.restarts - 1), 30_000);

    session.restartTimer = setTimeout(() => {
      session.restartTimer = null;
      void relaunch(session, preferredPort);
    }, delay);
    session.restartTimer.unref();
  }

  /** Supervisor: an unexpected exit of an ACTIVE tunnel restarts it alone. */
  function handleUnexpectedExit(session: Session): void {
    if (session.state !== 'ACTIVE') {
      return; // launch()/stop() own the outcome of their own children.
    }
    if (session.activeSince !== null && Date.now() - session.activeSince > STABLE_MS) {
      session.restarts = 0;
    }
    const previousPort = session.localPort;
    session.localPort = null;
    session.child = null;
    scheduleRestart(session, previousPort);
  }

  function clearTimer(session: Session): void {
    if (session.restartTimer) {
      clearTimeout(session.restartTimer);
      session.restartTimer = null;
    }
  }

  function aliveCount(): number {
    return [...sessions.values()].filter((s) => ALIVE.includes(s.state)).length;
  }

  function newSession(spec: PortForwardSpec, key: string): Session {
    return {
      spec, key, child: null, exited: false, state: 'STARTING', localPort: null,
      restarts: 0, lastError: null, lastCheckedAt: null, activeSince: null,
      restartTimer: null, pending: null,
    };
  }

  async function runPending(session: Session): Promise<PortForwardStatus> {
    session.pending ??= launch(session, null);
    try {
      await session.pending;
    } catch (error) {
      session.state = 'FAILED';
      session.lastError = error instanceof Error ? error.message : String(error);
    } finally {
      session.pending = null;
    }
    return snapshot(session);
  }

  function stopSession(session: Session): void {
    clearTimer(session);
    session.state = 'STOPPED';
    session.localPort = null;
    kill(session);
  }

  async function startPortForward(spec: PortForwardSpec): Promise<PortForwardStatus> {
    const key = portForwardKey(options.namespace, spec.serviceName);
    const existing = sessions.get(key);

    // Same deployment already forwarding (or starting): no duplicate process.
    if (existing && existing.spec.deploymentId === spec.deploymentId && existing.pending) {
      return runPending(existing);
    }
    if (existing?.spec.deploymentId === spec.deploymentId && existing.state === 'ACTIVE') {
      return snapshot(existing);
    }
    if (existing) {
      stopSession(existing); // redeploy or manual restart: replace the tunnel
    }
    if (aliveCount() >= maxSessions) {
      throw new ConflictError(`Too many active port forwards (limit ${maxSessions}). Stop one first.`);
    }

    const session = newSession(spec, key);
    sessions.set(key, session);
    return runPending(session);
  }

  function sessionsOf(deploymentId: string): Session[] {
    return [...sessions.values()].filter((s) => s.spec.deploymentId === deploymentId);
  }

  function stopPortForward(deploymentId: string): PortForwardStatus[] {
    return sessionsOf(deploymentId).map((session) => {
      stopSession(session);
      return snapshot(session);
    });
  }

  async function restartPortForward(specs: readonly PortForwardSpec[]): Promise<PortForwardStatus[]> {
    specs.forEach((spec) => {
      const existing = sessions.get(portForwardKey(options.namespace, spec.serviceName));
      if (existing) {
        stopSession(existing);
      }
    });
    return Promise.all(specs.map(startPortForward));
  }

  /**
   * True when the deployment's tunnels must be (re)opened automatically: this
   * backend instance never opened them (e.g. after a restart) or they FAILED.
   * A tunnel STOPPED on purpose by the user is left alone.
   */
  function needsRecovery(deploymentId: string): boolean {
    const owned = sessionsOf(deploymentId);
    return owned.length === 0 || owned.some((s) => s.state === 'FAILED');
  }

  /**
   * Live status: every ACTIVE tunnel is probed; a dead URL is never reported
   * as active, it is handed to the supervisor for a restart instead.
   */
  async function getPortForwardStatus(deploymentId: string): Promise<PortForwardStatus[]> {
    const owned = sessionsOf(deploymentId);

    await Promise.all(owned.map(async (session) => {
      if (session.state !== 'ACTIVE' || session.localPort === null) {
        return;
      }
      const reachable = await probe(`http://127.0.0.1:${session.localPort}/`);
      session.lastCheckedAt = new Date();
      if (!reachable) {
        session.lastError = 'Application URL stopped answering; restarting the tunnel';
        const previousPort = session.localPort;
        kill(session);
        session.localPort = null;
        scheduleRestart(session, previousPort);
      }
    }));

    return owned.map(snapshot);
  }

  /** Synchronous so it can run inside process 'exit' handlers. */
  function stopAll(): void {
    sessions.forEach(stopSession);
  }

  return {
    startPortForward,
    stopPortForward,
    restartPortForward,
    getPortForwardStatus,
    needsRecovery,
    stopAll,
  };
}

export type PortForwardManager = ReturnType<typeof createPortForwardManager>;
