#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { landReviewed } from './landing.js';
import { capture, readback, verify, reviewedIdentity } from './evidence.js';
import { verifyDiffHygiene } from './diff-hygiene.js';
import { verifyPreMergeHygiene } from './hygiene.js';

const usage = [
  'Usage: pr-evidence <capture|verify|readback|land|hygiene> --worktree <absolute path>',
  '  --repository <[HOST/]OWNER/REPO> --pr <number> [--base-remote <name>]',
  '  [--base <branch>] [--branch <branch>] [--head-repository <[HOST/]OWNER/REPO>] [--commit <sha>]',
  '  [--review <absolute path to capture JSON>]',
  'verify and land require --review. land requires --review-evidence <absolute JSON path> and accepts --issue <number>, --enforce-hygiene, --layout-report <absolute path>, --max-blob-bytes <n>.',
  'hygiene accepts --repository/--pr or --base-commit <ref> --commit <sha> [--title <text>] [--body <text>] [--issue <number>].',
  'hygiene --files-only --review <capture path> checks the captured diff. --max-blob-bytes <n> can only tighten limits.',
  'readback requires --review or all four identity flags: --base, --branch, --head-repository and --commit.',
].join('\n');

function parseMaxBlobBytes(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error('Expected a positive integer for --max-blob-bytes');
  }
  return Number(raw);
}

function executeCommand(argv: string[]): number {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      worktree: { type: 'string' },
      repository: { type: 'string' },
      pr: { type: 'string' },
      'base-remote': { type: 'string' },
      base: { type: 'string' },
      'base-commit': { type: 'string' },
      branch: { type: 'string' },
      'head-repository': { type: 'string' },
      commit: { type: 'string' },
      review: { type: 'string' },
      'review-evidence': { type: 'string' },
      issue: { type: 'string' },
      'layout-report': { type: 'string' },
      'files-only': { type: 'boolean' },
      'enforce-hygiene': { type: 'boolean' },
      'max-blob-bytes': { type: 'string' },
      title: { type: 'string' },
      body: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const [mode] = positionals;
  if (positionals.length !== 1 || !['capture', 'verify', 'readback', 'land', 'hygiene'].includes(mode) || !values.worktree) {
    throw new Error(usage);
  }
  if (mode !== 'hygiene' && (!values.repository || !values.pr || !/^[1-9][0-9]*$/.test(values.pr))) {
    throw new Error(usage);
  }
  if (mode === 'hygiene' && (values.repository !== undefined || values.pr !== undefined)) {
    if (!values.repository || !values.pr || !/^[1-9][0-9]*$/.test(values.pr)) {
      throw new Error(usage);
    }
  }
  if (values.review && (mode === 'capture' || !isAbsolute(values.review))) {
    throw new Error('Use an absolute --review path with verify, readback, land or hygiene');
  }
  const proof = values['review-evidence'];
  if (proof !== undefined && (mode !== 'land' || !isAbsolute(proof))) {
    throw new Error('Use an absolute --review-evidence path with land');
  }
  const reviewed = values.review ? reviewedIdentity(JSON.parse(readFileSync(values.review, 'utf8'))) : undefined;
  if (values['enforce-hygiene'] && mode !== 'land') throw new Error('--enforce-hygiene requires land');
  if (values['layout-report'] !== undefined && mode !== 'land') {
    throw new Error('--layout-report requires land');
  }
  if (values.issue !== undefined && mode !== 'land' && mode !== 'hygiene') {
    throw new Error('--issue requires land or hygiene');
  }
  if (values['max-blob-bytes'] !== undefined && mode !== 'land' && mode !== 'hygiene') {
    throw new Error('--max-blob-bytes requires land or hygiene');
  }
  const maxBlobBytes = parseMaxBlobBytes(values['max-blob-bytes']);

  if (values['files-only']) {
    if (mode !== 'hygiene' || !reviewed) throw new Error('--files-only requires hygiene and --review');
    const result = verifyDiffHygiene({
      workingDirectory: values.worktree, baseCommit: reviewed.baseCommit, headCommit: reviewed.commit, maxBlobBytes,
    });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }

  if (mode === 'hygiene') {
    let baseCommit = values['base-commit'] ?? reviewed?.baseCommit ?? values.base;
    let headCommit = values.commit ?? reviewed?.commit;
    let title = values.title;
    let body = values.body;
    if (values.repository && values.pr) {
      const captured = capture({
        workingDirectory: values.worktree,
        repository: values.repository,
        prNumber: Number(values.pr),
        baseRemote: values['base-remote'],
        baseBranch: values.base,
        branch: values.branch,
        headRepository: values['head-repository'],
        commit: values.commit,
      });
      baseCommit = values['base-commit'] ?? captured.baseCommit;
      headCommit = values.commit ?? captured.commit;
      title = values.title ?? captured.title;
      body = values.body ?? captured.body;
    }
    if (!baseCommit || !headCommit) {
      throw new Error('hygiene requires --repository and --pr, or --base-commit and --commit');
    }
    const result = verifyPreMergeHygiene({
      workingDirectory: values.worktree, baseCommit, headCommit, maxBlobBytes, title, body, issue: values.issue,
    });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }

  const options = {
    workingDirectory: values.worktree, repository: values.repository!, prNumber: Number(values.pr!),
    baseRemote: values['base-remote'], baseBranch: values.base, branch: values.branch,
    headRepository: values['head-repository'], commit: values.commit,
  };
  if (mode === 'land') {
    if (!reviewed) throw new Error('land requires --review');
    const result = landReviewed(options, reviewed, values.issue, {
      reviewEvidence: proof ? JSON.parse(readFileSync(proof, 'utf8')) : undefined,
      layoutReport: values['layout-report'],
      enforceHygiene: values['enforce-hygiene'],
      maxBlobBytes,
    });
    console.log(JSON.stringify(result));
    return result.outcome !== 'landed' ? 1 : 0;
  }
  if (mode === 'verify' && !reviewed) throw new Error('verify requires --review');
  if (mode === 'readback' && !reviewed
      && !(options.baseBranch && options.branch && options.headRepository && options.commit)) {
    throw new Error('readback requires --review or --base, --branch, --head-repository and --commit');
  }
  const result = mode === 'verify' && reviewed ? verify(options, reviewed)
    : mode === 'readback' ? readback(options, reviewed) : capture(options);
  console.log(JSON.stringify(result));
  return 0;
}

export function runCli(argv: string[] = process.argv.slice(2)): number {
  try {
    return executeCommand(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof Error && 'details' in error && error.details) {
      console.error(JSON.stringify(error.details));
    }
    return 1;
  }
}

/* v8 ignore start -- direct CLI process bootstrap is covered by tests/e2e/built-cli-smoke.test.ts */
function isMainEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  process.exitCode = runCli(process.argv.slice(2));
}
/* v8 ignore stop */
