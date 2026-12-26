/**
 * E2E tests for Issue #38: Project Workspace Configuration & Worktree Preparation.
 *
 * Verifies:
 * 1. Normal project default config — temporary repo with only origin, init config with defaults,
 *    prepare-worktree creates worktree in default container using config without repetitive environment parameters.
 * 2. Missing/invalid config error handling — clear explanation, guidance to init, no worktree created.
 * 3. Custom container specification and receipt persistence outside disposable worktrees.
 */

import { passingReview } from '../support/review.js';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolvePath } from '../../packages/workspace/src/git.js';
import {
  createTestDir,
  writeManualWorkflow,
  runLifecycleKernelCli,
  runDispatchTaskCli,
  runWorkspaceConfigCli,
  type TaskInputEnvelope,
} from './helpers.js';

describe('Issue #38: Workspace Config E2E', () => {
  let testEnv: { dir: string; cleanup: () => void };

  beforeEach(() => {
    testEnv = createTestDir('issue-38-workspace-config-');
  });

  afterEach(() => {
    testEnv.cleanup();
  });

  function git(cwd: string, ...args: string[]): string {
    const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
    if (res.status !== 0) {
      throw new Error(`git command failed (${args.join(' ')}):\n${res.stderr}`);
    }
    return (res.stdout ?? '').trim();
  }

  function setupGitRepo(repoName = 'my-project'): { repoDir: string; originBare: string } {
    const root = testEnv.dir;
    const originBare = path.join(root, 'demo-repo.git');
    const repoDir = path.join(root, repoName);

    fs.mkdirSync(repoDir, { recursive: true });

    // Initialize origin bare repo
    git(root, 'init', '--bare', '--initial-branch=main', 'demo-repo.git');

    // Initialize local repo
    git(repoDir, 'init', '--initial-branch=main');
    git(repoDir, 'config', 'user.name', 'E2E Tester');
    git(repoDir, 'config', 'user.email', 'tester@example.com');
    git(repoDir, 'config', 'commit.gpgsign', 'false');

    // Add .gitignore ignoring .paper-craft/, data, and results (without trailing slash so Git ignores symlinks)
    fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\ndata\nresults\n', 'utf-8');
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Test Project\n', 'utf-8');
    git(repoDir, 'add', '.gitignore', 'README.md');
    git(repoDir, 'commit', '-m', 'Initial commit');

    // Add origin remote pointing to local bare repository and push main
    git(repoDir, 'remote', 'add', 'origin', originBare);
    git(repoDir, 'push', 'origin', 'main');

    return { repoDir, originBare };
  }

  function setupForkGitRepo(repoName = 'fork-project'): {
    repoDir: string;
    originBare: string;
    upstreamBare: string;
    upstreamHeadSha: string;
  } {
    const root = testEnv.dir;
    const originBare = path.join(root, 'origin-fork.git');
    const upstreamBare = path.join(root, 'upstream-mainline.git');
    const repoDir = path.join(root, repoName);
    const tempUpstreamDir = path.join(root, 'temp-upstream');

    fs.mkdirSync(repoDir, { recursive: true });

    // Initialize upstream bare repo and seed with unique commit
    git(root, 'init', '--bare', '--initial-branch=main', 'upstream-mainline.git');
    git(root, 'clone', upstreamBare, 'temp-upstream');
    git(tempUpstreamDir, 'config', 'user.name', 'Upstream Dev');
    git(tempUpstreamDir, 'config', 'user.email', 'upstream@example.com');
    git(tempUpstreamDir, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(tempUpstreamDir, 'UPSTREAM_FEATURE.md'), '# Mainline Feature\n', 'utf-8');
    git(tempUpstreamDir, 'add', 'UPSTREAM_FEATURE.md');
    git(tempUpstreamDir, 'commit', '-m', 'Add upstream mainline feature');
    git(tempUpstreamDir, 'push', 'origin', 'main');
    const upstreamHeadSha = git(tempUpstreamDir, 'rev-parse', 'HEAD');

    // Initialize origin bare repo (fork)
    git(root, 'init', '--bare', '--initial-branch=main', 'origin-fork.git');

    // Initialize local repo (the fork checkout)
    git(repoDir, 'init', '--initial-branch=main');
    git(repoDir, 'config', 'user.name', 'Fork Tester');
    git(repoDir, 'config', 'user.email', 'fork@example.com');
    git(repoDir, 'config', 'commit.gpgsign', 'false');

    fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n', 'utf-8');
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Fork Project\n', 'utf-8');
    git(repoDir, 'add', '.gitignore', 'README.md');
    git(repoDir, 'commit', '-m', 'Initial fork commit');

    // Add origin remote pointing to fork bare repository and push
    git(repoDir, 'remote', 'add', 'origin', originBare);
    git(repoDir, 'push', 'origin', 'main');

    // Add upstream remote pointing to upstream bare repository
    git(repoDir, 'remote', 'add', 'upstream', upstreamBare);

    return { repoDir, originBare, upstreamBare, upstreamHeadSha };
  }

  it('Test 1: Normal project default config and automated dispatch worktree preparation with shared_paths', () => {
    const { repoDir } = setupGitRepo('normal-project');
    const headSha = git(repoDir, 'rev-parse', 'HEAD');

    // 1. Initialize workspace configuration with defaults
    const initRes = runWorkspaceConfigCli([
      'init',
      '--repo-dir', repoDir,
      '--delivery-target', 'paper-craft/demo-repo',
      '--defaults',
    ]);
    expect(initRes.status).toBe(0);

    const configPath = path.join(repoDir, '.paper-craft', 'workspace-config.json');
    expect(fs.existsSync(configPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    expect(config.schema_version).toBe('1.0');
    expect(config.delivery_target).toBe('paper-craft/demo-repo');
    expect(config.base_remote).toBe('origin');
    expect(config.push_remote).toBe('origin');
    expect(config.base_branch).toBe('main');
    expect(config.worktree_container).toBe('../project-worktrees');

    // Configure shared_paths & output_paths and seed ignored shared asset in primary checkout
    config.shared_paths = ['data'];
    config.output_paths = ['results'];
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'data', 'shared.txt'), 'shared-dataset-v1\n', 'utf-8');

    // 2. Dispatch stage_2_work directly without workspace_prepare or explicit workdir
    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-38');
    const initKernelRes = runLifecycleKernelCli([
      'init',
      '--receipt-root', receiptRoot,
      '--root-issue', '38',
      '--workflow', writeManualWorkflow(testEnv.dir),
      '--repo-dir', repoDir,
    ]);
    expect(initKernelRes.status, initKernelRes.stderr).toBe(0);

    const dispatchRes = runDispatchTaskCli(receiptRoot, {
      stage: 'stage_2_work',
      objective: 'Implement Issue #38',
    });
    expect(dispatchRes.status, dispatchRes.stderr).toBe(0);

    const dispatchOut = JSON.parse(dispatchRes.stdout);
    const envelopePath = path.join(receiptRoot, '01-input.json');
    const envelope: TaskInputEnvelope = JSON.parse(fs.readFileSync(envelopePath, 'utf-8'));
    const expectedWorktree = resolvePath(path.resolve(repoDir, '../project-worktrees/issue-38'));

    expect(envelope.environment.repository).toBe('paper-craft/demo-repo');
    expect(envelope.environment.base_branch).toBe('main');
    expect(envelope.environment.working_directory).toBe(expectedWorktree);
    expect(envelope.environment.branch).toBe('issue-38');
    expect(envelope.environment.commit).toBe(headSha);

    expect(fs.existsSync(expectedWorktree)).toBe(true);
    expect(git(expectedWorktree, 'branch', '--show-current')).toBe('issue-38');
    expect(git(expectedWorktree, 'rev-parse', 'HEAD')).toBe(headSha);

    // shared_paths linked into worktree
    const linkedData = path.join(expectedWorktree, 'data');
    expect(fs.lstatSync(linkedData).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(linkedData, 'shared.txt'), 'utf-8')).toBe('shared-dataset-v1\n');

    // output_paths auto-created in primary checkout and writes live from feature worktree
    const primaryResultsDir = path.join(repoDir, 'results');
    const linkedResults = path.join(expectedWorktree, 'results');
    expect(fs.existsSync(primaryResultsDir)).toBe(true);
    expect(fs.lstatSync(linkedResults).isSymbolicLink()).toBe(true);
    fs.writeFileSync(path.join(linkedResults, 'out.tsv'), 'metric\t1\n', 'utf-8');
    expect(fs.readFileSync(path.join(primaryResultsDir, 'out.tsv'), 'utf-8')).toBe('metric\t1\n');

    // state.json records prepared_workspaces and envelope/receipt paths remain outside disposable worktree
    const state = JSON.parse(fs.readFileSync(path.join(receiptRoot, 'state.json'), 'utf-8'));
    expect(state.prepared_workspaces).toEqual([
      {
        step_index: 1,
        stage: 'stage_2_work',
        issue_id: '38',
        kind: 'fresh_feature_branch',
        worktree: expectedWorktree,
        branch: 'issue-38',
        commit: headSha,
        created: true,
      },
    ]);
    expect(dispatchOut.receipt_path.startsWith(receiptRoot)).toBe(true);
  }, 20000);

  it('Test 2: Missing or invalid config error handling and blocker protection', () => {
    const { repoDir } = setupGitRepo('unconfigured-project');
    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-99');
    fs.mkdirSync(receiptRoot, { recursive: true });

    // 1. Missing config check via config.py validate
    const checkMissing = runWorkspaceConfigCli(['validate', '--repo-dir', repoDir]);
    expect(checkMissing.status).not.toBe(0);
    expect(checkMissing.stderr).toContain('/pc-config');
    expect(checkMissing.stderr.toLowerCase()).toContain('missing');

    // Lifecycle kernel initialization with --require-config must fail when config is missing
    const initFail = runLifecycleKernelCli([
      'init',
      '--receipt-root', receiptRoot,
      '--root-issue', '99',
      '--require-config',
      '--repo-dir', repoDir,
    ]);
    expect(initFail.status).not.toBe(0);
    expect(initFail.stderr).toContain('/pc-config');

    // Ensure no task worktree was created anywhere in testEnv
    const potentialWorktree = path.join(testEnv.dir, 'project-worktrees');
    expect(fs.existsSync(potentialWorktree)).toBe(false);

    // 2. Corrupted config JSON
    const cfgDir = path.join(repoDir, '.paper-craft');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'workspace-config.json'), '{corrupt-json', 'utf-8');

    const checkCorrupted = runWorkspaceConfigCli(['validate', '--repo-dir', repoDir]);
    expect(checkCorrupted.status).not.toBe(0);
    expect(checkCorrupted.stderr.toLowerCase()).toContain('invalid');

    // 3. Incomplete config (missing required fields)
    fs.writeFileSync(
      path.join(cfgDir, 'workspace-config.json'),
      JSON.stringify({ schema_version: '1.0', delivery_target: 'foo/bar' }),
      'utf-8',
    );
    const checkIncomplete = runWorkspaceConfigCli(['validate', '--repo-dir', repoDir]);
    expect(checkIncomplete.status).not.toBe(0);
    expect(checkIncomplete.stderr).toContain('base_remote');

    // Still no worktree created
    expect(fs.existsSync(potentialWorktree)).toBe(false);
  }, 20000);

  it('Test 3: Custom worktree container resolution via dispatch', () => {
    const { repoDir } = setupGitRepo('custom-container-project');
    const headSha = git(repoDir, 'rev-parse', 'HEAD');

    // Initialize with custom container path
    const initRes = runWorkspaceConfigCli([
      'init',
      '--repo-dir', repoDir,
      '--worktree-container', '../custom-dev-worktrees',
      '--defaults',
    ]);
    expect(initRes.status).toBe(0);

    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-50');
    runLifecycleKernelCli([
      'init',
      '--receipt-root', receiptRoot,
      '--root-issue', '50',
      '--workflow', writeManualWorkflow(testEnv.dir),
      '--repo-dir', repoDir,
    ]);
    const dispatchRes = runDispatchTaskCli(receiptRoot, {
      stage: 'stage_2_work',
      objective: 'Custom container test',
    });
    expect(dispatchRes.status, dispatchRes.stderr).toBe(0);
    const envelopePath = path.join(receiptRoot, '01-input.json');
    const envelope: TaskInputEnvelope = JSON.parse(fs.readFileSync(envelopePath, 'utf-8'));

    const expectedWorktree = resolvePath(path.resolve(repoDir, '../custom-dev-worktrees/issue-50'));
    expect(envelope.environment.working_directory).toBe(expectedWorktree);
    expect(envelope.environment.branch).toBe('issue-50');
    expect(envelope.environment.commit).toBe(headSha);
    expect(fs.existsSync(expectedWorktree)).toBe(true);

    const state = JSON.parse(fs.readFileSync(path.join(receiptRoot, 'state.json'), 'utf-8'));
    expect(state.prepared_workspaces).toEqual([
      expect.objectContaining({
        step_index: 1,
        stage: 'stage_2_work',
        issue_id: '50',
        kind: 'fresh_feature_branch',
        worktree: expectedWorktree,
        branch: 'issue-50',
        commit: headSha,
        created: true,
      }),
    ]);
  }, 20000);

  it('Test 4: Fork project with distinct baseline, push, and delivery targets and custom container directory via dispatch', () => {
    const { repoDir, upstreamHeadSha } = setupForkGitRepo('fork-repo');

    // 1. Initialize workspace config with fork configuration
    const initRes = runWorkspaceConfigCli([
      'init',
      '--repo-dir', repoDir,
      '--delivery-target', 'paper-craft-upstream/demo-repo',
      '--base-remote', 'upstream',
      '--push-remote', 'origin',
      '--base-branch', 'main',
      '--worktree-container', '../custom-fork-worktrees',
      '--defaults',
    ]);
    expect(initRes.status).toBe(0);

    const configPath = path.join(repoDir, '.paper-craft', 'workspace-config.json');
    expect(fs.existsSync(configPath)).toBe(true);

    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    expect(config.delivery_target).toBe('paper-craft-upstream/demo-repo');
    expect(config.base_remote).toBe('upstream');
    expect(config.push_remote).toBe('origin');
    expect(config.base_branch).toBe('main');
    expect(config.worktree_container).toBe('../custom-fork-worktrees');

    // 2. Dispatch stage_2_work via lifecycle kernel without explicit workdir
    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-39');
    runLifecycleKernelCli([
      'init',
      '--receipt-root', receiptRoot,
      '--root-issue', '39',
      '--workflow', writeManualWorkflow(testEnv.dir),
      '--repo-dir', repoDir,
    ]);
    const dispatchRes = runDispatchTaskCli(receiptRoot, {
      stage: 'stage_2_work',
      objective: 'Implement fork issue #39',
    });
    expect(dispatchRes.status, dispatchRes.stderr).toBe(0);
    const envelopePath = path.join(receiptRoot, '01-input.json');

    const expectedWorktree = resolvePath(path.resolve(repoDir, '../custom-fork-worktrees/issue-39'));
    const envelope: TaskInputEnvelope = JSON.parse(fs.readFileSync(envelopePath, 'utf-8'));
    expect(envelope.environment.repository).toBe('paper-craft-upstream/demo-repo');
    expect(envelope.environment.base_branch).toBe('main');
    expect(envelope.environment.working_directory).toBe(expectedWorktree);
    expect(envelope.environment.branch).toBe('issue-39');
    expect(envelope.environment.commit).toBe(upstreamHeadSha);
    expect(envelope.inputs.parameters?.delivery_target).toBe('paper-craft-upstream/demo-repo');
    expect(envelope.inputs.parameters?.base_remote).toBe('upstream');
    expect(envelope.inputs.parameters?.push_remote).toBe('origin');
    expect(envelope.inputs.parameters?.worktree_container).toBe('../custom-fork-worktrees');

    // Assert worktree is in custom container directory and matches upstream HEAD
    expect(fs.existsSync(expectedWorktree)).toBe(true);
    expect(fs.existsSync(path.join(expectedWorktree, 'UPSTREAM_FEATURE.md'))).toBe(true);
    const worktreeHead = git(expectedWorktree, 'rev-parse', 'HEAD');
    expect(worktreeHead).toBe(upstreamHeadSha);

    const state = JSON.parse(fs.readFileSync(path.join(receiptRoot, 'state.json'), 'utf-8'));
    expect(state.prepared_workspaces).toEqual([
      expect.objectContaining({
        step_index: 1,
        stage: 'stage_2_work',
        issue_id: '39',
        kind: 'fresh_feature_branch',
        worktree: expectedWorktree,
        branch: 'issue-39',
        commit: upstreamHeadSha,
        created: true,
      }),
    ]);
  }, 20000);

  it('Test 5: Orchestrator-dispatched Stage 3 detached verification workspace preparation', () => {
    const { repoDir } = setupGitRepo('detached-verify-project');
    const headSha = git(repoDir, 'rev-parse', 'HEAD');

    const initCfgRes = runWorkspaceConfigCli([
      'init',
      '--repo-dir', repoDir,
      '--delivery-target', 'paper-craft/demo-repo',
      '--defaults',
    ]);
    expect(initCfgRes.status).toBe(0);

    const cfgPath = path.join(repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    cfg.output_paths = ['results'];
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
    fs.mkdirSync(path.join(repoDir, 'results'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'results', 'baseline.tsv'), 'score\t0.9\n', 'utf-8');

    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-150');
    const initKernelRes = runLifecycleKernelCli([
      'init',
      '--receipt-root', receiptRoot,
      '--root-issue', '150',
      '--workflow', writeManualWorkflow(testEnv.dir),
      '--repo-dir', repoDir,
    ]);
    expect(initKernelRes.status).toBe(0);

    const verifyDir = path.join(testEnv.dir, 'verify-worktrees', 'issue-150-verify');
    const dispatchRes = runDispatchTaskCli(receiptRoot, {
      stage: 'stage_3_verify',
      objective: 'Run Stage 3 integrated verification on detached worktree',
      commit: headSha,
      parameters: {
        worktree: verifyDir,
      },
    });
    expect(dispatchRes.status, dispatchRes.stderr).toBe(0);

    const resolvedVerifyDir = resolvePath(verifyDir);
    const envelopePath = path.join(receiptRoot, '01-input.json');
    const envelope: TaskInputEnvelope = JSON.parse(fs.readFileSync(envelopePath, 'utf-8'));
    expect(envelope.task.logical_stage).toBe('stage_3_verify');
    expect(envelope.task.root_issue_id).toBe('150');
    expect(envelope.task.current_issue_id).toBe('150');
    expect(envelope.environment.working_directory).toBe(resolvedVerifyDir);
    expect(envelope.environment.primary_checkout).toBeUndefined();
    expect(envelope.environment.branch).toBeNull();
    expect(envelope.environment.commit).toBe(headSha);

    expect(fs.existsSync(resolvedVerifyDir)).toBe(true);
    expect(git(resolvedVerifyDir, 'rev-parse', 'HEAD')).toBe(headSha);
    expect(git(resolvedVerifyDir, 'branch', '--show-current')).toBe('');

    // output_paths is projected read-only in detached verify view while primary checkout remains unlocked
    expect(fs.readFileSync(path.join(resolvedVerifyDir, 'results', 'baseline.tsv'), 'utf-8')).toBe('score\t0.9\n');
    expect(() =>
      fs.writeFileSync(path.join(resolvedVerifyDir, 'results', 'baseline.tsv'), 'tamper\n', 'utf-8'),
    ).toThrow(/EACCES/);
    fs.accessSync(path.join(repoDir, 'results'), fs.constants.W_OK);
    fs.accessSync(path.join(repoDir, 'results', 'baseline.tsv'), fs.constants.W_OK);

    // ./scratch/ is writable inside detached verify worktree
    fs.mkdirSync(path.join(resolvedVerifyDir, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(resolvedVerifyDir, 'scratch', 'verify.log'), 'checks passed\n', 'utf-8');

    const state = JSON.parse(fs.readFileSync(path.join(receiptRoot, 'state.json'), 'utf-8'));
    expect(state.prepared_workspaces).toEqual([
      {
        step_index: 1,
        stage: 'stage_3_verify',
        issue_id: '150',
        kind: 'detached_commit',
        worktree: resolvedVerifyDir,
        branch: null,
        commit: headSha,
        created: true,
      },
    ]);
  }, 20000);

  it('Test 6: Full CLI lifecycle with output_paths, read-only issue_verify, and clean resolve --decision finish', () => {
    const { repoDir, originBare } = setupGitRepo('full-ro-flow');

    const initCfgRes = runWorkspaceConfigCli([
      'init',
      '--repo-dir', repoDir,
      '--delivery-target', 'local/repo',
      '--defaults',
    ]);
    expect(initCfgRes.status, initCfgRes.stderr).toBe(0);

    const cfgPath = path.join(repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    cfg.output_paths = ['results'];
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');

    const receiptRoot = path.join(testEnv.dir, 'receipts', 'issue-160');
    expect(
      runLifecycleKernelCli([
        'init',
        '--receipt-root', receiptRoot,
        '--root-issue', '160',
        '--repo-dir', repoDir,
      ]).status,
    ).toBe(0);

    // 1. Plan direct
    const planOut = JSON.parse(
      runDispatchTaskCli(receiptRoot, { stage: 'stage_1_plan', objective: 'Plan 160' }).stdout,
    );
    fs.writeFileSync(planOut.receipt_path, '# Plan 160\n');
    expect(
      runLifecycleKernelCli([
        'complete',
        '--receipt-root', receiptRoot,
        '--dispatch-id', planOut.dispatch_id,
        '--report', JSON.stringify({
          execution_status: 'succeeded',
          result: { outcome: 'direct' },
          receipt_path: planOut.receipt_path,
          summary: 'Direct plan',
        }),
        '--decision', 'continue',
        '--reason', 'Accept plan',
        '--plan-dispatch-id', planOut.dispatch_id,
        '--next-stage', 'stage_2_work',
      ]).status,
    ).toBe(0);

    // 2. Work in feature worktree writes live to primary_checkout output_paths
    const workOut = JSON.parse(
      runDispatchTaskCli(receiptRoot, { stage: 'stage_2_work', objective: 'Work 160' }).stdout,
    );
    const workEnv: TaskInputEnvelope = JSON.parse(fs.readFileSync(workOut.envelope_path, 'utf-8'));
    const workWt = workEnv.environment.working_directory;
    expect(fs.existsSync(path.join(repoDir, 'results'))).toBe(true);
    fs.writeFileSync(path.join(workWt, 'results', 'table.tsv'), 'k\tv\n1\t2\n', 'utf-8');
    expect(fs.readFileSync(path.join(repoDir, 'results', 'table.tsv'), 'utf-8')).toBe('k\tv\n1\t2\n');

    fs.writeFileSync(path.join(workWt, 'feature.txt'), 'hello\n', 'utf-8');
    git(workWt, 'add', 'feature.txt');
    git(workWt, 'commit', '-m', 'feat: 160');
    const workSha = git(workWt, 'rev-parse', 'HEAD');
    fs.writeFileSync(workOut.receipt_path, '# Work 160\n');
    expect(
      runLifecycleKernelCli([
        'complete',
        '--receipt-root', receiptRoot,
        '--dispatch-id', workOut.dispatch_id,
        '--report', JSON.stringify({
          execution_status: 'succeeded',
          result: {
            outcome: 'completed',
            commit: workSha,
            quality_gates: 'passed',
            self_review: passingReview,
            external_compute: 'none',
            research_state_impact: 'none',
            research_impact_reason: 'Pure code.',
          },
          receipt_path: workOut.receipt_path,
          summary: 'Work done',
        }),
        '--decision', 'continue',
        '--reason', 'Land 160',
        '--next-stage', 'stage_2_land',
      ]).status,
    ).toBe(0);

    // 3. Land to bare origin main
    const landOut = JSON.parse(
      runDispatchTaskCli(receiptRoot, { stage: 'stage_2_land', objective: 'Land 160' }).stdout,
    );
    git(repoDir, 'fetch', 'origin');
    git(repoDir, 'merge', '--ff-only', workSha);
    git(repoDir, 'push', originBare, 'main');
    const mergedSha = git(repoDir, 'rev-parse', 'HEAD');
    fs.writeFileSync(landOut.receipt_path, '# Land 160\n');
    expect(
      runLifecycleKernelCli([
        'complete',
        '--receipt-root', receiptRoot,
        '--dispatch-id', landOut.dispatch_id,
        '--report', JSON.stringify({
          execution_status: 'succeeded',
          result: { outcome: 'landed', merged: true, mergedCommit: mergedSha },
          receipt_path: landOut.receipt_path,
          summary: 'Merged',
        }),
        '--decision', 'continue',
        '--reason', 'Proceed to verify',
        '--landing-dispatch-id', landOut.dispatch_id,
        '--skip-stage', 'stage_4_refactor_audit',
        '--skip-stage', 'stage_6_research_record',
        '--next-stage', 'stage_3_verify',
      ]).status,
    ).toBe(0);

    // 4. Verify in detached read-only worktree
    const verifyOut = JSON.parse(
      runDispatchTaskCli(receiptRoot, { stage: 'stage_3_verify', objective: 'Verify 160' }).stdout,
    );
    const verifyEnv: TaskInputEnvelope = JSON.parse(fs.readFileSync(verifyOut.envelope_path, 'utf-8'));
    expect(verifyEnv.environment.primary_checkout).toBeUndefined();
    const verifyWt = verifyEnv.environment.working_directory;
    expect(fs.readFileSync(path.join(verifyWt, 'results', 'table.tsv'), 'utf-8')).toBe('k\tv\n1\t2\n');
    expect(() => fs.writeFileSync(path.join(verifyWt, 'results', 'table.tsv'), 'bad\n')).toThrow(/EACCES/);
    fs.accessSync(path.join(repoDir, 'results', 'table.tsv'), fs.constants.W_OK);

    fs.mkdirSync(path.join(verifyWt, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(verifyWt, 'scratch', 'verify.log'), 'verified\n', 'utf-8');
    fs.writeFileSync(verifyOut.receipt_path, '# Verify 160\n');

    const verifyComp = runLifecycleKernelCli([
      'complete',
      '--receipt-root', receiptRoot,
      '--dispatch-id', verifyOut.dispatch_id,
      '--report', JSON.stringify({
        execution_status: 'succeeded',
        result: {
          outcome: 'verified',
          evaluatedHead: mergedSha,
          research_state_impact: 'none',
          research_impact_reason: 'Pure code.',
        },
        receipt_path: verifyOut.receipt_path,
        summary: 'Verified',
      }),
    ]);
    expect(verifyComp.status, verifyComp.stderr).toBe(0);

    // 5. Finish cleans up both feature and read-only verification worktrees
    const finishRes = runLifecycleKernelCli([
      'resolve',
      '--receipt-root', receiptRoot,
      '--decision', 'finish',
      '--reason', 'Verification and cleanup complete',
    ]);
    expect(finishRes.status, finishRes.stderr).toBe(0);
    expect(fs.existsSync(workWt)).toBe(false);
    expect(fs.existsSync(verifyWt)).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, 'results', 'table.tsv'), 'utf-8')).toBe('k\tv\n1\t2\n');
  }, 40000);
});
