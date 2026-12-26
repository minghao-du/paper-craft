import path from 'node:path';
import { withRuntimeSafeUpdate } from './runtime.js';
import { loadWorkspaceConfig, parseRepoFromUrl } from './config.js';
import {
  fetchRef,
  findPrimaryCheckout,
  findRepoRoot,
  getCommitSha,
  getHeadCommit,
  getRemoteUrl,
  isAncestor,
  isClean,
  isValidCommitSha,
  listRemotes,
  resolvePath,
  runGit,
} from './git.js';
import {
  type PrimarySyncOutcome,
  type ReconcilePrimaryRequest,
  type ReconcilePrimaryResult,
  WorkspaceError,
} from './types.js';

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function formatPrimarySyncCommand(
  directory: string,
  baseRemote: string,
  baseBranch: string,
  switchToBaseBranch = false,
): string {
  const dir = shQuote(directory);
  const remote = shQuote(baseRemote);
  const branch = shQuote(baseBranch);
  const pullCmd = `git -C ${dir} pull --ff-only ${remote} ${branch}`;
  return switchToBaseBranch
    ? `git -C ${dir} checkout ${branch} && ${pullCmd}`
    : pullCmd;
}

function isHostedGitUrl(url: string): boolean {
  return (
    /^(?:https?|ssh|git):\/\//i.test(url) ||
    (!url.startsWith('/') && !url.startsWith('.') && /^[^/\\]+:[^/\\]/.test(url))
  );
}

/**
 * Reconcile the primary checkout by best-effort fast-forwarding its base branch
 * against the base remote and optionally enforcing a minimum integrated commit.
 */
export function reconcilePrimaryCheckout(request: ReconcilePrimaryRequest): ReconcilePrimaryResult {
  if (
    !request ||
    typeof request.workingDirectory !== 'string' ||
    !request.workingDirectory.trim() ||
    !path.isAbsolute(request.workingDirectory)
  ) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Supply an absolute primary checkout path, received '${String(request?.workingDirectory)}'.`,
    );
  }

  let minIntegratedCommit: string | undefined;
  if (request.minIntegratedCommit !== undefined) {
    if (
      typeof request.minIntegratedCommit !== 'string' ||
      !isValidCommitSha(request.minIntegratedCommit)
    ) {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Expected a full commit SHA for minIntegratedCommit, received '${String(request.minIntegratedCommit)}'.`,
      );
    }
    minIntegratedCommit = request.minIntegratedCommit.toLowerCase();
  }

  const directory = resolvePath(request.workingDirectory);
  let root: string;
  try {
    root = findRepoRoot(directory);
  } catch {
    throw new WorkspaceError(
      'REPOSITORY_NOT_FOUND',
      `Expected a Git checkout at ${directory}, but it could not be opened.`,
      { directory },
    );
  }
  if (root !== directory) {
    throw new WorkspaceError(
      'WORKTREE_CONFLICT',
      `Expected checkout root ${directory}, observed ${root}. Supply the primary Git checkout root.`,
      { directory, observed: root },
    );
  }

  let primaryCheckout: string;
  try {
    primaryCheckout = resolvePath(findPrimaryCheckout(directory));
  } catch (err) {
    if (err instanceof WorkspaceError) throw err;
    throw new WorkspaceError('REPOSITORY_NOT_FOUND', (err as Error).message, { directory });
  }
  if (primaryCheckout !== directory) {
    throw new WorkspaceError(
      'WORKTREE_CONFLICT',
      `Expected primary checkout ${primaryCheckout}, received linked worktree ${directory}.`,
      { directory, primaryCheckout },
    );
  }

  let cfg: ReturnType<typeof loadWorkspaceConfig>;
  try {
    cfg = loadWorkspaceConfig({ repoDir: directory, configPath: request.configPath });
  } catch (err) {
    throw new WorkspaceError('CONFIG_INVALID', (err as Error).message, { directory });
  }

  const baseBranch =
    request.baseBranch?.trim() ||
    (typeof cfg?.data.base_branch === 'string' && cfg.data.base_branch.trim()
      ? cfg.data.base_branch.trim()
      : 'main');

  const expected =
    request.expectedRepository && request.expectedRepository !== 'local/repo'
      ? request.expectedRepository.trim() || undefined
      : undefined;

  const remotes = listRemotes(directory);
  const configuredRemote =
    typeof cfg?.data.base_remote === 'string' && cfg.data.base_remote.trim()
      ? cfg.data.base_remote.trim()
      : undefined;
  const candidateRemote =
    request.baseRemote?.trim() ||
    configuredRemote ||
    ['upstream', 'origin'].find((r) => remotes.includes(r)) ||
    (remotes.length === 1 ? remotes[0] : undefined);

  const configuredTarget =
    typeof cfg?.data.delivery_target === 'string' && cfg.data.delivery_target.trim()
      ? cfg.data.delivery_target.trim()
      : undefined;

  let baseRemote: string | null = null;
  let repository: string;
  if (candidateRemote && remotes.includes(candidateRemote)) {
    const url = getRemoteUrl(directory, candidateRemote);
    const observed = parseRepoFromUrl(url);
    if (
      expected !== undefined &&
      isHostedGitUrl(url) &&
      observed?.toLowerCase() !== expected.toLowerCase()
    ) {
      throw new WorkspaceError(
        'REPOSITORY_NOT_FOUND',
        `Expected repository '${expected}' at ${directory}, observed '${observed ?? 'unavailable'}' from base remote '${candidateRemote}'.`,
        { directory, baseRemote: candidateRemote, expected, observed },
      );
    }
    baseRemote = candidateRemote;
    repository = expected ?? observed ?? configuredTarget ?? 'local/repo';
  } else {
    if (expected !== undefined && configuredTarget?.toLowerCase() !== expected.toLowerCase()) {
      throw new WorkspaceError(
        'REPOSITORY_NOT_FOUND',
        `Expected repository '${expected}' at ${directory}, observed '${configuredTarget ?? 'unavailable'}' with no matching base remote.`,
        { directory, expected, observed: configuredTarget ?? null },
      );
    }
    repository = expected ?? configuredTarget ?? 'local/repo';
  }

  const symbolic = runGit(directory, 'symbolic-ref', '--quiet', 'HEAD');
  if (
    (symbolic.code === 0 && !symbolic.stdout.startsWith('refs/heads/')) ||
    (symbolic.code !== 0 && symbolic.code !== 1)
  ) {
    throw new WorkspaceError(
      'VERIFICATION_FAILED',
      `Cannot determine the checked-out branch at ${directory}. Inspect its HEAD and retry.`,
      { directory },
    );
  }
  const branch = symbolic.code === 0 ? symbolic.stdout.slice('refs/heads/'.length) : null;

  const revision = runGit(directory, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (revision.code !== 0 || !isValidCommitSha(revision.stdout)) {
    throw new WorkspaceError(
      'VERIFICATION_FAILED',
      `HEAD commit at ${directory} could not be resolved. Inspect the checkout and its Git state.`,
      { directory },
    );
  }
  let commit = revision.stdout.toLowerCase();
  const clean = isClean(directory);

  let sync: PrimarySyncOutcome;
  if (!baseRemote) {
    sync = { status: 'skipped', reason: 'No base Git remote is configured.' };
  } else if (branch !== baseBranch) {
    sync = {
      status: 'skipped',
      reason: `Primary checkout is on ${branch ? `branch '${branch}'` : 'detached HEAD'}, expected '${baseBranch}'.`,
      manualSyncCommand: formatPrimarySyncCommand(directory, baseRemote, baseBranch, true),
    };
  } else if (!clean) {
    sync = {
      status: 'skipped',
      reason: `Uncommitted or untracked changes exist in primary checkout '${directory}'.`,
      manualSyncCommand: formatPrimarySyncCommand(directory, baseRemote, baseBranch),
    };
  } else {
    try {
      fetchRef(
        directory,
        baseRemote,
        `+refs/heads/${baseBranch}:refs/remotes/${baseRemote}/${baseBranch}`,
      );
      const remoteCommit = getCommitSha(
        directory,
        `refs/remotes/${baseRemote}/${baseBranch}`,
      ).toLowerCase();
      if (commit === remoteCommit || isAncestor(directory, remoteCommit, commit)) {
        sync = { status: 'synced' };
      } else if (isAncestor(directory, commit, remoteCommit)) {
        const mergeResult = withRuntimeSafeUpdate(directory, remoteCommit, () =>
          runGit(directory, 'merge', '--ff-only', remoteCommit),
        );
        if (mergeResult.code === 0) {
          commit = getHeadCommit(directory).toLowerCase();
          sync = { status: 'synced' };
        } else {
          sync = {
            status: 'skipped',
            reason: mergeResult.stderr || mergeResult.stdout || 'Fast-forward merge failed.',
            manualSyncCommand: formatPrimarySyncCommand(directory, baseRemote, baseBranch),
          };
        }
      } else {
        sync = {
          status: 'skipped',
          reason: `Local '${baseBranch}' (${commit}) has diverged from '${baseRemote}/${baseBranch}' (${remoteCommit}).`,
        };
      }
    } catch (err: unknown) {
      sync = {
        status: 'skipped',
        reason: (err as Error).message,
        manualSyncCommand: formatPrimarySyncCommand(directory, baseRemote, baseBranch),
      };
    }
  }

  if (minIntegratedCommit !== undefined) {
    if (branch !== baseBranch) {
      throw new WorkspaceError(
        'WORKTREE_CONFLICT',
        `Expected primary checkout '${directory}' on base branch '${baseBranch}' containing integrated commit ${minIntegratedCommit}, observed ${branch ? `branch '${branch}'` : 'detached HEAD'}.`,
        { directory, expectedBranch: baseBranch, observedBranch: branch, minIntegratedCommit },
      );
    }
    if (!isClean(directory)) {
      throw new WorkspaceError(
        'UNCLEAN_CHECKOUT',
        `Uncommitted changes in primary checkout '${directory}' prevent verifying integrated commit ${minIntegratedCommit}.`,
        { directory, minIntegratedCommit },
      );
    }
    if (!isAncestor(directory, minIntegratedCommit, commit)) {
      throw new WorkspaceError(
        'HEAD_MISMATCH',
        `Primary checkout '${directory}' HEAD ${commit} does not contain required integrated commit ${minIntegratedCommit}${sync.reason ? ` (${sync.reason})` : ''}.`,
        { directory, expectedAncestor: minIntegratedCommit, observed: commit, reason: sync.reason },
      );
    }
  }

  return {
    workingDirectory: directory,
    repository,
    baseRemote,
    baseBranch,
    branch,
    commit,
    sync,
  };
}
