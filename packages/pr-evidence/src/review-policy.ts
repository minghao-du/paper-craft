import { isValidCommitSha } from '../../workspace/src/index.js';

type Independent = {
  mode: 'independent';
  reviewer_id: string;
  verdict: 'pass';
  reused_from?: string;
  reuse_reason?: string;
};

type Exception<Mode extends string> = { mode: Mode; reason: string };

export interface ReviewEvidence {
  commit: string;
  self_review: {
    engineering: Independent | Exception<'inline'>;
    scientific: Independent | Exception<'not_applicable'>;
  };
}

interface ReviewEvaluation {
  missing: string[];
  diagnostics: string[];
  evidence?: ReviewEvidence;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Evaluate professional attestations. Commit validity is reported by the delivery caller. */
export function evaluateReview(selfReview: unknown, commit: unknown): ReviewEvaluation {
  const missing: string[] = [];
  const diagnostics: string[] = [];
  function reject(field: string, reason: string) {
    missing.push(field);
    diagnostics.push(`result.${field} ${reason}`);
  }

  function dimension<M extends string>(name: string, value: unknown, exception: M): Independent | Exception<M> | undefined {
    const field = `self_review.${name}`;
    if (!object(value)) {
      reject(field, 'requires review evidence');
      return;
    }
    if (value.mode === exception) {
      if (Object.keys(value).some(key => key !== 'mode' && key !== 'reason')) {
        reject(field, `only mode and reason apply to ${exception}`);
        return;
      }
      if (!present(value.reason)) {
        reject(`${field}.reason`, `must justify ${exception}`);
        return;
      }
      return { mode: exception, reason: value.reason };
    }
    if (value.mode !== 'independent') {
      reject(`${field}.mode`, `must be independent or ${exception}`);
      return;
    }
    if (!present(value.reviewer_id)) {
      reject(`${field}.reviewer_id`, 'must identify the independent reviewer');
      return;
    }
    if (value.verdict !== 'pass') {
      reject(`${field}.verdict`, 'requires a passing review covering the delivered scope');
      return;
    }
    const review: Independent = { mode: 'independent', reviewer_id: value.reviewer_id.trim(), verdict: 'pass' };
    if ('reused_from' in value || 'reuse_reason' in value) {
      if (!present(value.reused_from) || !present(value.reuse_reason)) {
        reject(field, 'requires both reused_from (original review) and reuse_reason');
        return;
      }
      review.reused_from = value.reused_from;
      review.reuse_reason = value.reuse_reason;
    }
    return review;
  }

  if (!object(selfReview)) {
    reject('self_review', 'requires structured engineering and scientific reviews');
    return { missing, diagnostics };
  }
  const engineering = dimension('engineering', selfReview.engineering, 'inline');
  const scientific = dimension('scientific', selfReview.scientific, 'not_applicable');
  if (engineering?.mode === 'independent' && scientific?.mode === 'independent' &&
      engineering.reviewer_id === scientific.reviewer_id) {
    reject('self_review.scientific.reviewer_id', 'must identify a separate reviewer');
  }
  if (!engineering || !scientific || missing.length || typeof commit !== 'string' || !isValidCommitSha(commit)) {
    return { missing, diagnostics };
  }
  return { missing, diagnostics, evidence: { commit: commit.toLowerCase(), self_review: { engineering, scientific } } };
}
