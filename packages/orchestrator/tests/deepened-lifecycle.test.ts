import { passingReview } from "../../../tests/support/review.js";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resumeWork, issueWorkScope } from "../../workspace/src/index.js";
import {
  completeDispatch,
  dispatchTask,
  initWorkflow,
  inspectState,
  loadEnvelope,
  parseResolveOptions,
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

function layoutEvidence(wt: string, receipt: string) {
  const report = spawnSync("python3", [
    "skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py",
    "--repo-dir", wt, "--tree", "HEAD", "--baseline", "origin/main", "--json",
  ], { encoding: "utf8" });
  expect(report.status, report.stderr || report.stdout).toBe(0);
  const layout_report = receipt + ".layout.json";
  fs.writeFileSync(layout_report, report.stdout);
  return { status: "passed", layout_report };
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

  function planDirectDelivery(repoDir: string) {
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

    return receiptRoot;
  }

  it("keeps interrupted work recoverable across a failed retry and retires it on delivery", () => {
    const { repoDir, baseSha } = setupTempGitRepo(testEnv.dir);
    const receipt_root = planDirectDelivery(repoDir);
    const start = (n: number) => dispatchTask({
      receipt_root, request_id: `work-${n}`, stage: "stage_2_work", objective: "Implement 100",
      attempt_intent: n === 1 ? "same" : "new",
    });
    const complete = (task: ReturnType<typeof start>, status: "blocked" | "failed" | "succeeded", result: Record<string, unknown>) => {
      fs.writeFileSync(task.receipt_path, "# Work evidence\n");
      return completeDispatch({
        receipt_root, dispatch_id: task.dispatch_id,
        report: { execution_status: status, result, receipt_path: task.receipt_path, summary: status },
      });
    };
    const retry = () => resolveDecision({ receipt_root, decision: "continue", reason: "Retry authorized", next_stage: "stage_2_work" });
    const first = start(1);
    const wt = loadEnvelope(first.envelope_path).environment.working_directory;
    const file = path.join(wt, "README.md");
    fs.appendFileSync(file, "partial work\n");
    const interrupted = { workspace_handoff: { owned_paths: ["README.md"] } };
    expect(complete(first, "blocked", interrupted)).toMatchObject({ workspace_handoff: { status: "saved" } });
    expect(runGit(wt, "status", "--porcelain")).toBe("");
    expect(runGit(wt, "rev-parse", "HEAD")).toBe(baseSha);
    retry();
    const second = start(2);
    expect(loadEnvelope(second.envelope_path).inputs.parameters?.workspace_handoff).toEqual({ status: "saved" });
    expect(complete(second, "failed", {})).toMatchObject({ workspace_handoff: { status: "saved" } });
    retry();
    const third = start(3);
    expect(loadEnvelope(third.envelope_path).inputs.parameters?.workspace_handoff).toEqual({ status: "saved" });
    const evidence = { quality_gates: "passed", self_review: passingReview, external_compute: "none",
      research_state_impact: "none", research_impact_reason: "Documentation only" };
    expect(complete(third, "succeeded", { ...evidence, commit: baseSha, no_change_base: baseSha }))
      .toMatchObject({ action: "continue_same_dispatch" });
    const handoff = (action: string) => {
      const cli = path.resolve("packages/workspace/src/cli.ts");
      const res = spawnSync(process.execPath, ["--import", "tsx", cli, "handoff", action, "--input-envelope", third.envelope_path], { encoding: "utf8" });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      return JSON.parse(res.stdout);
    };
    expect(handoff("resume")).toMatchObject({ status: "restored" });
    expect(fs.readFileSync(file, "utf8")).toBe("# Repo\npartial work\n");
    // A completion replay must not suspend the next worker's live changes.
    complete(first, "blocked", interrupted);
    runGit(wt, "commit", "-m", "docs: complete", "--", "README.md");
    const commit = runGit(wt, "rev-parse", "HEAD");
    expect(complete(third, "succeeded", { ...evidence, commit })).toMatchObject({ execution_status: "succeeded" });
    expect(runGit(wt, "show", "HEAD:README.md")).toContain("partial work");
    expect(runGit(wt, "for-each-ref", "refs/paper-craft/handoff")).toBe("");
  });

  it("keeps undeclared edits in place and pins the task's advanced HEAD on retry", () => {
    const { repoDir } = setupTempGitRepo(testEnv.dir);
    const receipt_root = planDirectDelivery(repoDir);
    const request = { receipt_root, stage: "stage_2_work", objective: "Implement 100" };
    const work = dispatchTask({ ...request, request_id: "first", parameters: { workspace_handoff: { status: "saved" } } });
    const env = loadEnvelope(work.envelope_path);
    expect(env.inputs.parameters?.workspace_handoff).toBeUndefined();
    const wt = env.environment.working_directory;
    fs.appendFileSync(path.join(wt, "README.md"), "documented\n");
    runGit(wt, "commit", "-am", "docs: verified work");
    const commit = runGit(wt, "rev-parse", "HEAD");
    const draft = path.join(wt, "personal.txt");
    fs.writeFileSync(draft, "untouched");
    fs.writeFileSync(work.receipt_path, "# Unknown file\n");
    const report = {
      execution_status: "failed", result: { commit }, receipt_path: work.receipt_path, summary: "Unknown file",
    };
    expect(completeDispatch({ receipt_root, dispatch_id: work.dispatch_id, report }))
      .toMatchObject({ workspace_handoff: { status: "preserved" } });
    expect(fs.readFileSync(draft, "utf8")).toBe("untouched");
    resolveDecision({ receipt_root, decision: "continue", reason: "Retry approved", next_stage: request.stage });
    const retry = { ...request, request_id: "retry", attempt_intent: "new" as const };
    expect(() => dispatchTask(retry)).toThrow(/Uncommitted changes/);
    fs.renameSync(draft, path.join(testEnv.dir, "personal.txt"));
    const resumed = loadEnvelope(dispatchTask(retry).envelope_path);
    expect(resumed.environment.commit).toBe(commit);
    expect(resumed.inputs.parameters?.workspace_handoff).toBeUndefined();
  });

  it("EnvironmentIntent: pre-merge rework reuses unmerged feature branch with expectedHead; post-merge rework creates fresh branch", () => {
    const { repoDir, originBare } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = planDirectDelivery(repoDir);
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
          self_review: { ...passingReview, engineering: { mode: "inline", reason: "README text only." } },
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
          self_review: passingReview,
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
        landing_dispatch_id: land2.dispatch_id,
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
    expect(verifyEnv.environment.primary_checkout).toBeUndefined();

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
        self_review: passingReview,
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
    fs.writeFileSync(path.join(wt, "workflow", "AGENTS.md"), "# Pipeline\n");
    runGit(wt, "add", "workflow/Snakefile", "workflow/AGENTS.md");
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
          self_review: passingReview,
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

    // A generic passed result cannot advance a pipeline delivery.
    const submit = (commit: string, quality_gates: unknown) => completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: w.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit,
          quality_gates,
          self_review: passingReview,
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
    expect(submit(wCommit, "passed")).toMatchObject({
      action: "continue_same_dispatch", missing_evidence: ["quality_gates.layout_report"],
    });
    const evidence = layoutEvidence(wt, w.receipt_path);
    expect(submit(runGit(wt, "rev-parse", "HEAD^"), evidence)).toMatchObject({
      action: "continue_same_dispatch", missing_evidence: ["commit"],
    });
    expect(inspectState({ receipt_root: receiptRoot }).active_dispatch?.dispatch_id).toBe(w.dispatch_id);
    expect(submit(wCommit, evidence)).toMatchObject({
      observed_changed_paths: ["workflow/AGENTS.md", "workflow/Snakefile"],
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
        landing_dispatch_id: land.dispatch_id,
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
    const submitRework = (commit: string) => completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: rework.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit,
          quality_gates: "passed",
          self_review: passingReview,
          external_compute: "none",
        },
        receipt_path: rework.receipt_path,
        summary: "Rework done",
      },
    });
    const reworkTree = loadEnvelope(rework.envelope_path).environment.working_directory;
    expect(submitRework(wCommit)).toMatchObject({
      action: "continue_same_dispatch", missing_evidence: ["commit"],
    });
    expect(submitRework(runGit(reworkTree, "rev-parse", "HEAD"))).toMatchObject({
      execution_status: "succeeded",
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
          self_review: passingReview,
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
        landing_dispatch_id: land.dispatch_id,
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

    const planEval = evaluateDispatch({
      workflow,
      deliveryState: {
        rootIssueId: "50",
        currentIssueId: "50",
        rootBudgets: { delivery_attempts_used: 0, delivery_attempts_max: 3 },
      },
      request: { stage: "stage_1_plan" },
    });
    expect(planEval.task.environmentIntent).toEqual({
      kind: "primary_checkout",
    });

    const auditEval = evaluateDispatch({
      workflow,
      deliveryState: statePostMerge,
      request: { stage: "stage_4_refactor_audit" },
      completedStages: [
        {
          dispatch_id: "l1",
          step_index: 3,
          stage: "stage_2_land",
          issue_id: "50",
          execution_status: "succeeded",
          result: {
            outcome: "landed",
            merged: true,
            mergedCommit: "C".repeat(40),
          },
        },
      ],
    });
    expect(auditEval.task.environmentIntent).toEqual({
      kind: "primary_checkout",
      minIntegratedCommit: "c".repeat(40),
    });

    const verifyEval = evaluateDispatch({
      workflow,
      deliveryState: statePostMerge,
      request: { stage: "stage_3_verify" },
      completedStages: [
        {
          dispatch_id: "l1",
          step_index: 3,
          stage: "stage_2_land",
          issue_id: "50",
          execution_status: "succeeded",
          result: {
            outcome: "landed",
            merged: true,
            mergedCommit: "C".repeat(40),
          },
        },
      ],
    });
    expect(verifyEval.task.environmentIntent).toEqual({
      kind: "detached_commit",
      commit: "c".repeat(40),
    });
  });

  it("Post-merge primary_checkout & detached_commit sync: fast-forwards primary checkout, auto-fetches detached verify commit, and fails fast on dirty behind primary", () => {
    const { repoDir, originBare, baseSha } = setupTempGitRepo(testEnv.dir);
    const otherClone = path.join(testEnv.dir, "other-clone");
    runGit(testEnv.dir, "clone", originBare, otherClone);
    runGit(otherClone, "config", "user.name", "Merger");
    runGit(otherClone, "config", "user.email", "merger@example.com");
    runGit(otherClone, "config", "commit.gpgsign", "false");

    const receiptRoot = path.join(testEnv.dir, "receipts-sync");
    initWorkflow({
      receipt_root: receiptRoot,
      root_issue: "101",
      repo_dir: repoDir,
    });

    // Plan direct
    const plan = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-plan",
      stage: "stage_1_plan",
      objective: "Plan 101",
    });
    fs.writeFileSync(plan.receipt_path, "# Plan 101\n");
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
        reason: "Accept direct plan",
        plan_dispatch_id: plan.dispatch_id,
        next_stage: "stage_2_work",
      },
    });

    // Work in isolated worktree (commits on feature branch, does not touch repoDir)
    const work = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-work",
      stage: "stage_2_work",
      objective: "Implement pipeline feature",
    });
    const workEnv = loadEnvelope(work.envelope_path);
    const wt = workEnv.environment.working_directory;
    fs.mkdirSync(path.join(wt, "workflow"), { recursive: true });
    fs.writeFileSync(path.join(wt, "workflow", "Snakefile"), "rule all:\n    input: []\n");
    fs.writeFileSync(path.join(wt, "workflow", "AGENTS.md"), "# Pipeline\n");
    runGit(wt, "add", "workflow/Snakefile", "workflow/AGENTS.md");
    runGit(wt, "commit", "-m", "feat: add Snakefile");
    const workSha = runGit(wt, "rev-parse", "HEAD");
    fs.writeFileSync(work.receipt_path, "# Work 101\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: workSha,
          quality_gates: layoutEvidence(wt, work.receipt_path),
          self_review: passingReview,
          external_compute: "none",
          research_state_impact: "required",
          research_impact_reason: "Pipeline changed.",
        },
        receipt_path: work.receipt_path,
        summary: "Work complete",
      },
    });

    // Simulate remote squash merge from a separate clone directly into originBare main
    // without fetching in repoDir (repoDir stays behind at baseSha).
    const land = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-land",
      objective: "Land 101",
    });
    expect(loadEnvelope(land.envelope_path).inputs.predecessor_receipts).toEqual([work.receipt_path]);
    runGit(otherClone, "fetch", "origin", "main");
    runGit(otherClone, "checkout", "main");
    fs.mkdirSync(path.join(otherClone, "workflow"), { recursive: true });
    fs.writeFileSync(path.join(otherClone, "workflow", "Snakefile"), "rule all:\n    input: []\n");
    fs.writeFileSync(path.join(otherClone, "workflow", "AGENTS.md"), "# Pipeline\n");
    runGit(otherClone, "add", "workflow/Snakefile", "workflow/AGENTS.md");
    runGit(otherClone, "commit", "-m", "feat: squash merge 101");
    runGit(otherClone, "push", "origin", "main");
    const mergedSha1 = runGit(otherClone, "rev-parse", "HEAD");
    expect(runGit(repoDir, "rev-parse", "HEAD")).toBe(baseSha);

    fs.writeFileSync(land.receipt_path, "# Land 101\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: mergedSha1 },
        receipt_path: land.receipt_path,
        summary: "Squash merged",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Complete sequence",
        landing_dispatch_id: land.dispatch_id,
      },
    });

    // Dispatch stage_4_refactor_audit (primary_checkout): must fast-forward repoDir to mergedSha1
    const audit = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-audit",
      stage: "stage_4_refactor_audit",
      objective: "Audit pipeline",
    });
    const auditEnv = loadEnvelope(audit.envelope_path);
    expect(auditEnv.environment.working_directory).toBe(fs.realpathSync(repoDir));
    expect(auditEnv.environment.commit).toBe(mergedSha1);
    expect(runGit(repoDir, "rev-parse", "HEAD")).toBe(mergedSha1);
    expect(fs.existsSync(path.join(repoDir, "workflow", "Snakefile"))).toBe(true);

    fs.writeFileSync(audit.receipt_path, "# Audit 101\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: audit.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "plan_ready", ledgerPath: "/tmp/ledger.md" },
        receipt_path: audit.receipt_path,
        summary: "Refactor plan ready",
      },
    });
    expect(inspectState({ receipt_root: receiptRoot }).next_action).toEqual({ action: "wait_user" });
    expect(() => dispatchTask({
      receipt_root: receiptRoot, request_id: "premature", stage: "stage_4_refactor_execute", objective: "Execute",
    })).toThrow(/paused/);
    resolveDecision({
      receipt_root: receiptRoot, decision: "continue", reason: "User approved refactor",
      next_stage: "stage_4_refactor_execute",
    });

    // Execute refactor and redeliver via separate clone without fetching in repoDir
    const refactorExec = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-refactor-exec",
      stage: "stage_4_refactor_execute",
      objective: "Execute refactor",
    });
    const refactorEnv = loadEnvelope(refactorExec.envelope_path);
    const refactorWt = refactorEnv.environment.working_directory;
    fs.writeFileSync(path.join(refactorWt, "workflow", "common.smk"), "# common\n");
    runGit(refactorWt, "add", "workflow/common.smk");
    runGit(refactorWt, "commit", "-m", "refactor: add common.smk");
    const refactorSha = runGit(refactorWt, "rev-parse", "HEAD");
    fs.writeFileSync(refactorExec.receipt_path, "# Refactor Exec\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: refactorExec.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed", commit: refactorSha, self_review: passingReview,
          quality_gates: layoutEvidence(refactorWt, refactorExec.receipt_path),
        },
        receipt_path: refactorExec.receipt_path,
        summary: "Refactored",
      },
    });

    const redeliver = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-redeliver",
      objective: "Redeliver refactor",
    });
    expect(loadEnvelope(redeliver.envelope_path).inputs.parameters?.review_evidence)
      .toEqual({ commit: refactorSha, self_review: passingReview });
    runGit(otherClone, "pull", "--ff-only", "origin", "main");
    fs.writeFileSync(path.join(otherClone, "workflow", "common.smk"), "# common\n");
    runGit(otherClone, "add", "workflow/common.smk");
    runGit(otherClone, "commit", "-m", "refactor: squash merge common.smk");
    runGit(otherClone, "push", "origin", "main");
    const mergedSha2 = runGit(otherClone, "rev-parse", "HEAD");
    expect(runGit(repoDir, "rev-parse", "HEAD")).toBe(mergedSha1);

    fs.writeFileSync(redeliver.receipt_path, "# Redeliver\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: redeliver.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: mergedSha2 },
        receipt_path: redeliver.receipt_path,
        summary: "Refactor landed",
      },
    });

    // Dispatch stage_3_verify (detached_commit): mergedSha2 has not been fetched in repoDir yet;
    // prepare() must auto-fetch origin/main and check out detached HEAD at mergedSha2.
    const verify = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "sync-verify",
      objective: "Verify integrated state",
    });
    expect(dispatchTask({
      receipt_root: receiptRoot, request_id: "sync-land", objective: "Land 101",
    }).launch_granted).toBe(false);
    const verifyEnv = loadEnvelope(verify.envelope_path);
    expect(verifyEnv.inputs.predecessor_receipts).toEqual([
      plan.receipt_path, land.receipt_path, audit.receipt_path, refactorExec.receipt_path, redeliver.receipt_path,
    ]);
    expect(verifyEnv.environment.branch).toBeNull();
    expect(verifyEnv.environment.commit).toBe(mergedSha2);
    expect(
      fs.existsSync(
        path.join(verifyEnv.environment.working_directory, "workflow", "common.smk"),
      ),
    ).toBe(true);
    // primary repoDir main branch is still behind at mergedSha1
    expect(runGit(repoDir, "rev-parse", "HEAD")).toBe(mergedSha1);

    fs.writeFileSync(verify.receipt_path, "# Verify\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: verify.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "verified",
          evaluatedHead: mergedSha2,
          research_state_impact: "required",
          research_impact_reason: "Update research state for pipeline refactor.",
        },
        receipt_path: verify.receipt_path,
        summary: "Verified",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Record research state",
        next_stage: "stage_6_research_record",
      },
    });

    // Make repoDir dirty while still behind mergedSha2 -> stage_6_research_record must fail fast
    fs.writeFileSync(path.join(repoDir, "README.md"), "# Dirty local change\n");
    expect(() =>
      dispatchTask({
        receipt_root: receiptRoot,
        request_id: "sync-research",
        stage: "stage_6_research_record",
        objective: "Record research state",
      }),
    ).toThrow(/Uncommitted changes|HEAD_MISMATCH|UNCLEAN_CHECKOUT/);
  }, 30000);

  it("Skipped-gates finish sync & dirty degradation: syncs clean primary checkout and skips dirty primary checkout without blocking finish", () => {
    const runSkippedFlow = (suffix: string, dirtyPrimaryBeforeFinish: boolean) => {
      const subDir = path.join(testEnv.dir, suffix);
      fs.mkdirSync(subDir, { recursive: true });
      const { repoDir, originBare, baseSha } = setupTempGitRepo(subDir);
      const otherClone = path.join(subDir, "other-clone");
      runGit(subDir, "clone", originBare, otherClone);
      runGit(otherClone, "config", "user.name", "Merger");
      runGit(otherClone, "config", "user.email", "merger@example.com");
      runGit(otherClone, "config", "commit.gpgsign", "false");

      const receiptRoot = path.join(subDir, "receipts");
      initWorkflow({
        receipt_root: receiptRoot,
        root_issue: "202",
        repo_dir: repoDir,
      });

      const plan = dispatchTask({
        receipt_root: receiptRoot,
        request_id: "p1",
        stage: "stage_1_plan",
        objective: "Plan 202",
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

      const work = dispatchTask({
        receipt_root: receiptRoot,
        request_id: "w1",
        stage: "stage_2_work",
        objective: "Work 202",
      });
      const wt = loadEnvelope(work.envelope_path).environment.working_directory;
      fs.writeFileSync(path.join(wt, "app.ts"), "export const v = 1;\n");
      runGit(wt, "add", "app.ts");
      runGit(wt, "commit", "-m", "feat: add app.ts");
      const workSha = runGit(wt, "rev-parse", "HEAD");
      fs.writeFileSync(work.receipt_path, "# Work\n");
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: work.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: {
            outcome: "completed",
            commit: workSha,
            quality_gates: "passed",
            self_review: passingReview,
            external_compute: "none",
            research_state_impact: "none",
            research_impact_reason: "Small pure-code change.",
          },
          receipt_path: work.receipt_path,
          summary: "Work complete",
        },
        inline_resolve: {
          decision: "continue",
          reason: "Land 202",
          next_stage: "stage_2_land",
        },
      });

      const land = dispatchTask({
        receipt_root: receiptRoot,
        request_id: "l1",
        stage: "stage_2_land",
        objective: "Land 202",
      });
      runGit(otherClone, "fetch", "origin", "main");
      runGit(otherClone, "checkout", "main");
      fs.writeFileSync(path.join(otherClone, "app.ts"), "export const v = 1;\n");
      runGit(otherClone, "add", "app.ts");
      runGit(otherClone, "commit", "-m", "feat: squash merge 202");
      runGit(otherClone, "push", "origin", "main");
      const mergedSha = runGit(otherClone, "rev-parse", "HEAD");
      expect(runGit(repoDir, "rev-parse", "HEAD")).toBe(baseSha);

      fs.writeFileSync(land.receipt_path, "# Land\n");
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: land.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: { outcome: "landed", merged: true, mergedCommit: mergedSha },
          receipt_path: land.receipt_path,
          summary: "Landed",
        },
        inline_resolve: {
          decision: "continue",
          reason: "Skip discretionary gates after pure-code direct delivery",
          landing_dispatch_id: land.dispatch_id,
          skip_stages: [
            "stage_4_refactor_audit",
            "stage_3_verify",
            "stage_6_research_record",
          ],
        },
      });

      if (dirtyPrimaryBeforeFinish) {
        fs.writeFileSync(path.join(repoDir, "local-wip.txt"), "keep me\n");
      }

      const finished = resolveDecision({
        receipt_root: receiptRoot,
        decision: "finish",
        reason: "Finish 202",
      });
      expect(finished.decision).toBe("finish");
      expect(finished.next_action).toEqual({ action: "finished" });
      const replayed = resolveDecision({
        receipt_root: receiptRoot,
        decision: "finish",
        reason: "Finish 202",
      });
      expect(replayed).toEqual(finished);
      const persistedState = JSON.parse(
        fs.readFileSync(path.join(receiptRoot, "state.json"), "utf8"),
      ) as { decisions: Array<Record<string, unknown>> };
      const storedFinish = [...persistedState.decisions]
        .reverse()
        .find((d) => d.decision === "finish");
      expect(storedFinish).toBeDefined();
      expect(storedFinish).not.toHaveProperty("finalization");
      expect(storedFinish?.next_action).toEqual({ action: "finished" });
      const inspection = inspectState({ receipt_root: receiptRoot });
      expect(inspection.current_stage).toBe("completed");
      return { repoDir, baseSha, mergedSha, finished, inspection };
    };

    const cleanRes = runSkippedFlow("clean-finish", false);
    expect(cleanRes.finished.finalization?.cleanup?.primary_checkout).toEqual({
      status: "synced",
      branch: "main",
      commit: cleanRes.mergedSha,
      target_commit: cleanRes.mergedSha,
    });
    expect(cleanRes.inspection.finalization?.cleanup?.primary_checkout).toEqual(
      cleanRes.finished.finalization?.cleanup?.primary_checkout,
    );
    expect(runGit(cleanRes.repoDir, "rev-parse", "HEAD")).toBe(cleanRes.mergedSha);
    expect(fs.existsSync(path.join(cleanRes.repoDir, "app.ts"))).toBe(true);

    const dirtyRes = runSkippedFlow("dirty-finish", true);
    const dirtySync = dirtyRes.finished.finalization?.cleanup?.primary_checkout;
    expect(dirtySync?.status).toBe("skipped");
    expect(dirtySync?.branch).toBe("main");
    expect(dirtySync?.commit).toBe(dirtyRes.baseSha);
    expect(dirtySync?.target_commit).toBe(dirtyRes.mergedSha);
    expect(dirtySync?.reason).toBeTruthy();
    expect(dirtySync?.manual_sync_command).toContain("git -C");
    expect(dirtySync?.manual_sync_command).toContain("pull --ff-only");
    expect(dirtyRes.inspection.finalization?.cleanup?.primary_checkout).toEqual(dirtySync);
    expect(runGit(dirtyRes.repoDir, "rev-parse", "HEAD")).toBe(dirtyRes.baseSha);
    expect(fs.existsSync(path.join(dirtyRes.repoDir, "local-wip.txt"))).toBe(true);
  }, 40000);

  it("output_paths, worktree hygiene, and detached read-only verification view enforcement + finish cleanup", () => {
    const { repoDir, originBare } = setupTempGitRepo(testEnv.dir);
    fs.writeFileSync(path.join(repoDir, ".gitignore"), ".paper-craft/\nresults\n.venv\n.conda\n", "utf8");
    runGit(repoDir, "add", ".gitignore");
    runGit(repoDir, "commit", "-m", "Ignore results and env dirs");
    runGit(repoDir, "push", "origin", "main");

    fs.mkdirSync(path.join(repoDir, ".venv"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, ".venv", "pyvenv.cfg"), "home = /usr/bin\n", "utf8");
    fs.writeFileSync(
      path.join(repoDir, ".paper-craft", "workspace-config.json"),
      JSON.stringify({
        schema_version: "1.0",
        delivery_target: "local/repo",
        base_remote: "origin",
        push_remote: "origin",
        base_branch: "main",
        worktree_container: "../worktrees",
        shared_paths: [".venv"],
        output_paths: ["results"],
      }),
    );

    const receiptRoot = path.join(testEnv.dir, "receipts-ro");
    initWorkflow({
      receipt_root: receiptRoot,
      root_issue: "250",
      repo_dir: repoDir,
    });

    const plan = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "ro-plan",
      stage: "stage_1_plan",
      objective: "Plan 250",
    });
    fs.writeFileSync(plan.receipt_path, "# Plan 250\n");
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

    // Feature worktree auto-creates output_paths in primary_checkout and writes live
    const work = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "ro-work",
      stage: "stage_2_work",
      objective: "Implement 250",
    });
    const workWt = loadEnvelope(work.envelope_path).environment.working_directory;
    expect(fs.existsSync(path.join(repoDir, "results"))).toBe(true);
    expect(fs.lstatSync(path.join(workWt, "results")).isSymbolicLink()).toBe(true);
    fs.writeFileSync(path.join(workWt, "results", "metrics.tsv"), "acc=0.95\n", "utf8");
    expect(fs.readFileSync(path.join(repoDir, "results", "metrics.tsv"), "utf8")).toBe("acc=0.95\n");

    fs.mkdirSync(path.join(workWt, "src"), { recursive: true });
    fs.writeFileSync(path.join(workWt, "src", "app.ts"), "export const ok = true;\n", "utf8");
    runGit(workWt, "add", "src/app.ts");
    runGit(workWt, "commit", "-m", "feat: app");
    const workSha = runGit(workWt, "rev-parse", "HEAD");
    fs.writeFileSync(work.receipt_path, "# Work 250\n");

    // Local runtime environment in worktree blocks completion with continue_same_dispatch
    fs.mkdirSync(path.join(workWt, ".conda", "conda-meta"), { recursive: true });
    const hygieneBlocked = completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: workSha,
          quality_gates: "passed",
          self_review: passingReview,
          external_compute: "none",
          research_state_impact: "none",
          research_impact_reason: "Pure implementation.",
        },
        receipt_path: work.receipt_path,
        summary: "Work complete",
      },
    });
    expect(hygieneBlocked).toMatchObject({
      action: "continue_same_dispatch",
      dispatch_id: work.dispatch_id,
      missing_evidence: [expect.stringContaining("Runtime environment '.conda'")],
    });
    fs.rmSync(path.join(workWt, ".conda"), { recursive: true, force: true });

    const workSettled = completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: work.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: workSha,
          quality_gates: "passed",
          self_review: passingReview,
          external_compute: "none",
          research_state_impact: "none",
          research_impact_reason: "Pure implementation.",
        },
        receipt_path: work.receipt_path,
        summary: "Work complete",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Land 250",
        next_stage: "stage_2_land",
      },
    });
    expect(workSettled).toMatchObject({ observed_changed_paths: ["src/app.ts"] });

    // Merge into origin main and settle landing
    runGit(repoDir, "fetch", "origin");
    runGit(repoDir, "merge", "--ff-only", workSha);
    runGit(repoDir, "push", originBare, "main");
    const mergedSha = runGit(repoDir, "rev-parse", "HEAD");

    const land = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "ro-land",
      stage: "stage_2_land",
      objective: "Land 250",
    });
    fs.writeFileSync(land.receipt_path, "# Land 250\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: land.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "landed", merged: true, mergedCommit: mergedSha },
        receipt_path: land.receipt_path,
        summary: "Merged",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Verify integrated state",
        landing_dispatch_id: land.dispatch_id,
        skip_stages: ["stage_4_refactor_audit", "stage_6_research_record"],
        next_stage: "stage_3_verify",
      },
    });

    // Detached issue_verify omits primary_checkout, projects read-only output_paths, allows scratch/
    const verify = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "ro-verify",
      stage: "stage_3_verify",
      objective: "Verify 250",
    });
    const verifyEnv = loadEnvelope(verify.envelope_path);
    expect(verifyEnv.environment.primary_checkout).toBeUndefined();
    expect(verifyEnv.environment.branch).toBeNull();
    expect(verifyEnv.environment.commit).toBe(mergedSha);

    const verifyWt = verifyEnv.environment.working_directory;
    expect(fs.readFileSync(path.join(verifyWt, "results", "metrics.tsv"), "utf8")).toBe("acc=0.95\n");
    expect(() => fs.writeFileSync(path.join(verifyWt, "results", "metrics.tsv"), "tamper\n")).toThrow(/EACCES/);
    expect(() => fs.writeFileSync(path.join(verifyWt, "results", "extra.tsv"), "tamper\n")).toThrow(/EACCES/);

    // Primary checkout output_paths remains unlocked & intact
    fs.accessSync(path.join(repoDir, "results"), fs.constants.W_OK);
    fs.accessSync(path.join(repoDir, "results", "metrics.tsv"), fs.constants.W_OK);

    // ./scratch/ is writable inside verification worktree
    fs.mkdirSync(path.join(verifyWt, "scratch"), { recursive: true });
    fs.writeFileSync(path.join(verifyWt, "scratch", "verify.log"), "ok\n", "utf8");

    // Stray file outside scratch/ rejects completion with readonly_violation
    fs.writeFileSync(verify.receipt_path, "# Verify 250\n");
    const strayPath = path.join(verifyWt, "stray.txt");
    fs.writeFileSync(strayPath, "dirty\n", "utf8");
    expect(() =>
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: verify.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: {
            outcome: "verified",
            evaluatedHead: mergedSha,
            research_state_impact: "none",
            research_impact_reason: "Pure code verification.",
          },
          receipt_path: verify.receipt_path,
          summary: "Verified",
        },
      }),
    ).toThrow(/Unexpected files/);
    expect(inspectState({ receipt_root: receiptRoot }).protocol_error?.error_type).toBe("readonly_violation");
    fs.rmSync(strayPath, { force: true });

    // Clean verification with ./scratch/ artifact settles and finish cleans up cleanly
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: verify.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "verified",
          evaluatedHead: mergedSha,
          research_state_impact: "none",
          research_impact_reason: "Pure code verification.",
        },
        receipt_path: verify.receipt_path,
        summary: "Verified",
      },
    });
    const finished = resolveDecision({
      receipt_root: receiptRoot,
      decision: "finish",
      reason: "Verification and cleanup complete",
    });
    expect(finished.decision).toBe("finish");
    expect(fs.existsSync(workWt)).toBe(false);
    expect(fs.existsSync(verifyWt)).toBe(false);
    expect(fs.readFileSync(path.join(repoDir, "results", "metrics.tsv"), "utf8")).toBe("acc=0.95\n");
    fs.accessSync(path.join(repoDir, "results", "metrics.tsv"), fs.constants.W_OK);
  }, 30000);

  it("resolve --suspend-owned-path suspends omitted interrupted edits via CLI and resolveDecision", () => {
    const { repoDir, baseSha } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = planDirectDelivery(repoDir);

    const first = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "suspend-cli-1",
      stage: "stage_2_work",
      objective: "Implement 100",
    });
    const wt = loadEnvelope(first.envelope_path).environment.working_directory;
    fs.appendFileSync(path.join(wt, "README.md"), "cli partial\n");
    fs.writeFileSync(path.join(wt, "extra.txt"), "extra partial\n");
    fs.writeFileSync(first.receipt_path, "# Blocked without handoff\n");

    // --suspend-owned-path is rejected on complete inline resolve
    const badComplete = runLifecycleKernelCli([
      "complete",
      "--receipt-root", receiptRoot,
      "--dispatch-id", first.dispatch_id,
      "--report", JSON.stringify({
        execution_status: "blocked",
        result: {},
        receipt_path: first.receipt_path,
        summary: "Blocked",
      }),
      "--decision", "continue",
      "--reason", "Retry",
      "--suspend-owned-path", "README.md",
    ]);
    expect(badComplete.status).toBe(1);
    expect(badComplete.stderr).toContain("Unknown option '--suspend-owned-path'");

    // Completing without workspace_handoff preserves dirty edits in place
    expect(
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: first.dispatch_id,
        report: {
          execution_status: "blocked",
          result: {},
          receipt_path: first.receipt_path,
          summary: "Blocked without declaration",
        },
      }),
    ).toMatchObject({ workspace_handoff: { status: "preserved" } });
    expect(runGit(wt, "status", "--porcelain")).not.toBe("");

    // CLI resolve --suspend-owned-path suspends cleanly, cleans worktree, and commits decision
    const cliResolve = runLifecycleKernelCli([
      "resolve",
      "--receipt-root", receiptRoot,
      "--decision", "continue",
      "--reason", "Suspend worker changes for retry",
      "--next-stage", "stage_2_work",
      "--suspend-owned-path", "README.md",
      "--suspend-owned-path", "extra.txt",
    ]);
    expect(cliResolve.status, cliResolve.stderr).toBe(0);
    expect(JSON.parse(cliResolve.stdout)).toMatchObject({
      decision: "continue",
      next_stage: "stage_2_work",
    });
    expect(runGit(wt, "status", "--porcelain")).toBe("");
    expect(runGit(wt, "rev-parse", "HEAD")).toBe(baseSha);

    // Subsequent dispatchTask succeeds on first try and carries workspace_handoff = saved
    const second = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "suspend-cli-2",
      stage: "stage_2_work",
      objective: "Retry 100",
      attempt_intent: "new",
    });
    expect(loadEnvelope(second.envelope_path).inputs.parameters?.workspace_handoff).toEqual({
      status: "saved",
    });
    const secondEnv = loadEnvelope(second.envelope_path);
    expect(
      resumeWork({
        workingDirectory: secondEnv.environment.working_directory,
        branch: secondEnv.environment.branch!,
        commit: secondEnv.environment.commit!,
        scope: issueWorkScope(second.receipt_path, "100"),
      }),
    ).toMatchObject({ status: "restored" });

    // Programmatic resolveDecision on reuse_unmerged_feature with blank commit falls back to workspace.commit
    fs.writeFileSync(path.join(wt, "README.md"), "# Repo\nnew unsuspended edit\n");
    fs.writeFileSync(second.receipt_path, "# Failed second\n");
    expect(
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: second.dispatch_id,
        report: {
          execution_status: "failed",
          result: { commit: "   " },
          receipt_path: second.receipt_path,
          summary: "Failed with blank commit",
        },
      }),
    ).toMatchObject({ workspace_handoff: { status: "preserved" } });

    const progResolve = resolveDecision({
      receipt_root: receiptRoot,
      decision: "continue",
      reason: "Suspend reuse_unmerged_feature changes",
      next_stage: "stage_2_work",
      suspend_owned_paths: ["README.md", "extra.txt"],
    });
    expect(progResolve.decision).toBe("continue");
    expect(runGit(wt, "status", "--porcelain")).toBe("");

    const third = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "suspend-cli-3",
      stage: "stage_2_work",
      objective: "Retry 100 again",
      attempt_intent: "new",
    });
    expect(loadEnvelope(third.envelope_path).inputs.parameters?.workspace_handoff).toEqual({
      status: "saved",
    });
  }, 30000);

  it("resolve --suspend-owned-path suspends against advanced HEAD and fails closed on partial owned paths", () => {
    const { repoDir } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = planDirectDelivery(repoDir);

    const work = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "adv-head-1",
      stage: "stage_2_work",
      objective: "Implement 100",
    });
    const wt = loadEnvelope(work.envelope_path).environment.working_directory;
    fs.appendFileSync(path.join(wt, "README.md"), "committed change\n");
    runGit(wt, "commit", "-am", "feat: verified commit");
    const advancedSha = runGit(wt, "rev-parse", "HEAD");

    fs.writeFileSync(path.join(wt, "draft.txt"), "untracked work\n");
    fs.appendFileSync(path.join(wt, "README.md"), "unstaged follow-up\n");
    fs.writeFileSync(work.receipt_path, "# Interrupted with advanced HEAD\n");

    expect(
      completeDispatch({
        receipt_root: receiptRoot,
        dispatch_id: work.dispatch_id,
        report: {
          execution_status: "blocked",
          result: { commit: advancedSha },
          receipt_path: work.receipt_path,
          summary: "Blocked after commit",
        },
      }),
    ).toMatchObject({ workspace_handoff: { status: "preserved" } });

    // Partial owned paths misses README.md -> fail closed, state.json untouched
    const stateBeforeFail = fs.readFileSync(path.join(receiptRoot, "state.json"), "utf8");
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "continue",
        reason: "Partial suspend should fail",
        next_stage: "stage_2_work",
        suspend_owned_paths: ["draft.txt"],
      }),
    ).toThrow(/Cannot suspend workspace changes:/);
    expect(fs.readFileSync(path.join(receiptRoot, "state.json"), "utf8")).toBe(stateBeforeFail);

    // Full owned paths suspends cleanly against advanced HEAD
    const resolved = resolveDecision({
      receipt_root: receiptRoot,
      decision: "continue",
      reason: "Suspend against advanced HEAD",
      next_stage: "stage_2_work",
      suspend_owned_paths: ["draft.txt", "README.md"],
    });
    expect(resolved.decision).toBe("continue");
    expect(runGit(wt, "status", "--porcelain")).toBe("");
    expect(runGit(wt, "rev-parse", "HEAD")).toBe(advancedSha);

    const retry = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "adv-head-2",
      stage: "stage_2_work",
      objective: "Resume from advanced HEAD",
      attempt_intent: "new",
    });
    const retryEnv = loadEnvelope(retry.envelope_path);
    expect(retryEnv.environment.commit).toBe(advancedSha);
    expect(retryEnv.inputs.parameters?.workspace_handoff).toEqual({ status: "saved" });
  }, 30000);

  it("validates suspend_owned_paths flags and missing interrupted feature workspace guards", () => {
    // parseResolveOptions validation
    expect(
      parseResolveOptions({
        decision: "continue",
        reason: "Kebab key accepted",
        "suspend-owned-path": [" README.md "],
      }),
    ).toMatchObject({ suspend_owned_paths: ["README.md"] });

    for (const bad of ["README.md", [], [123], ["   "]]) {
      expect(() =>
        parseResolveOptions({
          decision: "continue",
          reason: "Invalid paths",
          suspend_owned_paths: bad,
        }),
      ).toThrow(/Field 'suspend_owned_paths' must be a non-empty array of non-empty strings/);
    }

    expect(() =>
      parseResolveOptions({
        decision: "halt",
        reason: "Wrong decision",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Field 'suspend_owned_paths' is only allowed with decision 'continue', got 'halt'/);

    expect(() =>
      parseResolveOptions({
        decision: "continue",
        reason: "Cannot combine with plan",
        plan_dispatch_id: "step-01",
        next_stage: "stage_2_work",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Field 'suspend_owned_paths' cannot be combined with 'plan_dispatch_id'/);

    expect(() =>
      parseResolveOptions({
        decision: "continue",
        reason: "Cannot combine kebab with plan",
        plan_dispatch_id: "step-01",
        next_stage: "stage_2_work",
        "suspend-owned-path": ["README.md"],
      }),
    ).toThrow(/Field 'suspend-owned-path' cannot be combined with 'plan_dispatch_id'/);

    expect(() =>
      parseResolveOptions({
        decision: "continue",
        reason: "Cannot combine with landing",
        landing_dispatch_id: "step-03",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Field 'suspend_owned_paths' cannot be combined with delivery settlement flags/);

    expect(() =>
      parseResolveOptions({
        decision: "continue",
        reason: "Cannot combine with no-change",
        no_change_dispatch_id: "step-02",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Field 'suspend_owned_paths' cannot be combined with delivery settlement flags/);

    // Active dispatch guard
    const { repoDir } = setupTempGitRepo(testEnv.dir);
    const receiptRoot = planDirectDelivery(repoDir);

    // No interrupted issue_work yet (only stage_1_plan completed)
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "continue",
        reason: "No work yet",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Cannot suspend workspace changes: no interrupted feature workspace found for issue '100'/);

    const activeWork = dispatchTask({
      receipt_root: receiptRoot,
      request_id: "active-guard-1",
      stage: "stage_2_work",
      objective: "Work 100",
    });
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "continue",
        reason: "Active dispatch guard",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Cannot change suspend_owned_paths while dispatch '.*' is active/);
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "continue",
        reason: "Active dispatch guard without suspend",
        next_stage: "stage_2_work",
      }),
    ).toThrow(/Cannot change next_stage while dispatch '.*' is active/);

    // Succeeded issue_work is not interrupted
    const wt = loadEnvelope(activeWork.envelope_path).environment.working_directory;
    fs.appendFileSync(path.join(wt, "README.md"), "done\n");
    runGit(wt, "commit", "-am", "feat: done");
    const doneSha = runGit(wt, "rev-parse", "HEAD");
    fs.writeFileSync(activeWork.receipt_path, "# Done\n");
    completeDispatch({
      receipt_root: receiptRoot,
      dispatch_id: activeWork.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: {
          outcome: "completed",
          commit: doneSha,
          quality_gates: "passed",
          self_review: passingReview,
          external_compute: "none",
          research_state_impact: "none",
          research_impact_reason: "Done.",
        },
        receipt_path: activeWork.receipt_path,
        summary: "Succeeded",
      },
    });
    expect(() =>
      resolveDecision({
        receipt_root: receiptRoot,
        decision: "continue",
        reason: "Already succeeded",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Cannot suspend workspace changes: no interrupted feature workspace found for issue '100'/);

    // Manual workdir run without prepared_workspaces (covers prepared_workspaces?.findLast undefined branch)
    const manualRoot = path.join(testEnv.dir, "receipts-manual");
    initWorkflow({ receipt_root: manualRoot, root_issue: "105" });
    const manualPlan = dispatchTask({
      receipt_root: manualRoot,
      request_id: "mp-1",
      stage: "stage_1_plan",
      objective: "Plan 105",
      workdir: manualRoot,
    });
    fs.writeFileSync(manualPlan.receipt_path, "# Plan\n");
    completeDispatch({
      receipt_root: manualRoot,
      dispatch_id: manualPlan.dispatch_id,
      report: {
        execution_status: "succeeded",
        result: { outcome: "direct" },
        receipt_path: manualPlan.receipt_path,
        summary: "Direct",
      },
      inline_resolve: {
        decision: "continue",
        reason: "Direct plan",
        plan_dispatch_id: manualPlan.dispatch_id,
        next_stage: "stage_2_work",
      },
    });
    const manualWork = dispatchTask({
      receipt_root: manualRoot,
      request_id: "mw-1",
      stage: "stage_2_work",
      objective: "Manual work",
      workdir: manualRoot,
    });
    fs.writeFileSync(manualWork.receipt_path, "# Interrupted manual work\n");
    completeDispatch({
      receipt_root: manualRoot,
      dispatch_id: manualWork.dispatch_id,
      report: {
        execution_status: "blocked",
        result: {},
        receipt_path: manualWork.receipt_path,
        summary: "Blocked",
      },
    });
    expect(() =>
      resolveDecision({
        receipt_root: manualRoot,
        decision: "continue",
        reason: "No prepared workspace",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Cannot suspend workspace changes: no interrupted feature workspace found for issue '105'/);

    // Non-feature prepared workspace (e.g. primary_checkout) is rejected
    const statePath = path.join(manualRoot, "state.json");
    const manualState = JSON.parse(fs.readFileSync(statePath, "utf8"));
    manualState.prepared_workspaces = [
      {
        step_index: manualWork.step_index,
        stage: "stage_2_work",
        issue_id: "105",
        kind: "primary_checkout",
        worktree: repoDir,
        branch: "main",
        commit: doneSha,
      },
    ];
    fs.writeFileSync(statePath, JSON.stringify(manualState, null, 2));
    expect(() =>
      resolveDecision({
        receipt_root: manualRoot,
        decision: "continue",
        reason: "Non-feature workspace rejected",
        suspend_owned_paths: ["README.md"],
      }),
    ).toThrow(/Cannot suspend workspace changes: no interrupted feature workspace found for issue '105'/);
  }, 30000);
});
