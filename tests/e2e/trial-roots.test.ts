import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createTestDir, REPO_ROOT, runPython } from '../support/index.js';

const template = path.join(REPO_ROOT, 'skills/pc-pipeline-snakemake/templates/trial_roots.smk');
const validate = [
  'import runpy, sys',
  'check = runpy.run_path(sys.argv[1])["validate_trial_roots"]',
  'config = dict(processed_dir="trial/processed", results_dir=sys.argv[2], logs_dir="trial/logs")',
  'check(config, "trial", ["official"])',
].join('\n');

it('rejects merged official defaults and symlink aliases before a trial writes results', () => {
  const { dir, cleanup } = createTestDir('trial-roots-');
  try {
    fs.mkdirSync(path.join(dir, 'trial'));
    fs.mkdirSync(path.join(dir, 'official'));
    fs.symlinkSync('../official', path.join(dir, 'trial', 'alias'));
    const check = (resultsDir: string) =>
      runPython('-c', [validate, template, resultsDir], { cwd: dir, timeout: 5_000 });

    expect(check('trial/results').status).toBe(0);
    for (const unsafe of ['official/results', 'trial/alias/results']) {
      const result = check(unsafe);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('results_dir must be inside');
    }
  } finally {
    cleanup();
  }
});
