import { passingReview } from "../../../tests/support/review.js";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main as cliMain } from "../src/cli.js";
import {
  completeDispatch,
  dispatchTask,
  initWorkflow,
  inspectState,
  resolveDecision,
} from "../src/run-operations/index.js";
import type { RuntimeState } from "../src/run-operations/types.js";
import { createTestDir } from "./helpers.js";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function readState(receiptRoot: string): RuntimeState {
  return JSON.parse(
    fs.readFileSync(path.join(receiptRoot, "state.json"), "utf8"),
  ) as RuntimeState;
}

function runDirectPlan(receiptRoot: string, rootIssue: string): void {
  initWorkflow({ receipt_root: receiptRoot, root_issue: rootIssue });
  const plan = dispatchTask({
    receipt_root: receiptRoot,
    request_id: `plan-${rootIssue}`,
    stage: "stage_1_plan",
    objective: `Plan ${rootIssue}`,
    workdir: receiptRoot,
  });
  fs.writeFileSync(plan.receipt_path, "# Plan\n");
  completeDispatch({
    receipt_root: receiptRoot,
    dispatch_id: plan.dispatch_id,
    report: {
      execution_status: "succeeded",
      result: { outcome: "direct" },
      receipt_path: plan.receipt_path,
      summary: "Direct plan",
    },
  });
  resolveDecision({
    receipt_root: receiptRoot,
    decision: "continue",
    reason: "Accept direct plan",
    plan_dispatch_id: plan.dispatch_id,
    next_stage: "stage_2_work",
  });
}

function workAndLandCurrent(
  receiptRoot: string,
  reqPrefix: string,
  commitSha: string,
  attemptIntent: "same" | "new" = "same",
  reworkIssue?: string,
) {
  const work = dispatchTask({
    receipt_root: receiptRoot,
    request_id: `${reqPrefix}-work`,
    stage: "stage_2_work",
    objective: `Work ${reqPrefix}`,
    workdir: receiptRoot,
    attempt_intent: attemptIntent,
    ...(reworkIssue ? { rework_issue: reworkIssue } : {}),
  });
  fs.writeFileSync(work.receipt_path, "# Work\n");
  completeDispatch({
    receipt_root: receiptRoot,
    dispatch_id: work.dispatch_id,
    report: {
      execution_status: "succeeded",
      result: {
        outcome: "implemented",
        commit: commitSha,
        quality_gates: "passed",
        self_review: passingReview,
        external_compute: "none",
      },
      receipt_path: work.receipt_path,
      summary: "Work done",
    },
  });

  const land = dispatchTask({
    receipt_root: receiptRoot,
    request_id: `${reqPrefix}-land`,
    stage: "stage_2_land",
    objective: `Land ${reqPrefix}`,
    workdir: receiptRoot,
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
  });
  return { work, land };
}

describe("Declarative Delivery Settlement & Fail-Fast Guards", () => {
  it("advances cursor and next_stage automatically when settling non-last child via landing_dispatch_id alone", () => {
    const env = createTestDir("pc-settle-child-");
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: "100" });
      const plan = dispatchTask({
        receipt_root: env.dir,
        request_id: "plan-100",
        stage: "stage_1_plan",
        objective: "Plan 100",
        workdir: env.dir,
      });
      fs.writeFileSync(plan.receipt_path, "# Plan\n");
      completeDispatch({
        receipt_root: env.dir,
        dispatch_id: plan.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: {
            outcome: "decomposed",
            plan: {
              tasks: [
                { id: "101", blockedBy: [] },
                { id: "102", blockedBy: ["101"] },
              ],
            },
          },
          receipt_path: plan.receipt_path,
          summary: "Decomposed",
        },
      });
      resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Accept decomposed plan",
        plan_dispatch_id: plan.dispatch_id,
        next_stage: "stage_2_work",
      });

      const { land: land101 } = workAndLandCurrent(env.dir, "c101", SHA_A);
      const decision = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Settle child 101",
        landing_dispatch_id: land101.dispatch_id,
      });

      expect(decision.mark_landed).toBe("101");
      expect(decision.landing_dispatch_id).toBe(land101.dispatch_id);
      expect(decision.current_issue).toBe("102");
      expect(decision.next_stage).toBe("stage_2_work");
      expect(decision.complete_sequence).toBeUndefined();

      const state = readState(env.dir);
      expect(state.current_issue_id).toBe("102");
      expect(state.current_stage).toBe("stage_2_work");
      expect(state.delivery_sequence?.current_index).toBe(1);
      expect(state.delivery_sequence?.completed).toBe(false);

      const work102 = dispatchTask({
        receipt_root: env.dir,
        request_id: "c102-work",
        stage: "stage_2_work",
        objective: "Work 102",
        workdir: env.dir,
      });
      expect(work102.launch_granted).toBe(true);
      expect(readState(env.dir).active_dispatch?.issue_id).toBe("102");
    } finally {
      env.cleanup();
    }
  });

  it("completes sequence, restores root issue, and selects delivery_complete_stage when final item lands", () => {
    const env = createTestDir("pc-settle-final-");
    try {
      runDirectPlan(env.dir, "200");
      const { land } = workAndLandCurrent(env.dir, "r200", SHA_A);

      const decision = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Settle direct root 200",
        landing_dispatch_id: land.dispatch_id,
      });

      expect(decision.mark_landed).toBe("200");
      expect(decision.current_issue).toBe("200");
      expect(decision.complete_sequence).toBe(true);
      expect(decision.next_stage).toBe("stage_4_refactor_audit");

      const state = readState(env.dir);
      expect(state.delivery_sequence?.completed).toBe(true);
      expect(state.current_issue_id).toBe("200");
      expect(state.current_stage).toBe("stage_4_refactor_audit");
    } finally {
      env.cleanup();
    }
  });

  it("requires explicit next_stage when rework landing completes with remaining gates", () => {
    const env = createTestDir("pc-settle-rework-");
    try {
      runDirectPlan(env.dir, "300");
      const { land: land1 } = workAndLandCurrent(env.dir, "r300-1", SHA_A);
      resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Initial landing settled",
        landing_dispatch_id: land1.dispatch_id,
      });

      resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Rework needed",
        next_stage: "stage_2_work",
      });

      const { land: land2 } = workAndLandCurrent(
        env.dir,
        "r300-2",
        SHA_B,
        "new",
        "300",
      );

      expect(() =>
        resolveDecision({
          receipt_root: env.dir,
          decision: "continue",
          reason: "Rework landed without next_stage",
          landing_dispatch_id: land2.dispatch_id,
        }),
      ).toThrow(/Cannot infer next_stage after delivery settlement/);

      const decision = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Rework landed, verify now",
        landing_dispatch_id: land2.dispatch_id,
        next_stage: "stage_3_verify",
      });
      expect(decision.next_stage).toBe("stage_3_verify");
      expect(readState(env.dir).delivery_sequence?.active_rework_issue_id).toBeNull();
    } finally {
      env.cleanup();
    }
  });

  it("handles skipping delivery_complete_stage: fails fast if gates remain without next_stage, succeeds if next_stage given or canFinish", () => {
    const envFail = createTestDir("pc-skip-dcs-fail-");
    const envOk = createTestDir("pc-skip-dcs-ok-");
    try {
      runDirectPlan(envFail.dir, "400");
      const { land: landFail } = workAndLandCurrent(envFail.dir, "r400", SHA_A);

      expect(() =>
        resolveDecision({
          receipt_root: envFail.dir,
          decision: "continue",
          reason: "Skip audit only without next_stage",
          landing_dispatch_id: landFail.dispatch_id,
          skip_stages: ["stage_4_refactor_audit"],
        }),
      ).toThrow(/Cannot infer next_stage after delivery settlement/);

      const explicit = resolveDecision({
        receipt_root: envFail.dir,
        decision: "continue",
        reason: "Skip audit and route to verify",
        landing_dispatch_id: landFail.dispatch_id,
        skip_stages: ["stage_4_refactor_audit"],
        next_stage: "stage_3_verify",
      });
      expect(explicit.next_stage).toBe("stage_3_verify");

      runDirectPlan(envOk.dir, "401");
      const { land: landOk } = workAndLandCurrent(envOk.dir, "r401", SHA_A);
      const canFinish = resolveDecision({
        receipt_root: envOk.dir,
        decision: "continue",
        reason: "Skip all discretionary gates",
        landing_dispatch_id: landOk.dispatch_id,
        skip_stages: [
          "stage_4_refactor_audit",
          "stage_3_verify",
          "stage_6_research_record",
        ],
      });
      expect(canFinish.next_stage).toBeUndefined();
      expect(inspectState({ receipt_root: envOk.dir }).finish_check.status).toBe(
        "ready",
      );
    } finally {
      envFail.cleanup();
      envOk.cleanup();
    }
  });

  it("replays landing_dispatch_id idempotently and rejects conflicting retries", () => {
    const env = createTestDir("pc-land-replay-");
    try {
      runDirectPlan(env.dir, "500");
      const { land } = workAndLandCurrent(env.dir, "r500", SHA_A);

      const first = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Settle 500",
        landing_dispatch_id: land.dispatch_id,
      });
      const stateAfterFirst = fs.readFileSync(
        path.join(env.dir, "state.json"),
        "utf8",
      );

      const replay = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Settle 500",
        landing_dispatch_id: land.dispatch_id,
      });
      expect(replay).toEqual(first);
      expect(fs.readFileSync(path.join(env.dir, "state.json"), "utf8")).toBe(
        stateAfterFirst,
      );

      expect(() =>
        resolveDecision({
          receipt_root: env.dir,
          decision: "continue",
          reason: "Different reason",
          landing_dispatch_id: land.dispatch_id,
        }),
      ).toThrow(/Conflicting landing acceptance retry/);

      expect(() =>
        resolveDecision({
          receipt_root: env.dir,
          decision: "continue",
          reason: "Settle 500",
          landing_dispatch_id: land.dispatch_id,
          next_stage: "stage_3_verify",
        }),
      ).toThrow(/Conflicting landing acceptance retry/);
    } finally {
      env.cleanup();
    }
  });

  it("fails fast when routing over an unsettled issue_plan or unsettled issue_land", () => {
    const env = createTestDir("pc-unsettled-guard-");
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: "600" });
      const plan = dispatchTask({
        receipt_root: env.dir,
        request_id: "plan-600",
        stage: "stage_1_plan",
        objective: "Plan 600",
        workdir: env.dir,
      });
      fs.writeFileSync(plan.receipt_path, "# Plan\n");
      completeDispatch({
        receipt_root: env.dir,
        dispatch_id: plan.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: { outcome: "direct" },
          receipt_path: plan.receipt_path,
          summary: "Direct plan",
        },
      });

      expect(() =>
        resolveDecision({
          receipt_root: env.dir,
          decision: "continue",
          reason: "Route without accepting plan",
          next_stage: "stage_2_work",
        }),
      ).toThrow(/--plan-dispatch-id/);

      resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Accept plan",
        plan_dispatch_id: plan.dispatch_id,
        next_stage: "stage_2_work",
      });

      workAndLandCurrent(env.dir, "r600", SHA_A);

      expect(() =>
        resolveDecision({
          receipt_root: env.dir,
          decision: "continue",
          reason: "Route without settling landing",
          next_stage: "stage_4_refactor_audit",
        }),
      ).toThrow(/--landing-dispatch-id/);
    } finally {
      env.cleanup();
    }
  });

  it("supports symmetric next_stage and skip_stages on no_change_dispatch_id", () => {
    const env = createTestDir("pc-nochange-sym-");
    try {
      runDirectPlan(env.dir, "700");
      const work = dispatchTask({
        receipt_root: env.dir,
        request_id: "nc-700",
        stage: "stage_2_work",
        objective: "Work 700",
        workdir: env.dir,
      });
      fs.writeFileSync(work.receipt_path, "# No-change work\n");
      completeDispatch({
        receipt_root: env.dir,
        dispatch_id: work.dispatch_id,
        report: {
          execution_status: "succeeded",
          result: {
            commit: SHA_A,
            no_change_base: SHA_A,
            quality_gates: "passed",
            self_review: passingReview,
            external_compute: "none",
          },
          receipt_path: work.receipt_path,
          summary: "No change",
        },
      });

      const decision = resolveDecision({
        receipt_root: env.dir,
        decision: "continue",
        reason: "Accept no-change and route to verify",
        no_change_dispatch_id: work.dispatch_id,
        skip_stages: ["stage_4_refactor_audit"],
        next_stage: "stage_3_verify",
      });

      expect(decision.no_change_dispatch_id).toBe(work.dispatch_id);
      expect(decision.complete_sequence).toBe(true);
      expect(decision.next_stage).toBe("stage_3_verify");
      expect(decision.skip_stages).toEqual(["stage_4_refactor_audit"]);
      expect(readState(env.dir).current_stage).toBe("stage_3_verify");
    } finally {
      env.cleanup();
    }
  });

  it("rejects removed legacy flags via resolveDecision and CLI", async () => {
    const env = createTestDir("pc-removed-flags-");
    try {
      initWorkflow({ receipt_root: env.dir, root_issue: "800" });

      for (const legacyKey of [
        "mark_landed",
        "mark-landed",
        "current_issue",
        "current-issue",
        "complete_sequence",
        "complete-sequence",
      ]) {
        expect(() =>
          resolveDecision({
            receipt_root: env.dir,
            decision: "continue",
            reason: "Removed flag",
            [legacyKey]: "800",
          } as unknown as Parameters<typeof resolveDecision>[0]),
        ).toThrow(new RegExp(`Resolve option '${legacyKey}' has been removed`));
      }

      const cliCode = await cliMain([
        "resolve",
        "--receipt-root",
        env.dir,
        "--decision",
        "continue",
        "--reason",
        "Test removed CLI flag",
        "--mark-landed",
        "800",
      ]);
      expect(cliCode).toBe(1);
    } finally {
      env.cleanup();
    }
  });
});
