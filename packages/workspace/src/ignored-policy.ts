import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CLEANABLE_IGNORED,
  loadWorkspaceConfig,
  resolveWorkspaceConfig,
  validateSharedPathGitHygiene,
} from './config.js';
import { isParentDir, resolvePath } from './git.js';
import {
  clearReadOnlyView,
  isRuntimeEnvironmentPath,
  materializeReadOnlyProjection,
  type ProjectionSourceItem,
} from './readonly-view.js';
import { type SharedPathStatus, WorkspaceError } from './types.js';

export { DEFAULT_CLEANABLE_IGNORED };

const MAX_DIAGNOSTIC_BYTES = 2_000;

export function boundedCleanupReason(reason: string, maxBytes = MAX_DIAGNOSTIC_BYTES): string {
  const escaped = Array.from(reason, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127
      ? JSON.stringify(character).slice(1, -1)
      : character;
  }).join('');
  const raw = Buffer.from(escaped);
  return raw.length <= maxBytes
    ? escaped
    : `${raw.subarray(0, maxBytes - 5).toString('utf8')}…`;
}

export interface IgnoredCleanupPolicy {
  sharedPaths: string[];
  outputPaths: string[];
  cleanableIgnored: string[];
  worktreeContainerResolved?: string;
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
 * Check if `relPath` in `worktreeDir` is a managed `shared_paths` / `output_paths` symlink
 * pointing to its exact counterpart inside `primaryCheckout` (including dangling symlinks).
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
 * Load workspace path policy solely through `loadWorkspaceConfig` / `resolveWorkspaceConfig`.
 */
export function loadIgnoredCleanupPolicy(repoDir: string): IgnoredCleanupPolicy {
  const loaded = loadWorkspaceConfig({ repoDir });
  if (!loaded) {
    return {
      sharedPaths: [],
      outputPaths: [],
      cleanableIgnored: [],
    };
  }
  try {
    const resolved = resolveWorkspaceConfig({ repoDir, requireFile: true });
    return {
      sharedPaths: resolved.shared_paths,
      outputPaths: resolved.output_paths,
      cleanableIgnored: resolved.cleanable_ignored,
      worktreeContainerResolved: resolved.worktree_container_resolved,
    };
  } catch (err) {
    throw new WorkspaceError('CONFIG_INVALID', err instanceof Error ? err.message : String(err));
  }
}

/**
 * List non-ignored and ignored paths from `git status --porcelain=v1 -z`.
 */
export function listWorktreeStatus(worktreeDir: string, pathspecs: string[] = []): WorktreeStatusEntries {
  const res = spawnSync(
    'git',
    ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=all', '--ignored', '-z', '--', ...pathspecs, ':(top,exclude)_ignore'],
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
 * Expand directory entries reported by `git status` when they are strict ancestors of managed paths
 * (e.g. `.paper-craft` when `.paper-craft/` is ignored and `.paper-craft/compute.md` is managed),
 * so nested managed files are recognized while stray siblings inside that directory are caught.
 */
export function expandCollapsedStatusEntries(
  worktreeDir: string,
  entries: readonly string[],
  managedPaths: readonly string[],
): string[] {
  const expanded: string[] = [];
  const visit = (relPath: string): void => {
    const norm = toPosix(relPath);
    const isStrictAncestor = managedPaths.some((managed) => managed.startsWith(`${norm}/`));
    if (!isStrictAncestor) {
      expanded.push(norm);
      return;
    }
    const abs = path.join(worktreeDir, ...norm.split('/'));
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
      expanded.push(norm);
      return;
    }
    const children = fs.readdirSync(abs);
    if (children.length === 0) {
      expanded.push(norm);
      return;
    }
    for (const child of children) {
      if (child === '.git') continue;
      visit(`${norm}/${child}`);
    }
  };

  for (const entry of entries) {
    visit(entry);
  }
  return expanded;
}

function assertPrimaryOutputDirectory(primaryCheckout: string, relPath: string): void {
  const primaryTarget = path.join(primaryCheckout, ...relPath.split('/'));
  const lstat = fs.lstatSync(primaryTarget, { throwIfNoEntry: false });
  if (!lstat) return;
  let validDir = lstat.isDirectory();
  if (lstat.isSymbolicLink()) {
    try {
      const realTarget = fs.realpathSync(primaryTarget);
      validDir = fs.statSync(realTarget).isDirectory() && isParentDir(primaryCheckout, realTarget);
    } catch {
      validDir = false;
    }
  }
  if (!validDir) {
    throw new WorkspaceError(
      'CONFIG_INVALID',
      `Output path '${relPath}' exists in primary checkout '${primaryCheckout}' as a non-directory entry.`,
    );
  }
}

function linkOrReuseSymlink(
  primaryCheckout: string,
  targetPath: string,
  relPath: string,
  role: 'shared' | 'output',
): SharedPathStatus {
  const segments = relPath.split('/');
  const primaryTarget = path.join(primaryCheckout, ...segments);
  const worktreeLink = path.join(targetPath, ...segments);

  const existingStat = fs.lstatSync(worktreeLink, { throwIfNoEntry: false });
  if (existingStat) {
    if (!existingStat.isSymbolicLink()) {
      throw new WorkspaceError(
        'WORKTREE_CONFLICT',
        `Cannot link ${role} path '${relPath}': a non-symlink already exists at ${worktreeLink}.`,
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
    return { path: relPath, role, status: 'reused' };
  }

  fs.mkdirSync(path.dirname(worktreeLink), { recursive: true });
  fs.symlinkSync(primaryTarget, worktreeLink);
  return { path: relPath, role, status: 'linked' };
}

/**
 * Synchronize `shared_paths` and `output_paths` in a prepared worktree:
 * - Feature worktrees (or `readOnly: false`): symlink both `output_paths` (creating primary dirs) and `shared_paths` (without creating primary targets).
 * - Detached verification worktrees (`readOnly !== false`): symlink runtime environments in `shared_paths`, and materialize `output_paths` + non-env `shared_paths` as an instance-scoped read-only projection.
 */
export function syncWorktreePaths(options: {
  primaryCheckout: string;
  targetPath: string;
  commonDir: string;
  commit: string;
  sharedPaths: readonly string[];
  outputPaths: readonly string[];
  readOnlyProjection: boolean;
}): SharedPathStatus[] {
  const {
    primaryCheckout,
    targetPath,
    commonDir,
    commit,
    sharedPaths,
    outputPaths,
    readOnlyProjection,
  } = options;

  clearReadOnlyView(commonDir, targetPath);

  const statuses: SharedPathStatus[] = [];
  const projectionQueue: ProjectionSourceItem[] = [];

  for (const relPath of outputPaths) {
    const hygiene = validateSharedPathGitHygiene(targetPath, primaryCheckout, relPath);
    if (!hygiene.ok) {
      throw new WorkspaceError(
        hygiene.code === 'TRACKED' ? 'WORKTREE_CONFLICT' : 'CONFIG_INVALID',
        hygiene.message,
      );
    }
    assertPrimaryOutputDirectory(primaryCheckout, hygiene.relPath);
    if (readOnlyProjection) {
      projectionQueue.push({
        relPath: hygiene.relPath,
        role: 'output',
        primaryTargetExists: hygiene.targetExists,
        targetIsDirectory: hygiene.targetIsDirectory,
      });
      statuses.push({ path: hygiene.relPath, role: 'output', status: 'readonly_projected' });
    } else {
      const primaryTarget = path.join(primaryCheckout, ...hygiene.relPath.split('/'));
      if (!fs.lstatSync(primaryTarget, { throwIfNoEntry: false })) {
        fs.mkdirSync(primaryTarget, { recursive: true });
      }
      statuses.push(linkOrReuseSymlink(primaryCheckout, targetPath, hygiene.relPath, 'output'));
    }
  }

  for (const relPath of sharedPaths) {
    const hygiene = validateSharedPathGitHygiene(targetPath, primaryCheckout, relPath);
    if (!hygiene.ok) {
      throw new WorkspaceError(
        hygiene.code === 'TRACKED' ? 'WORKTREE_CONFLICT' : 'CONFIG_INVALID',
        hygiene.message,
      );
    }
    const primaryTarget = path.join(primaryCheckout, ...hygiene.relPath.split('/'));
    if (readOnlyProjection && !isRuntimeEnvironmentPath(primaryTarget)) {
      projectionQueue.push({
        relPath: hygiene.relPath,
        role: 'shared',
        primaryTargetExists: hygiene.targetExists,
        targetIsDirectory: hygiene.targetIsDirectory,
      });
      statuses.push({ path: hygiene.relPath, role: 'shared', status: 'readonly_projected' });
    } else {
      statuses.push(linkOrReuseSymlink(primaryCheckout, targetPath, hygiene.relPath, 'shared'));
    }
  }

  if (readOnlyProjection) {
    materializeReadOnlyProjection(commonDir, primaryCheckout, targetPath, commit, projectionQueue);
  }

  return statuses;
}
