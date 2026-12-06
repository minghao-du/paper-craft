import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WorkspaceError } from './types.js';

export interface WorktreeEntry {
  worktree: string;
  HEAD: string;
  branch?: string;
  locked?: boolean;
  prunable?: boolean;
}

export interface DiffSummary {
  changedPaths: string[];
  oversizedBlobs: Array<{ path: string; size: number }>;
  forbiddenCruft: string[];
}

/**
 * Resolve symlink prefixes and return canonical absolute path,
 * matching pathlib.resolve(strict=False).
 */
export function resolvePath(value: string): string {
  const absolute = path.resolve(value);
  if (fs.existsSync(absolute)) {
    try {
      return fs.realpathSync(absolute);
    } catch {
      return absolute;
    }
  }
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  return path.join(resolvePath(parent), path.basename(absolute));
}

/**
 * Check if parent path is equal to or an ancestor of child path.
 */
export function isParentDir(parent: string, child: string): boolean {
  const p = resolvePath(parent);
  const c = resolvePath(child);
  if (p === c) return true;
  const rel = path.relative(p, c);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function runGitWithRawStdout(
  directory: string,
  ...args: string[]
): { code: number; stdout: string; stderr: string } {
  const result = spawnSync('git', args, {
    cwd: directory,
    encoding: 'utf8',
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr?.trim() ?? String(result.error ?? ''),
  };
}

/**
 * Execute a git command and return status code, trimmed stdout and stderr.
 */
export function runGit(
  directory: string,
  ...args: string[]
): { code: number; stdout: string; stderr: string } {
  const result = runGitWithRawStdout(directory, ...args);
  return { ...result, stdout: result.stdout.trim() };
}

/**
 * Execute a git command, returning stdout if successful or throwing WorkspaceError('COMMAND_FAILED').
 */
export function git(directory: string, ...args: string[]): string {
  const { code, stdout, stderr } = runGit(directory, ...args);
  if (code !== 0) {
    const errorMsg = stderr || stdout || `git ${args.join(' ')} failed with exit code ${code}`;
    throw new WorkspaceError('COMMAND_FAILED', errorMsg, {
      directory,
      command: args,
      code,
      stdout,
      stderr,
    });
  }
  return stdout;
}

/**
 * Verify repository is clean. Throws WorkspaceError('UNCLEAN_CHECKOUT') if untracked or modified files exist.
 */
export function requireClean(directory: string): void {
  const { code, stdout, stderr } = runGitWithRawStdout(
    directory, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all',
  );
  if (code !== 0) {
    throw new WorkspaceError('COMMAND_FAILED', stderr || stdout.trim() || 'git status failed', {
      directory,
      code,
    });
  }
  // Preserve both columns of every porcelain record, including a blank index status.
  const status = stdout.replace(/\r?\n$/, '');
  if (status.length > 0) {
    throw new WorkspaceError(
      'UNCLEAN_CHECKOUT',
      `Uncommitted changes in ${directory}. Preserve them and resolve before retrying.`,
      { directory, status },
    );
  }
}

/**
 * Check if repository is clean without throwing.
 */
export function isClean(
  directory: string,
  options?: { includeIgnored?: boolean },
): boolean {
  const args = ['status', '--porcelain', '--untracked-files=all'];
  if (options?.includeIgnored) {
    args.push('--ignored');
  }
  const { code, stdout } = runGit(directory, ...args);
  return code === 0 && stdout.trim() === '';
}

/**
 * Parse `git worktree list --porcelain` output (supporting both newline and -z formats).
 */
export function parseWorktreeList(output: string): WorktreeEntry[] {
  if (!output || !output.trim()) return [];
  const entries: WorktreeEntry[] = [];

  const rawRecords = output.includes('\0')
    ? output.split(/\0\0+/).map((r) => r.split('\0').filter(Boolean))
    : output.split(/\r?\n\r?\n+/).map((r) => r.split(/\r?\n/).filter(Boolean));

  for (const lines of rawRecords) {
    if (lines.length === 0) continue;
    let worktree = '';
    let head = '';
    let branch: string | undefined;
    let locked = false;
    let prunable = false;

    for (const line of lines) {
      const spaceIdx = line.indexOf(' ');
      const key = spaceIdx === -1 ? line : line.slice(0, spaceIdx);
      const val = spaceIdx === -1 ? '' : line.slice(spaceIdx + 1);

      if (key === 'worktree') {
        worktree = resolvePath(val);
      } else if (key === 'HEAD') {
        head = val;
      } else if (key === 'branch') {
        branch = val;
      } else if (key === 'locked') {
        locked = true;
      } else if (key === 'prunable') {
        prunable = true;
      }
    }

    if (worktree) {
      entries.push({
        worktree,
        HEAD: head,
        ...(branch !== undefined ? { branch } : {}),
        ...(locked ? { locked: true } : {}),
        ...(prunable ? { prunable: true } : {}),
      });
    }
  }

  return entries;
}

/**
 * List all registered worktrees for a repository checkout.
 */
export function listWorktrees(directory: string): WorktreeEntry[] {
  const output = git(directory, 'worktree', 'list', '--porcelain', '-z');
  return parseWorktreeList(output);
}

/**
 * Find top-level root directory of git repository.
 */
export function findRepoRoot(directory: string): string {
  const { code, stdout } = runGit(directory, 'rev-parse', '--show-toplevel');
  if (code !== 0 || !stdout) {
    throw new WorkspaceError('REPOSITORY_NOT_FOUND', `Directory is not a git repository: ${directory}`);
  }
  return resolvePath(stdout);
}

/**
 * Find primary checkout from `git worktree list --porcelain`.
 */
export function findPrimaryCheckout(directory: string): string {
  const output = git(directory, 'worktree', 'list', '--porcelain');
  const entries = parseWorktreeList(output);
  if (entries.length === 0) {
    throw new WorkspaceError('REPOSITORY_NOT_FOUND', `Cannot determine primary checkout for repository at ${directory}`);
  }
  return entries[0].worktree;
}

/**
 * Get git common dir (`git rev-parse --path-format=absolute --git-common-dir`).
 */
export function getGitCommonDir(directory: string): string {
  const { code, stdout } = runGit(directory, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (code === 0 && stdout) {
    return resolvePath(stdout);
  }
  const fallback = git(directory, 'rev-parse', '--git-common-dir');
  return resolvePath(path.isAbsolute(fallback) ? fallback : path.resolve(directory, fallback));
}

/**
 * Check if ancestor is an ancestor of descendant commit.
 */
export function isAncestor(directory: string, ancestor: string, descendant: string): boolean {
  const { code } = runGit(directory, 'merge-base', '--is-ancestor', ancestor, descendant);
  return code === 0;
}

/**
 * Check if ref format is valid according to git rules.
 */
export function checkRefFormat(
  directory: string,
  ref: string,
  options?: { branch?: boolean },
): boolean {
  const args = options?.branch
    ? ['check-ref-format', '--branch', ref]
    : ['check-ref-format', ref];
  const { code } = runGit(directory, ...args);
  return code === 0;
}

/**
 * Check if a local branch exists (`refs/heads/<branch>`).
 */
export function branchExists(directory: string, branch: string): boolean {
  const { code } = runGit(directory, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`);
  return code === 0;
}

/**
 * Get current HEAD commit SHA of directory.
 */
export function getHeadCommit(directory: string): string {
  return git(directory, 'rev-parse', 'HEAD');
}

/**
 * Resolve commit SHA from revision expression.
 */
export function getCommitSha(directory: string, rev: string): string {
  return git(directory, 'rev-parse', '--verify', `${rev}^{commit}`);
}

/**
 * Verify whether string is a 40-character or 64-character hex commit SHA.
 */
export function isValidCommitSha(commit: string): boolean {
  return /^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$/.test(commit);
}

/**
 * Fetch a ref from remote into local ref namespace.
 */
export function fetchRef(directory: string, remote: string, refspec: string): void {
  git(directory, 'fetch', remote, refspec);
}

/**
 * List git remotes configured in repository.
 */
export function listRemotes(directory: string): string[] {
  const { code, stdout } = runGit(directory, 'remote');
  if (code !== 0 || !stdout) return [];
  return stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Get remote URL.
 */
export function getRemoteUrl(directory: string, remote: string): string {
  return git(directory, 'remote', 'get-url', remote);
}

/**
 * Remove a registered worktree.
 */
export function removeWorktree(
  directory: string,
  worktreePath: string,
  options?: { force?: boolean },
): void {
  if (fs.lstatSync(path.join(worktreePath, '_ignore'), { throwIfNoEntry: false })) {
    throw new WorkspaceError('WORKTREE_CONFLICT', 'Worktree contains the user-private _ignore path');
  }
  const args = ['worktree', 'remove'];
  if (options?.force) args.push('--force');
  args.push(worktreePath);
  git(directory, ...args);
}

/**
 * Delete a local branch.
 */
export function deleteBranch(
  directory: string,
  branch: string,
  options?: { force?: boolean },
): void {
  const flag = options?.force ? '-D' : '-d';
  git(directory, 'branch', flag, branch);
}

/**
 * Delete a ref directly via git update-ref -d.
 */
export function updateRefDelete(directory: string, ref: string, oldSha?: string): void {
  const args = ['update-ref', '-d', ref];
  if (oldSha) args.push(oldSha);
  git(directory, ...args);
}

/**
 * Remove a local git configuration section for a branch.
 */
export function removeBranchConfig(directory: string, branch: string): void {
  const { code, stdout } = runGit(directory, 'config', '--local', '--list');
  if (code === 0 && stdout) {
    const sectionPrefix = `branch.${branch}.`;
    if (stdout.split(/\r?\n/).some((line) => line.startsWith(sectionPrefix))) {
      runGit(directory, 'config', '--local', '--remove-section', `branch.${branch}`);
    }
  }
}

const DEFAULT_MAX_BLOB_BYTES = 102400;

const FORBIDDEN_CRUFT_PATTERNS: RegExp[] = [
  /(?:^|\/)__pycache__\//,
  /(?:^|\/)node_modules\//,
  /(?:^|\/)dist\//,
  /^output\//,
  /^results\//,
  /\.(?:pkl|npy|joblib|pt|html|gz|zip|tar)$/i,
];

function isForbiddenCruftPath(filePath: string): boolean {
  return FORBIDDEN_CRUFT_PATTERNS.some((pattern) => pattern.test(filePath));
}

/**
 * Collect changed paths between baseRef and headCommit, flagging oversized blobs and transient cruft present at headCommit.
 */
export function collectDiffSummary(
  directory: string,
  baseRef: string,
  headCommit: string,
  options?: { maxBlobBytes?: number },
): DiffSummary {
  if (!baseRef.trim() || !headCommit.trim()) {
    throw new WorkspaceError('COMMAND_FAILED', 'collectDiffSummary requires non-empty baseRef and headCommit.', {
      directory,
      baseRef,
      headCommit,
    });
  }

  const diffResult = runGitWithRawStdout(
    directory,
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-only',
    '-z',
    `${baseRef}...${headCommit}`,
    '--',
  );
  if (diffResult.code !== 0) {
    const errorMsg =
      diffResult.stderr ||
      diffResult.stdout.trim() ||
      `git diff --name-only ${baseRef}...${headCommit} failed with exit code ${diffResult.code}`;
    throw new WorkspaceError('COMMAND_FAILED', errorMsg, {
      directory,
      baseRef,
      headCommit,
      code: diffResult.code,
      stderr: diffResult.stderr,
    });
  }

  const changedPaths = diffResult.stdout.split('\0').filter(Boolean);
  if (changedPaths.length === 0) {
    return { changedPaths: [], oversizedBlobs: [], forbiddenCruft: [] };
  }

  const maxBlobBytes = options?.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const batchInput = changedPaths.map((p) => `${headCommit}:${p}\n`).join('');
  const batchResult = spawnSync('git', ['cat-file', '--batch-check'], {
    cwd: directory,
    input: batchInput,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (batchResult.status !== 0) {
    const errorMsg =
      batchResult.stderr?.trim() ||
      String(batchResult.error ?? '') ||
      `git cat-file --batch-check failed with exit code ${batchResult.status ?? 1}`;
    throw new WorkspaceError('COMMAND_FAILED', errorMsg, {
      directory,
      headCommit,
      code: batchResult.status ?? 1,
    });
  }

  const lines = (batchResult.stdout ?? '').replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length !== changedPaths.length) {
    throw new WorkspaceError(
      'COMMAND_FAILED',
      `Unexpected git cat-file --batch-check line count: expected ${changedPaths.length}, got ${lines.length}.`,
      { directory, headCommit },
    );
  }

  const oversizedBlobs: Array<{ path: string; size: number }> = [];
  const forbiddenCruft: string[] = [];

  for (let i = 0; i < changedPaths.length; i += 1) {
    const filePath = changedPaths[i];
    const line = lines[i];
    const blobMatch = /^[0-9a-fA-F]{40,64}\s+blob\s+(\d+)$/.exec(line);
    if (!blobMatch) {
      // Path was deleted or is a non-blob (tree/submodule) at headCommit; skip size/cruft checks.
      continue;
    }
    const size = Number(blobMatch[1]);
    if (size > maxBlobBytes) {
      oversizedBlobs.push({ path: filePath, size });
    }
    if (isForbiddenCruftPath(filePath)) {
      forbiddenCruft.push(filePath);
    }
  }

  return { changedPaths, oversizedBlobs, forbiddenCruft };
}
