import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDir, runDispatchTaskCli, runLifecycleKernelCli } from "./helpers.js";

describe("Planning through the lifecycle CLI", () => {
  let env: ReturnType<typeof createTestDir>;
  const state = () => fs.readFileSync(path.join(env.dir, "state.json"), "utf8");
  const cli = (command: string, ...args: string[]) =>
    runLifecycleKernelCli([command, "--receipt-root", env.dir, ...args]);
  const work = () => runDispatchTaskCli(env.dir, { stage: "issue_work", objective: "Implement" });
  const route = ["--decision", "continue", "--next-stage", "stage_2_work", "--reason", "Ready"];

  beforeEach(() => {
    env = createTestDir("pc-plan-cli-");
    expect(cli("init", "--root-issue", "31").status).toBe(0);
  });
  afterEach(() => env.cleanup());

  function planner() {
    const dispatch = runDispatchTaskCli(env.dir, { stage: "issue_plan", objective: "Plan" });
    expect(dispatch.status, dispatch.stderr).toBe(0);
    const { dispatch_id, receipt_path } = JSON.parse(dispatch.stdout);
    const accept = [...route, "--plan-dispatch-id", dispatch_id];
    const submit = (result: object, ...flags: string[]) =>
      cli("complete", "--dispatch-id", dispatch_id, "--report", JSON.stringify({
        execution_status: "succeeded", receipt_path, result, summary: "Planning report",
      }), ...flags);
    return { dispatch_id, receipt_path, submit, accept };
  }

  it("keeps incomplete reports open until the same planner supplies a usable plan", () => {
    const { dispatch_id, receipt_path, submit, accept } = planner();
    const valid = { outcome: "decomposed", plan: { tasks: [
      { number: 32 }, { number: 33, blockedBy: [32] },
    ] } };
    fs.writeFileSync(receipt_path, JSON.stringify(valid));
    const before = state();
    for (const [result, field, flags] of [
      [{ outcome: "decomposed" }, "plan", accept],
      [{ outcome: "planned" }, "outcome", []],
      [{ outcome: "decomposed", plan: { tasks: valid.plan.tasks.toReversed() } }, "plan.tasks", []],
      [{ ...valid, outcome: "direct" }, "plan", accept],
    ] as const) {
      const response = submit(result, ...flags);
      expect(response.status, response.stderr).toBe(0);
      expect(JSON.parse(response.stdout)).toMatchObject({
        action: "continue_same_dispatch", dispatch_id, missing_evidence: [field],
        diagnostics: [expect.any(String)],
      });
      expect(state()).toBe(before);
    }
    const corrected = submit(valid, ...accept);
    expect(corrected.status, corrected.stderr).toBe(0);
    expect(JSON.parse(state())).toMatchObject({
      active_dispatch: null, current_stage: "stage_2_work", current_issue_id: "32",
      completed_stages: [{ dispatch_id, result: valid }],
      decisions: [{ plan_dispatch_id: dispatch_id }],
      delivery_sequence: { items: [{ issue_id: "32" }, { issue_id: "33" }] },
    });
    const settled = state();
    expect(submit({ outcome: "direct" }).stderr).toMatch(/Conflicting report/);
    expect(state()).toBe(settled);
  });

  it("reports a missing assigned receipt before asking for plan corrections", () => {
    const { dispatch_id, submit } = planner();
    expect(submit({ outcome: "decomposed" }).status).not.toBe(0);
    expect(JSON.parse(state())).toMatchObject({
      active_dispatch: { dispatch_id }, completed_stages: [],
      protocol_error: { error_type: "receipt_missing", dispatch_id },
    });
  });

  it("blocks delivery through both entry points and allows scope recovery after supersession", () => {
    function blocked(reason: RegExp) {
      const before = state();
      for (const res of [cli("resolve", ...route), work()]) {
        expect(res.status).not.toBe(0);
        expect(res.stderr).toMatch(reason);
      }
      expect(state()).toBe(before);
    }
    blocked(/accepted plan/);
    const old = planner();
    fs.writeFileSync(old.receipt_path, "Direct");
    expect(old.submit({ outcome: "direct" }).status).toBe(0);
    blocked(/--plan-dispatch-id/);
    const pending = state();
    const skip = cli("resolve", "--decision", "continue", "--skip-stage", "stage_3_verify", "--reason", "Skip");
    expect(skip.stderr).toContain("--plan-dispatch-id");
    expect(state()).toBe(pending);
    const fresh = planner();
    fs.writeFileSync(fresh.receipt_path, "Scope changed");
    expect(fresh.submit({ outcome: "out_of_scope" }).status).toBe(0);
    blocked(/accepted plan/);
    const before = state();
    expect(cli("resolve", ...old.accept).stderr).toMatch(/invalidated/);
    expect(cli("resolve", ...fresh.accept).stderr).toMatch(/direct.*decomposed/);
    expect(state()).toBe(before);
    const recovery = runDispatchTaskCli(env.dir, { stage: "scope_replan", objective: "Reassess" });
    expect(recovery.status, recovery.stderr).toBe(0);
    expect(JSON.parse(state()).active_dispatch.task_name).toBe("scope_replan");
  });
});
