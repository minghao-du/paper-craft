import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectDiffSummary, CONFIG_REL_PATH } from '../../workspace/src/index.js';
import { runCli } from '../src/cli.js';
import { landReviewed } from '../src/landing.js';
import { capture, readback, verify } from '../src/evidence.js';
import { verifyPreMergeHygiene } from '../src/hygiene.js';

const baseSha = 'a'.repeat(40);
const mergedSha = 'b'.repeat(40);
const prPass = (prEvidence: ReturnType<typeof capture>) => ({ verdict: 'pass', prEvidence });
const workPass = (commit: string) => ({
  commit,
  self_review: {
    engineering: { mode: 'independent', reviewer_id: 'code', verdict: 'pass' },
    scientific: { mode: 'not_applicable', reason: 'No computational claims' },
  },
});

describe('GitHub pull request evidence', () => {
  let directory: string;
  let options: Parameters<typeof capture>[0];

  function mockGitHub({ headRepo = 'contributor/project', base = 'main', baseCommit = options.commit,
    merged = false, required = false, allReported = false, inaccessible = false, loseReadback = false,
    title, body }: {
    headRepo?: string; base?: string; baseCommit?: string; merged?: boolean;
    required?: boolean; allReported?: boolean; inaccessible?: boolean; loseReadback?: boolean;
    title?: string; body?: string;
  } = {}) {
    const responses = {
      pr: {
        number: 12, html_url: 'https://github.com/project-owner/project/pull/12',
        draft: false, merged, state: merged ? 'closed' : 'open',
        merged_at: merged ? '2026-11-27T10:00:00Z' : null,
        merge_commit_sha: merged ? mergedSha : 'c'.repeat(40),
        ...(title !== undefined ? { title } : {}),
        ...(body !== undefined ? { body } : {}),
        base: { ref: base, repo: { full_name: 'project-owner/project' } },
        head: { ref: 'feature', repo: { full_name: headRepo }, sha: options.commit },
      },
      branch: { name: base, commit: { sha: baseCommit }, protected: false },
      rules: required ? [[{ type: 'required_status_checks', parameters: {
        required_status_checks: [{ context: 'build' }, { context: 'security' }],
      } }]] : [[]],
      status: { headRefOid: options.commit, mergeStateStatus: 'CLEAN' },
      checks: [
        { name: 'build', bucket: 'pass' },
        ...(allReported ? [{ name: 'security', bucket: 'pass' }] : []),
      ],
      inaccessible, loseReadback,
    };
    writeFileSync(path.join(directory, 'github.json'), JSON.stringify(responses));
  }

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'paper-craft-pr-evidence-'));
    const worktree = path.join(directory, 'checkout');
    const bin = path.join(directory, 'bin');
    mkdirSync(worktree);
    mkdirSync(bin);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: worktree, encoding: 'utf-8' }).trim();
    git('init', '-b', 'feature');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '--allow-empty', '-m', 'Feature');
    git('remote', 'add', 'origin', 'git@github.com:contributor/project.git');
    git('remote', 'add', 'upstream', 'https://github.com/project-owner/project.git');
    options = { workingDirectory: worktree, repository: 'project-owner/project', prNumber: 12,
      branch: 'feature', commit: git('rev-parse', 'HEAD'), baseBranch: 'main',
      headRepository: 'contributor/project', baseRemote: 'upstream' };
    writeFileSync(path.join(bin, 'gh'), `#!/usr/bin/env node
const fixture = require('../github.json');
const args = process.argv.slice(2);
const endpoint = args.at(-1);
let response;
if (args[0] === 'api' && args[2] === 'github.com') {
  if (endpoint === 'repos/project-owner/project/pulls/12') response = fixture.pr;
  if (endpoint === 'repos/project-owner/project/branches/' + fixture.branch.name) response = fixture.branch;
  if (endpoint === 'repos/project-owner/project/rules/branches/' + fixture.branch.name + '?per_page=100') {
    if (fixture.inaccessible) {
      console.error('gh: Resource not accessible (HTTP 403)');
      process.exit(1);
    }
    response = fixture.rules;
  }
} else if (args[0] === 'pr' && args[2] === '12' && args[4] === 'project-owner/project') {
  if (args[1] === 'checks' && args.includes('--required')) response = fixture.checks;
  if (args[1] === 'view') response = fixture.status;
  if (args[1] === 'merge') {
    const fs = require('node:fs');
    fs.appendFileSync(require('node:path').join(__dirname, '../merges'), 'attempt\\n');
    const expected = ['pr', 'merge', '12', '--repo', 'project-owner/project', '--squash',
      '--match-head-commit', fixture.pr.head.sha, '--body', 'Refs #42'];
    if (JSON.stringify(args) !== JSON.stringify(expected) || fixture.pr.merged) process.exit(2);
    fixture.pr = { ...fixture.pr, merged: true, state: 'closed',
      merged_at: '2026-11-27T10:00:00Z', merge_commit_sha: 'b'.repeat(40) };
    fs.writeFileSync(require.resolve('../github.json'), fixture.loseReadback ? '' : JSON.stringify(fixture));
    console.error('merge response lost');
    process.exit(1);
  }
}
if (response === undefined) throw Error('Unexpected gh invocation: ' + JSON.stringify(args));
console.log(JSON.stringify(response));
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  it('binds fork identity to the review while allowing the reviewed base branch to advance', () => {
    mockGitHub();
    const reviewed = capture(options);
    mockGitHub({ baseCommit: 'd'.repeat(40) });
    expect(verify(options, reviewed)).toMatchObject({
      headRepository: 'contributor/project', baseBranch: 'main', requiredChecks: 'none_configured',
    });

    mockGitHub({ headRepo: 'another-fork/project' });
    expect(() => verify({ ...options, headRepository: undefined }, reviewed)).toThrow(
      'headRepository mismatch: expected contributor/project, observed another-fork/project',
    );
    mockGitHub({ base: 'release' });
    expect(() => verify({ ...options, baseBranch: undefined }, reviewed)).toThrow(
      'baseBranch mismatch: expected main, observed release',
    );
  });

  it('requires all configured checks to report regardless of the checkout workflow files', () => {
    mockGitHub({ required: true, allReported: true });
    const reviewed = capture(options);
    expect(verify(options, reviewed)).toMatchObject({ requiredChecks: 'passed', checks: ['build', 'security'] });
    mockGitHub({ required: true });
    expect(() => verify(options, reviewed)).toThrow('Required checks have not reported: security');
    mockGitHub({ inaccessible: true });
    expect(() => verify(options, reviewed)).toThrow('Resource not accessible');
  });

  it('settles a guarded merge from remote readback after losing the command response', () => {
    mockGitHub();
    const reviewed = capture(options);
    expect(landReviewed(options, reviewed, '42', { reviewEvidence: prPass(reviewed) })).toMatchObject({ outcome: 'landed', mergedCommit: mergedSha });
    expect(landReviewed(options, reviewed, '42', { reviewEvidence: prPass(reviewed) })).toMatchObject({ outcome: 'landed', mergedCommit: mergedSha });
    expect(readFileSync(path.join(directory, 'merges'), 'utf8')).toBe('attempt\n');
    mockGitHub({ loseReadback: true });
    expect(landReviewed(options, reviewed, '42', { reviewEvidence: prPass(reviewed) })).toMatchObject({ outcome: 'blocked', mergeState: 'unknown' });
  });

  it('prevents a capture, stale work or a different PR verdict from authorizing a merge', () => {
    mockGitHub();
    const review = capture(options);
    const capturePath = path.join(directory, 'capture.json');
    const proofPath = path.join(directory, 'proof.json');
    writeFileSync(capturePath, JSON.stringify(review));
    const args = ['land', '--worktree', options.workingDirectory, '--repository', review.repository,
      '--pr', '12', '--base-remote', 'upstream', '--review', capturePath, '--issue', '42'];
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(runCli([...args, '--review-evidence', 'proof.json'])).toBe(1);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('absolute --review-evidence'));
    } finally {
      error.mockRestore();
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    function attempt(proof?: unknown) {
      writeFileSync(proofPath, JSON.stringify(proof ?? null));
      const exit = runCli(proof ? [...args, '--review-evidence', proofPath] : args);
      return { exit, ...JSON.parse(log.mock.calls.at(-1)![0]) };
    }
    try {
      for (const proof of [undefined, review, { commit: review.commit, self_review: 'completed' },
        workPass(baseSha), { ...prPass(review), self_review: 'failed' }, prPass({ ...review, prNumber: 13 }), { verdict: 'rework', prEvidence: review }]) {
        expect(attempt(proof)).toMatchObject({ exit: 1, outcome: 'blocked', merged: false });
      }
      mockGitHub({ baseCommit: mergedSha });
      expect(attempt(prPass(review))).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('base moved') });
      expect(existsSync(path.join(directory, 'merges'))).toBe(false);
      mockGitHub();
      expect(attempt(prPass(review))).toMatchObject({ exit: 0, outcome: 'landed' });
      expect(readFileSync(path.join(directory, 'merges'), 'utf8')).toBe('attempt\n');
    } finally {
      log.mockRestore();
    }
  });

  it('reconciles an interrupted merge using the remote state and retained reviewed identity', () => {
    mockGitHub();
    const reviewed = capture(options);
    expect(readback(options, reviewed)).toMatchObject({ state: 'open', merged: false });
    mockGitHub({ merged: true });
    expect(readback(options, reviewed)).toMatchObject({ state: 'merged', merged: true, mergedCommit: mergedSha });
    mockGitHub({ merged: true, headRepo: 'another-fork/project' });
    expect(() => readback({ ...options, headRepository: undefined }, reviewed)).toThrow('headRepository mismatch');
  });

  it('collects diff summary for oversized blobs and cruft while allowing lightweight smoke fixtures', () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: options.workingDirectory, encoding: 'utf-8' }).trim();
    const baseCommit = git('rev-parse', 'HEAD');

    const writeRepoFile = (relPath: string, content: string | Buffer) => {
      const full = path.join(options.workingDirectory, relPath);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    };

    writeRepoFile('src/model.pkl', 'pickle-bytes');
    writeRepoFile('src/__pycache__/mod.cpython-312.pyc', 'pyc');
    writeRepoFile('results/metrics.csv', 'a,b\n');
    writeRepoFile('big.bin', Buffer.alloc(102401, 'x'));
    writeRepoFile('constructor', Buffer.alloc(102401));
    writeRepoFile('small.bin', Buffer.alloc(102400));
    writeRepoFile('tests/data/smoke/contracts/s1/sample.parquet', 'PAR1-smoke');
    writeRepoFile('tests/data/smoke/raw/s1/bad.pkl', 'smoke-pickle');
    git('add', '-A');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Add diff artifacts');
    const headCommit = git('rev-parse', 'HEAD');

    const diff = collectDiffSummary(options.workingDirectory, baseCommit, headCommit);
    expect(diff.blobs).toContainEqual({ path: 'small.bin', size: 102400 });
    expect(diff.blobs).toContainEqual({ path: 'big.bin', size: 102401 });

    const badHygiene = verifyPreMergeHygiene({
      workingDirectory: options.workingDirectory,
      baseCommit,
      headCommit,
      title: 'WIP: ' + 'x'.repeat(80),
      body: 'Closes #42\nMissing sections',
      issue: 42,
    });
    expect(badHygiene.ok).toBe(false);
    expect(badHygiene.defects.filter((defect) => defect.startsWith('Oversized'))).toEqual([
      'Oversized blob exceeds 102400 bytes: big.bin (102401 bytes).',
      'Oversized blob exceeds 102400 bytes: constructor (102401 bytes).',
    ]);
    expect(badHygiene.defects.filter((defect) => defect.startsWith('Forbidden'))).toEqual([
      'results/metrics.csv', 'src/__pycache__/mod.cpython-312.pyc', 'src/model.pkl',
      'tests/data/smoke/raw/s1/bad.pkl',
    ].map((file) => `Forbidden transient or binary cruft in diff: ${file}.`));
    expect(badHygiene.defects.join('\n')).toMatch(/72/);
    expect(badHygiene.defects.join('\n')).toMatch(/WIP/);
    expect(badHygiene.defects.join('\n')).toMatch(/## Summary/);
    expect(badHygiene.defects.join('\n')).toMatch(/## Test plan/);
    expect(badHygiene.defects.join('\n')).toMatch(/auto-closing/);
  });

  it('rechecks the primary checkout’s exact file limits after manual review, before merge', () => {
    const primary = options.workingDirectory;
    const cwd = path.join(directory, 'linked');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: primary, encoding: 'utf8' }).trim();
    const baseCommit = git('rev-parse', 'HEAD');
    git('switch', '-q', '-c', 'main');
    git('worktree', 'add', '-q', cwd, 'feature');
    const file = 'fixtures/report.pdf';
    mkdirSync(path.join(cwd, 'fixtures'));
    writeFileSync(path.join(cwd, file), Buffer.alloc(102402));
    git('-C', cwd, 'add', file);
    git('-C', cwd, '-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Add report');
    options = { ...options, workingDirectory: cwd, commit: git('-C', cwd, 'rev-parse', 'HEAD') };
    mockGitHub({ baseCommit });
    const review = capture(options);
    const reviewPath = path.join(directory, 'capture.json');
    writeFileSync(reviewPath, JSON.stringify(review));
    const config = path.join(primary, CONFIG_REL_PATH);
    mkdirSync(path.dirname(config));
    const setLimits = (limits: Record<string, number>) =>
      writeFileSync(config, JSON.stringify({ pr_hygiene: { max_blob_bytes_by_path: limits } }));
    const args = ['hygiene', '--worktree', cwd, '--files-only', '--review', reviewPath];
    const appliedBlobExceptions = [{ path: file, size: 102402, maxBytes: 102402 }];
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      setLimits({ 'report.pdf': 102402 });
      expect(runCli([...args, '--base-commit', review.commit, '--max-blob-bytes', '999999'])).toBe(1);
      expect(JSON.parse(log.mock.calls.at(-1)![0])).toMatchObject({
        defects: [expect.stringContaining('102400 bytes')], appliedBlobExceptions: [],
      });
      setLimits({ [file]: 102402 });
      expect(runCli([...args, '--max-blob-bytes', '102401'])).toBe(1);
      expect(JSON.parse(log.mock.calls.at(-1)![0]).defects).toEqual([expect.stringContaining('102401 bytes')]);
      expect(runCli(args)).toBe(0);
      expect(JSON.parse(log.mock.calls.at(-1)![0])).toMatchObject({ ok: true, appliedBlobExceptions });
    } finally {
      log.mockRestore();
    }
    const land = (maxBlobBytes?: number) =>
      landReviewed(options, review, '42', { reviewEvidence: prPass(review), maxBlobBytes });
    setLimits({ [file]: 102401 });
    expect(land(999999)).toMatchObject({
      outcome: 'rework_needed', hygieneDefects: [expect.stringContaining('102401 bytes')],
    });
    setLimits({ [file]: 0 });
    expect(land()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('max_blob_bytes_by_path') });
    setLimits({ [file]: 102402 });
    expect(land(NaN)).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('--max-blob-bytes') });
    expect(land(-1)).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('--max-blob-bytes') });
    expect(existsSync(path.join(directory, 'merges'))).toBe(false);
    expect(land()).toMatchObject({ outcome: 'landed', mergedCommit: mergedSha, appliedBlobExceptions });
    expect(readFileSync(path.join(directory, 'merges'), 'utf8')).toBe('attempt\n');
  });

  it('requires a layout report for workflow changes and refuses to merge a verified defect', () => {
    const cwd = options.workingDirectory;
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const baseCommit = git('rev-parse', 'HEAD');
    mkdirSync(path.join(cwd, 'workflow/rules'), { recursive: true });
    writeFileSync(path.join(cwd, 'workflow/AGENTS.md'), '# align\n');
    writeFileSync(path.join(cwd, 'workflow/rules/align.smk'), 'rule bad_name:\n    pass\n');
    git('add', 'workflow');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Add workflow');
    options = { ...options, commit: git('rev-parse', 'HEAD') };
    mockGitHub({
      baseCommit, title: 'Add workflow',
      body: '## Summary\nAdds align.\n\n## Test plan\n- layout\n\nRefs #42',
    });
    const review = capture(options);
    expect(landReviewed(options, review, '42', { reviewEvidence: prPass(review) })).toMatchObject({
      outcome: 'blocked', merged: false, reason: expect.stringContaining('--baseline'),
    });

    const checker = spawnSync('python3', [
      'skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py',
      '--repo-dir', cwd, '--baseline', baseCommit, '--tree', 'HEAD', '--json',
    ], { encoding: 'utf8' });
    expect(checker.status, checker.stderr).toBe(1);
    const reportPath = path.join(directory, 'layout.json');
    const reviewPath = path.join(directory, 'review.json');
    const proofPath = path.join(directory, 'proof.json');
    writeFileSync(proofPath, JSON.stringify(workPass(review.commit)));
    writeFileSync(reportPath, checker.stdout);
    writeFileSync(reviewPath, JSON.stringify(review));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect(runCli(['land', '--worktree', cwd, '--repository', review.repository, '--pr', '12',
        '--base-remote', 'upstream', '--review', reviewPath, '--issue', '42', '--enforce-hygiene',
        '--review-evidence', proofPath, '--layout-report', reportPath])).toBe(1);
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
        outcome: 'rework_needed', merged: false, reason: expect.stringContaining('INVALID_RULE_PREFIX'),
      });
    } finally {
      log.mockRestore();
    }
    expect(existsSync(path.join(directory, 'merges'))).toBe(false);
  });

  it('blocks landReviewed before gh pr merge when enforceHygiene detects cruft, >100KB blobs, or Closes #42', () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: options.workingDirectory, encoding: 'utf-8' }).trim();
    const realBaseCommit = git('rev-parse', 'HEAD');

    const writeRepoFile = (relPath: string, content: string | Buffer) => {
      const full = path.join(options.workingDirectory, relPath);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    };

    writeRepoFile('artifact.pkl', Buffer.alloc(102401));
    writeRepoFile('.git/info/exclude', `/${CONFIG_REL_PATH}\n`);
    writeRepoFile(CONFIG_REL_PATH, JSON.stringify({ pr_hygiene: { max_blob_bytes_by_path: { 'artifact.pkl': 200000 } } }));
    writeRepoFile('payload.dat', Buffer.alloc(102401, 'y'));
    git('add', '-A');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Feature with cruft and large blob');
    options = { ...options, commit: git('rev-parse', 'HEAD') };

    mockGitHub({
      baseCommit: realBaseCommit,
      title: 'Add feature implementation',
      body: '## Summary\nAdds feature.\n\n## Test plan\n- vitest\n\nCloses #42',
    });
    const reviewed = capture(options);
    const blocked = landReviewed(options, reviewed, '42', { reviewEvidence: workPass(reviewed.commit) });

    expect(blocked).toMatchObject({
      outcome: 'rework_needed',
      merged: false,
    });
    const defectsText = 'hygieneDefects' in blocked ? (blocked.hygieneDefects ?? []).join('\n') : '';
    expect(defectsText).toMatch(/Forbidden.*artifact\.pkl/);
    expect(blocked).toMatchObject({ appliedBlobExceptions: [] });
    expect(defectsText).toMatch(/payload\.dat/);
    expect(defectsText).toMatch(/auto-closing/);
    expect(existsSync(path.join(directory, 'merges'))).toBe(false);

    // Clean up cruft/oversized blob and switch to Refs #42 -> merge proceeds
    git('rm', 'artifact.pkl', 'payload.dat');
    writeRepoFile('tests/data/smoke/contracts/s1/ok.parquet', 'PAR1-ok');
    git('add', '-A');
    git('-c', 'user.name=Test User', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      'commit', '-m', 'Clean feature with smoke fixture');
    options = { ...options, commit: git('rev-parse', 'HEAD') };

    mockGitHub({
      baseCommit: realBaseCommit,
      title: 'Add feature implementation',
      body: '## Summary\nAdds feature.\n\n## Test plan\n- vitest\n\nRefs #42',
    });
    const cleanReview = capture(options);
    const cleanup = collectDiffSummary(options.workingDirectory, reviewed.commit, cleanReview.commit);
    expect(cleanup.changedPaths).toContain('artifact.pkl');
    expect(cleanup.blobs.map(({ path }) => path)).toEqual(['tests/data/smoke/contracts/s1/ok.parquet']);
    const landed = landReviewed(options, cleanReview, '42', { reviewEvidence: workPass(cleanReview.commit) });
    expect(landed).toMatchObject({ outcome: 'landed', mergedCommit: mergedSha });
    expect(readFileSync(path.join(directory, 'merges'), 'utf8')).toBe('attempt\n');
  });
});
