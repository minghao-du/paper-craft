import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  completeDispatch,
  dispatchTask,
  initWorkflow,
  inspectState,
  loadEnvelope,
  resolveDecision,
} from "../src/run-operations/index.js";
import {
  evaluateDispatch,
  evaluateGateDispositions,
  loadAndValidateWorkflow,
} from "../src/workflow-policy/index.js";
import type {
  CompletionRecordView,
  DeliveryState,
} from "../src/workflow-policy/types.js";
import { createTestDir, runLifecycleKernelCli } from "./helpers.js";

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed:\n${res.stderr}`);
  }
  return (res.stdout ?? "").trim();
}

function setupTempGitRepo(rootDir: string): {
  repoDir: string;
  originBare: string;
  baseSha: string;
} {
  const originBare = path.join(rootDir, "origin.git");
  const repoDir = path.join(rootDir, "repo");
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(rootDir, "init", "--bare", "--initial-branch=main", "origin.git");
  runGit(repoDir, "init", "--initial-branch=main");
  runGit(repoDir, "config", "user.name", "Kernel Tester");
  runGit(repoDir, "config", "user.email", "kernel@example.com");
  runGit(repoDir, "config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(repoDir, ".gitignore"), ".paper-craft/\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Repo\n", "utf8");
  runGit(repoDir, "add", ".gitignore", "README.md");
  runGit(repoDir, "commit", "-m", "Initial commit");
  runGit(repoDir, "remote", "add", "origin", originBare);
  runGit(repoDir, "push", "origin", "main");
  fs.mkdirSync(path.join(repoDir, ".paper-craft"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, ".paper-craft", "workspace-config.json"),
    JSON.stringify({
      schema_version: "1.0",
      delivery_target: "local/repo",
      base_remote: "origin",
      push_remote: "origin",
      base_branch: "main",
      worktree_container: "../worktrees",
      shared_paths: [],
    }),
  );
  return {
    repoDir,
    originBare,
    baseSha: runGit(repoDir, "rev-parse", "HEAD"),
  };
}

describe("Deepened Orchestrator Kernel (EnvironmentIntent, GateDisposition, Inline Complete, Checkpointed Finish)", () => {
  let testEnv: { dir: string; cleanup: () => void };

  beforeEach(() => {
    testEnv = createTestDir("pc-deepened-");
  });

  afterEach(() => {
    testEnv.cleanup();
  });

  it("EnvironmentIntent: pre-merge rework reuses unmerged feature branch with expectedHead; post-merge rework creates fresh branch", () => {
    const { repoDir, originBare } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = path.join(testEnv.dir, "receipts");
    initWorkflow({
      receipt_root: receiptRoot,
      root_issue: "100",
      repo_dir: repoDir,
    });

    // Plan direct
    const plan = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "plan-1",
      stage: "stage_1_plan",
      objective: "Plan 100",
    });
    fs.writeFileSync(plan.receipt_path, "# Plan\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: plan.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "direct" },
        receipt_path: plan.receipt_path,
        summary: "Direct",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Direct plan",
        plan_dispatch_id: plan.dispatch_id,
        next_stage: "stage_2_work",
      },
    });

    // Attempt 1 work creates fresh branch issue-100
    const work1 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "work-1",
      stage: "stage_2_work",
      objective: "Implement 100",
    });
    const env1 = loadEnvelope(work1.envelope_path);
    expect(env1.environment.branch).toBe("issue-100");
    const wt1 = env1.environment.working_directory;
    fs.writeFileSync(path.join(wt1, "feature.txt"), "v1\n");
    runGit(wt1, "add", "feature.txt");
    runGit(wt1, "commit", "-m", "feat: v1");
    const sha1 = runGit(wt1, "rev-parse", "HEAD");

    fs.writeFileSync(work1.receipt_path, "# Work 1\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work1.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: sha1,
          quality_gates: "passed",
          self_review: "inline_docs_only",
          external_compute: "none",
          research_state_impact: "none",
          research_impact_reason: "Pure implementation.",
        },
        receipt_path: work1.receipt_path,
        summary: "Work 1 done",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Land v1",
        next_stage: "stage_2_land",
      },
    });

    // Pre-merge landing fails with rework_needed
    const land1 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "land-1",
      stage: "stage_2_land",
      objective: "Land 100",
    });
    const landEnv1 = loadEnvelope(land1.envelope_path);
    expect(landEnv1.environment.working_directory).toBe(wt1);
    expect(landEnv1.environment.branch).toBe("issue-100");
    expect(landEnv1.environment.commit).toBe(sha1);

    fs.writeFileSync(land1.receipt_path, "# Land 1 rework\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land1.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "rework_needed" },
        receipt_path: land1.receipt_path,
        summary: "PR check failed",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Pre-merge rework",
        next_stage: "stage_2_work",
      },
    });

    // Attempt 2 pre-merge rework MUST reuse unmerged branch issue-100 with expectedHead = sha1
    const work2 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "work-2",
      stage: "stage_2_work",
      objective: "Fix PR check",
      attempt_intent: "new",
    });
    const env2 = loadEnvelope(work2.envelope_path);
    expect(env2.environment.working_directory).toBe(wt1);
    expect(env2.environment.branch).toBe("issue-100");
    expect(env2.environment.commit).toBe(sha1);

    fs.writeFileSync(path.join(wt1, "feature.txt"), "v2\n");
    runGit(wt1, "add", "feature.txt");
    runGit(wt1, "commit", "-m", "feat: v2");
    const sha2 = runGit(wt1, "rev-parse", "HEAD");
    fs.writeFileSync(work2.receipt_path, "# Work 2\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work2.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: sha2,
          quality_gates: "passed",
          self_review: "completed",
          external_compute: "none",
        },
        receipt_path: work2.receipt_path,
        summary: "Work 2 done",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Retry land",
        next_stage: "stage_2_land",
      },
    });

    // Merge issue-100 into bare origin main to simulate real landing
    runGit(repoDir, "fetch", "origin");
    runGit(repoDir, "merge", "--ff-only", sha2);
    runGit(repoDir, "push", originBare, "main");
    const mergedSha = runGit(repoDir, "rev-parse", "HEAD");

    const land2 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "land-2",
      stage: "stage_2_land",
      objective: "Land 100 v2",
    });
    fs.writeFileSync(land2.receipt_path, "# Land 2 merged\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land2.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: mergedSha },
        receipt_path: land2.receipt_path,
        summary: "Merged",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Mark landed and complete sequence",
        mark_landed: "100",
        landing_dispatch_id: land2.dispatch_id,
        complete_sequence: true,
        next_stage: "stage_3_verify",
      },
    });

    // Stage 3 verify runs in detached worktree at mergedSha and reports rework_needed
    const verify1 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "verify-1",
      stage: "stage_3_verify",
      objective: "Verify 100",
    });
    const verifyEnv = loadEnvelope(verify1.envelope_path);
    expect(verifyEnv.environment.branch).toBeNull();
    expect(verifyEnv.environment.commit).toBe(mergedSha);

    fs.writeFileSync(verify1.receipt_path, "# Verify failed\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: verify1.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "rework_needed" },
        receipt_path: verify1.receipt_path,
        summary: "Verification found regression",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Post-merge rework",
        next_stage: "stage_2_work",
      },
    });

    // Attempt 3 post-merge rework MUST create a fresh feature branch from origin/main
    const work3 = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "work-3",
      stage: "stage_2_work",
      objective: "Fix post-merge regression",
      attempt_intent: "new",
    });
    const env3 = loadEnvelope(work3.envelope_path);
    expect(env3.environment.branch).toBe("issue-100-rework-3");
    expect(env3.environment.working_directory).not.toBe(wt1);
    expect(env3.environment.commit).toBe(mergedSha);
  }, 20000);

  it("GateDisposition & --skip-stage: enforces mandatory guardrails, allows discretionary skips, and invalidates skips on rework", () => {
    const workflow = loadAndValidateWorkflow();
    const baseState: DeliveryState = {
      rootIssueId: "10",
      currentIssueId: "10",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: {
        items: [
          {
            issue_id: "10",
            stage: "landed",
            status: "landed",
            budgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
            landed: true,
            land_dispatch_id: "l1",
            land_receipt_path: "/r/l1.md",
            landed_attempt: 1,
          },
        ],
        current_index: 0,
        completed: true,
      },
    };

    const baseWork: CompletionRecordView = {
      dispatch_id: "w1",
      step_index: 2,
      stage: "stage_2_work",
      issue_id: "10",
      execution_status: "succeeded",
      result: {
        outcome: "completed",
        commit: "a".repeat(40),
        quality_gates: "passed",
        self_review: "completed",
        external_compute: "none",
      },
      observed_changed_paths: ["src/app.ts"],
      receipt_path: "/r/w1.md",
    };

    // Mandatory issue_verify triggers
    const verifyTriggerCases: Array<{
      label: string;
      state: DeliveryState;
      history: CompletionRecordView[];
    }> = [
      {
        label: "decomposed",
        state: {
          ...baseState,
          sequence: {
            ...baseState.sequence!,
            items: [
              baseState.sequence!.items[0],
              { ...baseState.sequence!.items[0], issue_id: "11" },
            ],
          },
        },
        history: [baseWork],
      },
      {
        label: "refactor_landed",
        state: baseState,
        history: [
          baseWork,
          {
            dispatch_id: "r1",
            step_index: 4,
            stage: "stage_4_refactor_execute",
            issue_id: "10",
            execution_status: "succeeded",
            result: { outcome: "completed" },
          },
        ],
      },
      {
        label: "no_change",
        state: {
          ...baseState,
          rootNoChangeEvidence: {
            dispatch_id: "w1",
            receipt_path: "/r/w1.md",
            delivery_attempt: 1,
            base_commit: "b".repeat(40),
            work_commit: "a".repeat(40),
            reason: "Already implemented",
          },
        },
        history: [baseWork],
      },
      {
        label: "external_compute",
        state: baseState,
        history: [
          {
            ...baseWork,
            result: {
              ...baseWork.result,
              external_compute: {
                status: "completed",
                job_id: "j1",
                exit_code: 0,
                checked_artifacts: ["/data/out.tsv"],
              },
            },
          },
        ],
      },
      {
        label: "artifact_locations",
        state: baseState,
        history: [
          {
            ...baseWork,
            result: {
              ...baseWork.result,
              artifact_locations: ["gs://bucket/model.pt"],
            },
          },
        ],
      },
    ];

    for (const tc of verifyTriggerCases) {
      const disp = evaluateGateDispositions({
        workflow,
        deliveryState: tc.state,
        completedStages: tc.history,
      });
      expect(disp.issue_verify.status, tc.label).toBe("mandatory");
    }

    // Pipeline paths trigger mandatory refactor_audit; research_state_impact triggers mandatory research_record
    const pipelineAndResearchDisp = evaluateGateDispositions({
      workflow,
      deliveryState: baseState,
      completedStages: [
        {
          ...baseWork,
          observed_changed_paths: ["workflow/rules/align.smk"],
          result: { ...baseWork.result, research_state_impact: "required" },
        },
      ],
    });
    expect(pipelineAndResearchDisp.refactor_audit.status).toBe("mandatory");
    expect(pipelineAndResearchDisp.research_record.status).toBe("mandatory");

    // End-to-end skip + Git diff observed_changed_paths + staleness invalidation
    const { repoDir } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = path.join(testEnv.dir, "receipts-skip");
    initWorkflow({
      receipt_root: receiptRoot,
      root_issue: "20",
      repo_dir: repoDir,
    });

    const p = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "p1",
      stage: "stage_1_plan",
      objective: "Plan 20",
    });
    fs.writeFileSync(p.receipt_path, "# Plan\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: p.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "direct" },
        receipt_path: p.receipt_path,
        summary: "Direct",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Direct",
        plan_dispatch_id: p.dispatch_id,
        next_stage: "stage_2_work",
      },
    });

    // Missing research_impact_reason triggers continue_same_dispatch (inline_resolve not run)
    const w = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "w1",
      stage: "stage_2_work",
      objective: "Work 20",
    });
    const wEnv = loadEnvelope(w.envelope_path);
    const wt = wEnv.environment.working_directory;
    fs.mkdirSync(path.join(wt, "workflow"), { recursive: true });
    fs.writeFileSync(path.join(wt, "workflow", "Snakefile"), "rule all:\n    input: []\n");
    runGit(wt, "add", "workflow/Snakefile");
    runGit(wt, "commit", "-m", "Add workflow Snakefile");
    const wCommit = runGit(wt, "rev-parse", "HEAD");
    fs.writeFileSync(w.receipt_path, "# Work 20\n");

    const incomplete = completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: w.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: wCommit,
          quality_gates: "passed",
          self_review: "completed",
          external_compute: "none",
          research_state_impact: "none",
        },
        receipt_path: w.receipt_path,
        summary: "Missing reason",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Should not run",
        next_stage: "stage_2_land",
      },
    });
    expect(incomplete).toMatchObject({
      action: "continue_same_dispatch",
      missing_evidence: ["research_impact_reason"],
    });
    expect(inspectState({ receipt_root: receiptRoot }).active_dispatch).not.toBeNull();

    // Settle with valid reason and verify observed_changed_paths collected from Git
    const settledWork = completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: w.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: wCommit,
          quality_gates: "passed",
          self_review: "completed",
          external_compute: "none",
          research_state_impact: "none",
          research_impact_reason: "No scientific state changes.",
        },
        receipt_path: w.receipt_path,
        summary: "Work settled",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Proceed to land",
        next_stage: "stage_2_land",
      },
    });
    expect(settledWork).toMatchObject({
      observed_changed_paths: ["workflow/Snakefile"],
      decision_record: { next_stage: "stage_2_land" },
    });

    const land = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "l1",
      stage: "stage_2_land",
      objective: "Land 20",
    });
    fs.writeFileSync(land.receipt_path, "# Landed\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: wCommit },
        receipt_path: land.receipt_path,
        summary: "Landed",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Complete sequence",
        mark_landed: "20",
        landing_dispatch_id: land.dispatch_id,
        complete_sequence: true,
      },
    });

    // Mandatory refactor_audit cannot be skipped (via CLI --skip-stage)
    const skipAuditCli = runLifecycleKernelCli([
      "resolve",
      "--receipt-root",
      receiptRoot,
      "--decision",
      "continue",
      "--skip-stage",
      "stage_4_refactor_audit",
      "--reason",
      "Try skip mandatory audit",
    ]);
    expect(skipAuditCli.status).not.toBe(0);
    expect(skipAuditCli.stderr).toContain("Cannot skip mandatory stage 'stage_4_refactor_audit'");

    // Discretionary issue_verify and research_record CAN be skipped via --skip-stage
    const skipVerifyRes = resolveDecision({
      receipt_root: receiptRoot,
      decision: "continue",
      skip_stages: ["stage_3_verify", "stage_6_research_record"],
      reason: "Direct pure workflow change with self-review and no research impact.",
    });
    expect(skipVerifyRes.skip_stages).toEqual([
      "stage_3_verify",
      "stage_6_research_record",
    ]);
    let inspected = inspectState({ receipt_root: receiptRoot });
    expect(inspected.gate_dispositions?.issue_verify).toMatchObject({
      status: "discretionary",
      resolved: true,
      via: "skipped",
    });
    expect(inspected.gate_dispositions?.research_record).toMatchObject({
      status: "discretionary",
      resolved: true,
      via: "skipped",
    });

    // Subsequent rework invalidates prior skips
    resolveDecision({
      receipt_root: receiptRoot,
      decision: "continue",
      next_stage: "stage_2_work",
      reason: "Route to rework on stage_2_work",
    });
    const rework = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "w2",
      stage: "stage_2_work",
      objective: "Rework 20",
      attempt_intent: "new",
    });
    fs.writeFileSync(rework.receipt_path, "# Rework 20\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: rework.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: wCommit,
          quality_gates: "passed",
          self_review: "completed",
          external_compute: "none",
        },
        receipt_path: rework.receipt_path,
        summary: "Rework done",
      },
    });
    inspected = inspectState({ receipt_root: receiptRoot });
    expect(inspected.gate_dispositions?.issue_verify.resolved).toBe(false);
    expect(inspected.gate_dispositions?.research_record.resolved).toBe(false);
  }, 20000);

  it("Checkpointed finish: preserves closure checkpoint on incomplete cleanup and skips closeTree on retry", () => {
    const receiptRoot = path.join(testEnv.dir, "receipts-finish");
    initWorkflow({
      receipt_root: receiptRoot,
      root_issue: "300",
      delivery_target: "owner/repo",
    });

    // Complete plan -> work -> land -> skip discretionary gates
    const plan = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "p1",
      stage: "stage_1_plan",
      objective: "Plan 300",
      workdir: testEnv.dir,
    });
    fs.writeFileSync(plan.receipt_path, "# Plan\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: plan.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "direct" },
        receipt_path: plan.receipt_path,
        summary: "Direct",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Accept plan",
        plan_dispatch_id: plan.dispatch_id,
        next_stage: "stage_2_work",
      },
    });

    const work = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "w1",
      stage: "stage_2_work",
      objective: "Work 300",
      workdir: testEnv.dir,
    });
    const commitSha = "d".repeat(40);
    fs.writeFileSync(work.receipt_path, "# Work\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: commitSha,
          quality_gates: "passed",
          self_review: "completed",
          external_compute: "none",
        },
        receipt_path: work.receipt_path,
        summary: "Work complete",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Land 300",
        next_stage: "stage_2_land",
      },
    });

    const land = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "l1",
      stage: "stage_2_land",
      objective: "Land 300",
      workdir: testEnv.dir,
    });
    fs.writeFileSync(land.receipt_path, "# Land\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: commitSha },
        receipt_path: land.receipt_path,
        summary: "Landed",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Skip discretionary gates after self-reviewed direct code change",
        mark_landed: "300",
        landing_dispatch_id: land.dispatch_id,
        complete_sequence: true,
        skip_stages: [
          "stage_4_refactor_audit",
          "stage_3_verify",
          "stage_6_research_record",
        ],
      },
    });

    let closeTreeCalls = 0;
    let cleanupCalls = 0;
    const closeTreeHook = (params: {
      repository: string;
      accepted: Array<{ repository: string; number: number; receipt: string }>;
    }) => {
      closeTreeCalls += 1;
      return {
        status: "closed" as const,
        verifiedClosed: params.accepted.map((a) => ({
          repository: a.repository,
          number: a.number,
          state: "closed" as const,
          reason: "completed" as const,
          url: `https://github.com/${a.repository}/issues/${a.number}`,
          receipt: a.receipt,
        })),
      };
    };

    // First finish: closeTree succeeds, cleanup returns incomplete
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "finish",
        reason: "Finish 300",
        hooks: {
          closeTree: closeTreeHook,
          cleanup: () => {
            cleanupCalls += 1;
            return {
              outcome: "incomplete",
              candidates: [
                {
                  candidate: {
                    kind: "task_branch",
                    branch: "issue-300",
                    worktree: "/tmp/wt-300",
                  },
                  worktree: {
                    status: "retained",
                    reasonCode: "DIRTY_WORKTREE",
                    reason: "Uncommitted file in worktree",
                  },
                },
              ],
              unresolved: [],
            };
          },
        },
      }),
    ).toThrow(/workspace cleanup is incomplete/);

    expect(closeTreeCalls).toBe(1);
    expect(cleanupCalls).toBe(1);

    const midInspection = inspectState({ receipt_root: receiptRoot });
    expect(midInspection.current_stage).not.toBe("completed");
    expect(midInspection.stage_status).toBe("blocked");
    expect(midInspection.finalization?.closure?.status).toBe("closed");
    expect(midInspection.finalization?.cleanup?.status).toBe("incomplete");

    // Second finish after fixing blocker: MUST skip closeTree and complete cleanup
    const finished = resolveDecision({
      receipt_root: receiptRoot,
      decision: "finish",
      reason: "Retry finish after cleaning worktree",
      hooks: {
        closeTree: closeTreeHook,
        cleanup: () => {
          cleanupCalls += 1;
          return {
            outcome: "cleaned",
            candidates: [],
            unresolved: [],
          };
        },
      },
    });

    expect(finished.decision).toBe("finish");
    expect(closeTreeCalls).toBe(1);
    expect(cleanupCalls).toBe(2);

    const finalInspection = inspectState({ receipt_root: receiptRoot });
    expect(finalInspection.current_stage).toBe("completed");
    expect(finalInspection.stage_status).toBe("succeeded");
    expect(finalInspection.finish_check.status).toBe("finished");
    expect(finalInspection.finalization?.closure?.status).toBe("closed");
    expect(finalInspection.finalization?.cleanup?.status).toBe("cleaned");
  }, 20000);

  it("EvaluateDispatch pure unit check: distinguishes pre-merge vs post-merge EnvironmentIntent", () => {
    const workflow = loadAndValidateWorkflow();
    const statePreMerge: DeliveryState = {
      rootIssueId: "50",
      currentIssueId: "50",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: {
        items: [
          {
            issue_id: "50",
            stage: "stage_2_land",
            status: "pending",
            budgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
            landed: false,
          },
        ],
        current_index: 0,
        completed: false,
      },
    };
    const preMergeEval = evaluateDispatch({
      workflow,
      deliveryState: statePreMerge,
      request: { stage: "stage_2_work", attempt_intent: "new" },
      preparedWorkspaces: [
        {
          step_index: 2,
          stage: "stage_2_work",
          issue_id: "50",
          kind: "fresh_feature_branch",
          worktree: "/wt/issue-50",
          branch: "issue-50",
          commit: "a".repeat(40),
          created: true,
        },
      ],
      completedStages: [
        {
          dispatch_id: "02-stage_2_work-issue-50-try-1",
          step_index: 2,
          stage: "stage_2_work",
          issue_id: "50",
          execution_status: "succeeded",
          result: { commit: "b".repeat(40) },
        },
      ],
    });
    expect(preMergeEval.task.environmentIntent).toEqual({
      kind: "reuse_unmerged_feature",
      issueId: "50",
      branch: "issue-50",
      expectedHead: "b".repeat(40),
    });

    const statePostMerge: DeliveryState = {
      ...statePreMerge,
      sequence: {
        items: [
          {
            ...statePreMerge.sequence!.items[0],
            landed: true,
            land_dispatch_id: "l1",
            land_receipt_path: "/r/l1.md",
            landed_attempt: 1,
          },
        ],
        current_index: 0,
        completed: true,
      },
    };
    const postMergeEval = evaluateDispatch({
      workflow,
      deliveryState: statePostMerge,
      request: { stage: "stage_2_work", attempt_intent: "new" },
      preparedWorkspaces: [
        {
          step_index: 2,
          stage: "stage_2_work",
          issue_id: "50",
          kind: "fresh_feature_branch",
          worktree: "/wt/issue-50",
          branch: "issue-50",
          commit: "a".repeat(40),
          created: true,
        },
      ],
      completedStages: [
        {
          dispatch_id: "l1",
          step_index: 3,
          stage: "stage_2_land",
          issue_id: "50",
          execution_status: "succeeded",
          result: { outcome: "landed", merged: true, mergedCommit: "c".repeat(40) },
        },
      ],
    });
    expect(postMergeEval.task.environmentIntent).toEqual({
      kind: "fresh_feature_branch",
      issueId: "50",
      branch: "issue-50-rework-2",
    });
  });
});
