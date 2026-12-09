import { describe, expect, it } from 'vitest';
import {
  gatesForMode,
  parseMode,
  positiveIntFromEnv,
  runGates,
  type Gate,
  type GateResult,
} from '../run-gates.js';

function okResult(gate: Gate): GateResult {
  return {
    gate,
    status: 'passed',
    durationMs: 5,
    output: [],
    exitCode: 0,
    signalCode: null,
  };
}

function failResult(gate: Gate): GateResult {
  return {
    gate,
    status: 'failed',
    durationMs: 5,
    output: [{ stream: 'stderr', text: 'boom\n' }],
    exitCode: 1,
    signalCode: null,
  };
}

describe('run-gates scheduler', () => {
  it('validates modes and concurrency overrides', () => {
    expect(parseMode('static')).toBe('static');
    expect(parseMode('check-all')).toBe('check-all');
    expect(() => parseMode('invalid')).toThrow(/expected mode/);

    expect(positiveIntFromEnv('PC_GATE_CONCURRENCY', 4, {})).toBe(4);
    expect(positiveIntFromEnv('PC_GATE_CONCURRENCY', 4, { PC_GATE_CONCURRENCY: '3' })).toBe(3);
    expect(() =>
      positiveIntFromEnv('PC_GATE_CONCURRENCY', 4, { PC_GATE_CONCURRENCY: '0' }),
    ).toThrow(/positive integer/);

    const checkAll = gatesForMode('check-all');
    expect(checkAll.find((g) => g.id === 'build')?.needs).toEqual(['typecheck']);
    expect(checkAll.find((g) => g.id === 'e2e')?.needs).toEqual(['build']);
  });

  it('enforces DAG dependencies and skips dependents when a prerequisite fails', async () => {
    const order: string[] = [];
    const gates: Gate[] = [
      { id: 'lint', label: 'lint', command: 'echo', args: [] },
      { id: 'build', label: 'build', command: 'echo', args: [] },
      { id: 'e2e', label: 'e2e', command: 'echo', args: [], needs: ['build'] },
    ];

    const results = await runGates(gates, 2, async (gate) => {
      order.push(gate.id);
      if (gate.id === 'build') return failResult(gate);
      return okResult(gate);
    });

    expect(order).not.toContain('e2e');
    expect(results.map((r) => [r.gate.id, r.status])).toEqual([
      ['lint', 'passed'],
      ['build', 'failed'],
      ['e2e', 'skipped'],
    ]);
  });

  it('aborts in-flight siblings and skips unstarted gates under failFast', async () => {
    let sawAbortSignal = false;
    const gates: Gate[] = [
      { id: 'fast-fail', label: 'fast-fail', command: 'echo', args: [] },
      { id: 'slow', label: 'slow', command: 'echo', args: [] },
      { id: 'queued', label: 'queued', command: 'echo', args: [], needs: ['fast-fail'] },
    ];

    const results = await runGates(
      gates,
      2,
      async (gate, signal) => {
        if (gate.id === 'fast-fail') return failResult(gate);
        await new Promise<void>((resolve) => {
          if (signal?.aborted) {
            sawAbortSignal = true;
            resolve();
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              sawAbortSignal = true;
              resolve();
            },
            { once: true },
          );
        });
        return {
          gate,
          status: 'skipped',
          durationMs: 1,
          output: [],
          exitCode: null,
          signalCode: null,
          aborted: true,
        };
      },
      undefined,
      { failFast: true },
    );

    expect(sawAbortSignal).toBe(true);
    expect(results.map((r) => [r.gate.id, r.status])).toEqual([
      ['fast-fail', 'failed'],
      ['slow', 'skipped'],
      ['queued', 'skipped'],
    ]);
  });
});
