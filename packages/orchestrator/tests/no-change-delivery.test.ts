import { passingReview } from "../../../tests/support/review.js";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
  completeDispatch,
  dispatchTask,
  initWorkflow,
  inspectState,
  loadEnvelope,
  resolveDecision,
} from "../src/run-operations/index.js";
import { loadAndValidateWorkflow } from "../src/workflow-policy/index.js";
import { createTestDir, runLifecycleKernelCli } from "./helpers.js";

const workResult = {
  commit: "a".repeat(40),
  quality_gates: "passed",
  self_review: passingReview,
  external_compute: "none",
};
const baseline = "b".repeat(40);

function startDelivery(receipt_root: string) {
  function start(stage: string, request_id: string, attempt_intent?: "new") {
    return dispatchTask({
      receipt_root, stage, request_id, objective: "Deliver issue 100",
      workdir: receipt_root, attempt_intent,
    });
  }

  function settle(task: ReturnType<typeof start>, result: Record<string, unknown>) {
    fs.writeFileSync(task.receipt_path, "# Verified task receipt\n");
    completeDispatch({
      receipt_root,
      dispatch_id: task.dispatch_id,
      report: { execution_status: "succeeded", result, receipt_path: task.receipt_path, summary: "Verified result" },
    });
  }
  return { start, settle };
}

it.each([
  { label: "current default", initialStage: "stage_4_refactor_audit" },
  { label: "older snapshot", initialStage: "stage_3_verify" },
])("routes zero-diff delivery and preserves retry and rework behavior for the $label", ({ initialStage }) => {
  const env = createTestDir("pc-no-change-direct-");
  const receipt_root = env.dir;
  try {
    let workflowPath: string | undefined;
    if (initialStage === "stage_3_verify") {
      const workflow = loadAndValidateWorkflow();
      delete workflow.transition_policy;
      delete workflow.delivery_complete_stage;
      workflow.version = "1.0.0";
      workflow.stages.push(
        {
          id: "issue_finalize",
          logical_task: "issue_finalize",
          provider: { type: "skill", target: "pc-issue-finalize", args: [] },
        },
        {
          id: "workspace_cleanup",
          logical_task: "workspace_cleanup",
          auxiliary: true,
          provider: { type: "skill", target: "pc-workspace", args: ["--cleanup"] },
        },
      );
      workflowPath = path.join(receipt_root, "legacy-workflow.json");
      fs.writeFileSync(workflowPath, JSON.stringify(workflow));
    }
    initWorkflow({ receipt_root, root_issue: "100", workflow: workflowPath });
    const { start, settle } = startDelivery(receipt_root);

    const plan = start("stage_1_plan", "plan");
    settle(plan, { outcome: "direct" });
    resolveDecision({
      receipt_root, decision: "continue", reason: "Direct plan accepted",
      plan_dispatch_id: plan.dispatch_id, next_stage: "stage_2_work",
    });

    const formerWork = start("stage_2_work", "first-work");
    settle(formerWork, workResult);
    const landing = start("stage_2_land", "landing");
    settle(landing, { outcome: "rework_needed" });

    const work = start("stage_2_work", "second-work", "new");
    settle(work, { ...workResult, no_change_base: baseline });
    const accept = {
      receipt_root, decision: "continue" as const,
      reason: "Clean worktree and empty PR diff. Criterion A passed on the fetched baseline.",
      no_change_dispatch_id: work.dispatch_id,
    };
    expect(() => resolveDecision({ ...accept, no_change_dispatch_id: formerWork.dispatch_id }))
      .toThrow(/not a successful receipt/);

    const cli = runLifecycleKernelCli([
      "resolve", "--receipt-root", receipt_root, "--decision", "continue",
      "--no-change-dispatch-id", work.dispatch_id, "--reason", accept.reason,
      ...(initialStage === "stage_3_verify" ? ["--next-stage", "stage_3_verify"] : []),
    ]);
    expect(cli.status, cli.stderr).toBe(0);
    const record = JSON.parse(cli.stdout);
    expect(record).toMatchObject({ next_stage: initialStage, no_change_base: baseline });
    const statePath = path.join(receipt_root, "state.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    expect(state.delivery_sequence).toMatchObject({
      completed: true,
      items: [
        {
          issue_id: "100", landed: false,
          no_change_evidence: {
            dispatch_id: work.dispatch_id, base_commit: baseline, delivery_attempt: 2,
          },
        },
      ],
    });
    expect(state.delivery_sequence.items[0]).not.toHaveProperty("land_dispatch_id");
    if (initialStage === "stage_3_verify") {
      // A settled item from before structured reviews must remain readable on resume.
      state.completed_stages.find((entry: { dispatch_id: string }) =>
        entry.dispatch_id === work.dispatch_id).result.self_review = "inline_docs_only";
      fs.writeFileSync(statePath, JSON.stringify(state));
    }
    expect(() => resolveDecision({ receipt_root, decision: "finish", reason: "Finish" }))
      .toThrow(/root-level acceptance evidence/);

    if (initialStage === "stage_4_refactor_audit") {
      expect(() => start("stage_3_verify", "premature-verify")).toThrow(/selected next_stage 'stage_4_refactor_audit'/);
      const audit = start(initialStage, "audit");
      settle(audit, { outcome: "no_change" });
      resolveDecision({
        receipt_root, decision: "continue", next_stage: "stage_3_verify",
        reason: "Pipeline audit found no applicable changes.",
      });
    }
    const verify = start("stage_3_verify", "verify");
    const beforeReplay = fs.readFileSync(statePath, "utf8");
    expect(resolveDecision(accept)).toEqual(record);
    expect(fs.readFileSync(statePath, "utf8")).toBe(beforeReplay);
    expect(() => resolveDecision({ ...accept, reason: "Conflicting rationale" })).toThrow(/Conflicting/);
    settle(verify, { outcome: "verified", evaluatedHead: baseline });
    if (initialStage === "stage_3_verify") {
      expect(() => resolveDecision({ receipt_root, decision: "finish", reason: "Finish" }))
        .toThrow(/issue-tree closure evidence/);
    } else {
      expect(() => resolveDecision({ receipt_root, decision: "finish", reason: "Finish" }))
        .toThrow(/research recording/);
    }

    const retry = dispatchTask({
      receipt_root, request_id: "targeted-rework", stage: "stage_2_work",
      objective: "Repair acceptance for issue 100", workdir: env.dir,
      rework_issue: "100", attempt_intent: "new",
    });
    expect(retry.attempt).toBe(3);
    expect(inspectState({ receipt_root, field: "delivery_sequence.items.0" })).not.toHaveProperty("no_change_evidence");
    settle(retry, { ...workResult, no_change_base: "c".repeat(40) });
    expect(resolveDecision({
      ...accept,
      no_change_dispatch_id: retry.dispatch_id,
      next_stage: "stage_3_verify",
    })).toMatchObject({ next_stage: "stage_3_verify", no_change_base: "c".repeat(40) });
    expect(() => resolveDecision({ receipt_root, decision: "finish", reason: "Finish" }))
      .toThrow(/repeat verification is required/);

    if (initialStage === "stage_3_verify") {
      resolveDecision({
        receipt_root, decision: "continue", next_stage: "issue_finalize",
        reason: "Exercise a finalization report submitted after delivery changed.",
      });
      const finalize = start("issue_finalize", "finalize-with-stale-verification");
      settle(finalize, {
        outcome: "finalized", root_issue_id: "100", scope: "tree", candidates: [], unresolved: [],
        issues: [{
          repository: "OWNER/REPO", number: 100, state: "CLOSED",
          acceptance_receipt: verify.receipt_path + "; previous research receipt",
        }],
      });
      const stale = inspectState({ receipt_root });
      expect(stale.active_dispatch).toBeNull();
      expect(stale.cleanup).toBeUndefined();
      expect(stale.finish_check.reasons).toEqual([
        expect.stringContaining("repeat verification is required"),
      ]);
    }
  } finally {
    env.cleanup();
  }
});

it("routes a mixed delivery sequence from its final landing to the root audit", () => {
  const env = createTestDir("pc-delivery-audit-");
  const receipt_root = env.dir;
  try {
    initWorkflow({ receipt_root, root_issue: "100" });
    const { start, settle } = startDelivery(receipt_root);
    const plan = start("stage_1_plan", "plan");
    settle(plan, {
      outcome: "decomposed",
      plan: { tasks: [{ number: 101, blockedBy: [] }, { number: 102, blockedBy: [101] }] },
    });
    resolveDecision({
      receipt_root, decision: "continue", reason: "Accepted child sequence",
      plan_dispatch_id: plan.dispatch_id, next_stage: "stage_2_work",
    });

    const zeroDiffWork = start("stage_2_work", "first-child-work");
    settle(zeroDiffWork, { ...workResult, no_change_base: baseline });
    expect(resolveDecision({
      receipt_root, decision: "continue", reason: "The first child is satisfied on the baseline.",
      no_change_dispatch_id: zeroDiffWork.dispatch_id,
    })).toMatchObject({ current_issue: "102", next_stage: "stage_2_work" });

    const work = start("stage_2_work", "second-child-work");
    settle(work, workResult);
    const land = start("stage_2_land", "second-child-land");
    settle(land, { outcome: "landed", merged: true, mergedCommit: "c".repeat(40) });
    const cli = runLifecycleKernelCli([
      "resolve", "--receipt-root", receipt_root, "--decision", "continue",
      "--landing-dispatch-id", land.dispatch_id,
      "--reason", "Both children have accepted delivery evidence.",
    ]);
    expect(cli.status, cli.stderr).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      complete_sequence: true, next_stage: "stage_4_refactor_audit",
    });
    const audit = start("stage_4_refactor_audit", "audit");
    expect(loadEnvelope(audit.envelope_path).task.current_issue_id).toBe("100");
  } finally {
    env.cleanup();
  }
});
