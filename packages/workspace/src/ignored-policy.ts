import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  loadWorkspaceConfig,
  normalizeRelativePathList,
  resolvePreservePaths,
  validateSharedPathGitHygiene,
} from '../../workspace-config/src/index.js';
import { isParentDir, resolvePath } from './git.js';
import { type SharedPathStatus, WorkspaceError } from './types.js';

/**
 * Default regenerable runtime/tool cache, OS metadata, and disposable worktree
 * `_ignore` patterns safe to remove during verified worktree cleanup.
 */
export const DEFAULT_CLEANABLE_IGNORED: readonly string[] = [
  '.pytest_cache',
  '__pycache__',
  '*.pyc',
  '*.pyo',
  '.ruff_cache',
  '.mypy_cache',
  '.snakemake',
  '.coverage',
  '.coverage.*',
  '.hypothesis',
  '.nox',
  '.tox',
  '.tsbuildinfo',
  '*.tsbuildinfo',
  '.eslintcache',
  '.vite',
  '.turbo',
  'coverage',
  'node_modules',
  '.DS_Store',
  '_ignore',
];

export interface IgnoredCleanupPolicy {
  sharedPaths: string[];
  cleanableIgnored: string[];
  protectedIgnored: string[];
  preservePaths: string[];
}

export interface WorktreeStatusEntries {
  trackedChanges: string[];
  untracked: string[];
  ignored: string[];
  incomplete: boolean;
}

function toPosix(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/\/+$/, '');
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexBody}$`);
}

function hasGlobChars(pattern: string): boolean {
  return /[*?]/.test(pattern);
}

/**
 * Match a normalized repository-relative path against a normalized rule pattern.
 * Returns the deepest matched relative root path (for collapsing cleanable dirs),
 * or null if the rule does not match.
 */
function matchPatternRoot(relPath: string, pattern: string): string | null {
  const norm = toPosix(relPath);
  if (!norm) return null;

  if (pattern.includes('/')) {
    if (!hasGlobChars(pattern)) {
      if (norm === pattern || norm.startsWith(`${pattern}/`)) {
        return pattern;
      }
      return null;
    }
    return globToRegex(pattern).test(norm) ? norm : null;
  }

  const segments = norm.split('/');
  if (!hasGlobChars(pattern)) {
    const idx = segments.indexOf(pattern);
    if (idx !== -1) {
      return segments.slice(0, idx + 1).join('/');
    }
    return null;
  }

  const regex = globToRegex(pattern);
  for (let idx = 0; idx < segments.length; idx += 1) {
    if (regex.test(segments[idx])) {
      return segments.slice(0, idx + 1).join('/');
    }
  }
  return null;
}

export function matchesAnyPattern(relPath: string, patterns: readonly string[]): string | null {
  for (const pattern of patterns) {
    const root = matchPatternRoot(relPath, pattern);
    if (root !== null) return root;
  }
  return null;
}

function resolveSymlinkTarget(absLink: string): string | null {
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(absLink);
  } catch {
    return null;
  }
  if (!lstat.isSymbolicLink()) return null;
  try {
    const rawTarget = fs.readlinkSync(absLink);
    const absTarget = path.isAbsolute(rawTarget)
      ? rawTarget
      : path.resolve(path.dirname(absLink), rawTarget);
    return resolvePath(absTarget);
  } catch {
    return null;
  }
}

/**
 * Check if `relPath` in `worktreeDir` is a managed `shared_paths` symlink
 * pointing to its exact counterpart inside `primaryCheckout`.
 */
export function isManagedSharedSymlink(
  worktreeDir: string,
  primaryCheckout: string,
  relPath: string,
  sharedPaths: readonly string[],
): boolean {
  const norm = toPosix(relPath);
  if (!sharedPaths.includes(norm)) return false;

  const absLink = path.join(worktreeDir, ...norm.split('/'));
  const resolvedTarget = resolveSymlinkTarget(absLink);
  if (!resolvedTarget) return false;

  const expectedTarget = resolvePath(path.join(primaryCheckout, ...norm.split('/')));
  return resolvedTarget === expectedTarget && isParentDir(primaryCheckout, resolvedTarget);
}

/**
 * Load optional `shared_paths`, `cleanable_ignored`, and `protected_ignored`
 * policy from `.paper-craft/workspace-config.json` when present.
 */
export function loadIgnoredCleanupPolicy(repoDir: string): IgnoredCleanupPolicy {
  const loaded = loadWorkspaceConfig({ repoDir });
  if (!loaded) {
    return {
      sharedPaths: [],
      cleanableIgnored: [],
      protectedIgnored: [],
      preservePaths: resolvePreservePaths([]),
    };
  }
  const parseField = (
    key: 'shared_paths' | 'preserve_paths' | 'cleanable_ignored' | 'protected_ignored',
    allowGlobs: boolean,
  ): string[] => {
    const raw = loaded.data[key];
    if (raw === undefined) return [];
    const { items, errors } = normalizeRelativePathList(raw, key, { allowGlobs });
    if (errors.length) {
      throw new WorkspaceError('CONFIG_INVALID', errors.join('; '));
    }
    return items;
  };
  return {
    sharedPaths: parseField('shared_paths', false),
    cleanableIgnored: parseField('cleanable_ignored', true),
    protectedIgnored: parseField('protected_ignored', true),
    preservePaths: resolvePreservePaths(parseField('preserve_paths', false)),
  };
}

/**
 * List non-ignored and ignored paths from `git status --porcelain=v1 -z`.
 */
export function listWorktreeStatus(worktreeDir: string, pathspecs: string[] = []): WorktreeStatusEntries {
  const res = spawnSync(
    'git',
    ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '--ignored', '-z', '--', ...pathspecs],
    { cwd: worktreeDir, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const entries: WorktreeStatusEntries = {
    trackedChanges: [], untracked: [], ignored: [], incomplete: res.status !== 0,
  };
  const records = (res.stdout ?? '').split('\0');
  // A killed status command can supply a prefix. Only include complete records
  // in its diagnostic and always block cleanup when the inventory is incomplete.
  records.pop();
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const xy = record.slice(0, 2);
    const entryPath = record.slice(3).replace(/\/+$/, '');
    if (xy === '!!') {
      entries.ignored.push(entryPath);
    } else if (xy === '??') {
      entries.untracked.push(entryPath);
    } else {
      entries.trackedChanges.push(entryPath);
      if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') i += 1;
    }
  }
  return entries;
}

/**
 * Ensure configured `shared_paths` symlinks exist in `targetPath`, verifying
 * each entry is git-ignored and not tracked before linking to `primaryCheckout`.
 */
export function syncSharedPathsInWorktree(
  primaryCheckout: string,
  targetPath: string,
  sharedPaths: readonly string[],
): SharedPathStatus[] {
  const statuses: SharedPathStatus[] = [];

  for (const relPath of sharedPaths) {
    const hygiene = validateSharedPathGitHygiene(targetPath, primaryCheckout, relPath);
    if (!hygiene.ok) {
      if (hygiene.code === 'TRACKED') {
        throw new WorkspaceError('WORKTREE_CONFLICT', hygiene.message);
      }
      throw new WorkspaceError('CONFIG_INVALID', hygiene.message);
    }

    const segments = hygiene.relPath.split('/');
    const primaryTarget = path.join(primaryCheckout, ...segments);
    const worktreeLink = path.join(targetPath, ...segments);

    if (!hygiene.targetExists) {
      statuses.push({ path: hygiene.relPath, status: 'skipped_absent' });
      continue;
    }

    let existingStat: fs.Stats | null;
    try {
      existingStat = fs.lstatSync(worktreeLink);
    } catch {
      existingStat = null;
    }

    if (existingStat) {
      if (!existingStat.isSymbolicLink()) {
        throw new WorkspaceError(
          'WORKTREE_CONFLICT',
          `Cannot link shared path '${relPath}': a non-symlink already exists at ${worktreeLink}.`,
        );
      }
      const actualTarget = resolveSymlinkTarget(worktreeLink);
      const expectedTarget = resolvePath(primaryTarget);
      if (actualTarget !== expectedTarget) {
        throw new WorkspaceError(
          'WORKTREE_CONFLICT',
          `Existing symlink at '${relPath}' points to '${actualTarget ?? 'invalid'}', expected '${expectedTarget}'.`,
        );
      }
      statuses.push({ path: hygiene.relPath, status: 'reused' });
      continue;
    }

    fs.mkdirSync(path.dirname(worktreeLink), { recursive: true });
    fs.symlinkSync(primaryTarget, worktreeLink);
    statuses.push({ path: hygiene.relPath, status: 'linked' });
  }

  return statuses;
}
