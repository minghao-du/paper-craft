import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestDir, REPO_ROOT } from '../support/index.js';

const CHECKER_SCRIPT = path.join(
  REPO_ROOT,
  'skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py',
);

interface LayoutFinding {
  code: string;
  path: string;
  message: string;
}

interface LayoutReport {
  ok: boolean;
  repo_dir: string;
  modules: string[];
  errors: LayoutFinding[];
  warnings: LayoutFinding[];
  new_errors?: LayoutFinding[];
  affected_errors?: LayoutFinding[];
  unrelated_errors?: LayoutFinding[];
}

function writeFile(root: string, relPath: string, content: string | Buffer = ''): void {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

function runChecker(
  repoDir: string,
  opts: { json?: boolean; args?: string[] } = { json: true },
): { status: number | null; stdout: string; stderr: string; report?: LayoutReport } {
  const args = [CHECKER_SCRIPT, '--repo-dir', repoDir, ...(opts.args ?? [])];
  if (opts.json !== false) {
    args.push('--json');
  }
  const result = spawnSync('python3', args, { encoding: 'utf8', timeout: 5_000 });
  if (result.error) throw result.error;
  const parsed =
    opts.json !== false ? (JSON.parse(result.stdout) as LayoutReport) : undefined;
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    report: parsed,
  };
}

function scaffoldValidRepo(root: string): void {
  writeFile(root, 'workflow/Snakefile', 'rule all:\n    input: []\n');
  writeFile(
    root,
    'workflow/AGENTS.md',
    [
      '# Workflow Modules',
      '',
      '- `align`',
      '- `feature_selection`',
      '- `g2p/finemap`',
      '- `g2p/susie`',
    ].join('\n'),
  );
  writeFile(root, 'workflow/rules/_contracts.smk', 'SAMPLES = ["S1"]\n');
  writeFile(
    root,
    'workflow/rules/align.smk',
    'rule align:\n    pass\n\ncheckpoint align_check:\n    pass\n',
  );
  writeFile(root, 'workflow/rules/feature_selection.smk', 'rule feature_selection_rank:\n    pass\n');
  writeFile(root, 'workflow/rules/g2p/susie.smk', 'rule g2p_susie_fit:\n    pass\n\nrule g2p__susie:\n    pass\n');
  writeFile(root, 'workflow/rules/g2p/finemap.smk', 'rule g2p_finemap:\n    pass\n');

  writeFile(root, 'workflow/scripts/align/map_reads.py', 'print("ok")\n');
  writeFile(root, 'workflow/scripts/feature_selection/rank.py', 'print("ok")\n');
  writeFile(root, 'workflow/scripts/g2p/susie/run_susie.py', 'print("ok")\n');
  writeFile(root, 'workflow/scripts/g2p/susie/__pycache__/run_susie.cpython-311.pyc', 'pyc');
  writeFile(root, 'workflow/scripts/g2p/finemap/run_finemap.py', 'print("ok")\n');

  writeFile(root, 'src/mypkg/__init__.py', '');
  writeFile(root, 'src/mypkg/core.py', 'VALUE = 1\n');

  writeFile(root, 'tests/align/test_align.py', 'def test_ok(): pass\n');
  writeFile(root, 'tests/g2p/susie/test_susie.py', 'def test_ok(): pass\n');
  writeFile(root, 'tests/data/smoke/raw/reads.fq', '@r1\nACGT\n+\nIIII\n');
  writeFile(root, 'tests/data/smoke/contracts/expected.tsv', 'sample\tstatus\nS1\tok\n');

  writeFile(root, 'data/AGENTS.md', '# Raw Data\nRead-only inputs.\n');

  writeFile(
    root,
    'config/config.yaml',
    [
      '# Production configuration',
      'processed_dir: processed',
      'results_dir: results',
      'logs_dir: logs',
      'reference_hint: "data/processed/legacy_note.txt" # processed/ignored_comment',
    ].join('\n'),
  );
  writeFile(
    root,
    'config/test.yaml',
    [
      'processed_dir: processed/smoke',
      'results_dir: results/smoke',
      'logs_dir: logs/smoke',
    ].join('\n'),
  );
  writeFile(
    root,
    'config/profiles/slurm/config.yaml',
    'executor: slurm\ndefault-threads: 1\n',
  );
  writeFile(
    root,
    'config/profiles/slurm/controller.sbatch',
    '#!/usr/bin/env bash\n#SBATCH --cpus-per-task=1\n',
  );
  writeFile(root, 'config/profiles/local/config.yaml', 'executor: local\n');

  writeFile(root, 'processed/align/s1.bam', 'bam');
  writeFile(root, 'processed/g2p/susie/fit.tsv', 'tsv');
  writeFile(root, 'processed/smoke/align/s1.bam', 'smoke');
  writeFile(root, 'results/g2p/finemap/summary.tsv', 'summary');
  writeFile(root, 'results/smoke/g2p/summary.tsv', 'smoke');
  writeFile(root, 'logs/align/s1.log', 'log');
  writeFile(root, 'logs/g2p/susie/s1.log', 'log');
  writeFile(root, 'logs/smoke/align/s1.log', 'smoke');
}

describe('check_pipeline_layout.py', () => {
  it('distinguishes touched debt and new violations on pinned source trees from unrelated or local state', () => {
    const fixture = createTestDir();
    try {
      const root = fixture.dir;
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000 }).trim();
      git('init', '-q');
      scaffoldValidRepo(root);
      const rule = 'workflow/rules/align.smk';
      const profile = 'config/profiles/second/config.yaml';
      writeFile(root, rule, 'rule old_name:\n    pass\n');
      writeFile(root, profile, 'executor: slurm\njobs: 4\n');
      writeFile(root, 'config/test-other.yaml');
      writeFile(root, 'processed/01_generated/info');
      fs.symlinkSync('../processed', path.join(root, 'workflow', 'linked'));
      git('add', 'workflow', 'config', 'processed');
      const baseline = git('write-tree');
      writeFile(root, rule, '\nrule old_name:\n    pass\ncheckpoint new_name:\n    pass\n');
      writeFile(root, profile, 'executor: slurm\njobs: 8\n');
      git('add', rule, profile);
      const candidate = git('write-tree');
      writeFile(root, 'workflow/scripts/__init__.py');
      const pinned = runChecker(root, { args: ['--tree', candidate, '--baseline', baseline] });
      expect(pinned.status).toBe(1);
      expect(pinned.report).toMatchObject({
        candidate_tree: candidate,
        baseline_tree: baseline,
        new_errors: [{ code: 'INVALID_RULE_PREFIX', message: expect.stringContaining('new_name') }],
        affected_errors: [
          { code: 'MULTIPLE_SLURM_PROFILES' },
          { code: 'INVALID_RULE_PREFIX', message: expect.stringContaining('old_name') },
        ],
        unrelated_errors: [{ code: 'MULTIPLE_TEST_CONFIGS' }],
      });
      const working = runChecker(root, { args: ['--source-only', '--baseline', baseline] });
      expect(working.report?.new_errors?.map(({ code }) => code)).toEqual(
        expect.arrayContaining(['FORBIDDEN_WORKFLOW_INIT_PY', 'INVALID_RULE_PREFIX']),
      );
      expect(working.report?.errors).toHaveLength(5);
    } finally {
      fixture.cleanup();
    }
  });

  it('checks transferred sources without Git and rejects a stale or incomplete transfer', () => {
    const fixture = createTestDir();
    try {
      const repo = path.join(fixture.dir, 'checkout');
      const snapshot = path.join(fixture.dir, 'transfer');
      writeFile(repo, 'workflow/rules/align.smk', 'rule align_ok:\n    pass\n');
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 5000 }).trim();
      git('init', '-q');
      git('add', 'workflow');
      const baseline = git('write-tree');
      writeFile(repo, 'workflow/rules/align.smk', 'rule invalid:\n    pass\n');
      git('add', 'workflow');
      const candidate = git('write-tree');
      const args = ['--tree', candidate, '--baseline', baseline];
      const local = runChecker(repo, { args });
      expect(runChecker(repo, { json: false, args: [...args, '--export-sources', snapshot] }).status).toBe(0);
      expect(fs.existsSync(path.join(snapshot, '.git'))).toBe(false);
      const remote = runChecker(snapshot, { args: ['--snapshot', snapshot] });
      expect(remote.status).toBe(1);
      expect(remote.report).toEqual({ ...local.report, repo_dir: fs.realpathSync(snapshot) });
      writeFile(snapshot, 'candidate/workflow/rules/align.smk', '');
      const bad = runChecker(snapshot, { json: false, args: ['--snapshot', snapshot] });
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain('changed candidate source snapshot');
    } finally {
      fixture.cleanup();
    }
  });

  it('passes a valid 1-level + 2-level isomorphic Snakemake layout', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      const jsonRun = runChecker(fixture.dir, { json: true });
      expect(jsonRun.status).toBe(0);
      expect(jsonRun.report).toMatchObject({
        ok: true,
        repo_dir: fixture.dir,
        modules: ['align', 'feature_selection', 'g2p/finemap', 'g2p/susie'],
        errors: [],
        warnings: [],
      });

      const humanRun = runChecker(fixture.dir, { json: false });
      expect(humanRun.status).toBe(0);
      expect(humanRun.stdout).toContain('Snakemake layout check: OK');
      expect(humanRun.stdout).toContain('g2p/susie');
    } finally {
      fixture.cleanup();
    }
  });

  it('rejects forbidden top-level and workflow paths', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      writeFile(fixture.dir, 'resources/ref.fa', '>chr1\nACGT\n');
      writeFile(fixture.dir, 'workflow/report/summary.rst', 'report');
      writeFile(fixture.dir, 'workflow/rules/common.smk', 'def helper(): pass\n');
      writeFile(fixture.dir, 'workflow/scripts/__init__.py', '');

      const res = runChecker(fixture.dir);
      expect(res.status).toBe(1);
      expect(res.report?.ok).toBe(false);
      const codes = new Set(res.report?.errors.map((e) => e.code));
      expect(codes.has('FORBIDDEN_RESOURCES_DIR')).toBe(true);
      expect(codes.has('FORBIDDEN_WORKFLOW_REPORT')).toBe(true);
      expect(codes.has('FORBIDDEN_COMMON_SMK')).toBe(true);
      expect(codes.has('FORBIDDEN_WORKFLOW_INIT_PY')).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  it('enforces unnumbered module hierarchy, depth limits, and plane isomorphism', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      writeFile(fixture.dir, 'workflow/rules/01_preprocess.smk', 'rule 01_preprocess:\n    pass\n');
      writeFile(fixture.dir, 'workflow/rules/g2p.smk', 'rule g2p:\n    pass\n');
      writeFile(fixture.dir, 'workflow/rules/deep/sub/leaf.smk', 'rule deep_sub_leaf:\n    pass\n');
      writeFile(fixture.dir, 'workflow/scripts/feature_selection/prepared_data/foo.py', 'pass\n');
      writeFile(fixture.dir, 'workflow/scripts/g2p/susie/helpers/foo.py', 'pass\n');
      writeFile(fixture.dir, 'processed/g2p/loose.tsv', 'bad\n');
      writeFile(fixture.dir, 'processed/02_stage/out.tsv', 'bad\n');

      const res = runChecker(fixture.dir);
      expect(res.status).toBe(1);
      const errors = res.report?.errors ?? [];
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'NUMERIC_PREFIX', path: 'workflow/rules/01_preprocess.smk' }),
          expect.objectContaining({ code: 'NUMERIC_PREFIX', path: 'processed/02_stage' }),
          expect.objectContaining({ code: 'MIXED_MODULE_DEPTH', path: 'workflow/rules/g2p.smk' }),
          expect.objectContaining({ code: 'MIXED_MODULE_DEPTH', path: 'processed/g2p/loose.tsv' }),
          expect.objectContaining({ code: 'MAX_DEPTH_EXCEEDED', path: 'workflow/rules/deep/sub/leaf.smk' }),
          expect.objectContaining({
            code: 'FORBIDDEN_SCRIPT_SUBFOLDER',
            path: 'workflow/scripts/feature_selection/prepared_data',
          }),
          expect.objectContaining({
            code: 'FORBIDDEN_SCRIPT_SUBFOLDER',
            path: 'workflow/scripts/g2p/susie/helpers',
          }),
        ]),
      );
    } finally {
      fixture.cleanup();
    }
  });

  it('rejects rules and checkpoints with invalid module prefixes', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      writeFile(
        fixture.dir,
        'workflow/rules/g2p/susie.smk',
        'rule fit_model:\n    pass\n\ncheckpoint bad_ckpt:\n    pass\n',
      );
      writeFile(fixture.dir, 'workflow/rules/align.smk', 'rule map_reads:\n    pass\n');

      const res = runChecker(fixture.dir);
      expect(res.status).toBe(1);
      const prefixErrors = (res.report?.errors ?? []).filter(
        (e) => e.code === 'INVALID_RULE_PREFIX',
      );
      expect(prefixErrors).toHaveLength(3);
      expect(prefixErrors.map((e) => e.path)).toEqual([
        'workflow/rules/align.smk',
        'workflow/rules/g2p/susie.smk',
        'workflow/rules/g2p/susie.smk',
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  it('catches config path leakage, duplicate test/slurm configs, and standalone sbatch scripts', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      writeFile(
        fixture.dir,
        'config/config.yaml',
        [
          'processed_dir: processed',
          'g2p:',
          '  cached_fit: processed/g2p/foo.csv',
        ].join('\n'),
      );
      writeFile(
        fixture.dir,
        'config/test.yaml',
        [
          'processed_dir: processed/smoke',
          'results_dir: results/smoke',
          'logs_dir: logs/smoke',
          'bad_out: results/qc/summary.tsv',
        ].join('\n'),
      );
      writeFile(fixture.dir, 'config/test-fast.yaml', 'processed_dir: processed/smoke\n');
      writeFile(fixture.dir, 'config/profiles/gpu-slurm/config.yaml', 'executor: local\n');
      writeFile(fixture.dir, 'submit_all.sbatch', '#!/bin/bash\n');
      // Ignored virtualenv sbatch must not trigger an error.
      writeFile(fixture.dir, '.venv/ignored.sbatch', '#!/bin/bash\n');

      const res = runChecker(fixture.dir);
      expect(res.status).toBe(1);
      const errors = res.report?.errors ?? [];
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'CONFIG_PATH_LEAKAGE', path: 'config/config.yaml' }),
          expect.objectContaining({ code: 'CONFIG_PATH_LEAKAGE', path: 'config/test.yaml' }),
          expect.objectContaining({ code: 'MULTIPLE_TEST_CONFIGS', path: 'config/test-fast.yaml' }),
          expect.objectContaining({ code: 'MULTIPLE_SLURM_PROFILES', path: 'config/profiles' }),
          expect.objectContaining({ code: 'FORBIDDEN_SBATCH_SCRIPT', path: 'submit_all.sbatch' }),
        ]),
      );
      expect(errors.some((e) => e.path === '.venv/ignored.sbatch')).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it('catches missing or incomplete workflow/AGENTS.md and oversized or archive smoke fixtures', () => {
    const fixture = createTestDir();
    try {
      scaffoldValidRepo(fixture.dir);
      writeFile(fixture.dir, 'workflow/AGENTS.md', '# Workflow Modules\n\n- `align`\n');
      writeFile(fixture.dir, 'tests/data/smoke/raw/huge.tsv', Buffer.alloc(51_201, 'a'));
      writeFile(fixture.dir, 'tests/data/smoke/raw/reads.fq.gz', 'gz');
      writeFile(fixture.dir, 'tests/data/smoke/contracts/model.pkl', 'pkl');

      const res = runChecker(fixture.dir);
      expect(res.status).toBe(1);
      const errors = res.report?.errors ?? [];
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'UNREGISTERED_STAGE_IN_WORKFLOW_AGENTS',
            path: 'workflow/AGENTS.md',
            message: expect.stringContaining('g2p/susie'),
          }),
          expect.objectContaining({
            code: 'OVERSIZED_OR_ARCHIVE_SMOKE_FIXTURE',
            path: 'tests/data/smoke/raw/huge.tsv',
          }),
          expect.objectContaining({
            code: 'OVERSIZED_OR_ARCHIVE_SMOKE_FIXTURE',
            path: 'tests/data/smoke/raw/reads.fq.gz',
          }),
          expect.objectContaining({
            code: 'OVERSIZED_OR_ARCHIVE_SMOKE_FIXTURE',
            path: 'tests/data/smoke/contracts/model.pkl',
          }),
        ]),
      );

      fs.unlinkSync(path.join(fixture.dir, 'workflow/AGENTS.md'));
      const missingAgentsRun = runChecker(fixture.dir);
      expect(missingAgentsRun.status).toBe(1);
      expect(missingAgentsRun.report?.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'MISSING_WORKFLOW_AGENTS',
            path: 'workflow/AGENTS.md',
          }),
        ]),
      );
    } finally {
      fixture.cleanup();
    }
  });
});
