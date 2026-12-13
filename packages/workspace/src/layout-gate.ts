import fs from 'node:fs';
import path from 'node:path';
import { git, runGit } from './git.js';

interface LayoutRequest {
  workingDirectory: string;
  baseRef: string;
  headCommit: string;
  integration: boolean;
  reportPath?: string;
}

interface LayoutDecision {
  status: 'passed' | 'not_applicable' | 'missing' | 'blocked' | 'rework';
  reason: string;
  baseline_tree?: string;
  candidate_tree?: string;
}

function changedInputs(dir: string, from: string, to: string): boolean {
  // Keep both sides of renames. Only source inputs participate in delivery.
  return git(dir, 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', from, to, '--')
    .split('\0').some(file => /^(workflow|config|tests|resources)\/|^(?!(_ignore|scratch|experiments)\/).*\.sbatch$/i.test(file));
}

function findingKey(value: {code: string; path: string; message: string}): string {
  if (![value.code, value.path, value.message].every(field => typeof field === 'string' && field.length)) {
    throw new Error('Invalid layout finding');
  }
  return JSON.stringify([value.code, value.path, value.message]);
}

// Compare the complete finding multiset, including multiple violations on one path.
function keys(findings: Parameters<typeof findingKey>[0][]): string {
  return JSON.stringify(findings.map(findingKey).sort());
}

/** Project quality policy. Read checker output without executing any project code. */
export function verifyLayoutGate(request: LayoutRequest): LayoutDecision {
  const { workingDirectory: dir, baseRef, headCommit, integration, reportPath } = request;
  const skip = { status: 'not_applicable', reason: 'No Snakemake source change' } as const;
  let baseline_tree: string;
  let candidate_tree: string;
  try {
    const hasWorkflow = (rev: string) => git(dir, 'ls-tree', '--name-only', rev, '--', 'workflow/Snakefile', 'workflow/rules');
    const managed = hasWorkflow(headCommit);
    if (!managed) {
      // A standalone non-workflow PR can be reviewed without fetching the base.
      if (!integration || runGit(dir, 'rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}').code) return skip;
      if (!hasWorkflow(baseRef)) return skip;
    }
    const fork = git(dir, 'merge-base', baseRef, headCommit);
    if (!changedInputs(dir, fork, headCommit)) return skip;
    // A base advance outside the checker inputs leaves the original assessment valid.
    const combine = integration && changedInputs(dir, fork, baseRef);
    baseline_tree = git(dir, 'rev-parse', (combine ? baseRef : fork) + '^{tree}');
    candidate_tree = combine
      ? git(dir, 'merge-tree', '--write-tree', baseRef, headCommit)
      : git(dir, 'rev-parse', headCommit + '^{tree}');
    if (!(combine ? hasWorkflow(candidate_tree) : managed)) return skip;
  } catch (error) {
    return {status: 'blocked', reason: 'Cannot determine layout comparison: ' + (error as Error).message};
  }

  const scope = {baseline_tree, candidate_tree};
  const missing = (why: string): LayoutDecision => ({
    ...scope, status: 'missing',
    reason: `${why}. Supply the checker JSON for --baseline ${baseline_tree} --tree ${candidate_tree}`,
  });
  if (!reportPath || !path.isAbsolute(reportPath)) return missing('Absolute layout report required');
  try {
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    if (report.baseline_tree !== baseline_tree || report.candidate_tree !== candidate_tree) {
      return missing('Stale layout report');
    }
    const {errors, new_errors, affected_errors, unrelated_errors} = report;
    if (report.applicable !== true || report.ok !== (errors.length === 0) || !Array.isArray(report.modules) ||
        ![new_errors, affected_errors, unrelated_errors].every(Array.isArray) ||
        keys(errors) !== keys([...new_errors, ...affected_errors, ...unrelated_errors])) {
      return missing('Inconsistent layout report');
    }
    const defects = [...new_errors, ...affected_errors];
    if (defects.length) {
      return {...scope, status: 'rework', reason: defects.map(item => `[${item.code}] ${item.path}: ${item.message}`).join('\n')};
    }
    return {...scope, status: 'passed', reason: `No blocking findings (${unrelated_errors.length} unrelated)`};
  } catch (error) {
    return missing('Cannot read layout report: ' + (error as Error).message);
  }
}
