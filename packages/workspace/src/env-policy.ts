import fs from 'node:fs';
import path from 'node:path';

export type WorktreeEnvKind = 'managed_pixi' | 'symlink_shared';

const SYMLINK_SHARED_DIR_NAMES = new Set(['.venv', '.conda']);
const SYMLINK_SHARED_MARKERS = ['pyvenv.cfg', 'conda-meta', path.join('renv', 'activate.R')];
const SYMLINK_SHAREABLE_RUNTIME_MARKERS = [
  ...SYMLINK_SHARED_MARKERS,
  path.join('bin', 'activate'),
  path.join('Scripts', 'activate'),
];

/**
 * Return true when normalized path segments include '.pixi' as an exact segment.
 */
export function isManagedPixiPath(relPath: string): boolean {
  return relPath.replace(/\\/g, '/').split('/').includes('.pixi');
}

/**
 * Classify a local directory inside a linked worktree as managed Pixi,
 * symlink-shared legacy runtime, or non-environment.
 */
export function classifyWorktreeEnvDir(relName: string, absPath: string): WorktreeEnvKind | null {
  if (relName === '.pixi' || fs.existsSync(path.join(absPath, 'pixi.toml'))) {
    return 'managed_pixi';
  }
  if (
    SYMLINK_SHARED_DIR_NAMES.has(relName) ||
    SYMLINK_SHARED_MARKERS.some((marker) => fs.existsSync(path.join(absPath, marker)))
  ) {
    return 'symlink_shared';
  }
  return null;
}

/**
 * Determine structurally whether a shared_paths entry is a symlink-shareable runtime environment
 * (absent in primaryCheckout or containing virtualenv/conda/renv markers, excluding managed Pixi).
 */
export function isSymlinkShareableRuntimeEnv(absPath: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return true;
  }
  if (!stat.isDirectory()) return false;
  return SYMLINK_SHAREABLE_RUNTIME_MARKERS.some((marker) => fs.existsSync(path.join(absPath, marker)));
}
