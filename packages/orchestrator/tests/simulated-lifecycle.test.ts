/**
 * Simulated Lifecycle & Runner Integration Tests (S4.1-S4.3).
 *
 * Simulates complete end-to-end task dispatch lifecycles with simulated runner/executor:
 * - Multi-stage pipeline execution (workspace_prepare -> issue_work -> issue_verify)
 * - Input envelope generation, validation, kernel/subagent execution, receipt writing,
 *   compact report verification, and state transitions.
 * - Fault tolerance and isolation when execution fails.
 */

import { passingReview } from '../../../tests/support/review.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type CompactReceiptReport,
  createTestDir,
  writeManualWorkflow,
  runEnvelopeCli,
  runLifecycleKernelCli,
  runDispatchTaskCli,
  runPython,
  type TaskInputEnvelope,
} from './helpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Simulated Lifecycle & Runner Scenarios (S4.1-S4.3)', () => {
  let testEnv: { dir: string; cleanup: () => void };

  beforeEach(() => {
    testEnv = createTestDir('sim-scenarios-');
  });

  afterEach(() => {
    testEnv.cleanup();
  });

  /**
   * Helper creating a realistic workspace kernel script that acts as a script provider.
   */
  function createWorkspaceKernelScript(): string {
    const scriptPath = path.join(testEnv.dir, 'workspace_kernel.py');
    const content = `#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-envelope", required=True)
    args = parser.parse_args()

    with open(args.input_envelope, "r", encoding="utf-8") as f:
        envelope = json.load(f)

    # Perform workspace preparation logic
    workdir = Path(envelope["environment"]["working_directory"]).resolve()
    workdir.mkdir(parents=True, exist_ok=True)
    branch = envelope["environment"].get("branch") or "issue-default"
    commit = envelope["environment"].get("commit") or "mocksha123456789012345678901234567890"

    receipt_path = Path(envelope["contract"]["receipt_path"]).resolve()
    receipt_path.parent.mkdir(parents=True, exist_ok=True)

    with open(receipt_path, "w", encoding="utf-8") as rf:
        rf.write(f"# Workspace Preparation Receipt\\n\\n")
        rf.write(f"- Worktree: {workdir}\\n")
        rf.write(f"- Branch: {branch}\\n")
        rf.write(f"- Commit: {commit}\\n")
        rf.write(f"- Status: ready\\n")

    report = {
        "execution_status": "succeeded",
        "result": {
            "worktree": str(workdir),
            "branch": branch,
            "commit": commit,
            "outcome": "prepared"
        },
        "receipt_path": str(receipt_path),
        "summary": f"Prepared worktree {workdir} for branch {branch}."
    }
    print(json.dumps(report, indent=2))

if __name__ == "__main__":
    main()
`;
    fs.writeFileSync(scriptPath, content, 'utf-8');
    return scriptPath;
  }

  it('S4.1: complete end-to-end task dispatch lifecycle across 3 stages', () => {
    const issueId = '42';
    const rootDir = testEnv.dir;
    const worktreeDir = path.join(rootDir, 'worktree-issue-42');

    // ==========================================
    // Phase 0: Initialize Orchestrator Workflow
    // ==========================================
    const fixturePath = path.resolve(__dirname, 'fixtures/three-stage-fixture.json');
    const initRes = runLifecycleKernelCli([
      'init',
      '--receipt-root', rootDir,
      '--root-issue', issueId,
      '--workflow', fixturePath,
    ]);
    expect(initRes.status).toBe(0);

    // ==========================================
    // Phase 1: Workspace Preparation (Skill Provider)
    // ==========================================
    const kernelScript = createWorkspaceKernelScript();
    const env1Res = runDispatchTaskCli(rootDir, {
      stage: 'workspace_prepare',
      objective: 'Prepare isolated worktree environment',
      provider: {
        type: 'skill',
        target: 'pc-workspace',
      },
      workdir: worktreeDir,
      branch: `issue-${issueId}`,
      commit: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    });
    expect(env1Res.status).toBe(0);
    const p1 = JSON.parse(env1Res.stdout);
    const step1EnvelopePath = p1.envelope_path;
    const step1ReceiptPath = p1.receipt_path;

    // Validate envelope file before execution
    const val1 = runEnvelopeCli(['validate', step1EnvelopePath]);
    expect(val1.status).toBe(0);

    // Execute script kernel
    const exec1 = runPython(kernelScript, ['--input-envelope', step1EnvelopePath]);
    expect(exec1.status).toBe(0);

    // Verify compact report and receipt file
    const report1: CompactReceiptReport = JSON.parse(exec1.stdout);
    expect(report1.execution_status).toBe('succeeded');
    expect(report1.result.outcome).toBe('prepared');
    expect(fs.existsSync(step1ReceiptPath)).toBe(true);

    // Complete step 1
    const comp1 = runLifecycleKernelCli([
      'complete',
      '--receipt-root', rootDir,
      '--dispatch-id', p1.dispatch_id,
      '--report', JSON.stringify(report1),
    ]);
    expect(comp1.status).toBe(0);

    // ==========================================
    // Phase 2: Implementation Stage (Skill Provider)
    // ==========================================
    const env2Res = runDispatchTaskCli(rootDir, {
      stage: 'issue_work',
      objective: 'Implement features for issue 42',
      provider: {
        type: 'skill',
        target: 'pc-issue-work',
      },
      workdir: worktreeDir,
      acceptance_criteria: ['All unit tests pass', 'Linting passes'],
      predecessor_receipts: [step1ReceiptPath],
    });
    expect(env2Res.status).toBe(0);
    const p2 = JSON.parse(env2Res.stdout);
    const step2EnvelopePath = p2.envelope_path;
    const step2ReceiptPath = p2.receipt_path;

    const env2: TaskInputEnvelope = JSON.parse(fs.readFileSync(step2EnvelopePath, 'utf-8'));
    expect(env2.inputs.predecessor_receipts).toContain(step1ReceiptPath);
    expect(env2.environment.working_directory).toBe(path.resolve(worktreeDir));
    expect(env2.provider.type).toBe('skill');
    expect(env2.provider.target).toBe('pc-issue-work');


    // Simulate Subagent execution writing receipt and compact report
    fs.writeFileSync(
      step2ReceiptPath,
      '# Implementation Receipt\n\n- Tests: 10 passed\n- Commit: b2c3d4e5\n',
    );
    const report2: CompactReceiptReport = {
      execution_status: 'succeeded',
      result: {
        outcome: 'implemented',
        self_review: passingReview, quality_gates: 'passed', external_compute: 'none',
        commit: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3',
      },
      receipt_path: step2ReceiptPath,
      summary: 'Implemented feature and verified test suite.',
    };

    const incomplete = runLifecycleKernelCli(['complete', '--receipt-root', rootDir, '--report',
      JSON.stringify({ ...report2, result: { external_compute: 'none' } })]);
    expect(JSON.parse(incomplete.stdout)).toMatchObject({ action: 'continue_same_dispatch',
      missing_evidence: ['commit', 'quality_gates', 'self_review'] });

    // A bare completion claim must not close the dispatch or permit inline steering.
    const unreviewed = runLifecycleKernelCli(['complete', '--receipt-root', rootDir, '--report',
      JSON.stringify({ ...report2, result: { ...report2.result, self_review: 'completed' } }),
      '--decision', 'continue', '--next-stage', 'issue_verify', '--reason', 'Try to advance']);
    expect(JSON.parse(unreviewed.stdout)).toMatchObject({
      action: 'continue_same_dispatch', dispatch_id: p2.dispatch_id, missing_evidence: ['self_review'],
    });

    // A partly completed multi-job run must keep the original dispatch and its attempt.
    const checked = { status: 'completed', job_id: '42', exit_code: '0:0', checked_artifacts: ['/project/results/output.tsv'] };
    const stillRunning = { ...report2, result: { ...report2.result,
      external_compute: [checked, { job_id: '43', status: 'running' }] } };
    const progress = runLifecycleKernelCli(['complete', '--receipt-root', rootDir, '--report', JSON.stringify(stillRunning)]);
    expect(JSON.parse(progress.stdout)).toEqual({
      action: 'continue_same_dispatch',
      dispatch_id: p2.dispatch_id,
      missing_evidence: ['external_compute'],
      diagnostics: expect.arrayContaining([
        expect.stringContaining('result.external_compute[1].status must be "completed"'),
      ]),
    });
    // A completed job and a pre-existing path alone cannot establish this delivery.
    report2.result.external_compute = checked;
    const noDelivery = runLifecycleKernelCli(['complete', '--receipt-root', rootDir, '--report', JSON.stringify(report2)]);
    expect(JSON.parse(noDelivery.stdout)).toMatchObject({
      action: 'continue_same_dispatch',
      missing_evidence: ['external_compute'],
      diagnostics: expect.arrayContaining([
        expect.stringContaining('result.external_compute.artifact_delivery must be a structured delivery object from deliver-artifacts.py'),
      ]),
    });
    const delivered = { ...checked, artifact_delivery: { outcome: 'delivered', project_root: '/project',
      verified_files: 1, provenance: 'Job 42 produced results/output.tsv in fresh job scratch at the delivered revision.' } };
    report2.result.external_compute = [delivered, { ...delivered, job_id: '43', artifact_delivery: {
      ...delivered.artifact_delivery, provenance: 'Job 43 verified permitted reuse of job 42 output against its accepted digest.' } }];
    const comp2 = runLifecycleKernelCli([
      'complete',
      '--receipt-root', rootDir,
      '--dispatch-id', p2.dispatch_id,
      '--report', JSON.stringify(report2),
    ]);
    expect(comp2.status).toBe(0);
    expect(JSON.parse(comp2.stdout)).toMatchObject({ dispatch_id: p2.dispatch_id, execution_status: 'succeeded' });

    // ==========================================
    // Phase 3: Verification Stage (Skill Provider)
    // ==========================================
    const env3Res = runDispatchTaskCli(rootDir, {
      stage: 'issue_verify',
      objective: 'Run integrated acceptance verification',
      provider: {
        type: 'skill',
        target: 'pc-issue-verify',
      },
      workdir: worktreeDir,
      predecessor_receipts: [step2ReceiptPath],
    });
    expect(env3Res.status).toBe(0);
    const p3 = JSON.parse(env3Res.stdout);
    const step3EnvelopePath = p3.envelope_path;
    const step3ReceiptPath = p3.receipt_path;

    const env3: TaskInputEnvelope = JSON.parse(fs.readFileSync(step3EnvelopePath, 'utf-8'));
    expect(env3.inputs.predecessor_receipts).toContain(step2ReceiptPath);


    fs.writeFileSync(step3ReceiptPath, '# Integrated Acceptance Receipt\nOutcome: verified\n');

    const report3: CompactReceiptReport = {
      execution_status: 'succeeded',
      result: { outcome: 'verified' },
      receipt_path: step3ReceiptPath,
      summary: 'Verification succeeded.',
    };

    const comp3 = runLifecycleKernelCli([
      'complete',
      '--receipt-root', rootDir,
      '--dispatch-id', p3.dispatch_id,
      '--report', JSON.stringify(report3),
    ]);
    expect(comp3.status).toBe(0);

    const resolveRes = runLifecycleKernelCli([
      'resolve',
      '--receipt-root', rootDir,
      '--decision', 'finish',
      '--reason', 'All stages completed successfully',
    ]);
    expect(resolveRes.status).toBe(0);

    // Inspect final state
    const stateShow = runLifecycleKernelCli(['inspect', '--receipt-root', rootDir, '--json']);
    const finalState = JSON.parse(stateShow.stdout);
    expect(finalState.current_stage).toBe('completed');
    expect(finalState.stage_status).toBe('succeeded');
    expect(finalState.completed_stages_count).toBe(3);
  }, 60000);

  it('S4.2: handles script execution failure with report and budget increment', () => {
    // A script kernel that encounters a failure condition
    const failingScriptPath = path.join(testEnv.dir, 'failing_kernel.py');
    const content = `#!/usr/bin/env python3
import json
import sys

report = {
    "execution_status": "failed",
    "result": {"error": "Compilation failed due to syntax error"},
    "receipt_path": "/tmp/fail-receipt.md",
    "summary": "Build error during compilation."
}
print(json.dumps(report))
sys.exit(1)
`;
    fs.writeFileSync(failingScriptPath, content, 'utf-8');

    runLifecycleKernelCli([
      'init',
      '--receipt-root', testEnv.dir,
      '--root-issue', '99',
      '--workflow', writeManualWorkflow(testEnv.dir),
    ]);

    const prepRes = runDispatchTaskCli(testEnv.dir, {
      stage: 'stage_2_work',
      objective: 'Run failing kernel script',
      provider: {
        type: 'skill',
        target: 'pc-issue-work',
      },
      workdir: testEnv.dir,
    });
    const prepData = JSON.parse(prepRes.stdout);

    const execResult = runPython(failingScriptPath, []);
    expect(execResult.status).toBe(1);

    const report: CompactReceiptReport = JSON.parse(execResult.stdout);
    expect(report.execution_status).toBe('failed');
    expect(report.summary).toContain('Build error');

    // Complete with failed report and receipt
    fs.writeFileSync(prepData.receipt_path, '# Failure Receipt\nError during build');
    const compRes = runLifecycleKernelCli([
      'complete',
      '--receipt-root', testEnv.dir,
      '--dispatch-id', prepData.dispatch_id,
      '--report', JSON.stringify({
        execution_status: 'failed',
        result: report.result,
        receipt_path: prepData.receipt_path,
        summary: report.summary,
      }),
    ]);
    expect(compRes.status).toBe(0);

    const stateShow = runLifecycleKernelCli(['inspect', '--receipt-root', testEnv.dir, '--json']);
    const stateObj = JSON.parse(stateShow.stdout);
    expect(stateObj.budgets.delivery_attempts_used).toBe(1);
    expect(stateObj.stage_status).toBe('failed');
  }, 20000);

  it('S4.3: rejects invalid dispatch input without changing run state', () => {
    runLifecycleKernelCli([
      'init',
      '--receipt-root', testEnv.dir,
      '--root-issue', '100',
    ]);

    const stateFile = path.join(testEnv.dir, 'state.json');
    const stateBefore = fs.readFileSync(stateFile, 'utf-8');

    // Attempt invalid dispatch (missing required objective)
    const result = runDispatchTaskCli(testEnv.dir, {
      stage: 'stage_1_plan',
      provider: {
        type: 'skill',
        target: 'pc-issue-plan',
      },
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/objective/i);

    const validRequest = {
      request_id: 'plan-100',
      stage: 'stage_1_plan',
      objective: 'Plan issue 100',
      provider: { type: 'skill', target: 'pc-issue-plan' },
    };
    const missingId = runDispatchTaskCli(testEnv.dir, {
      ...validRequest,
      request_id: undefined,
    });
    expect(missingId.status).not.toBe(0);
    expect(missingId.stderr).toMatch(/request_id/i);

    const requestPath = path.join(testEnv.dir, 'request.json');
    fs.writeFileSync(requestPath, JSON.stringify(validRequest));
    const extraOption = runLifecycleKernelCli([
      'dispatch', '--receipt-root', testEnv.dir, '--request', requestPath,
      '--decision', 'continue',
    ]);
    expect(extraOption.status).not.toBe(0);
    expect(extraOption.stderr).toMatch(/unknown option.*--decision/i);

    // Envelope 01-input.json should not exist
    expect(fs.existsSync(path.join(testEnv.dir, '01-input.json'))).toBe(false);

    // State file must remain completely unaltered
    const stateAfter = fs.readFileSync(stateFile, 'utf-8');
    expect(stateAfter).toBe(stateBefore);
  }, 20000);
});
