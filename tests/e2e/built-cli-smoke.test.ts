import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../support/paths.js';

const BUILT_CLIS: ReadonlyArray<{
  name: string;
  distRelPath: string;
  validArgs: string[];
  expectedStdout: RegExp;
  invalidArgs: string[];
}> = [
  {
    name: 'orchestrator cli',
    distRelPath: 'dist/packages/orchestrator/src/cli.js',
    validArgs: ['--help'],
    expectedStdout: /Usage: .* <command>/,
    invalidArgs: ['unknown-cmd'],
  },
  {
    name: 'orchestrator envelope-cli',
    distRelPath: 'dist/packages/orchestrator/src/envelope-cli.js',
    validArgs: ['validate', 'missing-envelope.json'],
    expectedStdout: /^$/,
    invalidArgs: [],
  },
  {
    name: 'workspace cli',
    distRelPath: 'dist/packages/workspace/src/cli.js',
    validArgs: ['prepare', '--help'],
    expectedStdout: /Usage:/,
    invalidArgs: ['bogus'],
  },
  {
    name: 'workspace config subcommand cli',
    distRelPath: 'dist/packages/workspace/src/cli.js',
    validArgs: ['validate', '--help'],
    expectedStdout: /Usage: \/pc-config/,
    invalidArgs: ['validate', '--unknown-flag'],
  },
  {
    name: 'issues cli',
    distRelPath: 'dist/packages/issues/src/cli.js',
    validArgs: ['--help'],
    expectedStdout: /Usage:/,
    invalidArgs: ['inspect'],
  },
  {
    name: 'knowledge cli',
    distRelPath: 'dist/packages/knowledge/src/cli.js',
    validArgs: ['--help'],
    expectedStdout: /Usage:/,
    invalidArgs: ['unknown-cmd'],
  },
  {
    name: 'papers cli',
    distRelPath: 'dist/packages/papers/src/cli.js',
    validArgs: ['--help'],
    expectedStdout: /Usage:/,
    invalidArgs: ['unknown-cmd'],
  },
  {
    name: 'pr-evidence cli',
    distRelPath: 'dist/packages/pr-evidence/src/cli.js',
    validArgs: ['--help'],
    expectedStdout: /Usage: pr-evidence/,
    invalidArgs: ['capture'],
  },
];

function runBuiltNode(distRelPath: string, args: string[]) {
  const entry = path.join(REPO_ROOT, distRelPath);
  expect(fs.existsSync(entry), `Missing built artifact ${distRelPath}; run pnpm run build first`).toBe(true);
  return spawnSync(process.execPath, [entry, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

describe('built dist CLI smokes (plain node, no tsx)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  for (const spec of BUILT_CLIS) {
    it(`${spec.name} runs from built dist/ and fails non-zero on invalid args`, () => {
      if (spec.name !== 'orchestrator envelope-cli') {
        const ok = runBuiltNode(spec.distRelPath, spec.validArgs);
        expect(ok.status, ok.stderr).toBe(0);
        expect(ok.stdout).toMatch(spec.expectedStdout);
      }

      const bad = runBuiltNode(spec.distRelPath, spec.invalidArgs);
      expect(bad.status).not.toBe(0);
    });
  }

  it('packages a reproducible runtime that starts outside the repository without npm dependencies', () => {
    const first = runBuiltNode('scripts/package-runtime.mjs', []);
    expect(first.status, first.stderr).toBe(0);
    const { directory, digest } = JSON.parse(first.stdout) as { directory: string; digest: string };
    expect(runBuiltNode('scripts/package-runtime.mjs', []).stdout).toBe(first.stdout);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-standalone-'));
    tempDirs.push(tmp);
    fs.cpSync(directory, tmp, { recursive: true });
    const checksums = fs.readFileSync(path.join(tmp, 'SHA256SUMS'), 'utf8');
    expect(createHash('sha256').update(checksums).digest('hex')).toBe(digest);
    for (const line of checksums.trim().split('\n')) {
      const [expected, name] = line.split('  ');
      expect(createHash('sha256').update(fs.readFileSync(path.join(tmp, name))).digest('hex')).toBe(expected);
    }
    const result = spawnSync(process.execPath, [
      'cli.mjs', 'begin', '--repo-dir', tmp, '--primary', tmp, '--pixi', '/unused',
    ], { cwd: tmp, env: { PATH: '' }, encoding: 'utf8', timeout: 5000 });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ state: 'draining' });
  });

  it('built orchestrator init resolves DEFAULT_WORKFLOW_PATH and DEFAULT_RECEIPT_TEMPLATE from dist/', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-built-smoke-')));
    tempDirs.push(tmp);
    const receiptRoot = path.join(tmp, 'receipts');
    const res = runBuiltNode('dist/packages/orchestrator/src/cli.js', [
      'init',
      '--receipt-root',
      receiptRoot,
      '--root-issue',
      '42',
    ]);
    expect(res.status, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { root_issue_id: string; workflow: string };
    expect(parsed.root_issue_id).toBe('42');
    expect(fs.existsSync(path.join(receiptRoot, 'state.json'))).toBe(true);

    const envPath = path.join(tmp, 'envelope.json');
    fs.writeFileSync(
      envPath,
      JSON.stringify({
        schema_version: '1.0',
        task: {
          logical_stage: 'stage_1_plan',
          step_index: 1,
          attempt: 1,
          root_issue_id: '42',
          current_issue_id: '42',
        },
        provider: { type: 'skill', target: 'pc-issue-plan', args: [] },
        environment: {
          working_directory: tmp,
          repository: 'owner/repo',
          base_branch: 'main',
          branch: null,
          commit: null,
        },
        inputs: {
          objective: 'Smoke validate built envelope CLI',
          scope: 'smoke',
          acceptance_criteria: [],
          predecessor_receipts: [],
          parameters: {},
        },
        contract: { receipt_path: path.join(tmp, 'receipt.md') },
        budgets: {
          delivery_attempts_used: 0,
          delivery_attempts_max: 3,
          replans_used: 0,
          replans_max: 2,
        },
      }),
    );
    const val = runBuiltNode('dist/packages/orchestrator/src/envelope-cli.js', ['validate', envPath]);
    expect(val.status, val.stderr).toBe(0);
    expect(val.stdout).toContain('Valid envelope:');
  });
});
