import { expect, it } from 'vitest';
import { evaluateReview } from '../src/review-policy.js';

const commit = 'A'.repeat(40);
const engineering = { mode: 'independent', reviewer_id: 'code', verdict: 'pass' };
const scientific = { mode: 'independent', reviewer_id: 'science', verdict: 'pass' };

it('requires separate passing judgments and binds them only to a valid delivery', () => {
  expect(evaluateReview('completed', commit).missing).toEqual(['self_review']);
  expect(evaluateReview({}, commit).missing).toEqual(['self_review.engineering', 'self_review.scientific']);
  const review = { engineering, scientific };
  expect(evaluateReview(review, undefined).evidence).toBeUndefined();
  expect(evaluateReview(review, 'main').evidence).toBeUndefined();
  expect(evaluateReview(review, commit).evidence).toEqual({ commit: commit.toLowerCase(), self_review: review });
  for (const defect of [
    { reviewer_id: ' ' }, { reviewer_id: ' code ' }, { verdict: 'CHECK FIRST' }, { mode: 'inline' },
    { reused_from: 'original' }, { reuse_reason: 'unchanged' },
  ]) {
    const result = evaluateReview({ engineering, scientific: { ...scientific, ...defect } }, commit);
    expect(result.evidence).toBeUndefined();
    expect(result.missing[0]).toMatch(/^self_review\.scientific/);
  }
});

it('permits justified inline text review alongside original evidence for a reused claim', () => {
  const review = {
    engineering: { mode: 'inline', reason: 'Prose only' },
    scientific: { ...scientific, reused_from: 'original.md', reuse_reason: 'Same inputs, output and claim' },
  };
  expect(evaluateReview(review, commit).evidence?.self_review).toEqual(review);
  expect(evaluateReview({ ...review, engineering: { ...review.engineering, verdict: 'fail' } }, commit)
    .missing).toEqual(['self_review.engineering']);
  expect(evaluateReview({
    engineering: { mode: 'not_applicable' },
    scientific: { mode: 'not_applicable', reason: '' },
  }, commit).missing).toEqual(['self_review.engineering.mode', 'self_review.scientific.reason']);
});
