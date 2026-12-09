import { format } from 'node:util';
import type { ProcessResult } from './process.js';

export interface InProcessCliOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

function captureOutput() {
  let stdout = '';
  let stderr = '';

  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  const origConsoleLog = console.log;
  const origConsoleError = console.error;
  const origExitCode = process.exitCode;

  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  };

  process.stderr.write = (chunk: string | Uint8Array): boolean => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  };

  console.log = (...args: unknown[]): void => {
    stdout += `${format(...args)}\n`;
  };

  console.error = (...args: unknown[]): void => {
    stderr += `${format(...args)}\n`;
  };

  return {
    output: () => ({ stdout, stderr }),
    restore: () => {
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
      console.log = origConsoleLog;
      console.error = origConsoleError;
      process.exitCode = origExitCode;
    },
  };
}

function applyContext(options?: InProcessCliOptions): () => void {
  const origCwd = process.cwd();
  const savedEnv = new Map<string, string | undefined>();
  if (options?.env) {
    for (const [key, value] of Object.entries(options.env)) {
      savedEnv.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  if (options?.cwd) {
    process.chdir(options.cwd);
  }
  return () => {
    if (options?.cwd) {
      process.chdir(origCwd);
    }
    for (const [key, prev] of savedEnv) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  };
}

/**
 * Run a synchronous CLI entrypoint in-process while capturing stdout/stderr and
 * isolating cwd, env overrides, and process.exitCode.
 */
export function executeInProcessCli(
  runner: () => number,
  options?: InProcessCliOptions,
): ProcessResult {
  const restoreContext = applyContext(options);
  const io = captureOutput();
  try {
    const status = runner();
    const { stdout, stderr } = io.output();
    return { status, stdout, stderr };
  } finally {
    io.restore();
    restoreContext();
  }
}

/**
 * Run an asynchronous CLI entrypoint in-process while capturing stdout/stderr and
 * isolating cwd, env overrides, and process.exitCode.
 */
export async function executeInProcessCliAsync(
  runner: () => Promise<number>,
  options?: InProcessCliOptions,
): Promise<ProcessResult> {
  const restoreContext = applyContext(options);
  const io = captureOutput();
  try {
    const status = await runner();
    const { stdout, stderr } = io.output();
    return { status, stdout, stderr };
  } finally {
    io.restore();
    restoreContext();
  }
}
