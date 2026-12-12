import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, TSX_LOADER_PATH } from './paths.js';

/**
 * Result of a CLI execution.
 */
export interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Execute python script with given arguments synchronously.
 */
export function runPython(
  scriptPath: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number },
): ProcessResult {
  const result = spawnSync('python3', [scriptPath, ...args], {
    cwd: options?.cwd ?? REPO_ROOT,
    env: { ...process.env, ...options?.env },
    encoding: 'utf-8',
    timeout: options?.timeout ?? 10000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/**
 * Execute a TypeScript script using compiled `dist/` when built (and `PC_FORCE_TSX !== '1'`),
 * falling back to the repository's TypeScript loader otherwise.
 */
export function runTypeScript(
  scriptPath: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number },
): ProcessResult {
  const rel = path.relative(REPO_ROOT, path.resolve(scriptPath));
  const isRepoTs =
    !rel.startsWith('..') &&
    !path.isAbsolute(rel) &&
    rel.endsWith('.ts');
  const builtScript = isRepoTs
    ? path.join(REPO_ROOT, 'dist', rel.replace(/\.ts$/, '.js'))
    : undefined;
  const useBuilt =
    process.env.PC_FORCE_TSX !== '1' &&
    builtScript !== undefined &&
    fs.existsSync(builtScript);
  const spawnArgs = useBuilt
    ? [builtScript, ...args]
    : ['--import', TSX_LOADER_PATH, scriptPath, ...args];
  const result = spawnSync(
    process.execPath,
    spawnArgs,
    {
      cwd: options?.cwd ?? REPO_ROOT,
      env: { ...process.env, ...options?.env },
      encoding: 'utf-8',
      timeout: options?.timeout ?? 10000,
    },
  );
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}
