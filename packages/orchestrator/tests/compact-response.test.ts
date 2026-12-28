import fs from "node:fs";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { passingReview } from "../../../tests/support/review.js";
import { completeDispatch, dispatchTask, initWorkflow, resolveDecision } from "../src/run-operations/index.js";
import { createTestDir, writeManualWorkflow } from "./helpers.js";

const compact = { compact: true };

function startWork(receipt_root: string) {
  initWorkflow({ receipt_root, root_issue: 100 });
  const request = { receipt_root, workdir: receipt_root, request_id: "plan", objective: "Plan" };
  const plan = dispatchTask(request);
  fs.writeFileSync(plan.receipt_path, "# Plan");
  const accepted = completeDispatch({
    receipt_root,
    report: {
      execution_status: "succeeded", receipt_path: plan.receipt_path,
      summary: "Direct delivery", result: { outcome: "direct" },
    },
    inline_resolve: {
      decision: "continue", reason: "Approved", plan_dispatch_id: plan.dispatch_id, next_stage: "stage_2_work",
    },
  }, compact);
  expect(accepted).toMatchObject({
    replayed: false, decision_record: { plan_dispatch_id: plan.dispatch_id },
    next_action: { action: "dispatch", stage: "stage_2_work" },
  });
  const work = { ...request, request_id: "work", objective: "Deliver" };
  const task = dispatchTask(work, compact);
  fs.writeFileSync(task.receipt_path, "# Work");
  return { task, work, plan };
}

it("keeps one launch and the full report while compact replays follow the current pause", () => {
  const env = createTestDir("pc-compact-");
  onTestFinished(env.cleanup);
  const receipt_root = env.dir;
  const { task, work } = startWork(receipt_root);
  const state = () => fs.readFileSync(path.join(receipt_root, "state.json"), "utf8");
  const active = state();
  expect(task).toMatchObject({ replayed: false, launch_granted: true, next_action: { action: "await_worker" } });
  expect(dispatchTask(work, compact)).toMatchObject({ replayed: true, launch_granted: false });
  const fields = {
    commit: "a".repeat(40), self_review: passingReview, quality_gates: "passed",
    no_change_base: "b".repeat(40), external_compute_job_count: "custom field",
  };
  const report = { execution_status: "succeeded", receipt_path: task.receipt_path, summary: "Delivered" };
  const incomplete = { receipt_root, report: { ...report, result: fields } };
  expect(completeDispatch(incomplete, compact)).toEqual({
    action: "continue_same_dispatch", dispatch_id: task.dispatch_id,
    missing_evidence: ["external_compute"], diagnostics: [expect.stringContaining("external_compute")],
  });
  expect(state()).toBe(active);

  const external_compute = {
    job_id: "42", status: "completed", exit_code: "0:0", checked_artifacts: ["/project/results.tsv"],
    artifact_delivery: { outcome: "delivered", project_root: "/project", verified_files: 1, provenance: "Job 42" },
  };
  const result = { ...fields, external_compute };
  const input = { receipt_root, report: { ...report, result } };
  const completed = completeDispatch(input, compact);
  expect(completed).toMatchObject({
    replayed: false, external_compute_job_count: 1, next_action: { action: "decide" },
  });
  expect(completed).toHaveProperty("result", fields);
  resolveDecision({ receipt_root, decision: "wait_user", reason: "Review results" });
  const paused = state();
  const stored = JSON.parse(paused).completed_stages.at(-1);
  expect(stored.result.external_compute.job_id).toBe("42");
  expect(stored).not.toHaveProperty("replayed");
  expect(stored).not.toHaveProperty("external_compute_job_count");
  expect(completeDispatch(input)).toEqual(stored);
  expect(dispatchTask(work)).toHaveProperty("completion", stored);
  const current = { replayed: true, next_action: { action: "wait_user" } };
  expect(completeDispatch(input, compact)).toEqual({ ...completed, ...current });
  const replay = dispatchTask(work, compact);
  expect(replay).toMatchObject({ ...current, launch_granted: false, completion: { external_compute_job_count: 1 } });
  expect(replay).toHaveProperty("completion.result", fields);
  expect(replay).not.toHaveProperty("completion.next_action");
  expect(() => completeDispatch({
    receipt_root, report: { ...report, result: { ...fields, external_compute: "none" } },
  }, compact)).toThrow(/Conflicting report/);
  expect(state()).toBe(paused);
});

it.each(["failed", "blocked", "rework_needed"])("preserves %s compute diagnostics", (outcome) => {
  const env = createTestDir("pc-compact-recovery-");
  onTestFinished(env.cleanup);
  const receipt_root = env.dir;
  const { task, plan } = startWork(receipt_root);
  const result = { outcome, external_compute: [{ job_id: "42", reason: "Output missing" }] };
  const report = {
    execution_status: outcome === "rework_needed" ? "succeeded" : outcome,
    receipt_path: task.receipt_path, summary: "Retry needed", result,
  };
  // Inline replay returns the historical plan decision but must not redispatch work.
  const completed = completeDispatch({
    receipt_root, report, inline_resolve: {
      decision: "continue", reason: "Approved", plan_dispatch_id: plan.dispatch_id, next_stage: "stage_2_work",
    },
  }, compact);
  expect(completed).toMatchObject({
    ...report, replayed: false,
    decision_record: { next_stage: "stage_2_work" },
    next_action: { action: outcome === "rework_needed" ? "decide" : "blocked" },
  });
  expect(JSON.parse(fs.readFileSync(path.join(receipt_root, "state.json"), "utf8")).completed_stages.at(-1).result)
    .toEqual(result);
});

it("retains custom compute fields and explicit inline steering on manual workflow replay", () => {
  const env = createTestDir("pc-compact-manual-");
  onTestFinished(env.cleanup);
  const receipt_root = env.dir;
  initWorkflow({ receipt_root, root_issue: 100, workflow: writeManualWorkflow(receipt_root) });
  const request = { receipt_root, stage: "issue_plan", request_id: "plan", objective: "Plan", workdir: receipt_root };
  const plan = dispatchTask(request, compact);
  expect(plan).not.toHaveProperty("next_action");
  fs.writeFileSync(plan.receipt_path, "# Plan");
  const report = {
    execution_status: "succeeded", receipt_path: plan.receipt_path,
    summary: "Plan", result: { outcome: "direct", external_compute: { estimate: 2 } },
  };
  completeDispatch({ receipt_root, report });
  const replay = completeDispatch({
    receipt_root, report, inline_resolve: { decision: "wait_user", reason: "Approve plan" },
  }, compact);
  expect(replay).toMatchObject({ ...report, replayed: true, decision_record: { decision: "wait_user" } });
  expect(replay).not.toHaveProperty("next_action");
  expect(JSON.parse(fs.readFileSync(path.join(receipt_root, "state.json"), "utf8")).orchestrator_decision)
    .toBe("wait_user");
});
