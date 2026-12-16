import fs from "node:fs";
import path from "node:path";
import { dispatchTask, initWorkflow, inspectState, resolveDecision } from "../src/run-operations/index.js";
import { createTestDir, runLifecycleKernelCli } from "./helpers.js";
import { expect, it } from "vitest";
import { loadAndValidateWorkflow } from "../src/workflow-policy/definition.js";
import { decideTransition } from "../src/workflow-policy/transition.js";

const workflow = loadAndValidateWorkflow();
const commit = "b".repeat(40);
const work = {
  stage: "stage_2_work",
  execution_status: "succeeded",
  observed_changed_paths: ["workflow/common.smk"],
  result: { outcome: "completed", commit },
};

it("selects only a unique landing role even when workflow IDs differ", () => {
  const landing = { id: "publish", logical_task: "issue_land", provider: { type: "skill" as const, target: "pc-pr-land" } };
  const stages = workflow.stages.filter((s) => s.logical_task !== "issue_land");
  stages.push(landing);
  expect(decideTransition({ ...workflow, stages }, work)).toMatchObject({
    decision: "continue", next_stage: "publish",
  });
  stages.push({ ...landing, id: "publish_other" });
  expect(decideTransition({ ...workflow, stages }, work)).toBeUndefined();
});

it("never infers landing from an unknown diff, zero-diff claim, failed delivery or rework", () => {
  for (const change of [
    { observed_changed_paths: undefined },
    { observed_changed_paths: [] },
    { result: { ...work.result, no_change_base: commit } },
    { execution_status: "failed" },
    { result: { outcome: "rework_needed" } },
    { result: { outcome: "out_of_scope" } },
  ]) {
    expect(decideTransition(workflow, { ...work, ...change })).toBeUndefined();
  }
});

it("pauses for migration approval, then requires observed changes and a proven merge", () => {
  const audit = { execution_status: "succeeded", stage: "stage_4_refactor_audit" };
  expect(decideTransition(workflow, { ...audit, result: { outcome: "plan_ready" } }))
    .toMatchObject({ decision: "wait_user" });
  expect(decideTransition(workflow, { ...audit, result: { outcome: "no_change" } })).toBeUndefined();
  const execute = { ...work, stage: "stage_4_refactor_execute" };
  expect(decideTransition(workflow, { ...execute, observed_changed_paths: [] })).toBeUndefined();
  expect(decideTransition(workflow, execute)).toMatchObject({
    decision: "continue", next_stage: "stage_5_redeliver",
  });
  const landed = { outcome: "landed", merged: true, mergedCommit: commit };
  const redelivery = { execution_status: "succeeded", stage: "stage_5_redeliver" };
  for (const change of [{ merged: false }, { mergedCommit: "short" }, { mergedCommit: null }]) {
    expect(decideTransition(workflow, { ...redelivery, result: { ...landed, ...change } })).toBeUndefined();
  }
  expect(decideTransition(workflow, { ...redelivery, result: landed })).toMatchObject({
    decision: "continue", next_stage: "stage_3_verify",
  });
});

it("cannot preapprove an audit inline or reopen the approval gate on replay", () => {
  const env = createTestDir("pc-transition-");
  const receipt_root = env.dir;
  try {
    const auditWorkflow = path.join(receipt_root, "audit.json");
    fs.writeFileSync(auditWorkflow, JSON.stringify({ ...workflow, initial_stage: "stage_4_refactor_audit" }));
    initWorkflow({ receipt_root, root_issue: 42, workflow: auditWorkflow });
    const audit = dispatchTask({
      receipt_root, request_id: "audit", stage: "stage_4_refactor_audit",
      objective: "Assess migration", workdir: receipt_root,
    });
    fs.writeFileSync(audit.receipt_path, "# Proposed migration");
    const args = ["complete", "--receipt-root", receipt_root, "--report", JSON.stringify({
      execution_status: "succeeded", result: { outcome: "plan_ready", ledgerPath: "ledger.md" },
      summary: "Review the migration", receipt_path: audit.receipt_path,
    })];
    const conflict = runLifecycleKernelCli([
      ...args, "--decision", "continue", "--next-stage", "stage_4_refactor_execute", "--reason", "Proceed",
    ]);
    expect(conflict.stderr).toMatch(/conflicts with the automatic transition/);
    expect(inspectState({ receipt_root }).active_dispatch?.dispatch_id).toBe(audit.dispatch_id);
    const completed = runLifecycleKernelCli(args);
    expect(JSON.parse(completed.stdout).next_action).toEqual({ action: "wait_user" });
    resolveDecision({
      receipt_root, decision: "continue", next_stage: "stage_4_refactor_execute", reason: "User approved",
    });
    expect(runLifecycleKernelCli(args).status).toBe(0);
    expect(inspectState({ receipt_root }).next_action).toEqual({
      action: "dispatch", stage: "stage_4_refactor_execute",
    });
  } finally {
    env.cleanup();
  }
});
