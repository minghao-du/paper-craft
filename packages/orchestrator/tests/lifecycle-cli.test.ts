/**
 * Lifecycle Kernel CLI Verification Suite.
 * Validates command-line interface behavior, parameter parsing, and error reporting.
 */
import { passingReview } from '../../../tests/support/review.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  completeDispatch,
  dispatchTask,
  initWorkflow,
  inspectState,
  resolveDecision,
  type InitOptions,
} from '../src/run-operations/index.js';
import {
  createTestDir,
  LIFECYCLE_KERNEL_SCRIPT,
  runDispatchTaskCli,
  runLifecycleKernelCli,
} from './helpers.js';

describe('Lifecycle Kernel CLI Verification', () => {
  it.each(['--help', '-h'])('prints global and command usage to stdout with %s', (flag) => {
    const globalHelp = runLifecycleKernelCli([flag]);
    expect(globalHelp.status).toBe(0);
    expect(globalHelp.stderr).toBe('');
    expect(globalHelp.stdout).toContain('Commands: init | dispatch | complete | resolve | inspect');

    const dispatchHelp = runLifecycleKernelCli(['dispatch', flag]);
    expect(dispatchHelp.status).toBe(0);
    expect(dispatchHelp.stderr).toBe('');
    expect(dispatchHelp.stdout).toContain(
      'Usage: node --import tsx packages/orchestrator/src/cli.ts dispatch ' +
      '--receipt-root <absolute-directory> --request <absolute-json-path> [options]',
    );
  });

  it('pipes full job evidence and routing, and projects compact completion and dispatch replays', () => {
    const env = createTestDir('pc-cli-pipe-');
    const jobs = Array.from({ length: 720 }, (_, i) => ({
      status: 'completed', job_id: String(i + 1), exit_code: '0:0',
      provenance: `Job ${i + 1} produced results/job-${i}.tsv in fresh scratch.`,
      artifact_delivery: { outcome: 'delivered', project_root: '/project',
        verified_files: 1, checked_artifacts: [`/project/results/job-${i}.tsv`] },
    }));
    const result = { outcome: 'implemented', commit: 'a'.repeat(40), quality_gates: 'passed', self_review: passingReview };
    function prepare(mode: string) {
      const receipt_root = path.join(env.dir, mode);
      initWorkflow({ receipt_root, root_issue: '42' });
      const plan = dispatchTask({ receipt_root, request_id: 'plan', objective: 'Plan', workdir: env.dir });
      fs.writeFileSync(plan.receipt_path, '# Plan\n');
      completeDispatch({ receipt_root, report: {
        execution_status: 'succeeded', result: { outcome: 'direct' },
        receipt_path: plan.receipt_path, summary: 'Direct plan',
      } });
      resolveDecision({ receipt_root, decision: 'continue', reason: 'Accept plan',
        plan_dispatch_id: plan.dispatch_id, next_stage: 'stage_2_work' });

      const request = path.join(receipt_root, 'work.json');
      fs.writeFileSync(request, JSON.stringify({
        request_id: 'work', stage: 'stage_2_work', objective: 'Deliver', workdir: env.dir,
      }));
      const dispatchArgs = ['dispatch', '--receipt-root', receipt_root, '--request', request];
      const dispatch = runLifecycleKernelCli([...dispatchArgs, '--compact']);
      expect(dispatch.status, dispatch.stderr).toBe(0);
      const work = JSON.parse(dispatch.stdout);
      expect(work).toMatchObject({ replayed: false, launch_granted: true });
      fs.writeFileSync(work.receipt_path, '# Work\n');
      const base = { execution_status: 'succeeded', receipt_path: work.receipt_path, summary: 'Delivered' };
      const incomplete = runLifecycleKernelCli(['complete', '--compact', '--receipt-root', receipt_root,
        '--report', JSON.stringify({ ...base, result })]);
      expect(incomplete.status, incomplete.stderr).toBe(0);
      expect(JSON.parse(incomplete.stdout)).toMatchObject({
        action: 'continue_same_dispatch', dispatch_id: work.dispatch_id, missing_evidence: ['external_compute'],
      });
      const report = path.join(receipt_root, 'report.json');
      fs.writeFileSync(report, JSON.stringify({ ...base, result: { ...result, external_compute: jobs } }));
      const completeArgs = ['complete', '--receipt-root', receipt_root, '--dispatch-id', work.dispatch_id, '--report', report];
      return { work, dispatchArgs, completeArgs, statePath: path.join(receipt_root, 'state.json') };
    }

    try {
      const standard = prepare('standard');
      // Run the bootstrap with a real pipe. In-process console capture cannot detect premature exit.
      const stdout = execFileSync(process.execPath, ['--import', 'tsx', LIFECYCLE_KERNEL_SCRIPT, ...standard.completeArgs],
        { encoding: 'utf8', timeout: 10_000 });
      const full = JSON.parse(stdout);
      const next_action = { action: 'decide' };
      expect(full.next_action).toEqual(next_action);
      expect(full.result.external_compute).toEqual(jobs);
      expect(full).not.toHaveProperty('replayed');
      expect(JSON.parse(fs.readFileSync(standard.statePath, 'utf8')).completed_stages.at(-1)).toEqual(full);

      const { completeArgs, dispatchArgs, statePath, work } = prepare('compact');
      const summary = { dispatch_id: work.dispatch_id, external_compute_job_count: jobs.length, result };
      const complete = (replayed: boolean) => {
        const compact = runLifecycleKernelCli([...completeArgs, '--compact']);
        expect(compact.status, compact.stderr).toBe(0);
        expect(JSON.parse(compact.stdout)).toMatchObject({
          ...summary, next_action, replayed, execution_status: full.execution_status, receipt_path: work.receipt_path,
        });
        expect(compact.stdout).not.toContain('artifact_delivery');
      };
      complete(false);
      const saved = fs.readFileSync(statePath, 'utf8');
      const recorded = JSON.parse(saved).completed_stages.at(-1);
      expect(recorded.result).toEqual(full.result);
      expect(recorded.next_action).toEqual(full.next_action);
      complete(true);
      const replay = runLifecycleKernelCli([...dispatchArgs, '--compact']);
      expect(replay.status, replay.stderr).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({
        completion: summary, next_action, replayed: true, launch_granted: false,
      });
      expect(replay.stdout).not.toContain('artifact_delivery');
      expect(fs.readFileSync(statePath, 'utf8')).toBe(saved);
    } finally {
      env.cleanup();
    }
  });

  it('rejects unknown options even when help is requested', () => {
    const res = runLifecycleKernelCli(['dispatch', '--unknown', '--help']);
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain("Unknown option '--unknown'");
  });

  it('T6-CLI: CLI rejects arbitrary stage name as --decision', () => {
    const env = createTestDir('pc-t6-cli-');
    try {
      runLifecycleKernelCli(['init', '--receipt-root', env.dir, '--root-issue', '107']);
      const res = runLifecycleKernelCli([
        'resolve',
        '--receipt-root',
        env.dir,
        '--decision',
        'stage_2_work',
        '--reason',
        'Invalid usage',
      ]);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("Invalid decision 'stage_2_work'");
    } finally {
      env.cleanup();
    }
  }, 20000);

  it('init: rejects deprecated plan and shortcut options programmatically', () => {
    const env = createTestDir('pc-init-deprecated-prog-');
    try {
      expect(() =>
        initWorkflow({
          receipt_root: env.dir,
          root_issue: '201',
          plan: { tasks: [{ number: 202 }] },
        } as unknown as InitOptions),
      ).toThrow(/Init option 'plan' has been removed and is no longer supported/);

      expect(() =>
        initWorkflow({
          receipt_root: env.dir,
          root_issue: '201',
          child_issues: ['202'],
        } as unknown as InitOptions),
      ).toThrow(/Init option 'child_issues' has been removed and is no longer supported/);

      expect(() =>
        initWorkflow({
          receipt_root: env.dir,
          root_issue: '201',
          current_issue: '202',
        } as unknown as InitOptions),
      ).toThrow(/Init option 'current_issue' has been removed and is no longer supported/);

      expect(() =>
        initWorkflow({
          receipt_root: env.dir,
          root_issue: '201',
          initial_stage: 'stage_2_work',
        } as unknown as InitOptions),
      ).toThrow(/Init option 'initial_stage' has been removed and is no longer supported/);
    } finally {
      env.cleanup();
    }
  });

  it('init: CLI strictly rejects deprecated flags with non-zero exit', () => {
    const env = createTestDir('pc-init-deprecated-cli-');
    try {
      const planRes = runLifecycleKernelCli([
        'init',
        '--receipt-root', env.dir,
        '--root-issue', '201',
        '--plan', 'tasks.json',
      ]);
      expect(planRes.status).not.toBe(0);
      expect(planRes.stderr).toContain("Unknown option '--plan'");

      const childRes = runLifecycleKernelCli([
        'init',
        '--receipt-root', env.dir,
        '--root-issue', '201',
        '--child-issue', '202',
      ]);
      expect(childRes.status).not.toBe(0);
      expect(childRes.stderr).toContain("Unknown option '--child-issue'");

      const curRes = runLifecycleKernelCli([
        'init',
        '--receipt-root', env.dir,
        '--root-issue', '201',
        '--current-issue', '202',
      ]);
      expect(curRes.status).not.toBe(0);
      expect(curRes.stderr).toContain("Unknown option '--current-issue'");

      const stageRes = runLifecycleKernelCli([
        'init',
        '--receipt-root', env.dir,
        '--root-issue', '201',
        '--initial-stage', 'stage_2_work',
      ]);
      expect(stageRes.status).not.toBe(0);
      expect(stageRes.stderr).toContain("Unknown option '--initial-stage'");
    } finally {
      env.cleanup();
    }
  }, 20000);

  it('init: creates clean initial state without delivery sequence and respects idempotence', () => {
    const env = createTestDir('pc-init-clean-state-');
    try {
      const state = initWorkflow({
        receipt_root: env.dir,
        root_issue: '205',
      });
      expect(state.root_issue_id).toBe('205');
      expect(state.current_issue_id).toBe('205');
      expect(state.current_stage).toBe('stage_1_plan');
      expect(state.stage_status).toBe('pending');
      expect(state.active_dispatch).toBeNull();
      expect(state.delivery_sequence).toBeUndefined();

      // Repeated init returns existing state without resetting it
      const repeated = initWorkflow({
        receipt_root: env.dir,
        root_issue: '205',
      });
      expect(repeated).toEqual(state);
    } finally {
      env.cleanup();
    }
  });

  // F01: Task JSON cannot specify receipt_root (equal or different) to redirect a dispatch.
  it('F01: CLI dispatch rejects receipt_root in task JSON without modifying either root', () => {
    const rootA = createTestDir('pc-f01-root-a-');
    const rootB = createTestDir('pc-f01-root-b-');
    try {
      initWorkflow({ receipt_root: rootA.dir, root_issue: '301' });
      initWorkflow({ receipt_root: rootB.dir, root_issue: '302' });
      const beforeA = fs.readFileSync(path.join(rootA.dir, 'state.json'), 'utf8');
      const beforeB = fs.readFileSync(path.join(rootB.dir, 'state.json'), 'utf8');

      const redirectDifferent = runDispatchTaskCli(rootA.dir, {
        receipt_root: rootB.dir,
        request_id: 'f01-diff',
        stage: 'stage_1_plan',
        objective: 'Attempt redirect',
        provider: { type: 'skill', target: 'pc-issue-plan' },
        workdir: rootA.dir,
      });
      expect(redirectDifferent.status).not.toBe(0);
      expect(redirectDifferent.stderr).toContain('receipt_root');
      expect(fs.readFileSync(path.join(rootA.dir, 'state.json'), 'utf8')).toBe(beforeA);
      expect(fs.readFileSync(path.join(rootB.dir, 'state.json'), 'utf8')).toBe(beforeB);

      const redirectSame = runDispatchTaskCli(rootA.dir, {
        receipt_root: rootA.dir,
        request_id: 'f01-same',
        stage: 'stage_1_plan',
        objective: 'Attempt redundant root',
        provider: { type: 'skill', target: 'pc-issue-plan' },
        workdir: rootA.dir,
      });
      expect(redirectSame.status).not.toBe(0);
      expect(redirectSame.stderr).toContain('receipt_root');
      expect(fs.readFileSync(path.join(rootA.dir, 'state.json'), 'utf8')).toBe(beforeA);
    } finally {
      rootA.cleanup();
      rootB.cleanup();
    }
  }, 20000);

  it('F08: CLI complete infers valid reports and records malformed reports with an explicit active ID', () => {
    const env = createTestDir('pc-f08-cli-complete-');
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: '303' });
      const active = dispatchTask({
        receipt_root: env.dir,
        request_id: 'f08-plan',
        stage: 'stage_1_plan',
        objective: 'Plan issue 303',
        provider: { type: 'skill', target: 'pc-issue-plan' },
        workdir: env.dir,
      });

      const missingFileRes = runLifecycleKernelCli([
        'complete',
        '--receipt-root', env.dir,
        '--dispatch-id', active.dispatch_id,
        '--report', path.join(env.dir, 'does-not-exist.json'),
      ]);
      expect(missingFileRes.status).not.toBe(0);
      expect(missingFileRes.stderr).toContain('Report file not found');
      expect(inspectState({ receipt_root: env.dir }).protocol_error).toBeNull();

      const badReportFile = path.join(env.dir, 'bad-report.json');
      fs.writeFileSync(badReportFile, '{malformed json');

      const statePath = path.join(env.dir, 'state.json');
      const initialState = fs.readFileSync(statePath, 'utf8');
      const unidentifiedRes = runLifecycleKernelCli([
        'complete', '--receipt-root', env.dir, '--report', badReportFile,
      ]);
      expect(unidentifiedRes.status).not.toBe(0);
      expect(unidentifiedRes.stderr).toContain('Invalid compact report JSON');
      expect(fs.readFileSync(statePath, 'utf8')).toBe(initialState);

      const otherDispatchRes = runLifecycleKernelCli([
        'complete',
        '--receipt-root', env.dir,
        '--dispatch-id', 'other-dispatch-id',
        '--report', badReportFile,
      ]);
      expect(otherDispatchRes.status).not.toBe(0);
      expect(inspectState({ receipt_root: env.dir }).protocol_error).toBeNull();

      const activeBadFileRes = runLifecycleKernelCli([
        'complete',
        '--receipt-root', env.dir,
        '--dispatch-id', active.dispatch_id,
        '--report', badReportFile,
      ]);
      expect(activeBadFileRes.status).not.toBe(0);
      const afterFileErr = inspectState({ receipt_root: env.dir });
      expect(afterFileErr.protocol_error?.dispatch_id).toBe(active.dispatch_id);
      expect(afterFileErr.protocol_error?.error_type).toBeTruthy();

      const activeBadInlineRes = runLifecycleKernelCli([
        'complete',
        '--receipt-root', env.dir,
        '--dispatch-id', active.dispatch_id,
        '--report', '{not json',
      ]);
      expect(activeBadInlineRes.status).not.toBe(0);
      expect(inspectState({ receipt_root: env.dir }).protocol_error?.dispatch_id).toBe(active.dispatch_id);

      fs.writeFileSync(active.receipt_path, '# Planning receipt');
      const validReport = JSON.stringify({
        execution_status: 'succeeded',
        result: { outcome: 'direct' },
        receipt_path: active.receipt_path,
        summary: 'Planned',
      });
      const beforeBlankId = fs.readFileSync(statePath, 'utf8');
      const blankIdRes = runLifecycleKernelCli([
        'complete', '--receipt-root', env.dir, '--dispatch-id', '  ', '--report', validReport,
      ]);
      expect(blankIdRes.status).not.toBe(0);
      expect(blankIdRes.stderr).toContain('--dispatch-id must be a non-empty string');
      expect(fs.readFileSync(statePath, 'utf8')).toBe(beforeBlankId);

      const completedRes = runLifecycleKernelCli([
        'complete', '--receipt-root', env.dir, '--report', validReport,
      ]);
      expect(completedRes.status).toBe(0);
      expect(JSON.parse(completedRes.stdout).dispatch_id).toBe(active.dispatch_id);
      const completedState = inspectState({ receipt_root: env.dir });
      expect(completedState.active_dispatch).toBeNull();
      expect(completedState.protocol_error).toBeNull();
    } finally {
      env.cleanup();
    }
  }, 20000);

  // F04 & F11: Explicit-root restore uses saved snapshot without workspace config/source file and validates locator & non-identity overrides.
  it('F04 & F11: explicit-root restore succeeds after workflow source removal and outside config, rejecting conflicting locator or overrides', () => {
    const repo = createTestDir('pc-f04-repo-');
    const root = createTestDir('pc-f04-root-');
    const badCwd = createTestDir('pc-f04-badcwd-');
    const prevCwd = process.cwd();
    try {
      execFileSync('git', ['init'], { cwd: repo.dir });
      const wfPath = path.join(repo.dir, 'custom-workflow.json');
      fs.writeFileSync(
        wfPath,
        JSON.stringify({
          name: 'custom-dev',
          completion_policy: 'basic',
          initial_stage: 'plan',
          stages: [
            { id: 'plan', logical_task: 'issue_plan', provider: { type: 'skill', target: 'pc-issue-plan' } },
            { id: 'work', logical_task: 'issue_work', provider: { type: 'skill', target: 'pc-issue-work' } },
          ],
        }),
      );

      const created = initWorkflow({
        receipt_root: root.dir,
        root_issue: '304',
        repo_dir: repo.dir,
        workflow: wfPath,
        base_remote: 'origin',
        push_remote: 'origin',
        delivery_target: 'owner/repo',
        base_branch: 'main',
      });
      expect(created.workflow).toBe('custom-dev');

      // Delete source workflow file and make both repo and cwd workspace configs unreadable.
      fs.rmSync(wfPath);
      fs.mkdirSync(path.join(repo.dir, '.paper-craft'), { recursive: true });
      fs.writeFileSync(path.join(repo.dir, '.paper-craft', 'workspace-config.json'), '{broken');
      fs.mkdirSync(path.join(badCwd.dir, '.paper-craft'), { recursive: true });
      fs.writeFileSync(path.join(badCwd.dir, '.paper-craft', 'workspace-config.json'), '{broken');

      process.chdir(badCwd.dir);

      // Explicit-root resume succeeds from saved snapshot even with deleted workflow file, broken config, and omitted repo_dir.
      const resumed = initWorkflow({
        receipt_root: root.dir,
        root_issue: '304',
        workflow: wfPath,
        base_branch: 'main',
      });
      expect(resumed).toEqual(created);

      // Explicit narrow repo_dir match still succeeds without invoking broken workspace config.
      const resumedWithRepo = initWorkflow({
        receipt_root: root.dir,
        root_issue: '304',
        repo_dir: repo.dir,
        require_config: true,
      });
      expect(resumedWithRepo).toEqual(created);

      // Display name is not interchangeable with locator; conflicting locator/override rejected.
      expect(() =>
        initWorkflow({
          receipt_root: root.dir,
          root_issue: '304',
          workflow: 'custom-dev',
        }),
      ).toThrow(/Run identity conflict/);

      expect(() =>
        initWorkflow({
          receipt_root: root.dir,
          root_issue: '304',
          base_branch: 'develop',
        }),
      ).toThrow(/Cannot override 'base_branch'/);
    } finally {
      process.chdir(prevCwd);
      repo.cleanup();
      root.cleanup();
      badCwd.cleanup();
    }
  });

  it('inspect --field projects derived RunInspection view and rejects internal, prototype, undefined, and empty paths', () => {
    const env = createTestDir('pc-inspect-projection-');
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: '305' });

      const undefField = runLifecycleKernelCli([
        'inspect', '--receipt-root', env.dir, '--field', 'budgets.replans_by_stage',
      ]);
      expect(undefField.status).not.toBe(0);
      expect(undefField.stderr).toContain("Field 'budgets.replans_by_stage' not found in inspection.");

      const plan = dispatchTask({
        receipt_root: env.dir,
        request_id: 'plan-305',
        stage: 'stage_1_plan',
        objective: 'Plan issue 305',
        provider: { type: 'skill', target: 'pc-issue-plan' },
        workdir: env.dir,
      });
      fs.writeFileSync(plan.receipt_path, '# Plan receipt\n');
      completeDispatch({
        receipt_root: env.dir,
        report: {
          dispatch_id: plan.dispatch_id,
          execution_status: 'succeeded',
          result: {
            outcome: 'decomposed',
            plan: {
              tasks: [
                { number: 306, blockedBy: [] },
                { number: 307, blockedBy: [306] },
              ],
            },
          },
          receipt_path: plan.receipt_path,
          summary: 'Decomposed into #306 and #307.',
        },
      });

      resolveDecision({
        receipt_root: env.dir,
        decision: 'continue',
        reason: 'Accept minimal decomposed plan',
        plan_dispatch_id: plan.dispatch_id,
        next_stage: 'stage_2_work',
      });

      dispatchTask({
        receipt_root: env.dir,
        request_id: 'work-306',
        stage: 'stage_2_work',
        objective: 'Work child issue 306',
        provider: { type: 'skill', target: 'pc-issue-work' },
        workdir: env.dir,
      });

      const fullCli = runLifecycleKernelCli(['inspect', '--receipt-root', env.dir, '--json']);
      expect(fullCli.status, fullCli.stderr).toBe(0);
      const fullView = JSON.parse(fullCli.stdout);
      const progView = inspectState({ receipt_root: env.dir });
      expect(fullView).toEqual(progView);

      const finishCli = runLifecycleKernelCli([
        'inspect', '--receipt-root', env.dir, '--field', 'finish_check', '--json',
      ]);
      expect(finishCli.status, finishCli.stderr).toBe(0);
      expect(JSON.parse(finishCli.stdout)).toEqual(fullView.finish_check);

      const reasonsCli = runLifecycleKernelCli([
        'inspect', '--receipt-root', env.dir, '--field', 'blocking_reasons', '--json',
      ]);
      expect(reasonsCli.status, reasonsCli.stderr).toBe(0);
      expect(JSON.parse(reasonsCli.stdout)).toEqual(fullView.blocking_reasons);

      const budgetsCli = runLifecycleKernelCli([
        'inspect', '--receipt-root', env.dir, '--field', 'budgets', '--json',
      ]);
      expect(budgetsCli.status, budgetsCli.stderr).toBe(0);
      const childBudgets = JSON.parse(budgetsCli.stdout);
      expect(childBudgets).toEqual(progView.budgets);
      expect(childBudgets.delivery_attempts_used).toBe(1);
      const rawState = JSON.parse(fs.readFileSync(path.join(env.dir, 'state.json'), 'utf8'));
      expect(rawState.budgets.delivery_attempts_used).toBe(0);

      const badCli = runLifecycleKernelCli([
        'inspect', '--receipt-root', env.dir, '--field', 'workflow_snapshot',
      ]);
      expect(badCli.status).not.toBe(0);
      expect(badCli.stderr).toContain("Field 'workflow_snapshot' not found in inspection.");

      for (const badPath of [
        'workflow_snapshot',
        'config_snapshot',
        'next_step_index',
        'completed_stages',
        'constructor',
        'toString',
        '',
      ]) {
        expect(
          () => inspectState({ receipt_root: env.dir, field: badPath }),
          `expected error for '${badPath}'`,
        ).toThrow(`Field '${badPath}' not found in inspection.`);
      }
    } finally {
      env.cleanup();
    }
  }, 20000);

  it('init projects RunInspection with next_action without leaking RuntimeState, and resolve returns next_action', () => {
    const env = createTestDir('pc-init-inspect-cli-');
    try {
      const initArgs = ['init', '--receipt-root', env.dir, '--root-issue', '308'];
      const freshCli = runLifecycleKernelCli(initArgs);
      expect(freshCli.status, freshCli.stderr).toBe(0);
      const fresh = JSON.parse(freshCli.stdout) as Record<string, unknown>;
      expect(fresh.next_action).toEqual({
        action: 'dispatch',
        stage: 'stage_1_plan',
      });
      for (const internalField of [
        'workflow_snapshot',
        'config_snapshot',
        'completed_stages',
        'next_step_index',
        'context',
      ]) {
        expect(fresh, `did not expect leaked RuntimeState field '${internalField}'`).not.toHaveProperty(
          internalField,
        );
      }

      const resumeCli = runLifecycleKernelCli(initArgs);
      expect(resumeCli.status, resumeCli.stderr).toBe(0);
      const resumed = JSON.parse(resumeCli.stdout) as Record<string, unknown>;
      expect(resumed).toEqual(fresh);

      const resolveCli = runLifecycleKernelCli([
        'resolve',
        '--receipt-root',
        env.dir,
        '--decision',
        'continue',
        '--reason',
        'Confirm next action on continue',
      ]);
      expect(resolveCli.status, resolveCli.stderr).toBe(0);
      const resolved = JSON.parse(resolveCli.stdout) as Record<string, unknown>;
      expect(resolved.decision).toBe('continue');
      expect(resolved.next_action).toEqual({
        action: 'dispatch',
        stage: 'stage_1_plan',
      });
    } finally {
      env.cleanup();
    }
  }, 20000);

  it('SKILL.md modern --field examples match finished v3 RunInspection projections', () => {
    const skillPath = path.resolve(import.meta.dirname, '../../../skills/pc-orchestrator/SKILL.md');
    const skillDoc = fs.readFileSync(skillPath, 'utf8');
    const inspectLine = skillDoc.split('\n').find((line) => line.includes('--field <path>` projects'));
    expect(inspectLine, 'expected --field <path> example line under - inspect: in SKILL.md').toBeDefined();

    const exampleMatch = inspectLine!.match(/\(e\.g\.\s*([^)]+)\)/);
    expect(exampleMatch, 'expected (e.g. ...) list of modern --field examples').not.toBeNull();
    const examples = Array.from(exampleMatch![1].matchAll(/`([^`]+)`/g), (m) => m[1]);
    expect(examples).toEqual(['next_action', 'gate_dispositions', 'finish_check', 'finalization']);
    expect(examples).not.toContain('cleanup');

    const env = createTestDir('pc-skill-field-guard-');
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: '309' });

      const plan = dispatchTask({
        receipt_root: env.dir,
        stage: 'stage_1_plan',
        request_id: 'guard-plan',
        objective: 'Direct plan for doc contract guard',
        provider: { type: 'skill', target: 'pc-issue-plan' },
        workdir: env.dir,
      });
      fs.writeFileSync(plan.receipt_path, '# Plan receipt\n');
      completeDispatch({
        receipt_root: env.dir,
        report: {
          dispatch_id: plan.dispatch_id,
          execution_status: 'succeeded',
          result: { outcome: 'direct', reason: 'Single issue guard test' },
          receipt_path: plan.receipt_path,
          summary: 'Direct plan complete.',
        },
      });
      resolveDecision({
        receipt_root: env.dir,
        decision: 'continue',
        reason: 'Accept direct plan',
        plan_dispatch_id: plan.dispatch_id,
        next_stage: 'stage_2_work',
      });

      const work = dispatchTask({
        receipt_root: env.dir,
        stage: 'stage_2_work',
        request_id: 'guard-work',
        objective: 'No-change work for doc contract guard',
        provider: { type: 'skill', target: 'pc-issue-work' },
        workdir: env.dir,
      });
      const base = 'c'.repeat(40);
      fs.writeFileSync(work.receipt_path, '# Work receipt\n');
      completeDispatch({
        receipt_root: env.dir,
        report: {
          dispatch_id: work.dispatch_id,
          execution_status: 'succeeded',
          result: {
            commit: base,
            no_change_base: base,
            quality_gates: 'passed',
            self_review: passingReview,
            external_compute: 'none',
          },
          receipt_path: work.receipt_path,
          summary: 'No-change work complete.',
        },
      });
      resolveDecision({
        receipt_root: env.dir,
        decision: 'continue',
        reason: 'Accept no-change delivery',
        no_change_dispatch_id: work.dispatch_id,
        skip_stages: ['stage_4_refactor_audit'],
        next_stage: 'stage_3_verify',
      });

      const verify = dispatchTask({
        receipt_root: env.dir,
        stage: 'stage_3_verify',
        request_id: 'guard-verify',
        objective: 'Verify no-change delivery',
        provider: { type: 'skill', target: 'pc-issue-verify' },
        workdir: env.dir,
      });
      fs.writeFileSync(verify.receipt_path, '# Verify receipt\n');
      completeDispatch({
        receipt_root: env.dir,
        report: {
          dispatch_id: verify.dispatch_id,
          execution_status: 'succeeded',
          result: { outcome: 'verified', evaluatedHead: base, research_state_impact: 'none' },
          receipt_path: verify.receipt_path,
          summary: 'Verified.',
        },
      });

      resolveDecision({
        receipt_root: env.dir,
        decision: 'continue',
        reason: 'Skip discretionary research record',
        skip_stages: ['stage_6_research_record'],
      });

      // Persist a minimal finished finalization checkpoint without invoking external GitHub APIs.
      const statePath = path.join(env.dir, 'state.json');
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      state.orchestrator_decision = 'finish';
      state.finalization = {
        status: 'completed',
        closure: { status: 'completed', closed: ['309'], skipped: [], failed: [] },
        cleanup: { status: 'completed', removed: [], retained: [] },
      };
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

      for (const field of examples) {
        const res = runLifecycleKernelCli([
          'inspect',
          '--receipt-root',
          env.dir,
          '--field',
          field,
          '--json',
        ]);
        expect(res.status, `inspect --field ${field} failed: ${res.stderr}`).toBe(0);
        expect(() => JSON.parse(res.stdout), `inspect --field ${field} invalid JSON`).not.toThrow();
      }
    } finally {
      env.cleanup();
    }
  }, 20000);
});
