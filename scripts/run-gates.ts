/**
 * Run local and CI quality gates with bounded in-process scheduling.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { defaultParallelism } from './parallelism.js';

export type Mode = 'static' | 'check-all';
export type GateResultStatus = 'passed' | 'failed' | 'skipped';

export interface Gate {
  id: string;
  label: string;
  command: string;
  args: string[];
  needs?: string[];
  env?: Record<string, string | undefined>;
}

export interface GateOutputChunk {
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface GateResult {
  gate: Gate;
  status: GateResultStatus;
  durationMs: number;
  output: GateOutputChunk[];
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  error?: string;
  aborted?: boolean;
}

export interface RunGatesOptions {
  failFast?: boolean;
}

export type GateExecutor = (gate: Gate, signal?: AbortSignal) => Promise<GateResult>;
export type ResultObserver = (result: GateResult) => void;

const root = resolve(fileURLToPath(import.meta.url), '../..');

function pnpmCommand(): { command: string; shell: boolean } {
  return process.platform === 'win32'
    ? { command: 'pnpm.cmd', shell: true }
    : { command: 'pnpm', shell: false };
}

function pnpmGate(id: string, label: string, script: string, needs?: string[]): Gate {
  const { command } = pnpmCommand();
  return {
    id,
    label,
    command,
    args: ['run', script],
    ...(needs ? { needs } : {}),
  };
}

export function gatesForMode(mode: Mode): Gate[] {
  const staticGates: Gate[] = [
    pnpmGate('lint', 'lint (oxlint)', 'lint'),
    pnpmGate('typecheck', 'typecheck (tsc)', 'typecheck'),
    pnpmGate('docs-i18n', 'docs-i18n', 'docs:check'),
  ];
  if (mode === 'static') return staticGates;
  return [
    ...staticGates,
    pnpmGate('coverage', 'unit + coverage (100% per-file)', 'test:coverage'),
    pnpmGate('build', 'build (tsc)', 'build', ['typecheck']),
    pnpmGate('e2e', 'e2e + built CLI smoke', 'test:e2e:built', ['build']),
  ];
}

export function parseMode(raw: string | undefined): Mode {
  if (raw === 'static' || raw === 'check-all') return raw;
  throw new Error(`run-gates: expected mode static | check-all, got ${JSON.stringify(raw)}.`);
}

export function positiveIntFromEnv(
  name: string,
  fallback: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || String(parsed) !== raw) {
    throw new Error(`run-gates: ${name} must be a positive integer, got ${JSON.stringify(raw)}.`);
  }
  return parsed;
}

export async function runGateProcess(gate: Gate, signal?: AbortSignal): Promise<GateResult> {
  const startedAt = performance.now();
  const output: GateOutputChunk[] = [];
  if (signal?.aborted) {
    return {
      gate,
      status: 'skipped',
      durationMs: 0,
      output,
      exitCode: null,
      signalCode: null,
      aborted: true,
    };
  }

  return await new Promise<GateResult>((resolveResult) => {
    let settled = false;
    let aborted = false;
    const child = spawn(gate.command, gate.args, {
      cwd: root,
      env: { ...process.env, ...gate.env },
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    child.stdout?.on('data', (chunk: Buffer | string) => {
      output.push({ stream: 'stdout', text: typeof chunk === 'string' ? chunk : chunk.toString('utf8') });
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      output.push({ stream: 'stderr', text: typeof chunk === 'string' ? chunk : chunk.toString('utf8') });
    });

    const onAbort = () => {
      aborted = true;
      child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (result: Omit<GateResult, 'gate' | 'durationMs' | 'output'>) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolveResult({
        gate,
        durationMs: performance.now() - startedAt,
        output,
        ...result,
      });
    };

    child.on('error', (error) => {
      finish({
        status: aborted ? 'skipped' : 'failed',
        exitCode: null,
        signalCode: null,
        error: error.message,
        aborted,
      });
    });

    child.on('close', (exitCode, signalCode) => {
      if (aborted) {
        finish({ status: 'skipped', exitCode, signalCode, aborted: true });
        return;
      }
      finish({
        status: exitCode === 0 ? 'passed' : 'failed',
        exitCode,
        signalCode,
      });
    });
  });
}

export async function runGates(
  gates: readonly Gate[],
  maxConcurrency: number,
  executor: GateExecutor = runGateProcess,
  observer?: ResultObserver,
  options: RunGatesOptions = {},
): Promise<GateResult[]> {
  const byId = new Map<string, Gate>();
  for (const gate of gates) {
    if (byId.has(gate.id)) throw new Error(`run-gates: duplicate gate id ${JSON.stringify(gate.id)}`);
    byId.set(gate.id, gate);
  }
  for (const gate of gates) {
    for (const dep of gate.needs ?? []) {
      if (!byId.has(dep)) {
        throw new Error(`run-gates: gate ${JSON.stringify(gate.id)} depends on unknown gate ${JSON.stringify(dep)}`);
      }
    }
  }

  const results = new Map<string, GateResult>();
  const running = new Map<string, Promise<GateResult>>();
  const controller = options.failFast ? new AbortController() : undefined;
  let failedFast = false;

  const recordResult = (result: GateResult) => {
    results.set(result.gate.id, result);
    observer?.(result);
    if (options.failFast && result.status === 'failed' && !failedFast) {
      failedFast = true;
      controller?.abort();
    }
  };

  while (results.size < gates.length) {
    let progressed = false;

    for (const gate of gates) {
      if (results.has(gate.id) || running.has(gate.id)) continue;
      const deps = gate.needs ?? [];
      const blockedBy = deps.find((dep) => {
        const depResult = results.get(dep);
        return depResult !== undefined && depResult.status !== 'passed';
      });
      if (blockedBy !== undefined || failedFast) {
        recordResult({
          gate,
          status: 'skipped',
          durationMs: 0,
          output: [],
          exitCode: null,
          signalCode: null,
        });
        progressed = true;
      }
    }

    for (const gate of gates) {
      if (running.size >= maxConcurrency) break;
      if (results.has(gate.id) || running.has(gate.id)) continue;
      const depsReady = (gate.needs ?? []).every((dep) => results.get(dep)?.status === 'passed');
      if (!depsReady) continue;

      const promise = executor(gate, controller?.signal).then((res) => {
        running.delete(gate.id);
        recordResult(res);
        return res;
      });
      running.set(gate.id, promise);
      progressed = true;
    }

    if (running.size > 0) {
      await Promise.race(running.values());
    } else if (!progressed && results.size < gates.length) {
      throw new Error('run-gates: cyclic dependency detected in gate graph');
    }
  }

  return gates.map((gate) => results.get(gate.id)!);
}

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function printResult(result: GateResult): void {
  const tag = result.status === 'passed' ? 'PASS' : result.status === 'failed' ? 'FAIL' : 'SKIP';
  console.log(`[${tag}] ${result.gate.label} (${formatDuration(result.durationMs)})`);
  if (result.status === 'failed') {
    for (const chunk of result.output) {
      const target = chunk.stream === 'stderr' ? process.stderr : process.stdout;
      target.write(chunk.text);
    }
    if (result.error) {
      process.stderr.write(`${result.error}\n`);
    }
  }
}

function printSummary(results: readonly GateResult[], totalMs: number): void {
  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  console.log(
    `\nrun-gates summary: ${passed} passed, ${failed} failed, ${skipped} skipped in ${formatDuration(totalMs)}.`,
  );
}

async function main(argv: string[]): Promise<number> {
  const mode = parseMode(argv[0]);
  const gates = gatesForMode(mode);
  const maxConcurrency = positiveIntFromEnv(
    'PC_GATE_CONCURRENCY',
    Math.min(gates.length, defaultParallelism(process.env)),
  );
  const failFast = process.env.PC_GATE_FAIL_FAST === '1';
  const startedAt = performance.now();
  console.log(
    `run-gates: ${mode} running ${gates.length} gate(s) with concurrency ${maxConcurrency}${failFast ? ' (fail-fast)' : ''}.`,
  );
  const results = await runGates(gates, maxConcurrency, runGateProcess, printResult, { failFast });
  printSummary(results, performance.now() - startedAt);
  return results.some((r) => r.status !== 'passed') ? 1 : 0;
}

const entrypoint = process.argv[1];
if (entrypoint !== undefined && resolve(entrypoint) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
