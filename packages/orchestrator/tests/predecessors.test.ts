import { passingReview } from "../../../tests/support/review.js";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
  completeDispatch, dispatchTask, initWorkflow, inspectState, loadEnvelope, resolveDecision,
} from "../src/run-operations/index.js";
import { loadAndValidateWorkflow, requiredPredecessors } from "../src/workflow-policy/index.js";
import { createTestDir } from "./helpers.js";

it("binds landing to the current work, preserves replay and verifies only accepted deliveries", () => {
  const env = createTestDir("pc-predecessors-");
  const receipt_root = env.dir;
  const commit = "a".repeat(40);
  const mergedCommit = "b".repeat(40);
  const request = (stage: string) => ({
    receipt_root, stage, request_id: stage, objective: "Deliver issue 100", workdir: receipt_root,
  });
  function settle(task: ReturnType<typeof dispatchTask>, result: Record<string, unknown>) {
    fs.writeFileSync(task.receipt_path, "# Task receipt\n");
    completeDispatch({
      receipt_root,
      dispatch_id: task.dispatch_id,
      report: { execution_status: "succeeded", result, receipt_path: task.receipt_path, summary: "Task complete" },
    });
  }
  try {
    initWorkflow({ receipt_root, root_issue: "100" });
    expect(() => dispatchTask(request("stage_3_verify"))).toThrow(/accepted plan/);
    const plan = dispatchTask(request("stage_1_plan"));
    settle(plan, { outcome: "direct" });
    resolveDecision({
      receipt_root, decision: "continue", reason: "Accept plan",
      plan_dispatch_id: plan.dispatch_id, next_stage: "stage_2_work",
    });
    const work = dispatchTask(request("stage_2_work"));
    const result = { commit, quality_gates: "passed", self_review: passingReview, external_compute: "none" };
    settle(work, result);
    expect(() => dispatchTask(request("stage_3_verify"))).toThrow(/settled delivery sequence/);
    const land = { ...request("stage_2_land"), parameters: { review_evidence: { commit: mergedCommit } } };
    expect(() => dispatchTask({ ...land, commit: mergedCommit })).toThrow(/delivery HEAD/);
    expect(() => dispatchTask({ ...land, predecessor_receipts: [plan.receipt_path] })).toThrow(/only the current/);
    fs.unlinkSync(work.receipt_path);
    expect(() => dispatchTask(land)).toThrow(/does not exist/);
    expect(inspectState({ receipt_root }).active_dispatch).toBeNull();
    fs.writeFileSync(work.receipt_path, "# Task receipt\n");
    const landing = dispatchTask(land);
    expect(loadEnvelope(landing.envelope_path).inputs.predecessor_receipts).toEqual([work.receipt_path]);
    expect(loadEnvelope(landing.envelope_path).inputs.parameters?.review_evidence)
      .toEqual({ commit, self_review: passingReview });
    expect(dispatchTask(land).launch_granted).toBe(false);
    settle(landing, { outcome: "landed", merged: true, mergedCommit });
    resolveDecision({
      receipt_root, decision: "continue", reason: "Merged", landing_dispatch_id: landing.dispatch_id,
    });
    const audit = dispatchTask(request("stage_4_refactor_audit"));
    settle(audit, { outcome: "no_change" });
    const verify = request("stage_3_verify");
    expect(() => dispatchTask({ ...verify, commit })).toThrow(/integrated HEAD/);
    expect(() => dispatchTask({ ...verify, predecessor_receipts: [path.relative(process.cwd(), work.receipt_path)] })).toThrow(/Unaccepted/);
    const verification = dispatchTask({ ...verify, predecessor_receipts: [landing.receipt_path] });
    expect(loadEnvelope(verification.envelope_path).inputs.predecessor_receipts).toEqual([
      plan.receipt_path, landing.receipt_path, audit.receipt_path,
    ]);
  } finally {
    env.cleanup();
  }
});

it("rejects stale refactor handoffs and requires a matching execution for a merged refactor", () => {
  const workflow = loadAndValidateWorkflow();
  const commit = "c".repeat(40);
  const root = { issue_id: "100", execution_status: "succeeded", delivery_attempt: 1 };
  const plan = {
    ...root, stage: "stage_1_plan", step_index: 1, dispatch_id: "plan", receipt_path: "plan.md",
    result: { outcome: "direct" },
  };
  const merged = { outcome: "landed", merged: true, mergedCommit: "a".repeat(40) };
  const land = {
    ...root, stage: "stage_2_land", step_index: 3, dispatch_id: "land", receipt_path: "land.md",
    result: merged,
  };
  const execute = {
    ...root, stage: "stage_4_refactor_execute", step_index: 5, dispatch_id: "execute", receipt_path: "execute.md",
    result: { outcome: "completed", commit },
  };
  const redelivery = {
    ...root, stage: "stage_5_redeliver", step_index: 6, dispatch_id: "redeliver", receipt_path: "redeliver.md",
    result: { ...merged, mergedCommit: "b".repeat(40) },
  };
  const budgets = { delivery_attempts_used: 1, delivery_attempts_max: 3 };
  const delivery = {
    rootIssueId: "100", currentIssueId: "100", rootBudgets: budgets,
    sequence: {
      completed: true, current_index: 1,
      items: [{
        issue_id: "100", stage: "landed", status: "landed", budgets, landed: true,
        land_dispatch_id: "land", land_receipt_path: "land.md", landed_attempt: 1,
      }],
    },
  };
  const context = {
    workflow, delivery, supplied: [], history: [plan, land, execute], sourceId: "execute",
    task: {
      issueId: "100", deliveryAttempt: 1, logicalTask: "pipeline_refactor_redeliver",
      environmentIntent: { kind: "reuse_unmerged_feature" as const, issueId: "100", branch: "feature", expectedHead: commit },
    },
  };
  expect(requiredPredecessors(context)).toStrictEqual({ receipts: ["execute.md"], reviewEvidence: undefined });
  expect(() => requiredPredecessors({ ...context, sourceId: "stale" })).toThrow(/incompatible/);
  const verify = {
    ...context, planId: "plan", sourceId: "redeliver", history: [...context.history, redelivery],
    task: {
      ...context.task, logicalTask: "issue_verify",
      environmentIntent: { kind: "detached_commit" as const, commit: redelivery.result.mergedCommit },
    },
  };
  expect(requiredPredecessors(verify).receipts).toEqual(["plan.md", "land.md", "execute.md", "redeliver.md"]);
  expect(() => requiredPredecessors({ ...verify, history: [plan, land, redelivery] })).toThrow(/Incomplete refactor/);
  const legacy = { ...workflow };
  delete legacy.transition_policy;
  expect(requiredPredecessors({ ...verify, workflow: legacy }).receipts).toEqual([]);
});
