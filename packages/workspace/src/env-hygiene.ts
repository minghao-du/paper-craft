import fs from 'node:fs';
import path from 'node:path';
import { classifyWorktreeEnvDir } from './env-policy.js';
import { isParentDir, listWorktrees, resolvePath } from './git.js';
import { WorkspaceError } from './types.js';

function findDisposableWorktreeMatch(
  rawCandidate: string,
  sitePackagesDir: string,
  primary: string,
  linkedWorktrees: readonly string[],
  worktreeContainerResolved?: string,
): string | null {
  const resolved = path.isAbsolute(rawCandidate)
    ? resolvePath(rawCandidate)
    : resolvePath(path.resolve(sitePackagesDir, rawCandidate));
  if (linkedWorktrees.some((wt) => isParentDir(wt, resolved))) {
    return resolved;
  }
  if (
    worktreeContainerResolved &&
    isParentDir(worktreeContainerResolved, resolved) &&
    !isParentDir(primary, resolved)
  ) {
    return resolved;
  }
  return null;
}

function extractQuotedPathTokens(line: string): string[] {
  const tokens: string[] = [];
  const pattern = /(['"])([^'"\r\n]+)\1/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    const value = match[2].trim();
    if (value.startsWith('/') || /^[a-zA-Z]:[/\\]/.test(value) || value.startsWith('..')) {
      tokens.push(value);
    }
  }
  return tokens;
}

function findEditableWorktreeLeak(
  sitePackagesDir: string,
  primary: string,
  linkedWorktrees: readonly string[],
  worktreeContainerResolved?: string,
): string | null {
  for (const entry of fs.readdirSync(sitePackagesDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const isPth = entry.name.endsWith('.pth');
    const isEditablePy = /^__editable__.*\.py$/.test(entry.name);
    if (!isPth && !isEditablePy) continue;

    const content = fs.readFileSync(path.join(sitePackagesDir, entry.name), 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      if (isPth && !line.startsWith('import ')) {
        const directMatch = findDisposableWorktreeMatch(
          line,
          sitePackagesDir,
          primary,
          linkedWorktrees,
          worktreeContainerResolved,
        );
        if (directMatch) return directMatch;
      }

      for (const token of extractQuotedPathTokens(line)) {
        const quotedMatch = findDisposableWorktreeMatch(
          token,
          sitePackagesDir,
          primary,
          linkedWorktrees,
          worktreeContainerResolved,
        );
        if (quotedMatch) return quotedMatch;
      }
    }
  }
  return null;
}

function collectSitePackagesDirs(envDir: string): string[] {
  const dirs: string[] = [];
  const unixLib = path.join(envDir, 'lib');
  if (fs.existsSync(unixLib) && fs.statSync(unixLib).isDirectory()) {
    for (const entry of fs.readdirSync(unixLib, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('python')) {
        const sp = path.join(unixLib, entry.name, 'site-packages');
        if (fs.existsSync(sp) && fs.statSync(sp).isDirectory()) dirs.push(sp);
      }
    }
  }
  const winSitePackages = path.join(envDir, 'Lib', 'site-packages');
  if (fs.existsSync(winSitePackages) && fs.statSync(winSitePackages).isDirectory()) {
    dirs.push(winSitePackages);
  }
  return dirs;
}

/**
 * Enforce environment isolation and hygiene across linked worktrees and primary checkout environments.
 */
export function assertEnvironmentHygiene(
  workingDirectory: string,
  primaryCheckout: string,
  worktreeContainerResolved?: string,
  sharedPaths: readonly string[] = [],
): void {
  const wd = resolvePath(workingDirectory);
  const primary = resolvePath(primaryCheckout);

  // Rule 1: No local virtualenv in linked worktree
  if (wd !== primary) {
    const candidates = new Set<string>(sharedPaths);
    for (const dirent of fs.readdirSync(wd, { withFileTypes: true })) {
      if (dirent.name === '.git' || dirent.name === '_ignore') continue;
      candidates.add(dirent.name);
    }

    for (const rel of candidates) {
      const abs = path.join(wd, ...rel.split('/'));
      const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
      const envKind = classifyWorktreeEnvDir(rel, abs);
      if (envKind === 'managed_pixi') {
        throw new WorkspaceError(
          'WORKTREE_CONFLICT',
          `Managed Pixi runtime '${rel}' must be maintained in primary checkout '${primary}' via 'pc-workspace runtime' and invoked with its primary manifest, not added to 'shared_paths' or created locally in a worktree.`,
        );
      }
      if (envKind === 'symlink_shared') {
        throw new WorkspaceError(
          'WORKTREE_CONFLICT',
          `Runtime environment '${rel}' must be configured in primary checkout '${primary}' and shared via 'shared_paths', not created locally in a worktree.`,
        );
      }
    }
  }

  // Rule 2: No cross-worktree editable .pth leakage in primary envs
  const linkedWorktrees = listWorktrees(primary)
    .map((wt) => wt.worktree)
    .filter((wt) => wt !== primary);

  const primaryEnvCandidates = new Map<string, string>();
  const addEnvCandidate = (rel: string, abs: string): void => {
    const resolved = resolvePath(abs);
    if (!primaryEnvCandidates.has(resolved)) {
      primaryEnvCandidates.set(resolved, rel);
    }
  };

  for (const rel of sharedPaths) {
    addEnvCandidate(rel, path.join(primary, ...rel.split('/')));
  }
  for (const dirent of fs.readdirSync(primary, { withFileTypes: true })) {
    if (dirent.name === '.git' || dirent.name === '_ignore') continue;
    addEnvCandidate(dirent.name, path.join(primary, dirent.name));
  }

  for (const envAbs of primaryEnvCandidates.keys()) {
    if (!fs.existsSync(path.join(envAbs, 'pyvenv.cfg'))) primaryEnvCandidates.delete(envAbs);
  }
  const pixi = path.join(primary, '.pixi', 'envs');
  if (fs.existsSync(pixi)) {
    for (const entry of fs.readdirSync(pixi, { withFileTypes: true })) {
      if (entry.isDirectory()) addEnvCandidate(`.pixi/envs/${entry.name}`, path.join(pixi, entry.name));
    }
  }

  for (const [envAbs, envRel] of primaryEnvCandidates.entries()) {
    for (const sitePackages of collectSitePackagesDirs(envAbs)) {
      const badPath = findEditableWorktreeLeak(
        sitePackages,
        primary,
        linkedWorktrees,
        worktreeContainerResolved,
      );
      if (badPath) {
        throw new WorkspaceError(
          'WORKTREE_CONFLICT',
          `Shared virtual environment '${envRel}' contains an editable install pointing to disposable worktree '${badPath}'. Install shared dependencies without editable worktree bindings.`,
        );
      }
    }
  }
}
