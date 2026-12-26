import { verifyDiffHygiene, type DiffHygieneOptions, type HygieneResult } from './diff-hygiene.js';

export interface PreMergeHygieneOptions extends DiffHygieneOptions {
  title?: string;
  body?: string;
  issue?: string | number;
}

const MAX_TITLE_LENGTH = 72;
const AUTO_CLOSE_PATTERN = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#\d+/i;
const SUMMARY_HEADING_PATTERN = /^##\s+summary\b/im;
const TEST_PLAN_HEADING_PATTERN = /^##\s+test\s+plan\b/im;
const WIP_TITLE_PATTERN = /^wip\b/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verify deterministic pre-merge diff and PR metadata hygiene.
 */
export function verifyPreMergeHygiene(options: PreMergeHygieneOptions): HygieneResult {
  const diff = verifyDiffHygiene(options);
  const { defects } = diff;

  const trimmedTitle = typeof options.title === 'string' ? options.title.trim() : '';
  if (!trimmedTitle) {
    defects.push('PR title must be a non-empty string.');
  } else {
    if (trimmedTitle.length > MAX_TITLE_LENGTH) {
      defects.push(`PR title exceeds ${MAX_TITLE_LENGTH} characters (${trimmedTitle.length}).`);
    }
    if (WIP_TITLE_PATTERN.test(trimmedTitle)) {
      defects.push('PR title must not start with WIP.');
    }
  }

  const trimmedBody = typeof options.body === 'string' ? options.body.trim() : '';
  if (!trimmedBody) {
    defects.push('PR body must be a non-empty string.');
  } else {
    if (!SUMMARY_HEADING_PATTERN.test(trimmedBody)) {
      defects.push('PR body must include a "## Summary" section.');
    }
    if (!TEST_PLAN_HEADING_PATTERN.test(trimmedBody)) {
      defects.push('PR body must include a "## Test plan" section.');
    }
    if (AUTO_CLOSE_PATTERN.test(trimmedBody)) {
      defects.push('PR body must not contain auto-closing keywords (Closes/Fixes/Resolves #<number>); use Refs #<number>.');
    }
    if (options.issue !== undefined) {
      const normalizedIssue = String(options.issue).trim().replace(/^#/, '');
      if (normalizedIssue) {
        const issueRefPattern = new RegExp(`#\\s*${escapeRegExp(normalizedIssue)}\\b`);
        if (!issueRefPattern.test(trimmedBody)) {
          defects.push(`PR body must reference issue #${normalizedIssue} (e.g. Refs #${normalizedIssue}).`);
        }
      }
    }
  }

  return { ...diff, ok: defects.length === 0 };
}
