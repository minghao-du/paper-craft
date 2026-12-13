import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJson } from './config.js';
import { isParentDir, resolvePath } from './git.js';
import { WorkspaceError } from './types.js';

export interface ReadOnlyViewEntry {
  relPath: string;
  kind: 'file' | 'directory';
  mode: number;
  size?: number;
  sha256?: string;
}

export interface ReadOnlyViewManifest {
  worktree: string;
  primaryCheckout: string;
  commit: string;
  projectedRoots: string[];
  entries: ReadOnlyViewEntry[];
}

export interface ProjectionSourceItem {
  relPath: string;
  role: 'shared' | 'output';
  primaryTargetExists: boolean;
  targetIsDirectory: boolean;
}

const RUNTIME_ENV_MARKERS = [
  'pyvenv.cfg',
  'conda-meta',
  'pixi.toml',
  path.join('renv', 'activate.R'),
  path.join('bin', 'activate'),
  path.join('Scripts', 'activate'),
];

/**
 * Determine structurally whether a shared_paths entry is a runtime environment
 * (either absent in primaryCheckout or containing known virtualenv/conda/pixi/renv markers).
 */
export function isRuntimeEnvironmentPath(absPath: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    return true;
  }
  if (!stat.isDirectory()) return false;
  return RUNTIME_ENV_MARKERS.some((marker) => fs.existsSync(path.join(absPath, marker)));
}

export function getReadOnlyViewManifestPath(commonDir: string, worktreePath: string): string {
  const hash = createHash('sha256').update(resolvePath(worktreePath)).digest('hex');
  return path.join(commonDir, 'pc-readonly-views', `${hash}.json`);
}

export function loadReadOnlyViewManifest(
  commonDir: string,
  worktreePath: string,
): ReadOnlyViewManifest | null {
  const manifestPath = getReadOnlyViewManifestPath(commonDir, worktreePath);
  if (!fs.existsSync(manifestPath)) return null;
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ReadOnlyViewManifest;
}

function hashFile(filePath: string): { size: number; sha256: string } {
  const stat = fs.statSync(filePath);
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size: stat.size, sha256: hash.digest('hex') };
}

export function copyFileWithCloneFallback(
  src: string,
  dst: string,
  copyFn: typeof fs.copyFileSync = fs.copyFileSync,
): void {
  try {
    copyFn(src, dst, fs.constants.COPYFILE_FICLONE);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTSUP' || code === 'ENOSYS' || code === 'EXDEV') {
      copyFn(src, dst);
      return;
    }
    throw err;
  }
}

function isDisallowedProjectionEntry(name: string): boolean {
  return name === '.git' || name.toLowerCase() === '_ignore';
}

function lockFileMode(srcMode: number): number {
  return (srcMode & 0o111) !== 0 ? 0o555 : 0o444;
}

/** Unlock directories recursively so read-only trees can be inspected or deleted inside a worktree. */
export function unlockDirectoryTree(rootPath: string): void {
  const lstat = fs.lstatSync(rootPath, { throwIfNoEntry: false });
  if (!lstat || lstat.isSymbolicLink() || !lstat.isDirectory()) return;
  fs.chmodSync(rootPath, 0o755);
  for (const dirent of fs.readdirSync(rootPath, { withFileTypes: true })) {
    const child = path.join(rootPath, dirent.name);
    if (dirent.isDirectory()) {
      unlockDirectoryTree(child);
    } else if (!dirent.isSymbolicLink()) {
      fs.chmodSync(child, 0o644);
    }
  }
}

function lockCopiedDirectoryTree(
  dirAbs: string,
  relPrefix: string,
  entries: ReadOnlyViewEntry[],
): void {
  fs.chmodSync(dirAbs, 0o755);
  const dirents = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const dirent of dirents) {
    const childAbs = path.join(dirAbs, dirent.name);
    if (isDisallowedProjectionEntry(dirent.name) || dirent.isSymbolicLink()) {
      unlockDirectoryTree(childAbs);
      fs.rmSync(childAbs, { recursive: true, force: true });
      continue;
    }
    const childRel = `${relPrefix}/${dirent.name}`;
    if (dirent.isDirectory()) {
      lockCopiedDirectoryTree(childAbs, childRel, entries);
    } else {
      const stat = fs.lstatSync(childAbs);
      const mode = lockFileMode(stat.mode);
      const { size, sha256 } = hashFile(childAbs);
      fs.chmodSync(childAbs, mode);
      entries.push({ relPath: childRel, kind: 'file', mode, size, sha256 });
    }
  }
  fs.chmodSync(dirAbs, 0o555);
  entries.push({ relPath: relPrefix, kind: 'directory', mode: 0o555 });
}

function copyAndLockDirectoryNodeWalk(
  srcDir: string,
  dstDir: string,
  relPrefix: string,
  entries: ReadOnlyViewEntry[],
): void {
  fs.mkdirSync(dstDir, { mode: 0o755 });
  const dirents = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const dirent of dirents) {
    if (isDisallowedProjectionEntry(dirent.name) || dirent.isSymbolicLink()) continue;
    const srcChild = path.join(srcDir, dirent.name);
    const dstChild = path.join(dstDir, dirent.name);
    const childRel = `${relPrefix}/${dirent.name}`;
    if (dirent.isDirectory()) {
      copyAndLockDirectoryNodeWalk(srcChild, dstChild, childRel, entries);
    } else {
      const srcStat = fs.lstatSync(srcChild);
      copyFileWithCloneFallback(srcChild, dstChild);
      const mode = lockFileMode(srcStat.mode);
      const { size, sha256 } = hashFile(dstChild);
      fs.chmodSync(dstChild, mode);
      entries.push({ relPath: childRel, kind: 'file', mode, size, sha256 });
    }
  }
  fs.chmodSync(dstDir, 0o555);
  entries.push({ relPath: relPrefix, kind: 'directory', mode: 0o555 });
}

export type CloneCopyRunner = (srcReal: string, dstAbs: string) => number | null;

function defaultCloneCopyRunner(srcReal: string, dstAbs: string): number | null {
  return spawnSync('/bin/cp', ['-cR', srcReal, dstAbs], { encoding: 'utf8' }).status;
}

function materializeDirectory(
  srcReal: string,
  dstAbs: string,
  relPath: string,
  entries: ReadOnlyViewEntry[],
  useCpClone: boolean,
  cloneRunner: CloneCopyRunner,
): void {
  if (useCpClone) {
    if (cloneRunner(srcReal, dstAbs) === 0) {
      lockCopiedDirectoryTree(dstAbs, relPath, entries);
      return;
    }
    unlockDirectoryTree(dstAbs);
    fs.rmSync(dstAbs, { recursive: true, force: true });
  }
  copyAndLockDirectoryNodeWalk(srcReal, dstAbs, relPath, entries);
}

/**
 * Remove any previously projected read-only roots and manifest for a detached worktree.
 */
export function clearReadOnlyView(commonDir: string, worktreePath: string): void {
  const manifestPath = getReadOnlyViewManifestPath(commonDir, worktreePath);
  const manifest = loadReadOnlyViewManifest(commonDir, worktreePath);
  if (manifest) {
    for (const root of manifest.projectedRoots) {
      const absRoot = path.join(worktreePath, ...root.split('/'));
      unlockDirectoryTree(absRoot);
      fs.rmSync(absRoot, { recursive: true, force: true });
    }
  }
  fs.rmSync(manifestPath, { force: true });
}

/**
 * Materialize an instance-scoped read-only projection inside a detached worktree
 * and record its integrity manifest under `<git-common-dir>/pc-readonly-views/`.
 */
export function materializeReadOnlyProjection(
  commonDir: string,
  primaryCheckout: string,
  worktreePath: string,
  commit: string,
  items: readonly ProjectionSourceItem[],
  options?: { useCpClone?: boolean; cloneRunner?: CloneCopyRunner },
): ReadOnlyViewManifest {
  const resolvedWorktree = resolvePath(worktreePath);
  const resolvedPrimary = resolvePath(primaryCheckout);
  clearReadOnlyView(commonDir, resolvedWorktree);

  const projectedRoots: string[] = [];
  const entries: ReadOnlyViewEntry[] = [];
  const useCpClone = options?.useCpClone ?? process.platform === 'darwin';
  const cloneRunner = options?.cloneRunner ?? defaultCloneCopyRunner;

  for (const item of items) {
    const segments = item.relPath.split('/');
    const primaryTarget = path.join(resolvedPrimary, ...segments);
    const worktreeDest = path.join(resolvedWorktree, ...segments);

    if (fs.lstatSync(worktreeDest, { throwIfNoEntry: false })) {
      throw new WorkspaceError(
        'WORKTREE_CONFLICT',
        `Cannot project read-only path '${item.relPath}': an unexpected entry already exists at ${worktreeDest}.`,
      );
    }

    fs.mkdirSync(path.dirname(worktreeDest), { recursive: true });

    if (!item.primaryTargetExists) {
      fs.mkdirSync(worktreeDest, { mode: 0o755 });
      fs.chmodSync(worktreeDest, 0o555);
      entries.push({ relPath: item.relPath, kind: 'directory', mode: 0o555 });
      projectedRoots.push(item.relPath);
      continue;
    }

    const srcReal = fs.realpathSync(primaryTarget);
    if (!isParentDir(resolvedPrimary, srcReal)) {
      throw new WorkspaceError(
        'CONFIG_INVALID',
        `Projected path '${item.relPath}' resolves outside primary checkout '${resolvedPrimary}'.`,
      );
    }

    if (!item.targetIsDirectory) {
      const srcStat = fs.statSync(srcReal);
      copyFileWithCloneFallback(srcReal, worktreeDest);
      const mode = lockFileMode(srcStat.mode);
      const { size, sha256 } = hashFile(worktreeDest);
      fs.chmodSync(worktreeDest, mode);
      entries.push({ relPath: item.relPath, kind: 'file', mode, size, sha256 });
    } else {
      materializeDirectory(srcReal, worktreeDest, item.relPath, entries, useCpClone, cloneRunner);
    }
    projectedRoots.push(item.relPath);
  }

  const manifest: ReadOnlyViewManifest = {
    worktree: resolvedWorktree,
    primaryCheckout: resolvedPrimary,
    commit,
    projectedRoots,
    entries,
  };
  atomicWriteJson(getReadOnlyViewManifestPath(commonDir, resolvedWorktree), manifest);
  return manifest;
}

function collectActualRelPaths(rootAbs: string, relPrefix: string, actual: Set<string>): void {
  const lstat = fs.lstatSync(rootAbs);
  actual.add(relPrefix);
  if (lstat.isDirectory()) {
    for (const dirent of fs.readdirSync(rootAbs, { withFileTypes: true })) {
      collectActualRelPaths(path.join(rootAbs, dirent.name), `${relPrefix}/${dirent.name}`, actual);
    }
  }
}

/**
 * Verify every entry in the detached worktree's read-only manifest matches disk
 * permissions, size, and SHA-256, and that no extra files were added inside projectedRoots.
 */
export function verifyReadOnlyViewManifest(
  commonDir: string,
  worktreePath: string,
): ReadOnlyViewManifest | null {
  const manifest = loadReadOnlyViewManifest(commonDir, worktreePath);
  if (!manifest) return null;

  const expectedSet = new Set<string>();
  for (const entry of manifest.entries) {
    expectedSet.add(entry.relPath);
    const abs = path.join(worktreePath, ...entry.relPath.split('/'));
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat) {
      throw new WorkspaceError(
        'VERIFICATION_FAILED',
        `Read-only verification view was modified at '${entry.relPath}': entry is missing.`,
      );
    }
    const actualMode = stat.mode & 0o777;
    if (entry.kind === 'directory') {
      if (!stat.isDirectory() || actualMode !== entry.mode) {
        throw new WorkspaceError(
          'VERIFICATION_FAILED',
          `Read-only verification view was modified at '${entry.relPath}': directory mode or type changed.`,
        );
      }
    } else {
      if (!stat.isFile() || actualMode !== entry.mode) {
        throw new WorkspaceError(
          'VERIFICATION_FAILED',
          `Read-only verification view was modified at '${entry.relPath}': file mode or type changed.`,
        );
      }
      const { size, sha256 } = hashFile(abs);
      if (size !== entry.size || sha256 !== entry.sha256) {
        throw new WorkspaceError(
          'VERIFICATION_FAILED',
          `Read-only verification view was modified at '${entry.relPath}': file contents changed.`,
        );
      }
    }
  }

  const actualPaths = new Set<string>();
  for (const root of manifest.projectedRoots) {
    collectActualRelPaths(path.join(worktreePath, ...root.split('/')), root, actualPaths);
  }
  for (const rel of actualPaths) {
    if (!expectedSet.has(rel)) {
      throw new WorkspaceError(
        'VERIFICATION_FAILED',
        `Read-only verification view was modified at '${rel}': unexpected entry added.`,
      );
    }
  }

  return manifest;
}
