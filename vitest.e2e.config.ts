import { defineConfig } from 'vitest/config';

const DEFAULT_E2E_MAX_WORKERS = 4;

function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`);
  }
  return value;
}

const e2eMaxWorkers = positiveIntFromEnv('PC_E2E_MAX_WORKERS', DEFAULT_E2E_MAX_WORKERS);

export default defineConfig({
  test: {
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 30_000,
    fileParallelism: e2eMaxWorkers > 1,
    maxWorkers: e2eMaxWorkers,
    include: ['tests/e2e/**/*.test.ts'],
  },
});
