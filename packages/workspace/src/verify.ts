import path from 'node:path';
import {
  loadWorkspaceConfig,
  normalizeRelativePathList,
  parseRepoFromUrl,
  resolveCleanableIgnored,
  resolveWorkspaceConfig,
} from './config.js';
import { assertEnvironmentHygiene } from './env-hygiene.js';
import {
  collectDiffSummary,
  findPrimaryCheckout,
  findRepoRoot,
  getGitCommonDir,
  isValidCommitSha,
  listRemotes,
  requireClean,
  resolvePath,
  runGit,
} from './git.js';
import {
  expandCollapsedStatusEntries,
  isManagedSharedSymlink,
  listWorktreeStatus,
  matchesAnyPattern,
} from './ignored-policy.js';
import { type ReadOnlyViewManifest, verifyReadOnlyViewManifest } from './readonly-view.js';
import { WorkspaceError } from './types.js';

export interface AssignedEnvironment {
  workingDirectory: string;
  repository?: string;
  branch?: string | null;
  commit?: string | null;
  requireClean: boolean;
  baseRemote?: string;
  diffBaseRef?: string;
  checkHygiene?: boolean;
}

export interface VerifiedEnvironment {
  workingDirectory: string;
  repository: string;
  baseRemote: string;
  branch: string | null;
  commit: string;
  changedPaths?: string[];
}

function verifyRepository(
  directory: string,
  assignment: AssignedEnvironment,
): Pick<VerifiedEnvironment, 'repository' | 'baseRemote'> {
  let expected = assignment.repository;
  let baseRemote = assignment.baseRemote;
  if (baseRemote === undefined) {
    let configuration: ReturnType<typeof loadWorkspaceConfig>;
    try {
      configuration = loadWorkspaceConfig({ repoDir: directory });
    } catch (err) {
      throw new WorkspaceError('CONFIG_INVALID', (err as Error).message, { directory });
    }
    const configuredRemote = configuration?.data.base_remote;
    const configuredRepository = configuration?.data.delivery_target;
    if (typeof configuredRemote === 'string' && configuredRemote.trim()) {
      baseRemote = configuredRemote.trim();
    }
    if (expected === undefined && typeof configuredRepository === 'string' && configuredRepository.trim()) {
      expected = configuredRepository.trim();
    }
  }
  if (baseRemote === undefined) {
    const remotes = listRemotes(directory);
    baseRemote = ['upstream', 'origin'].find((name) => remotes.includes(name)) ??
      (remotes.length === 1 ? remotes[0] : undefined);
    if (baseRemote === undefined) {
      throw new WorkspaceError(
        'REPOSITORY_NOT_FOUND',
        `Expected ${expected ?? 'a repository'} at ${directory}, but a base remote could not be selected. Observed ${remotes.join(', ') || 'no Git remotes'}. Supply its base remote.`,
        { directory, expected, observed: remotes },
      );
    }
  }

  const result = runGit(directory, 'remote', 'get-url', '--', baseRemote);
  const observed = result.code === 0 ? parseRepoFromUrl(result.stdout) : null;
  if (observed !== null && (expected === undefined || observed.toLowerCase() === expected.toLowerCase())) {
    return { repository: observed, baseRemote };
  }
  throw new WorkspaceError(
    'REPOSITORY_NOT_FOUND',
    `Expected repository ${expected ?? 'identity'} at ${directory}, observed ${observed ?? 'unavailable'} from base remote '${baseRemote}'. Reconcile the assignment with the configured Git remotes.`,
    { directory, baseRemote, expected, observed },
  );
}

function resolveOptionalHygieneConfig(
  directory: string,
  primaryCheckout: string,
): {
  sharedPaths: string[];
  cleanableIgnored: string[];
  worktreeContainerResolved?: string;
} {
  try {
    const resolved = resolveWorkspaceConfig({ repoDir: directory });
    return {
      sharedPaths: resolved.shared_paths,
      cleanableIgnored: resolved.cleanable_ignored,
      worktreeContainerResolved: resolved.worktree_container_resolved,
    };
  } catch {
    try {
      const loaded = loadWorkspaceConfig({ repoDir: directory });
      const data = loaded?.data;
      const sharedPaths = data && Array.isArray(data.shared_paths)
        ? normalizeRelativePathList(data.shared_paths, 'shared_paths', { allowGlobs: false }).items
        : [];
      const cleanableIgnored = data && Array.isArray(data.cleanable_ignored)
        ? normalizeRelativePathList(data.cleanable_ignored, 'cleanable_ignored', { allowGlobs: true }).items
        : [];
      const rawContainer = data && typeof data.worktree_container === 'string' && data.worktree_container.trim()
        ? data.worktree_container.trim()
        : undefined;
      const worktreeContainerResolved = rawContainer
        ? resolvePath(path.isAbsolute(rawContainer) ? rawContainer : path.resolve(primaryCheckout, rawContainer))
        : undefined;
      return { sharedPaths, cleanableIgnored, worktreeContainerResolved };
    } catch {
      return { sharedPaths: [], cleanableIgnored: [] };
    }
  }
}

function verifyReadOnlyWorktreeCleanliness(
  directory: string,
  primaryCheckout: string,
  manifest: ReadOnlyViewManifest,
  sharedPaths: readonly string[],
  cleanableIgnored: readonly string[],
): void {
  const status = listWorktreeStatus(directory);
  if (status.incomplete || status.trackedChanges.length > 0) {
    throw new WorkspaceError(
      'UNCLEAN_CHECKOUT',
      `Uncommitted changes in ${directory}: ${status.trackedChanges.join(', ') || 'incomplete git status'}.`,
      { directory, status: status.trackedChanges.join('\n') },
    );
  }

  const managedPrefixes = [...manifest.projectedRoots, ...sharedPaths, 'scratch'];
  const cleanableRules = resolveCleanableIgnored(cleanableIgnored);
  const candidates = [
    ...expandCollapsedStatusEntries(directory, status.untracked, managedPrefixes),
    ...expandCollapsedStatusEntries(directory, status.ignored, managedPrefixes),
  ];

  const unexpected = candidates.filter((name) => {
    if (manifest.projectedRoots.some((root) => name === root || name.startsWith(`${root}/`))) {
      return false;
    }
    if (name === 'scratch' || name.startsWith('scratch/')) {
      return false;
    }
    if (isManagedSharedSymlink(directory, primaryCheckout, name, sharedPaths)) {
      return false;
    }
    if (matchesAnyPattern(name, cleanableRules) !== null) {
      return false;
    }
    return true;
  });

  if (unexpected.length > 0) {
    throw new WorkspaceError(
      'UNCLEAN_CHECKOUT',
      `Unexpected files in verified read-only worktree '${directory}': ${unexpected.join(', ')}.`,
      { directory, status: unexpected.join('\n') },
    );
  }
}

/** Inspect the assigned Git checkout using local, read-only operations. */
export function verifyAssignedEnvironment(assignment: AssignedEnvironment): VerifiedEnvironment {
  const { workingDirectory, branch: expectedBranch, commit: expectedCommit } = assignment;
  if (!path.isAbsolute(workingDirectory)) {
    throw new WorkspaceError('INVALID_INPUT', `Supply an absolute assigned checkout path, received '${workingDirectory}'.`);
  }
  if (expectedCommit != null && !isValidCommitSha(expectedCommit)) {
    throw new WorkspaceError('INVALID_INPUT', `Expected a full commit SHA, received '${expectedCommit}'.`);
  }

  const directory = resolvePath(workingDirectory);
  let root: string;
  try {
    root = findRepoRoot(directory);
  } catch {
    throw new WorkspaceError(
      'REPOSITORY_NOT_FOUND',
      `Expected a Git checkout at ${directory}, but it could not be opened. Verify the assigned path and Git availability.`,
      { expected: directory, observed: null },
    );
  }
  if (root !== directory) {
    throw new WorkspaceError(
      'WORKTREE_CONFLICT',
      `Expected checkout root ${directory}, observed ${root}. Supply the assigned Git checkout root.`,
      { expected: directory, observed: root },
    );
  }

  const repository = verifyRepository(directory, assignment);
  const symbolic = runGit(directory, 'symbolic-ref', '--quiet', 'HEAD');
  if ((symbolic.code === 0 && !symbolic.stdout.startsWith('refs/heads/')) ||
      (symbolic.code !== 0 && symbolic.code !== 1)) {
    throw new WorkspaceError('VERIFICATION_FAILED', `Cannot determine the checked-out branch at ${directory}. Inspect its HEAD and retry.`);
  }
  const branch = symbolic.code === 0 ? symbolic.stdout.slice('refs/heads/'.length) : null;
  if (expectedBranch !== undefined && expectedBranch !== branch) {
    throw new WorkspaceError(
      'WORKTREE_CONFLICT',
      `Expected ${expectedBranch ?? 'detached HEAD'} at ${directory}, observed ${branch ?? 'detached HEAD'}. Use the checkout for the assigned branch or revision.`,
      { directory, expected: expectedBranch, observed: branch },
    );
  }

  const revision = runGit(directory, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (revision.code !== 0 || !isValidCommitSha(revision.stdout)) {
    throw new WorkspaceError(
      'VERIFICATION_FAILED',
      `Expected ${expectedCommit ?? 'a commit'} at ${directory}, but HEAD could not be resolved. Inspect the assigned checkout and its Git state.`,
      { directory, expected: expectedCommit, observed: null },
    );
  }
  const commit = revision.stdout;
  if (expectedCommit != null && expectedCommit.toLowerCase() !== commit) {
    throw new WorkspaceError(
      'HEAD_MISMATCH',
      `Expected HEAD ${expectedCommit} at ${directory}, observed ${commit}. Reconcile the assigned revision before retrying.`,
      { directory, expected: expectedCommit, observed: commit },
    );
  }

  if (assignment.checkHygiene !== false) {
    const primaryCheckout = findPrimaryCheckout(directory);
    const { sharedPaths, cleanableIgnored, worktreeContainerResolved } = resolveOptionalHygieneConfig(
      directory,
      primaryCheckout,
    );
    assertEnvironmentHygiene(directory, primaryCheckout, worktreeContainerResolved, sharedPaths);
    const commonDir = getGitCommonDir(directory);
    const manifest = verifyReadOnlyViewManifest(commonDir, directory);
    if (assignment.requireClean) {
      if (manifest) {
        verifyReadOnlyWorktreeCleanliness(directory, primaryCheckout, manifest, sharedPaths, cleanableIgnored);
      } else {
        requireClean(directory);
      }
    }
  } else if (assignment.requireClean) {
    requireClean(directory);
  }

  const changedPaths = assignment.diffBaseRef !== undefined
    ? collectDiffSummary(directory, assignment.diffBaseRef, commit).changedPaths
    : undefined;

  return {
    workingDirectory: directory,
    ...repository,
    branch,
    commit,
    ...(changedPaths !== undefined ? { changedPaths } : {}),
  };
}
