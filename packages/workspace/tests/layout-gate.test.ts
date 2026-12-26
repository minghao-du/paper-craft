import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { createTestDir, REPO_ROOT, PREPARE_WORKTREE_SCRIPT, runTypeScript } from '../../../tests/support/index.js';
import { git } from '../src/git.js';
import { verifyLayoutGate } from '../src/index.js';

function fixture() {
  const tmp = createTestDir('pc-layout-');
  const dir = tmp.dir;
  git(dir, 'init', '--initial-branch=main');
  const commit = (file: string, content = '') => {
    const dest = path.join(dir, file);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, content);
    git(dir, 'add', '--', file);
    git(dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      '-c', 'commit.gpgsign=false', 'commit', '-m', file);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const reportPath = path.join(dir, 'report.json');
  const check = (scope: ReturnType<typeof verifyLayoutGate>) => {
    const result = spawnSync('python3', [
      path.join(REPO_ROOT, 'skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py'),
      '--repo-dir', dir, '--baseline', scope.baseline_tree!, '--tree', scope.candidate_tree!, '--json',
    ], { encoding: 'utf8', timeout: 5000 });
    expect([0, 1], result.stderr).toContain(result.status);
    fs.writeFileSync(reportPath, result.stdout);
  };
  return { ...tmp, commit, reportPath, check };
}

it('reuses work evidence across docs but checks the merged profile set against the live base', () => {
  const { dir, commit, cleanup, reportPath, check } = fixture();
  try {
    commit('workflow/AGENTS.md');
    commit('workflow/Snakefile');
    git(dir, 'checkout', '-b', 'feature');
    const headCommit = commit('config/profiles/a/config.yaml', 'executor: remote');
    const request = {workingDirectory: dir, baseRef: 'main', headCommit, integration: true, reportPath};
    const scope = verifyLayoutGate({...request, integration: false, reportPath: undefined});
    expect(scope.status).toBe('missing');
    check(scope);
    git(dir, 'checkout', 'main');
    commit('README.md');
    expect(verifyLayoutGate(request).status).toBe('passed');
    const base = commit('config/profiles/b/config.yaml', 'executor: remote');
    const merged = verifyLayoutGate(request);
    expect(merged.status).toBe('missing');
    expect(merged.baseline_tree).toBe(git(dir, 'rev-parse', base + '^{tree}'));
    check(merged);
    expect(verifyLayoutGate(request)).toMatchObject({status: 'rework', reason: expect.stringContaining('MULTIPLE_EXECUTOR_PROFILES')});
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(base);
    expect(fs.existsSync(path.join(dir, 'config/profiles/a'))).toBe(false);
  } finally { cleanup(); }
});

it('accepts unrelated legacy findings only with a complete report and a resolvable comparison', () => {
  const {dir, commit, cleanup, reportPath, check} = fixture();
  try {
    const baseRef = commit('workflow/rules/old.smk', 'rule bad:\n    pass\n');
    const headCommit = commit('workflow/rules/new.smk', 'rule new_ok:\n    pass\n');
    const request = {workingDirectory: dir, baseRef, headCommit, integration: false, reportPath};
    expect(verifyLayoutGate({...request, baseRef: 'unknown'}).status).toBe('blocked');
    expect(verifyLayoutGate({...request, headCommit: baseRef}).status).toBe('not_applicable');
    const cli = () => runTypeScript(PREPARE_WORKTREE_SCRIPT, [
      'layout-gate', '--repo-dir', dir, '--base', baseRef, '--commit', headCommit, '--layout-report', reportPath,
    ], {cwd: dir});
    const first = cli();
    expect(first.status, first.stderr).toBe(1);
    check(JSON.parse(first.stdout));
    const ok = cli();
    expect(ok.status, ok.stdout).toBe(0);
    expect(JSON.parse(ok.stdout).reason).toContain('1 unrelated');
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    for (const broken of [{ok: true}, {modules: null}, {affected_errors: null}, {unrelated_errors: []}, {errors: [{}]}]) {
      fs.writeFileSync(reportPath, JSON.stringify({...report, ...broken}));
      expect(verifyLayoutGate(request).status).toBe('missing');
    }
    const removed = commit('README.md');
    git(dir, 'rm', '-r', 'workflow');
    const deletion = commit('README.md', 'retired');
    for (const ref of ['unknown', removed, deletion]) {
      expect(verifyLayoutGate({...request, headCommit: deletion, baseRef: ref, integration: true}).status).toBe('not_applicable');
    }
    expect(verifyLayoutGate({...request, headCommit: deletion}).status).toBe('not_applicable');
  } finally { cleanup(); }
});
