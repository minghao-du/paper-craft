import { isDeepStrictEqual } from 'node:util';
import { evaluateReview } from './review-policy.js';
import { verifyLayoutGate, WorkspaceError } from '../../workspace/src/index.js';
import { readback, RevisionMismatch, verify, type CaptureOptions, reviewedIdentity } from './evidence.js';
import { runGitHub } from './github-command.js';
import { verifyDiffHygiene, type HygieneResult } from './diff-hygiene.js';
import { verifyPreMergeHygiene } from './hygiene.js';

export interface LandOptions {
  reviewEvidence?: unknown;
  enforceHygiene?: boolean;
  layoutReport?: string;
  maxBlobBytes?: number;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isRevisionMismatch(error: unknown): boolean {
  return error instanceof RevisionMismatch || (error instanceof WorkspaceError && error.code === 'HEAD_MISMATCH');
}

// A capture identifies a PR. Only separate review evidence can authorize a merge.
function requireReview(raw: unknown, current: ReturnType<typeof reviewedIdentity>): 'work' | 'pr' {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Missing --review-evidence. Obtain a passing review for this delivery.');
  }
  const proof = raw as Record<string, unknown>;
  if ('verdict' in proof || 'prEvidence' in proof) {
    if ('self_review' in proof || proof.verdict !== 'pass' || !isDeepStrictEqual(reviewedIdentity(proof.prEvidence), reviewedIdentity(current))) {
      throw new Error('A passing PR review matching the live PR, base and head is required.');
    }
    return 'pr';
  }
  const { evidence, diagnostics } = evaluateReview(proof.self_review, proof.commit);
  if (evidence?.commit !== current.commit) {
    throw new Error(['Require current review evidence for the delivered HEAD.', ...diagnostics].join(' '));
  }
  return 'work';
}

/** Attempt at most one merge. Live PR state resolves interrupted and already-completed attempts. */
export function landReviewed(
  options: CaptureOptions,
  review: ReturnType<typeof reviewedIdentity>,
  issue?: string,
  landOptions?: LandOptions,
) {
  if (issue !== undefined && !/^[1-9][0-9]*$/.test(issue)) throw new Error('Expected a positive issue number');

  const identity = {
    repository: review.repository, prNumber: review.prNumber, evaluatedCommit: review.commit,
    appliedBlobExceptions: [] as HygieneResult['appliedBlobExceptions'],
  };
  let attempted = false;
  let failure: unknown;
  try {
    const source = requireReview(landOptions?.reviewEvidence, review);
    const verified = verify(options, review);
    if (verified.baseCommit !== review.baseCommit) {
      throw new Error('PR base moved since capture. Refresh the comparison and reassess review coverage.');
    }
    const diff = {
      workingDirectory: options.workingDirectory,
      baseCommit: verified.baseCommit,
      headCommit: verified.commit,
      maxBlobBytes: landOptions?.maxBlobBytes,
    };
    const hygiene = source === 'work' || landOptions?.enforceHygiene
      ? verifyPreMergeHygiene({ ...diff, title: verified.title, body: verified.body, issue })
      : verifyDiffHygiene(diff);
    identity.appliedBlobExceptions = hygiene.appliedBlobExceptions;
    if (!hygiene.ok) {
      return {
        ...identity,
        outcome: 'rework_needed' as const,
        merged: false,
        hygieneDefects: hygiene.defects,
        reason: hygiene.defects.join('; '),
      };
    }
    const layout = verifyLayoutGate({
      workingDirectory: options.workingDirectory,
      baseRef: verified.baseCommit,
      headCommit: verified.commit,
      integration: true,
      reportPath: landOptions?.layoutReport,
    });
    if (layout.status !== 'passed' && layout.status !== 'not_applicable') {
      return {
        ...identity,
        outcome: layout.status === 'rework' ? 'rework_needed' as const : 'blocked' as const,
        merged: false,
        reason: layout.reason,
      };
    }
    attempted = true;
    runGitHub(options.workingDirectory, 'pr', 'merge', String(verified.prNumber), '--repo', verified.repository,
      '--squash', '--match-head-commit', verified.commit, ...(issue ? ['--body', `Refs #${issue}`] : []));
  } catch (error) {
    failure = error;
  }

  try {
    const observed = readback(options, review);
    if (observed.merged) return { ...observed, ...identity, outcome: 'landed' as const };
    return {
      ...observed, ...identity, outcome: isRevisionMismatch(failure) ? 'rework_needed' as const : 'blocked' as const,
      reason: failure ? message(failure) : `PR is ${observed.state} after merge request`,
    };
  } catch (error) {
    return {
      ...identity, outcome: isRevisionMismatch(error) || isRevisionMismatch(failure) ? 'rework_needed' as const : 'blocked' as const,
      mergeState: attempted ? 'unknown' : 'unverified',
      reason: [...new Set([failure, error].filter(Boolean).map(message))].join('\n'),
    };
  }
}
