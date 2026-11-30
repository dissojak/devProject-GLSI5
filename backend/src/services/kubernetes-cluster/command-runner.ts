import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/**
 * Outcome of one CLI invocation (kubectl / minikube). Never throws: callers
 * classify failures from `code` + `stderr` instead of parsing exceptions.
 * Arguments are ALWAYS an array and no shell is ever used.
 */
export interface CommandOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Process exit code, or 'ENOENT' when the executable is missing. */
  code: number | string | null;
}

export interface CommandOptions {
  timeoutMs: number;
}

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: CommandOptions,
) => Promise<CommandOutcome>;

const MAX_TEXT = 4000;

function clip(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';
}

function failureOf(error: unknown): CommandOutcome {
  const failure = error as Error & {
    stdout?: unknown;
    stderr?: unknown;
    code?: number | string;
    killed?: boolean;
  };

  const timedOut = failure.killed === true;

  return {
    ok: false,
    stdout: clip(failure.stdout),
    stderr: timedOut
      ? 'Command timed out'
      : clip(failure.stderr) || clip(failure.message),
    code: failure.code ?? null,
  };
}

export const runCommand: CommandRunner = async (file, args, options) => {
  try {
    const { stdout, stderr } = await execute(file, [...args], {
      timeout: options.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });

    return { ok: true, stdout: stdout.trim(), stderr: clip(stderr), code: 0 };
  } catch (error) {
    return failureOf(error);
  }
};

export function isMissingExecutable(outcome: CommandOutcome): boolean {
  return outcome.code === 'ENOENT';
}
