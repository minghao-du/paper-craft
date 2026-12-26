/**
 * Workspace cleanup core implementation.
 *
 * Implements Section 6.2 and zero-copy fail-closed cleanup.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseRepoFromUrl, resolveCleanableIgnored } from './config.js';
import { assertEnvironmentHygiene } from './env-hygiene.js';
import {
  checkRefFormat,
  fetchRef,
  findPrimaryCheckout,
  findRepoRoot,
  getGitCommonDir,
  getHeadCommit,
  getRemoteUrl,
  isAncestor,
  isClean,
  isParentDir,
  isValidCommitSha,
  listWorktrees,
  removeBranchConfig,
  removeWorktree,
  resolvePath,
  runGit,
  updateRefDelete,
  type WorktreeEntry,
} from './git.js';
import {
  boundedCleanupReason,
  expandCollapsedStatusEntries,
  isManagedSharedSymlink,
  listWorktreeStatus,
  loadIgnoredCleanupPolicy,
  matchesAnyPattern,
  syncWorktreePaths,
  type IgnoredCleanupPolicy,
} from './ignored-policy.js';
import { formatPrimarySyncCommand, reconcilePrimaryCheckout } from './primary.js';
import {
  clearReadOnlyView,
  getReadOnlyViewManifestPath,
  type ReadOnlyViewManifest,
  unlockDirectoryTree,
  verifyReadOnlyViewManifest,
} from './readonly-view.js';
import {
  type CandidateCleanupResult,
  type CleanupCandidate,
  type CleanupRequest,
  type CleanupResult,
  type DetachedCleanupCandidate,
  type OwnershipEvidence,
  type TaskBranchCleanupCandidate,
  type VerifiedMergeEvidence,
  WorkspaceError,
} from './types.js';

export interface CleanupOptions {
  ghRunner?: (args: string[], cwd: string) => string;
}

interface PrViewPayload {
  state?: string;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  mergeCommit?: { oid?: string } | string;
  headRepository?: { name?: string; owner?: { login?: string } } | string;
  headRepositoryOwner?: { login?: string };
}

interface RepoViewPayload {
  nameWithOwner?: string;
  defaultBranchRef?: { name?: string };
}

/**
 * Default GitHub CLI runner calling system `gh`.
 */
function defaultGhRunner(args: string[], cwd: string): string {
  const result = spawnSync('gh', args, { cwd, encoding: 'utf-8' });
  if (result.status !== 0) {
    const msg = result.stderr || result.stdout || `gh ${args.join(' ')} exited with code ${result.status}`;
    throw new Error(msg.trim());
  }
  return result.stdout.trim();
}

function isHostedGitUrl(url: string): boolean {
  if (/^(?:https?|ssh|git):\/\//i.test(url)) return true;
  return !url.startsWith('/') && !url.startsWith('.') && /^[^/\\]+:[^/\\]/.test(url);
}

function normalizeRepoSlug(repoName: string): string {
  const parts = repoName.trim().toLowerCase().split('/').filter(Boolean);
  return parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : repoName.trim().toLowerCase();
}

function readRemoteHeadBranch(directory: string, remote: string): string | undefined {
  const { code, stdout } = runGit(directory, 'symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`);
  const prefix = `refs/remotes/${remote}/`;
  if (code === 0 && stdout.startsWith(prefix)) {
    const branchName = stdout.slice(prefix.length).trim();
    return branchName || undefined;
  }
  return undefined;
}

export function validateVerifiedMerge(value: unknown, idx: number): VerifiedMergeEvidence | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} 'verifiedMerge' must be an object if provided.`,
    );
  }
  const vm = value as Record<string, unknown>;
  if (
    vm.mergedCommit !== undefined &&
    vm.merged_commit !== undefined &&
    vm.mergedCommit !== vm.merged_commit
  ) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} has conflicting values for mergedCommit and merged_commit.`,
    );
  }
  const rawMergedCommit = vm.mergedCommit ?? vm.merged_commit;
  if (typeof rawMergedCommit !== 'string' || !isValidCommitSha(rawMergedCommit.trim())) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} 'verifiedMerge.mergedCommit' must be a valid full commit SHA.`,
    );
  }
  if (
    vm.headRepository !== undefined &&
    vm.head_repository !== undefined &&
    vm.headRepository !== vm.head_repository
  ) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} has conflicting values for headRepository and head_repository.`,
    );
  }
  const rawHeadRepository = vm.headRepository ?? vm.head_repository;
  if (rawHeadRepository !== undefined && typeof rawHeadRepository !== 'string') {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} 'verifiedMerge.headRepository' must be a string if provided.`,
    );
  }
  const headRepository =
    typeof rawHeadRepository === 'string' && rawHeadRepository.trim()
      ? rawHeadRepository.trim()
      : undefined;
  return {
    mergedCommit: rawMergedCommit.trim(),
    ...(headRepository ? { headRepository } : {}),
  };
}

function resolveVerifiedMerge(candidate: Record<string, unknown>): VerifiedMergeEvidence | undefined {
  const raw = candidate.verifiedMerge ?? candidate.verified_merge;
  if (raw === undefined) return undefined;
  return validateVerifiedMerge(raw, 0);
}

function branchDeliveryProof(
  source: string,
  task: TaskBranchCleanupCandidate,
  deliveryTarget: string,
  baseBranch: string,
  commit: string,
  ghRunner: NonNullable<CleanupOptions['ghRunner']>,
): { integratedCommit: string; headRepository?: string } {
  const verifiedMerge = resolveVerifiedMerge(task as unknown as Record<string, unknown>);
  if (verifiedMerge) {
    return {
      integratedCommit: verifiedMerge.mergedCommit,
      headRepository: verifiedMerge.headRepository,
    };
  }

  if (task.noChangeBase) {
    const comparison = runGit(
      source, 'diff', '--quiet', '--no-ext-diff', '--ignore-submodules=none', `${task.noChangeBase}...${commit}`, '--',
    );
    if (comparison.code !== 0) {
      throw new Error('Task has changes against its recorded delivery base or the comparison failed.');
    }
    return { integratedCommit: task.noChangeBase, headRepository: task.ownershipEvidence?.pushedRepository };
  }

  const prVal = task.pr;
  if (prVal === undefined || prVal === null) {
    throw new Error('Candidate requires PR delivery evidence.');
  }

  const prId =
    typeof prVal === 'object' && 'number' in prVal
      ? String(prVal.number)
      : String(prVal);

  // Fetch PR evidence from GitHub
  const prJsonRaw = ghRunner(
    [
      'pr',
      'view',
      prId,
      '--repo',
      deliveryTarget,
      '--json',
      'state,headRefName,headRefOid,baseRefName,mergeCommit,headRepository,headRepositoryOwner',
    ],
    source,
  );

  const prData: PrViewPayload = JSON.parse(prJsonRaw);

  if (
    prData.state !== 'MERGED' ||
    prData.headRefName !== task.branch ||
    prData.headRefOid !== commit ||
    prData.baseRefName !== baseBranch
  ) {
    throw new Error('PR merge evidence does not match the delivered branch, base, and HEAD.');
  }

  const mergeCommitSha =
    typeof prData.mergeCommit === 'object' && prData.mergeCommit !== null
      ? prData.mergeCommit.oid
      : typeof prData.mergeCommit === 'string'
      ? prData.mergeCommit
      : '';

  if (!mergeCommitSha || !isValidCommitSha(mergeCommitSha)) {
    throw new Error('PR merge commit is missing.');
  }

  const headOwner = prData.headRepositoryOwner?.login ?? '';
  const headRepoName =
    typeof prData.headRepository === 'object' && prData.headRepository !== null
      ? prData.headRepository.name ?? ''
      : typeof prData.headRepository === 'string'
      ? prData.headRepository
      : '';

  const expectedRepo =
    headOwner && headRepoName ? `${headOwner}/${headRepoName}` : headRepoName;

  return { integratedCommit: mergeCommitSha, headRepository: expectedRepo };
}

/**
 * Validate explicit kind and strict boolean/structural types for a cleanup candidate.
 */
export function validateCleanupCandidate(
  candidate: unknown,
  idx = 0,
): CleanupCandidate {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    throw new WorkspaceError('INVALID_INPUT', `Candidate at index ${idx} must be an object.`);
  }

  const c = candidate as Record<string, unknown>;

  if (c.kind !== 'task_branch' && c.kind !== 'detached') {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} must have explicit kind 'task_branch' or 'detached', received '${String(c.kind)}'.`,
    );
  }

  // Strict boolean validation helper
  const checkStrictBool = (val: unknown, name: string) => {
    if (val !== undefined && typeof val !== 'boolean') {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} field '${name}' must be a boolean or omitted; received ${
          val === null ? 'null' : typeof val
        } (${JSON.stringify(val)}).`,
      );
    }
  };

  checkStrictBool(c.created, 'created');
  checkStrictBool(c.consumersFinished, 'consumersFinished');
  checkStrictBool(c.consumers_finished, 'consumers_finished');
  checkStrictBool(c.verificationCompleted, 'verificationCompleted');
  checkStrictBool(c.verification_completed, 'verification_completed');

  // String property type validation helper
  const checkOptionalString = (val: unknown, name: string) => {
    if (val !== undefined && typeof val !== 'string') {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} field '${name}' must be a string if provided; received ${typeof val}.`,
      );
    }
  };

  checkOptionalString(c.worktree, 'worktree');
  checkOptionalString(c.commit, 'commit');
  checkOptionalString(c.baseBranch, 'baseBranch');
  checkOptionalString(c.base_branch, 'base_branch');
  checkOptionalString(c.deliveryTarget, 'deliveryTarget');
  checkOptionalString(c.delivery_target, 'delivery_target');
  checkOptionalString(c.baseRemote, 'baseRemote');
  checkOptionalString(c.base_remote, 'base_remote');
  checkOptionalString(c.pushRemote, 'pushRemote');
  checkOptionalString(c.push_remote, 'push_remote');

  // Ownership evidence validation (non-object is malformed; missing/empty object is retained later)
  const ev = c.ownershipEvidence ?? c.ownership_evidence;
  if (ev !== undefined) {
    if (typeof ev !== 'object' || ev === null || Array.isArray(ev)) {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} 'ownershipEvidence' must be an object if provided; received ${
          ev === null ? 'null' : typeof ev
        }.`,
      );
    }
    const evRecord = ev as Record<string, unknown>;
    const rootIssue = evRecord.rootIssueId ?? evRecord.root_issue_id;
    const issue = evRecord.issue ?? evRecord.issue_id ?? evRecord.issueId;
    const source = evRecord.source;
    checkOptionalString(evRecord.pushedRepository, 'ownershipEvidence.pushedRepository');

    if (rootIssue !== undefined && typeof rootIssue !== 'string' && typeof rootIssue !== 'number') {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} ownership evidence 'rootIssueId' must be a string or number.`,
      );
    }
    if (issue !== undefined && typeof issue !== 'string' && typeof issue !== 'number') {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} ownership evidence 'issue' must be a string or number.`,
      );
    }
    if (source !== undefined && typeof source !== 'string') {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} ownership evidence 'source' must be a string.`,
      );
    }
  }

  if (c.verifiedMerge !== undefined && c.verified_merge !== undefined) {
    throw new WorkspaceError('INVALID_INPUT', `Candidate at index ${idx} specifies verifiedMerge twice.`);
  }
  const verifiedMerge = validateVerifiedMerge(
    c.verified_merge === undefined ? c.verifiedMerge : c.verified_merge,
    idx,
  );

  if (c.noChangeBase !== undefined &&
      (c.kind !== 'task_branch' || typeof c.noChangeBase !== 'string' || !isValidCommitSha(c.noChangeBase) || c.pr != null || verifiedMerge !== undefined)) {
    throw new WorkspaceError('INVALID_INPUT', `Candidate at index ${idx} requires an exclusive full no-change base SHA on a task branch.`);
  }

  if (c.kind === 'task_branch') {
    if (typeof c.branch !== 'string' || !c.branch.trim()) {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} with kind 'task_branch' requires a non-empty string 'branch'.`,
      );
    }
    if (c.verificationCompleted !== undefined || c.verification_completed !== undefined) {
      throw new WorkspaceError(
        'INVALID_INPUT',
        `Candidate at index ${idx} with kind 'task_branch' cannot specify 'verificationCompleted'.`,
      );
    }
    if (c.pr !== undefined && c.pr !== null) {
      if (typeof c.pr !== 'number' && typeof c.pr !== 'string') {
        if (typeof c.pr !== 'object' || Array.isArray(c.pr)) {
          throw new WorkspaceError(
            'INVALID_INPUT',
            `Candidate at index ${idx} 'pr' must be a number, string, or PR delivery evidence object.`,
          );
        }
      }
    }
    return candidate as TaskBranchCleanupCandidate;
  }

  // c.kind === 'detached'
  if (typeof c.worktree !== 'string' || !c.worktree.trim()) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' requires a non-empty string 'worktree'.`,
    );
  }
  if (typeof c.commit !== 'string' || !c.commit.trim()) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' requires a non-empty string 'commit'.`,
    );
  }
  if (c.branch !== undefined) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' cannot specify a 'branch'.`,
    );
  }
  if (c.created !== undefined) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' cannot specify 'created'.`,
    );
  }
  if (c.pr !== undefined) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' cannot specify 'pr'.`,
    );
  }
  if (verifiedMerge !== undefined) {
    throw new WorkspaceError(
      'INVALID_INPUT',
      `Candidate at index ${idx} with kind 'detached' cannot specify 'verifiedMerge'.`,
    );
  }

  return candidate as DetachedCleanupCandidate;
}

/**
 * Validate root cleanup request structure.
 */
function validateRequest(request: CleanupRequest): {
  source: string;
  primary: string;
  commonDir: string;
  protectedPaths: string[];
} {
  if (!request || typeof request !== 'object') {
    throw new WorkspaceError('INVALID_INPUT', 'CleanupRequest must be an object.');
  }

  if (!request.sourceCheckout || typeof request.sourceCheckout !== 'string') {
    throw new WorkspaceError('INVALID_INPUT', 'sourceCheckout must be a non-empty string.');
  }

  if (!fs.existsSync(request.sourceCheckout)) {
    throw new WorkspaceError(
      'REPOSITORY_NOT_FOUND',
      `Directory is not a git repository: ${request.sourceCheckout}`,
    );
  }

  // Ensure valid Git repository
  findRepoRoot(request.sourceCheckout);
  const source = resolvePath(request.sourceCheckout);

  if (!request.rootIssueId || typeof request.rootIssueId !== 'string') {
    throw new WorkspaceError('INVALID_INPUT', 'rootIssueId must be provided as a non-empty string.');
  }

  if (!Array.isArray(request.candidates)) {
    throw new WorkspaceError('INVALID_INPUT', 'candidates must be an array.');
  }

  for (let i = 0; i < request.candidates.length; i++) {
    validateCleanupCandidate(request.candidates[i], i);
  }

  if (request.reconcilePrimary !== undefined) {
    const rp = request.reconcilePrimary as unknown;
    if (typeof rp !== 'object' || rp === null || Array.isArray(rp)) {
      throw new WorkspaceError('INVALID_INPUT', 'reconcilePrimary must be an object if provided.');
    }
    const rpRecord = rp as Record<string, unknown>;
    for (const field of ['expectedRepository', 'baseRemote', 'baseBranch'] as const) {
      if (rpRecord[field] !== undefined && typeof rpRecord[field] !== 'string') {
        throw new WorkspaceError(
          'INVALID_INPUT',
          `reconcilePrimary.${field} must be a string if provided; received ${typeof rpRecord[field]}.`,
        );
      }
    }
    if (
      rpRecord.targetCommit !== undefined &&
      (typeof rpRecord.targetCommit !== 'string' || !isValidCommitSha(rpRecord.targetCommit))
    ) {
      throw new WorkspaceError(
        'INVALID_INPUT',
        'reconcilePrimary.targetCommit must be a valid full commit SHA if provided.',
      );
    }
  }

  const primary = resolvePath(findPrimaryCheckout(source));
  const commonDir = getGitCommonDir(source);

  const rawProtected = Array.isArray(request.protectedPaths) ? request.protectedPaths : [];
  const protectedPaths = rawProtected.map((p) => resolvePath(p));

  return { source, primary, commonDir, protectedPaths };
}

/**
 * Check if target worktree path conflicts with source checkout, primary checkout, or protected paths.
 */
function checkPathProtection(
  target: string,
  source: string,
  primary: string,
  protectedPaths: string[],
): { isProtected: boolean; reasonCode?: string; reason?: string } {
  const resolvedTarget = resolvePath(target);

  // Check against source
  if (resolvedTarget === source || isParentDir(resolvedTarget, source)) {
    return {
      isProtected: true,
      reasonCode: 'PROTECTED_RESOURCE',
      reason: 'Candidate contains the retained checkout.',
    };
  }

  // Check against primary
  if (resolvedTarget === primary || isParentDir(resolvedTarget, primary)) {
    return {
      isProtected: true,
      reasonCode: 'PROTECTED_RESOURCE',
      reason: 'Primary checkout must be retained.',
    };
  }

  // Check against protected paths (receipts, etc.)
  for (const prot of protectedPaths) {
    if (resolvedTarget === prot || isParentDir(resolvedTarget, prot) || isParentDir(prot, resolvedTarget)) {
      return {
        isProtected: true,
        reasonCode: 'PROTECTED_RESOURCE',
        reason: 'Cleanup receipt must be outside the candidate.',
      };
    }
  }

  return { isProtected: false };
}

/**
 * Verify candidate ownership and completion flags.
 */
function verifyOwnershipAndCompletion(
  candidate: CleanupCandidate,
  rootIssueId: string,
): { valid: boolean; reasonCode?: string; reason?: string } {
  const candRecord = candidate as unknown as Record<string, unknown>;
  const created = ('created' in candidate && candidate.created === true) || candRecord.created === true;
  const ownership = (candidate.ownershipEvidence ?? candRecord.ownership_evidence) as
    | OwnershipEvidence
    | undefined;
  const ownershipRoot = ownership?.rootIssueId ?? ownership?.root_issue_id;
  const matchesRoot = ownershipRoot !== undefined && String(ownershipRoot) === rootIssueId;

  if (candidate.kind === 'detached') {
    const evidenceFields = {
      root_issue_id: ownershipRoot,
      issue: ownership?.issue,
      source: ownership?.source,
    };
    const missingFields = Object.entries(evidenceFields)
      .filter(([, value]) => !value || !String(value).trim())
      .map(([field]) => field);
    if (missingFields.length > 0) {
      return {
        valid: false,
        reasonCode: 'OWNERSHIP_UNVERIFIED',
        reason: `Detached worktree ownership_evidence is missing ${missingFields.join(', ')}. Supply evidence from a receipt establishing ownership of this worktree.`,
      };
    }
    if (!matchesRoot) {
      return {
        valid: false,
        reasonCode: 'OWNERSHIP_UNVERIFIED',
        reason: `Detached worktree ownership_evidence identifies root_issue_id ${ownershipRoot}. Confirm ownership under cleanup root ${rootIssueId}.`,
      };
    }
  } else if ((!created || candidate.noChangeBase) && !(ownership?.issue && ownership?.source?.trim() && matchesRoot)) {
    return {
      valid: false,
      reasonCode: 'OWNERSHIP_UNVERIFIED',
      reason: 'Creation ownership or issue-tree evidence must be confirmed.',
    };
  }

  const consumersFinished =
    candidate.consumersFinished === true ||
    candRecord.consumers_finished === true;
  if (!consumersFinished) {
    return {
      valid: false,
      reasonCode: 'CONSUMERS_NOT_FINISHED',
      reason: 'Confirm that all worktree consumers have finished before setting consumers_finished to true.',
    };
  }

  if (candidate.kind === 'detached') {
    const verificationCompleted =
      candidate.verificationCompleted === true ||
      candRecord.verification_completed === true;
    if (!verificationCompleted) {
      return {
        valid: false,
        reasonCode: 'VERIFICATION_NOT_COMPLETED',
        reason: 'Confirm successful verification for this detached worktree before setting verification_completed to true.',
      };
    }
  }

  return { valid: true };
}

interface InspectedWorktreeTarget {
  ok: true;
  manifest: ReadOnlyViewManifest | null;
  managedSymlinks: string[];
  scratchPaths: string[];
  disposableCaches: string[];
}

interface BlockedWorktreeTarget {
  ok: false;
  reasonCode: 'WORKTREE_CHANGED';
  reason: string;
}

function formatBlockerDiagnostic(blockers: readonly string[], incomplete: boolean): string {
  const examples = blockers.slice(0, 6).map((entry) => boundedCleanupReason(entry, 230));
  const remaining = blockers.length - examples.length;
  if (remaining > 0) examples.push(`${remaining} more`);
  const prefix = incomplete
    ? 'Git status inventory is incomplete. Run git status in the worktree and resolve the inventory error before retrying.'
    : 'Candidate contains material that blocks cleanup.';
  return boundedCleanupReason(examples.length ? `${prefix} ${examples.join(', ')}.` : prefix);
}

function isUserPrivatePath(relPath: string): boolean {
  return relPath.split('/').some((seg) => seg.toLowerCase() === '_ignore');
}

function inspectWorktreeForCleanup(
  target: string,
  primary: string,
  commonDir: string,
  policy: IgnoredCleanupPolicy,
): InspectedWorktreeTarget | BlockedWorktreeTarget {
  if (fs.lstatSync(path.join(target, '_ignore'), { throwIfNoEntry: false })) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: 'Worktree contains the user-private _ignore path',
    };
  }

  try {
    assertEnvironmentHygiene(target, primary, policy.worktreeContainerResolved, policy.sharedPaths);
  } catch (err) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: boundedCleanupReason(err instanceof Error ? err.message : String(err)),
    };
  }

  let manifest: ReadOnlyViewManifest | null;
  try {
    manifest = verifyReadOnlyViewManifest(commonDir, target);
  } catch (err) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: boundedCleanupReason(err instanceof Error ? err.message : String(err)),
    };
  }

  const status = listWorktreeStatus(target);
  if (status.incomplete) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: formatBlockerDiagnostic([], true),
    };
  }

  const managedLinkTargets = [...policy.sharedPaths, ...policy.outputPaths];
  const managedPrefixes = [
    ...managedLinkTargets,
    ...(manifest ? manifest.projectedRoots : []),
    ...(manifest ? ['scratch'] : []),
  ];
  const cleanableRules = resolveCleanableIgnored(policy.cleanableIgnored);

  const untracked = expandCollapsedStatusEntries(target, status.untracked, managedPrefixes);
  const ignored = expandCollapsedStatusEntries(target, status.ignored, managedPrefixes);

  if ([...untracked, ...ignored].some(isUserPrivatePath)) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: 'Worktree contains the user-private _ignore path',
    };
  }

  const managedSymlinks = new Set<string>();
  const scratchPaths = new Set<string>();
  const disposableCaches = new Set<string>();
  const blockers: string[] = [...status.trackedChanges];

  for (const name of [...untracked, ...ignored]) {
    if (isManagedSharedSymlink(target, primary, name, managedLinkTargets)) {
      managedSymlinks.add(name);
      continue;
    }
    if (manifest) {
      if (manifest.projectedRoots.some((root) => name === root || name.startsWith(`${root}/`))) {
        continue;
      }
      if (name === 'scratch' || name.startsWith('scratch/')) {
        scratchPaths.add(name);
        continue;
      }
    }
    if (matchesAnyPattern(name, cleanableRules) !== null) {
      disposableCaches.add(name);
      continue;
    }
    blockers.push(name);
  }

  if (blockers.length > 0) {
    return {
      ok: false,
      reasonCode: 'WORKTREE_CHANGED',
      reason: formatBlockerDiagnostic(blockers, false),
    };
  }

  return {
    ok: true,
    manifest,
    managedSymlinks: [...managedSymlinks],
    scratchPaths: [...scratchPaths],
    disposableCaches: [...disposableCaches],
  };
}

function safeRemoveRelativeEntry(worktreeDir: string, relPath: string): void {
  const segments = relPath.split('/').filter(Boolean);
  let current = worktreeDir;
  for (const seg of segments.slice(0, -1)) {
    current = path.join(current, seg);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Unsafe parent path during disposable cleanup: ${relPath}`);
    }
  }
  const abs = path.join(worktreeDir, ...segments);
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    fs.unlinkSync(abs);
    return;
  }
  unlockDirectoryTree(abs);
  fs.rmSync(abs, { recursive: true, force: true });
}

function clearWorktreeDisposableState(
  target: string,
  commonDir: string,
  inspection: InspectedWorktreeTarget,
): void {
  for (const rel of inspection.managedSymlinks) {
    const absLink = path.join(target, ...rel.split('/'));
    const stat = fs.lstatSync(absLink, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      fs.unlinkSync(absLink);
    }
  }
  for (const rel of inspection.disposableCaches) {
    safeRemoveRelativeEntry(target, rel);
  }
  for (const rel of inspection.scratchPaths) {
    safeRemoveRelativeEntry(target, rel);
  }
  if (inspection.manifest) {
    clearReadOnlyView(commonDir, target);
  } else {
    const manifestPath = getReadOnlyViewManifestPath(commonDir, target);
    fs.rmSync(manifestPath, { force: true });
  }
}

/**
 * Clean assigned candidates, retaining conflicts and reporting partial progress.
 */
export function cleanup(
  request: CleanupRequest,
  options?: CleanupOptions,
): CleanupResult {
  const validated = validateRequest(request);
  const lock = path.join(validated.commonDir, 'pc-workspace-cleanup.lock');
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === 'EEXIST'
      ? `Repository cleanup lock exists at ${lock}. Wait for the active cleanup or remove the empty lock directory once you confirm it is stale.`
      : (error as Error).message;
    throw new WorkspaceError('WORKTREE_CONFLICT', boundedCleanupReason(reason));
  }
  try {
    return executeCleanup(request, validated, options);
  } finally {
    fs.rmdirSync(lock);
  }
}

function executeCleanup(
  request: CleanupRequest,
  { source, primary, commonDir, protectedPaths }: ReturnType<typeof validateRequest>,
  options?: CleanupOptions,
): CleanupResult {
  const ignoredPolicy = loadIgnoredCleanupPolicy(primary);

  const ghRunner = options?.ghRunner ?? defaultGhRunner;
  const results: CandidateCleanupResult[] = [];

  for (const candidate of request.candidates) {
    const candidateResult: CandidateCleanupResult = { candidate };

    const rawWorktree = candidate.worktree;
    const hasWorktree = Boolean(rawWorktree && rawWorktree.trim());
    const target = hasWorktree ? resolvePath(rawWorktree!) : null;

    const branch =
      candidate.kind === 'task_branch' && candidate.branch ? candidate.branch : undefined;

    if (!target && !branch) {
      // Invalid candidate with neither worktree nor branch
      results.push({
        candidate,
        worktree: {
          status: 'retained',
          reasonCode: 'INVALID_CANDIDATE',
          reason: 'Branch-only cleanup requires a branch.',
        },
      });
      continue;
    }

    // 1. Verify ownership and consumer completion
    const ownershipCheck = verifyOwnershipAndCompletion(candidate, request.rootIssueId);
    if (!ownershipCheck.valid) {
      if (hasWorktree) {
        candidateResult.worktree = {
          status: 'retained',
          reasonCode: ownershipCheck.reasonCode,
          reason: ownershipCheck.reason,
        };
      }
      if (branch) {
        candidateResult.remoteBranch = {
          status: 'retained',
          reasonCode: ownershipCheck.reasonCode,
          reason: ownershipCheck.reason,
        };
        candidateResult.localBranch = {
          status: 'retained',
          reasonCode: ownershipCheck.reasonCode,
          reason: ownershipCheck.reason,
        };
      }
      results.push(candidateResult);
      continue;
    }

    // 2. Verify commit SHA
    const commit = candidate.commit ?? '';
    if (!isValidCommitSha(commit)) {
      const invalidReason = 'Candidate requires its recorded final full commit SHA.';
      if (hasWorktree) {
        candidateResult.worktree = {
          status: 'retained',
          reasonCode: 'INVALID_COMMIT',
          reason: invalidReason,
        };
      }
      if (branch) {
        candidateResult.remoteBranch = {
          status: 'retained',
          reasonCode: 'INVALID_COMMIT',
          reason: invalidReason,
        };
        candidateResult.localBranch = {
          status: 'retained',
          reasonCode: 'INVALID_COMMIT',
          reason: invalidReason,
        };
      }
      results.push(candidateResult);
      continue;
    }

    // 3. Check path safety if worktree is specified
    if (target) {
      const protection = checkPathProtection(target, source, primary, protectedPaths);
      if (protection.isProtected) {
        candidateResult.worktree = {
          status: 'retained',
          reasonCode: protection.reasonCode,
          reason: protection.reason,
        };
        if (branch) {
          candidateResult.remoteBranch = {
            status: 'retained',
            reasonCode: protection.reasonCode,
            reason: protection.reason,
          };
          candidateResult.localBranch = {
            status: 'retained',
            reasonCode: protection.reasonCode,
            reason: protection.reason,
          };
        }
        results.push(candidateResult);
        continue;
      }
    }

    // 4. Query registered worktrees and preflight inspect target
    const initialRegistrations = listWorktrees(source);
    let worktreeEntry: WorktreeEntry | undefined;

    if (target) {
      if (initialRegistrations.length > 0 && initialRegistrations[0].worktree === target) {
        candidateResult.worktree = {
          status: 'retained',
          reasonCode: 'PROTECTED_RESOURCE',
          reason: 'Primary checkout must be retained.',
        };
        if (branch) {
          candidateResult.remoteBranch = {
            status: 'retained',
            reasonCode: 'PROTECTED_RESOURCE',
            reason: 'Primary checkout must be retained.',
          };
          candidateResult.localBranch = {
            status: 'retained',
            reasonCode: 'PROTECTED_RESOURCE',
            reason: 'Primary checkout must be retained.',
          };
        }
        results.push(candidateResult);
        continue;
      }

      worktreeEntry = initialRegistrations.find((e) => e.worktree === target);

      if (worktreeEntry) {
        if (worktreeEntry.locked) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'LOCKED_WORKTREE',
            reason: 'Worktree is locked by an active owner.',
          };
          if (branch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: 'LOCKED_WORKTREE',
              reason: 'Worktree is locked by an active owner.',
            };
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'LOCKED_WORKTREE',
              reason: 'Worktree is locked by an active owner.',
            };
          }
          results.push(candidateResult);
          continue;
        }

        const expectedBranchRef = branch ? `refs/heads/${branch}` : undefined;
        if (
          worktreeEntry.HEAD !== commit ||
          (expectedBranchRef && worktreeEntry.branch !== expectedBranchRef)
        ) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'HEAD_MISMATCH',
            reason: 'Registered branch or HEAD changed since delivery.',
          };
          if (branch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: 'HEAD_MISMATCH',
              reason: 'Registered branch or HEAD changed since delivery.',
            };
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'HEAD_MISMATCH',
              reason: 'Registered branch or HEAD changed since delivery.',
            };
          }
          results.push(candidateResult);
          continue;
        }

        if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'MISSING_WORKTREE',
            reason: 'Registered worktree is missing.',
          };
          if (branch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: 'MISSING_WORKTREE',
              reason: 'Registered worktree is missing.',
            };
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'MISSING_WORKTREE',
              reason: 'Registered worktree is missing.',
            };
          }
          results.push(candidateResult);
          continue;
        }

        let targetCommonDir: string;
        try {
          targetCommonDir = getGitCommonDir(target);
        } catch {
          targetCommonDir = '';
        }
        if (targetCommonDir !== commonDir) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'COMMON_DIR_MISMATCH',
            reason: 'Candidate belongs to a different repository.',
          };
          if (branch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: 'COMMON_DIR_MISMATCH',
              reason: 'Candidate belongs to a different repository.',
            };
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'COMMON_DIR_MISMATCH',
              reason: 'Candidate belongs to a different repository.',
            };
          }
          results.push(candidateResult);
          continue;
        }

        const preflight = inspectWorktreeForCleanup(target, primary, commonDir, ignoredPolicy);
        if (!preflight.ok) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: preflight.reasonCode,
            reason: preflight.reason,
          };
          if (branch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: preflight.reasonCode,
              reason: preflight.reason,
            };
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: preflight.reasonCode,
              reason: preflight.reason,
            };
          }
          results.push(candidateResult);
          continue;
        }
      } else if (fs.existsSync(target)) {
        // Target is unregistered on git, but directory exists
        candidateResult.worktree = {
          status: 'retained',
          reasonCode: 'UNREGISTERED_WORKTREE',
          reason: 'Candidate directory is unregistered.',
        };
        if (branch) {
          candidateResult.remoteBranch = {
            status: 'retained',
            reasonCode: 'UNREGISTERED_WORKTREE',
            reason: 'Candidate directory is unregistered.',
          };
          candidateResult.localBranch = {
            status: 'retained',
            reasonCode: 'UNREGISTERED_WORKTREE',
            reason: 'Candidate directory is unregistered.',
          };
        }
        results.push(candidateResult);
        continue;
      }
    }

    // 5. Verify branch delivery and record the lease for remote deletion.
    let branchVerificationPassed = true;
    let deleteRemoteBranch: (() => void) | undefined;
    let localRefSha: string | null = null;

    if (branch) {
      try {
        if (!checkRefFormat(source, `refs/heads/${branch}`)) {
          throw new Error(`Invalid branch ref format: refs/heads/${branch}`);
        }

        const taskCand = candidate as TaskBranchCleanupCandidate;
        const candAny = candidate as unknown as Record<string, unknown>;
        const baseBranch = taskCand.baseBranch ?? (candAny.base_branch as string) ?? 'main';

        if (!checkRefFormat(source, `refs/heads/${baseBranch}`)) {
          throw new Error(`Invalid base branch ref format: refs/heads/${baseBranch}`);
        }

        if (branch === baseBranch) {
          throw new Error('Base branch must be retained.');
        }

        const ref = `refs/heads/${branch}`;
        const { code: refCode, stdout: refStdout } = runGit(
          source,
          'for-each-ref',
          '--format=%(refname) %(objectname)',
          ref,
        );

        if (refCode === 0 && refStdout.trim()) {
          for (const line of refStdout.trim().split(/\r?\n/)) {
            const [refName, sha] = line.split(' ');
            if (refName === ref) {
              localRefSha = sha;
              break;
            }
          }
        }

        if (localRefSha && localRefSha !== commit) {
          throw new Error('Local branch has changed since delivery.');
        }

        if (
          initialRegistrations.some(
            (entry) => entry.branch === ref && entry.worktree !== (target ?? ''),
          )
        ) {
          throw new Error('Branch is checked out in another worktree.');
        }

        const verifiedMerge = resolveVerifiedMerge(candAny);
        const deliveryTarget =
          taskCand.deliveryTarget ?? (candAny.delivery_target as string);
        if (!deliveryTarget && !verifiedMerge) {
          throw new Error('Candidate requires deliveryTarget for branch verification.');
        }

        const baseRemote = taskCand.baseRemote ?? (candAny.base_remote as string) ?? 'origin';
        const baseUrl = getRemoteUrl(source, baseRemote);
        const defaultBranches = new Set<string>();

        if (verifiedMerge) {
          if (deliveryTarget && isHostedGitUrl(baseUrl)) {
            const parsedBaseRepo = parseRepoFromUrl(baseUrl);
            if (!parsedBaseRepo || parsedBaseRepo.toLowerCase() !== normalizeRepoSlug(deliveryTarget)) {
              throw new Error('Base remote differs from the delivery repository.');
            }
          }
          const baseRemoteDefault = readRemoteHeadBranch(source, baseRemote);
          if (baseRemoteDefault) defaultBranches.add(baseRemoteDefault);
        } else {
          const baseRepoRaw = ghRunner(
            ['repo', 'view', baseUrl, '--json', 'nameWithOwner,defaultBranchRef'],
            source,
          );
          const baseRepo: RepoViewPayload = JSON.parse(baseRepoRaw);

          if (
            !baseRepo.nameWithOwner ||
            baseRepo.nameWithOwner.toLowerCase() !== deliveryTarget.toLowerCase()
          ) {
            throw new Error('Base remote differs from the delivery repository.');
          }
          if (baseRepo.defaultBranchRef?.name) defaultBranches.add(baseRepo.defaultBranchRef.name);
        }

        // Fetch latest base branch ref and verify merge commit is an ancestor
        fetchRef(
          source,
          baseRemote,
          `+refs/heads/${baseBranch}:refs/remotes/${baseRemote}/${baseBranch}`,
        );

        const proof = branchDeliveryProof(source, taskCand, deliveryTarget ?? '', baseBranch, commit, ghRunner);
        if (!isAncestor(source, proof.integratedCommit, `refs/remotes/${baseRemote}/${baseBranch}`)) {
          throw new Error('Recorded delivery is not on the fetched base branch.');
        }

        const pushRemote = taskCand.pushRemote ?? (candAny.push_remote as string) ?? 'origin';
        const pushUrls = runGit(source, 'remote', 'get-url', '--push', '--all', '--', pushRemote);
        if (pushUrls.code !== 0 || !pushUrls.stdout || pushUrls.stdout.includes('\n')) {
          throw new Error('Cleanup requires a single identifiable push destination.');
        }
        const remoteUrl = pushUrls.stdout;

        if (verifiedMerge) {
          const pushRemoteDefault = readRemoteHeadBranch(source, pushRemote);
          if (pushRemoteDefault) defaultBranches.add(pushRemoteDefault);
          if (defaultBranches.has(branch)) {
            throw new Error('Default branch must be retained.');
          }
          if (proof.headRepository) {
            if (isHostedGitUrl(remoteUrl)) {
              const parsedPushRepo = parseRepoFromUrl(remoteUrl);
              if (!parsedPushRepo || parsedPushRepo.toLowerCase() !== normalizeRepoSlug(proof.headRepository)) {
                throw new Error('Push remote differs from the evidenced head repository.');
              }
            } else if (
              remoteUrl === baseUrl &&
              deliveryTarget &&
              normalizeRepoSlug(proof.headRepository) !== normalizeRepoSlug(deliveryTarget)
            ) {
              throw new Error('Push remote differs from the evidenced head repository.');
            }
          }
        } else {
          const remoteRepoRaw = ghRunner(
            ['repo', 'view', remoteUrl, '--json', 'nameWithOwner,defaultBranchRef'],
            source,
          );
          const remoteRepo: RepoViewPayload = JSON.parse(remoteRepoRaw);

          if (remoteRepo.defaultBranchRef?.name) defaultBranches.add(remoteRepo.defaultBranchRef.name);

          if (defaultBranches.has(branch)) {
            throw new Error('Default branch must be retained.');
          }

          if (
            !remoteRepo.nameWithOwner ||
            (proof.headRepository && remoteRepo.nameWithOwner.toLowerCase() !== proof.headRepository.toLowerCase())
          ) {
            throw new Error('Push remote differs from the evidenced head repository.');
          }
        }

        // Check remote branch existence via ls-remote
        const { code: lsCode, stdout: lsStdout, stderr: lsStderr } = runGit(
          source,
          'ls-remote',
          '--refs',
          remoteUrl,
          ref,
        );

        if (lsCode !== 0) {
          throw new Error(`Failed to check remote branch: ${lsStderr || lsStdout}`);
        }

        if (lsStdout.trim()) {
          if (taskCand.noChangeBase && !proof.headRepository) {
            throw new Error('No-change delivery lacks push ownership evidence for the existing remote branch.');
          }
          const remoteHeadSha = lsStdout.trim().split(/\s+/)[0];
          if (remoteHeadSha !== commit) {
            throw new Error('Remote branch has changed since delivery.');
          }

          deleteRemoteBranch = () => {
            const { code: pushCode, stderr: pushErr, stdout: pushOut } = runGit(
              source,
              'push',
              `--force-with-lease=${ref}:${commit}`,
              pushRemote,
              `:${ref}`,
            );
            if (pushCode !== 0) {
              const reason = boundedCleanupReason(`Failed to remove remote branch: ${pushErr || pushOut}`);
              candidateResult.remoteBranch = { status: 'retained', reasonCode: 'PR_VERIFICATION_FAILED', reason };
              throw new Error(reason);
            }
            candidateResult.remoteBranch = { status: 'removed' };
          };
        } else {
          candidateResult.remoteBranch = { status: 'already_absent' };
        }
      } catch (err: unknown) {
        branchVerificationPassed = false;
        const reason = boundedCleanupReason((err as Error).message || String(err));
        candidateResult.remoteBranch = {
          status: 'retained',
          reasonCode: 'PR_VERIFICATION_FAILED',
          reason,
        };
        candidateResult.localBranch = {
          status: 'retained',
          reasonCode: 'PR_VERIFICATION_FAILED',
          reason,
        };
        if (hasWorktree) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'PR_VERIFICATION_FAILED',
            reason,
          };
        }
      }
    }

    if (!branchVerificationPassed) {
      results.push(candidateResult);
      continue;
    }

    // 6. Worktree removal
    if (target) {
      if (worktreeEntry) {
        let headMatches: boolean;
        try {
          headMatches = getHeadCommit(target) === commit;
        } catch {
          headMatches = false;
        }

        const finalCheck = headMatches
          ? inspectWorktreeForCleanup(target, primary, commonDir, ignoredPolicy)
          : {
              ok: false as const,
              reasonCode: 'WORKTREE_CHANGED' as const,
              reason: 'Worktree cleanup blocked: Worktree HEAD changed',
            };

        if (!finalCheck.ok) {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: finalCheck.reasonCode,
            reason: finalCheck.reason,
          };
          if (deleteRemoteBranch) {
            candidateResult.remoteBranch = {
              status: 'retained',
              reasonCode: finalCheck.reasonCode,
              reason: finalCheck.reason,
            };
          }
          if (branch) {
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'WORKTREE_STILL_EXISTS',
              reason: 'Worktree removal was blocked.',
            };
          }
          results.push(candidateResult);
          continue;
        }

        // Execute remote branch deletion BEFORE mutating local worktree
        if (deleteRemoteBranch) {
          try {
            deleteRemoteBranch();
            deleteRemoteBranch = undefined;
          } catch {
            const remoteReason = candidateResult.remoteBranch?.reason ?? 'Failed to remove remote branch.';
            candidateResult.worktree = {
              status: 'retained',
              reasonCode: 'PR_VERIFICATION_FAILED',
              reason: remoteReason,
            };
            if (branch) {
              candidateResult.localBranch = {
                status: 'retained',
                reasonCode: 'PR_VERIFICATION_FAILED',
                reason: remoteReason,
              };
            }
            results.push(candidateResult);
            continue;
          }
        }

        try {
          clearWorktreeDisposableState(target, commonDir, finalCheck);
          if (!isClean(target, { includeIgnored: true })) {
            throw new Error('Worktree still contains untracked or ignored material after disposable cleanup.');
          }
          removeWorktree(source, target);
          candidateResult.worktree = { status: 'removed' };
        } catch (err: unknown) {
          try {
            syncWorktreePaths({
              primaryCheckout: primary,
              targetPath: target,
              commonDir,
              commit,
              sharedPaths: ignoredPolicy.sharedPaths,
              outputPaths: ignoredPolicy.outputPaths,
              readOnlyProjection: Boolean(finalCheck.manifest),
            });
          } catch {
            // Best-effort symlink/view recovery
          }
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'COMMAND_FAILED',
            reason: boundedCleanupReason(err instanceof Error ? err.message : String(err)),
          };
          if (branch) {
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'WORKTREE_STILL_EXISTS',
              reason: 'Worktree removal was blocked.',
            };
          }
          results.push(candidateResult);
          continue;
        }
      } else {
        // Not in registered worktrees
        if (!fs.existsSync(target)) {
          candidateResult.worktree = { status: 'already_absent' };
        } else {
          candidateResult.worktree = {
            status: 'retained',
            reasonCode: 'UNREGISTERED_WORKTREE',
            reason: 'Candidate directory is unregistered.',
          };
          if (branch) {
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'WORKTREE_STILL_EXISTS',
              reason: 'Candidate directory is unregistered.',
            };
          }
          results.push(candidateResult);
          continue;
        }
      }
    }

    // 7. Branch-only cleanup and local branch deletion
    if (branch) {
      try {
        deleteRemoteBranch?.();
      } catch {
        candidateResult.localBranch = candidateResult.remoteBranch;
        results.push(candidateResult);
        continue;
      }
      const ref = `refs/heads/${branch}`;
      const afterWorktrees = listWorktrees(source);

      if (afterWorktrees.some((e) => e.branch === ref)) {
        candidateResult.localBranch = {
          status: 'retained',
          reasonCode: 'BRANCH_CHECKED_OUT',
          reason: 'Branch is still checked out in a worktree.',
        };
      } else {
        // Check if local ref still exists
        const { code: refCheckCode } = runGit(
          source,
          'show-ref',
          '--verify',
          '--quiet',
          ref,
        );

        if (refCheckCode === 0) {
          try {
            updateRefDelete(source, ref, commit);
            removeBranchConfig(source, branch);
            candidateResult.localBranch = { status: 'removed' };
          } catch (err: unknown) {
            candidateResult.localBranch = {
              status: 'retained',
              reasonCode: 'COMMAND_FAILED',
              reason: boundedCleanupReason((err as Error).message),
            };
          }
        } else {
          candidateResult.localBranch = { status: 'already_absent' };
        }
      }
    }

    results.push(candidateResult);
  }

  const unresolved = Array.isArray(request.unresolved) ? [...request.unresolved] : [];

  let hasRetained = false;
  for (const res of results) {
    if (res.worktree && res.worktree.status === 'retained') {
      hasRetained = true;
      break;
    }
    if (res.localBranch && res.localBranch.status === 'retained') {
      hasRetained = true;
      break;
    }
    if (res.remoteBranch && res.remoteBranch.status === 'retained') {
      hasRetained = true;
      break;
    }
  }

  const outcome = hasRetained || unresolved.length > 0 ? 'incomplete' : 'cleaned';

  let primaryCheckout: CleanupResult['primaryCheckout'];
  if (outcome === 'cleaned' && request.reconcilePrimary) {
    const targetCommit = request.reconcilePrimary.targetCommit?.toLowerCase();
    try {
      const reconciled = reconcilePrimaryCheckout({
        workingDirectory: primary,
        expectedRepository: request.reconcilePrimary.expectedRepository,
        baseRemote: request.reconcilePrimary.baseRemote,
        baseBranch: request.reconcilePrimary.baseBranch,
      });
      let status = reconciled.sync.status;
      let reason = reconciled.sync.reason;
      let manualSyncCommand = reconciled.sync.manualSyncCommand;
      if (
        targetCommit &&
        status === 'synced' &&
        !isAncestor(primary, targetCommit, reconciled.commit)
      ) {
        status = 'skipped';
        reason = `Remote '${reconciled.baseRemote}/${reconciled.baseBranch}' (${reconciled.commit}) does not yet contain target commit ${targetCommit}.`;
        manualSyncCommand = formatPrimarySyncCommand(
          primary,
          String(reconciled.baseRemote),
          reconciled.baseBranch,
        );
      }
      primaryCheckout = {
        status,
        ...(reason ? { reason: boundedCleanupReason(reason) } : {}),
        ...(manualSyncCommand ? { manualSyncCommand } : {}),
        branch: reconciled.branch,
        commit: reconciled.commit,
        ...(targetCommit ? { targetCommit } : {}),
      };
    } catch (err: unknown) {
      primaryCheckout = {
        status: 'skipped',
        reason: boundedCleanupReason(err instanceof Error ? err.message : String(err)),
        branch: null,
        commit: '',
        ...(targetCommit ? { targetCommit } : {}),
      };
    }
  }

  return {
    outcome,
    candidates: results,
    unresolved,
    ...(primaryCheckout ? { primaryCheckout } : {}),
  };
}
