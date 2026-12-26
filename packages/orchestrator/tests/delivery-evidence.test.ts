import { passingReview } from "../../../tests/support/review.js";
import { describe, expect, it } from "vitest";
import {
  applyDeliveryDecision,
  assertCanFinish,
  assertPlanningAllowsStage,
  calculateDeliveryDispatch,
  evaluateDeliveryFacts,
  evaluateWorkEvidence,
  inspectDelivery,
  WorkflowIntegrityError,
} from "../src/workflow-policy/index.js";
import type {
  ApplyDeliveryDecisionParams,
  CompletionRecordView,
  DeliveryDecision,
  DeliverySequence,
  DeliveryState,
  WorkflowDefinition,
} from "../src/workflow-policy/types.js";

const workflow: WorkflowDefinition = {
  name: "t",
  completion_policy: "issue_delivery",
  stages: [
    {
      id: "stage_2_work",
      logical_task: "issue_work",
      provider: { type: "skill", target: "pc-issue-work" },
    },
    {
      id: "stage_2_land",
      logical_task: "issue_land",
      provider: { type: "skill", target: "pc-pr-land" },
    },
    {
      id: "custom_work_stage",
      logical_task: "custom_work_stage",
      provider: { type: "skill", target: "pc-issue-work" },
    },
    {
      id: "stage_1_plan",
      logical_task: "issue_plan",
      provider: { type: "skill", target: "pc-issue-plan" },
    },
    {
      id: "scope_replan",
      logical_task: "scope_replan",
      replan: true,
      provider: { type: "skill", target: "pc-issue-plan" },
    },
    {
      id: "workspace_prepare",
      logical_task: "workspace_prepare",
      auxiliary: true,
      provider: { type: "skill", target: "pc-workspace" },
    },
    {
      id: "issue_verify",
      logical_task: "issue_verify",
      provider: { type: "skill", target: "pc-issue-verify" },
    },
    {
      id: "issue_finalize",
      logical_task: "issue_finalize",
      provider: { type: "skill", target: "pc-issue-finalize" },
    },
    {
      id: "workspace_cleanup",
      logical_task: "workspace_cleanup",
      auxiliary: true,
      provider: { type: "skill", target: "pc-workspace" },
    },
  ],
};

function makeTestDeliverySequence(
  ids: string[],
  max = 3,
  stage = "stage_2_work",
  used = 1,
): DeliverySequence {
  return {
    items: ids.map((issue_id) => ({
      issue_id,
      stage,
      status: "pending",
      budgets: {
        delivery_attempts_used: used,
        delivery_attempts_max: max,
        replans_used: 0,
        replans_max: 2,
        replans_by_stage: {},
      },
      landed: false,
    })),
    current_index: 0,
    completed: false,
  };
}

const landed: CompletionRecordView = {
  dispatch_id: "d1",
  issue_id: "1",
  stage: "stage_2_land",
  execution_status: "succeeded",
  result: { outcome: "landed", merged: true, mergedCommit: "abc" },
  receipt_path: "/r/d1.json",
  delivery_attempt: 1,
  step_index: 3,
};

function defaultDeliveryState(
  over: Partial<DeliveryState> = {},
): DeliveryState {
  return {
    rootIssueId: "0",
    currentIssueId: "1",
    rootBudgets: {
      delivery_attempts_used: 1,
      delivery_attempts_max: 3,
      replans_used: 0,
      replans_max: 1,
    },
    sequence: makeTestDeliverySequence(["1", "2"], 3, "stage_2_work", 1),
    ...over,
  };
}

function params(
  overState: Partial<DeliveryState> = {},
  decisionOver: Partial<
    Extract<DeliveryDecision, { kind: "accept_delivery" }>
  > = {},
  record: Partial<CompletionRecordView> = {},
): ApplyDeliveryDecisionParams {
  const deliveryState = defaultDeliveryState(overState);
  return {
    workflow,
    deliveryState,
    decision: {
      kind: "accept_delivery",
      mode: "landed",
      dispatchId: "d1",
      ...decisionOver,
    },
    completedStages: [{ ...landed, ...record }],
  };
}

describe("delivery landing evidence", () => {
  it("lands with the evidence record's receipt and advances cursor to next item", () => {
    const first = applyDeliveryDecision(params());
    const item = first.nextDeliveryState.sequence!.items[0];
    expect(item.landed).toBe(true);
    expect(item.land_receipt_path).toBe("/r/d1.json");
    expect(first.nextDeliveryState.currentIssueId).toBe("2");
    expect(first.nextDeliveryState.sequence!.current_index).toBe(1);
    expect(first.nextDeliveryState.sequence!.completed).toBe(false);
    expect(first.nextStage).toBe("stage_2_work");
  });

  it.each([
    ["missing dispatch id", { dispatchId: "" }, {}],
    ["unknown dispatch", { dispatchId: "nope" }, {}],
    ["other issue", { dispatchId: "d1" }, { issue_id: "2" }],
    [
      "legacy record without issue_id",
      { dispatchId: "d1" },
      { issue_id: undefined },
    ],
    ["non-landing stage", { dispatchId: "d1" }, { stage: "stage_2_work" }],
    [
      "failed execution",
      { dispatchId: "d1" },
      { execution_status: "failed" },
    ],
    [
      "rework outcome",
      { dispatchId: "d1" },
      { result: { outcome: "rework_needed", merged: false } },
    ],
    [
      "unmerged",
      { dispatchId: "d1" },
      { result: { outcome: "landed", merged: false } },
    ],
    ["unknown issue", { dispatchId: "d1" }, { issue_id: "9" }],
    [
      "missing delivery attempt (F16)",
      { dispatchId: "d1" },
      { delivery_attempt: undefined },
    ],
  ])("rejects %s without mutating state", (_n, decOver, record) => {
    const p = params({}, decOver, record);
    const before = structuredClone(p.deliveryState);
    expect(() => applyDeliveryDecision(p)).toThrow();
    expect(p.deliveryState).toEqual(before);
  });

  it("rejects different evidence for an already-landed issue in same attempt", () => {
    const first = applyDeliveryDecision(params());
    const rewound: DeliveryState = {
      ...first.nextDeliveryState,
      currentIssueId: "1",
      sequence: {
        ...first.nextDeliveryState.sequence!,
        current_index: 0,
      },
    };
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: rewound,
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d2",
        },
        completedStages: [
          landed,
          {
            ...landed,
            dispatch_id: "d2",
            delivery_attempt: 1,
            receipt_path: "/r/d2.json",
          },
        ],
      }),
    ).toThrow(/already landed/);
  });

  it("allows new landing evidence after explicitly starting new rework attempt (W05)", () => {
    const first = applyDeliveryDecision(params());
    const deliveryState = first.nextDeliveryState;

    // Starting new rework attempt requires attempt_intent: "new"
    const reworkDispatch = calculateDeliveryDispatch(
      workflow,
      deliveryState,
      workflow.stages[0], // stage_2_work
      { rework_issue: "1", attempt_intent: "new" },
    );

    const reworkedItem = reworkDispatch.nextDeliveryState.sequence!.items[0];
    expect(reworkedItem.landed).toBe(false);
    expect(reworkedItem.landed_attempt).toBeUndefined();
    expect(
      reworkDispatch.nextDeliveryState.sequence!.active_rework_issue_id,
    ).toBe("1");
    expect(reworkedItem.budgets.delivery_attempts_used).toBe(2);

    // Old attempt evidence (with delivery_attempt: 1) is rejected because current attempt is 2
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: reworkDispatch.nextDeliveryState,
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d1",
        },
        completedStages: [
          { ...landed, dispatch_id: "d1", delivery_attempt: 1 },
        ],
      }),
    ).toThrow(/delivery attempt/);

    // New attempt landing evidence succeeds
    const secondLand = applyDeliveryDecision({
      workflow,
      deliveryState: reworkDispatch.nextDeliveryState,
      decision: {
        kind: "accept_delivery",
        mode: "landed",
        dispatchId: "d2",
      },
      completedStages: [
        {
          ...landed,
          dispatch_id: "d2",
          delivery_attempt: 2,
          receipt_path: "/r/d2.json",
        },
      ],
    });

    const secondItem = secondLand.nextDeliveryState.sequence!.items[0];
    expect(secondItem.landed).toBe(true);
    expect(secondItem.land_dispatch_id).toBe("d2");
    expect(secondItem.land_receipt_path).toBe("/r/d2.json");
    // active_rework_issue_id is cleared
    expect(
      secondLand.nextDeliveryState.sequence!.active_rework_issue_id,
    ).toBeNull();
  });

  it("completes automatically when the final item lands", () => {
    const partial = applyDeliveryDecision(params());
    expect(partial.nextDeliveryState.sequence!.completed).toBe(false);
    expect(partial.nextDeliveryState.currentIssueId).toBe("2");

    const done = applyDeliveryDecision({
      workflow,
      deliveryState: partial.nextDeliveryState,
      decision: {
        kind: "accept_delivery",
        mode: "landed",
        dispatchId: "d2",
        nextStage: "issue_verify",
      },
      completedStages: [
        landed,
        {
          ...landed,
          dispatch_id: "d2",
          issue_id: "2",
          receipt_path: "/r/d2.json",
          delivery_attempt: 1,
        },
      ],
    });
    expect(done.nextDeliveryState.sequence!.completed).toBe(true);
    expect(done.nextDeliveryState.currentIssueId).toBe("0");
  });
});

describe("planning source acceptance in applyDeliveryDecision", () => {
  function makePlanningRecord(
    result: Record<string, unknown>,
    over: Partial<CompletionRecordView> = {},
  ): CompletionRecordView {
    return {
      dispatch_id: "p1",
      issue_id: "100",
      stage: "stage_1_plan",
      step_index: 1,
      execution_status: "succeeded",
      provider: { type: "skill", target: "pc-issue-plan" },
      result,
      receipt_path: "/r/p1.json",
      ...over,
    };
  }

  function basePlanningState(): DeliveryState {
    return {
      rootIssueId: "100",
      currentIssueId: "100",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 3,
        replans_used: 1,
        replans_max: 2,
        replans_by_stage: { stage_1_plan: 1 },
      },
    };
  }

  it("preserves the pending proposal across auxiliary work, even without explicit initial_stage", () => {
    const snapshot: WorkflowDefinition = {
      ...workflow, transition_policy: "issue_delivery_v1",
      stages: workflow.stages.toSorted((a, b) => Number(b.logical_task === "issue_plan") - Number(a.logical_task === "issue_plan")),
    };
    const deliveryState = basePlanningState();
    const completedStages = [
      makePlanningRecord({ outcome: "direct" }),
      { stage: "workspace_prepare", dispatch_id: "aux", step_index: 2 },
    ];
    expect(() => assertPlanningAllowsStage(snapshot, deliveryState, [], "issue_work", "dispatch"))
      .toThrow(/requires an accepted plan/);
    expect(() => assertPlanningAllowsStage(snapshot, deliveryState, completedStages, "issue_work", "resolve"))
      .toThrow(/--plan-dispatch-id p1/);
    const accepted = applyDeliveryDecision({
      workflow: snapshot, deliveryState, completedStages,
      decision: { kind: "accept_plan", planDispatchId: "p1", nextStage: "issue_work" },
    });
    expect(accepted.nextDeliveryState.currentIssueId).toBe("100");
  });

  it.each([
    [{ issue_id: "999" }, /expected root issue/],
    [{ stage: undefined, result: undefined }, /Planning outcome/],
    [{ result: { outcome: "decomposed" } }, /must contain a 'plan' object/],
  ] as const)("never recommends an ineligible historical plan for acceptance: %j", (overrides, reason) => {
    const deliveryState = basePlanningState();
    const completedStages = [makePlanningRecord({ outcome: "direct" }, overrides)];
    const snapshot: WorkflowDefinition = {
      ...workflow, transition_policy: "issue_delivery_v1", initial_stage: "stage_1_plan",
    };
    expect(() => assertPlanningAllowsStage(snapshot, deliveryState, completedStages, "issue_work", "resolve"))
      .toThrow(/requires an accepted plan/);
    expect(() => applyDeliveryDecision({
      workflow: snapshot, deliveryState, completedStages,
      decision: { kind: "accept_plan", planDispatchId: "p1", nextStage: "issue_work" },
    })).toThrow(reason);
  });

  it("accepts direct planning outcome: creates 1-item sequence and migrates root replan budgets", () => {
    const pRecord = makePlanningRecord({
      outcome: "direct",
      summary: "single delivery",
    });
    const res = applyDeliveryDecision({
      workflow,
      deliveryState: basePlanningState(),
      decision: {
        kind: "accept_plan",
        planDispatchId: "p1",
        nextStage: "stage_2_work",
      },
      completedStages: [pRecord],
    });

    expect(res.nextDeliveryState.sequence).toBeDefined();
    expect(res.nextDeliveryState.sequence!.items).toHaveLength(1);
    const item = res.nextDeliveryState.sequence!.items[0];
    expect(item.issue_id).toBe("100");
    expect(item.stage).toBe("stage_2_work");
    expect(item.status).toBe("pending");
    expect(item.landed).toBe(false);
    expect(item.budgets.delivery_attempts_used).toBe(0);
    expect(item.budgets.delivery_attempts_max).toBe(3);
    expect(item.budgets.replans_used).toBe(1);
    expect(item.budgets.replans_by_stage).toEqual({ stage_1_plan: 1 });

    expect(res.nextDeliveryState.currentIssueId).toBe("100");
    expect(res.nextDeliveryState.sequence!.current_index).toBe(0);
    expect(res.nextDeliveryState.sequence!.completed).toBe(false);
    expect(res.nextDeliveryState.rootBudgets.delivery_attempts_used).toBe(0);
    expect(res.nextDeliveryState.rootBudgets.replans_used).toBe(1);
  });

  it("rejects plan acceptance when nextStage is omitted", () => {
    const pRecord = makePlanningRecord({ outcome: "direct" });
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: basePlanningState(),
        decision: {
          kind: "accept_plan",
          planDispatchId: "p1",
          nextStage: "",
        },
        completedStages: [pRecord],
      }),
    ).toThrow(/requires an explicit non-empty 'nextStage'/);
  });

  it.each([
    { plan: { tasks: [{ number: 101 }] } },
    { plan: [{ number: 101 }] },
    { plan: { tasks: [] }, tasks: [{ number: 101 }] },
  ])("rejects direct planning outcome if non-empty tasks are present: %j", (fields) => {
    const pRecord = makePlanningRecord({ outcome: "direct", ...fields });
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: basePlanningState(),
        decision: {
          kind: "accept_plan",
          planDispatchId: "p1",
          nextStage: "stage_2_work",
        },
        completedStages: [pRecord],
      }),
    ).toThrow(/Direct planning outcome cannot contain tasks/);
  });

  it("rejects plan acceptance if delivery sequence already exists", () => {
    const pRecord = makePlanningRecord({ outcome: "direct" });
    const state = basePlanningState();
    state.sequence = makeTestDeliverySequence(["100"]);
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: state,
        decision: {
          kind: "accept_plan",
          planDispatchId: "p1",
          nextStage: "stage_2_work",
        },
        completedStages: [pRecord],
      }),
    ).toThrow(/Cannot accept plan: delivery sequence already exists/);
  });

  it("accepts decomposed planning outcome: creates sequence with tasks in order", () => {
    const pRecord = makePlanningRecord({
      outcome: "decomposed",
      plan: {
        tasks: [
          { number: 101, issue_id: "101", id: 999, blockedBy: [] },
          { id: "102", blockedBy: [101] },
          { issue_id: 103, blocked_by: ["101", 102], blockedBy: ["102", 101] },
        ],
      },
    });
    const res = applyDeliveryDecision({
      workflow,
      deliveryState: basePlanningState(),
      decision: {
        kind: "accept_plan",
        planDispatchId: "p1",
        nextStage: "custom_work_stage",
      },
      completedStages: [pRecord],
    });

    expect(res.nextDeliveryState.sequence).toBeDefined();
    expect(res.nextDeliveryState.sequence!.items).toHaveLength(3);
    expect(
      res.nextDeliveryState.sequence!.items.map((i) => i.issue_id),
    ).toEqual(["101", "102", "103"]);
    expect(
      res.nextDeliveryState.sequence!.items.every(
        (i) => i.stage === "custom_work_stage",
      ),
    ).toBe(true);
    expect(res.nextDeliveryState.currentIssueId).toBe("101");
    expect(res.nextDeliveryState.sequence!.current_index).toBe(0);
    expect(res.nextDeliveryState.sequence!.completed).toBe(false);
    expect(res.nextDeliveryState.rootBudgets.delivery_attempts_used).toBe(0);

    for (const item of res.nextDeliveryState.sequence!.items) {
      expect(item.budgets.delivery_attempts_used).toBe(0);
      expect(item.budgets.delivery_attempts_max).toBe(3);
    }
  });

  it.each([
    ["unnumbered child", { tasks: [{ title: "Pending" }, { number: 102 }] }, /missing issue ID/],
    ["non-object task", { tasks: [null, { number: 102 }] }, /must be an object/],
    [
      "unsafe string issue number",
      { tasks: [{ number: "9007199254740992" }, { number: 102 }] },
      /safe range/,
    ],
    [
      "conflicting issue numbers",
      { tasks: [{ number: 101, issue_id: 102 }, { number: 103 }] },
      /conflicting number and issue_id/,
    ],
    [
      "masked dependency",
      { tasks: [{ number: 101, blockedBy: [], blocked_by: [102] }, { number: 102 }] },
      /conflicting blockedBy and blocked_by/,
    ],
    [
      "different dependencies with equal counts",
      { tasks: [{ number: 101 }, { number: 102, blockedBy: [101], blocked_by: [999] }] },
      /conflicting blockedBy and blocked_by/,
    ],
    [
      "unsafe dependency number",
      { tasks: [{ number: 101 }, { number: 102, blockedBy: ["9007199254740992"] }] },
      /dependency at index 0 must be a positive integer/,
    ],
    ["less than 2 tasks", { tasks: [{ number: 101 }] }, /at least 2 tasks/],
    ["missing plan object", undefined, /must contain a 'plan' object/],
    [
      "task matching root issue ID",
      { tasks: [{ number: 100 }, { number: 101 }] },
      /cannot be the root issue ID/,
    ],
    [
      "duplicate task ID",
      { tasks: [{ number: 101 }, { number: 101 }] },
      /Duplicate issue ID/,
    ],
    [
      "self dependency",
      {
        tasks: [
          { number: 101, blockedBy: [101] },
          { number: 102, blockedBy: [] },
        ],
      },
      /cannot depend on itself/,
    ],
    [
      "unknown dependency",
      {
        tasks: [
          { number: 101, blockedBy: [999] },
          { number: 102, blockedBy: [] },
        ],
      },
      /depends on unknown issue '999'/,
    ],
    [
      "forward dependency (order violation)",
      {
        tasks: [
          { number: 101, blockedBy: [102] },
          { number: 102, blockedBy: [] },
        ],
      },
      /does not precede it in the plan order/,
    ],
    [
      "non-array blockedBy",
      {
        tasks: [
          { number: 101, blockedBy: "102" },
          { number: 102, blockedBy: [] },
        ],
      },
      /blockedBy must be an array/,
    ],
    [
      "invalid task ID (non-positive number)",
      { tasks: [{ number: -1 }, { number: 102 }] },
      /must be a positive integer/,
    ],
    [
      "invalid task ID (non-numeric string)",
      { tasks: [{ number: "abc" }, { number: 102 }] },
      /must be a positive integer/,
    ],
  ])(
    "rejects decomposed planning violation: %s",
    (_name, plan, errPattern) => {
      const pRecord = makePlanningRecord({ outcome: "decomposed", plan });
      expect(() =>
        applyDeliveryDecision({
          workflow,
          deliveryState: basePlanningState(),
          decision: {
            kind: "accept_plan",
            planDispatchId: "p1",
            nextStage: "stage_2_work",
          },
          completedStages: [pRecord],
        }),
      ).toThrow(errPattern);
    },
  );

  it.each(["unknown", "out_of_scope"])("rejects acceptance of outcome %s", (outcome) => {
    const pRecord = makePlanningRecord({ outcome });
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: basePlanningState(),
        decision: {
          kind: "accept_plan",
          planDispatchId: "p1",
          nextStage: "stage_2_work",
        },
        completedStages: [pRecord],
      }),
    ).toThrow(/Planning outcome must be 'direct' or 'decomposed'/);
  });

  it("maintains pure calculation immutability", () => {
    const state = basePlanningState();
    const clonedState = structuredClone(state);
    const pRecord = makePlanningRecord({ outcome: "direct" });

    const res = applyDeliveryDecision({
      workflow,
      deliveryState: state,
      decision: {
        kind: "accept_plan",
        planDispatchId: "p1",
        nextStage: "stage_2_work",
      },
      completedStages: [pRecord],
    });

    expect(res.nextDeliveryState.rootBudgets.delivery_attempts_used).toBe(0);
    expect(state).toEqual(clonedState);
    expect(res.nextDeliveryState).not.toBe(state);
  });
});

describe("calculateDeliveryDispatch and Domain Rules (W04, W05, W06, W10)", () => {
  it("maintains calculation input immutability in calculateDeliveryDispatch (W04)", () => {
    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "1",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
        replans_by_stage: {},
      },
      sequence: makeTestDeliverySequence(["1", "2"], 3),
    };

    const stateClone = structuredClone(state);
    const result = calculateDeliveryDispatch(
      workflow,
      state,
      workflow.stages[0],
      { attempt_intent: "new" },
    );

    expect(state).toEqual(stateClone);
    expect(result.nextDeliveryState).not.toBe(state);
    expect(result.nextDeliveryState.sequence).not.toBe(state.sequence);
    expect(
      result.nextDeliveryState.sequence!.items[0].budgets
        .delivery_attempts_used,
    ).toBe(2);
    expect(state.sequence!.items[0].budgets.delivery_attempts_used).toBe(1);
  });

  it("attributes replan budgets to child issue and not root budgets (W06)", () => {
    const sequence = makeTestDeliverySequence(["101", "102"], 3);
    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "101",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
        replans_by_stage: {},
      },
      sequence,
    };

    const replanStage = workflow.stages.find((s) => s.id === "scope_replan")!;
    const res = calculateDeliveryDispatch(
      workflow,
      state,
      replanStage,
      { originating_stage: "stage_2_work" },
    );

    // Root replans_used must remain 0
    expect(res.nextDeliveryState.rootBudgets.replans_used).toBe(0);
    // Child item budgets received the replan increment
    const item101 = res.nextDeliveryState.sequence!.items[0];
    expect(item101.budgets.replans_used).toBe(1);
    expect(item101.budgets.replans_by_stage?.stage_2_work).toBe(1);
  });

  it("auxiliary success cannot clear rework_needed (W10)", () => {
    const completedStages: CompletionRecordView[] = [
      {
        dispatch_id: "w1",
        stage: "stage_2_work",
        issue_id: "1",
        execution_status: "succeeded",
        result: { outcome: "rework_needed" },
        step_index: 1,
      },
      {
        dispatch_id: "c1",
        stage: "workspace_cleanup",
        issue_id: "0",
        execution_status: "succeeded",
        result: {
          outcome: "cleaned",
          retained_paths: [],
          retained_branches: [],
        },
        step_index: 2,
      },
    ];

    const basicWorkflow: WorkflowDefinition = {
      ...workflow,
      completion_policy: "basic",
    };

    const basicDeliveryState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "1",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
    };

    expect(() =>
      assertCanFinish({
        workflow: basicWorkflow,
        deliveryState: basicDeliveryState,
        completedStages,
      }),
    ).toThrow(/rework_needed/);

    const inspection = inspectDelivery({
      workflow: basicWorkflow,
      deliveryState: basicDeliveryState,
      completedStages,
    });
    expect(inspection.reworkNeeded).toBe(true);
    expect(inspection.canFinish).toBe(false);
    expect(inspection.blockingReasons.length).toBeGreaterThan(0);

    // Later business success for the same issue and stage clears rework_needed
    const resolvedStages: CompletionRecordView[] = [
      ...completedStages,
      {
        dispatch_id: "w2",
        stage: "stage_2_work",
        issue_id: "1",
        execution_status: "succeeded",
        result: { outcome: "completed" },
        step_index: 3,
      },
    ];

    expect(() =>
      assertCanFinish({
        workflow: basicWorkflow,
        deliveryState: basicDeliveryState,
        completedStages: resolvedStages,
      }),
    ).not.toThrow();
  });

  it("enforces issue_delivery policy: sequence, landings, verify, finalize, cleanup", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d1";
    seq.items[0].land_receipt_path = "/r/d1.json";
    seq.items[0].landed_attempt = 1;
    seq.items[1].landed = true;
    seq.items[1].land_dispatch_id = "d2";
    seq.items[1].land_receipt_path = "/r/d2.json";
    seq.items[1].landed_attempt = 1;
    seq.completed = true;

    const deliveryState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    const landingRecord1: CompletionRecordView = {
      dispatch_id: "d1",
      stage: "stage_2_land",
      issue_id: "1",
      execution_status: "succeeded",
      result: { outcome: "landed", merged: true, mergedCommit: "abc" },
      receipt_path: "/r/d1.json",
      delivery_attempt: 1,
      step_index: 1,
    };

    const landingRecord2: CompletionRecordView = {
      dispatch_id: "d2",
      stage: "stage_2_land",
      issue_id: "2",
      execution_status: "succeeded",
      result: { outcome: "landed", merged: true, mergedCommit: "abc" },
      receipt_path: "/r/d2.json",
      delivery_attempt: 1,
      step_index: 2,
    };

    const verifyRecord: CompletionRecordView = {
      dispatch_id: "v1",
      stage: "issue_verify",
      issue_id: "0",
      execution_status: "succeeded",
      result: { outcome: "verified", evaluatedHead: "commit-abc" },
      receipt_path: "/r/verify.json",
      step_index: 10,
    };

    const deliveredCandidate = {
      branch: "b1",
      worktree: "/wt/1",
      created: true,
    };
    const verificationCandidate = {
      kind: "detached",
      worktree: "/wt/verify",
      commit: "commit-abc",
      verification_completed: true,
    };
    const finalizeRecord: CompletionRecordView = {
      dispatch_id: "f1",
      stage: "issue_finalize",
      issue_id: "0",
      execution_status: "succeeded",
      result: {
        outcome: "finalized",
        scope: "tree",
        root_issue_id: "0",
        issues: [
          {
            number: "0",
            state: "CLOSED",
            repository: "repo",
            acceptance_receipt: "/r/verify.json",
          },
          {
            number: "1",
            state: "CLOSED",
            repository: "repo",
            acceptance_receipt: "/r/verify.json",
          },
          {
            number: "2",
            state: "CLOSED",
            repository: "repo",
            acceptance_receipt: "/r/verify.json",
          },
        ],
        unresolved: [],
        candidates: [deliveredCandidate, verificationCandidate],
      },
      step_index: 11,
    };

    const cleanupRecord: CompletionRecordView = {
      dispatch_id: "c1",
      stage: "workspace_cleanup",
      issue_id: "0",
      execution_status: "succeeded",
      result: {
        outcome: "cleaned",
        retained_paths: [],
        retained_branches: [],
        removed_paths: ["/wt/1", "/wt/verify"],
        removed_branches: [
          { branch: "b1", scope: "local", remote: null },
          { branch: "b1", scope: "remote", remote: "origin" },
        ],
      },
      step_index: 12,
    };

    const completedStages = [
      landingRecord1,
      landingRecord2,
      verifyRecord,
      finalizeRecord,
      cleanupRecord,
    ];

    expect(() =>
      assertCanFinish({
        workflow,
        deliveryState,
        completedStages,
      }),
    ).not.toThrow();

    const inspection = inspectDelivery({
      workflow,
      deliveryState,
      completedStages,
    });
    expect(inspection.canFinish).toBe(true);
    expect(inspection.blockingReasons).toEqual([]);
    expect(inspection.sequenceCompleted).toBe(true);
    expect(inspection.reworkNeeded).toBe(false);
    expect(inspection.cleanup).toEqual({
      status: "complete",
      missing_evidence: [],
    });

    const beforeCleanup = completedStages.slice(0, -1);
    const inspect = (...attempts: CompletionRecordView[]) =>
      inspectDelivery({
        workflow,
        deliveryState,
        completedStages: [...beforeCleanup, ...attempts],
      });

    expect(inspect().cleanup).toMatchObject({
      status: "first_attempt",
      parameters: {
        candidates: [deliveredCandidate, verificationCandidate],
        unresolved: [],
      },
    });

    const partial: CompletionRecordView = {
      ...cleanupRecord,
      result: {
        outcome: "incomplete",
        removed_paths: ["/wt/1", "/wt/verify"],
        removed_branches: [
          { branch: "b1", scope: "local" },
          { branch: "b1", scope: "remote", remote: "fork" },
        ],
        retained_paths: [],
        retained_branches: [{ branch: "b1", reason: "Remote unavailable" }],
      },
    };
    const retry = inspect(partial);
    expect(retry.canFinish).toBe(false);
    expect(retry.cleanup).toEqual({
      status: "retry",
      parameters: { candidates: [deliveredCandidate], unresolved: [] },
      missing_evidence: [
        {
          kind: "remote_branch",
          branch: "b1",
          remote: "origin",
          reason: "Remote unavailable",
        },
      ],
    });

    const malformed = {
      ...partial,
      result: { ...partial.result, retained_paths: {} },
    };
    expect(inspect(malformed).cleanup).toMatchObject({
      status: "retry",
      parameters: { candidates: [deliveredCandidate, verificationCandidate] },
    });

    const remoteOnly: CompletionRecordView = {
      ...cleanupRecord,
      dispatch_id: "c2",
      step_index: 13,
      result: {
        outcome: "cleaned",
        removed_paths: [],
        removed_branches: [
          {
            branch: "b1",
            scope: "remote",
            remote: "origin",
            already_absent: true,
          },
        ],
        retained_paths: [],
        retained_branches: [],
      },
    };
    expect(inspect(remoteOnly).canFinish).toBe(false);
    expect(inspect(partial, remoteOnly).canFinish).toBe(true);
    expect(inspect(malformed, remoteOnly).canFinish).toBe(false);
    expect(
      inspect(cleanupRecord, {
        ...remoteOnly,
        execution_status: "failed",
      }).canFinish,
    ).toBe(false);

    const retainedLocal: CompletionRecordView = {
      ...partial,
      dispatch_id: "c2",
      step_index: 13,
      result: {
        outcome: "incomplete",
        removed_paths: [],
        removed_branches: [],
        retained_paths: [],
        retained_branches: [
          { branch: "b1", scope: "local", reason: "Branch changed" },
        ],
      },
    };
    expect(inspect(cleanupRecord, retainedLocal).cleanup).toMatchObject({
      status: "retry",
      missing_evidence: [
        { kind: "local_branch", branch: "b1", reason: "Branch changed" },
      ],
    });
    expect(
      inspect(cleanupRecord, retainedLocal, { ...remoteOnly, step_index: 14 })
        .canFinish,
    ).toBe(false);

    const refinalized = {
      ...finalizeRecord,
      dispatch_id: "f2",
      step_index: 13,
    };
    expect(inspect(cleanupRecord, refinalized).cleanup).toMatchObject({
      status: "first_attempt",
      parameters: { candidates: [deliveredCandidate, verificationCandidate] },
    });
    expect(
      inspect(cleanupRecord, { ...verifyRecord, step_index: 13 }).cleanup,
    ).toEqual({
      status: "refinalization_required",
    });
  });
});

describe("F01: root verification ownership", () => {
  it("rejects child-only verification from satisfying root completion", () => {
    const seq = makeTestDeliverySequence(["1"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d1";
    seq.items[0].land_receipt_path = "/r/d1.json";
    seq.items[0].landed_attempt = 1;
    seq.completed = true;

    const deliveryState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    // Child-owned verification record (issue_id: "1")
    const childVerifyRecord: CompletionRecordView = {
      dispatch_id: "v-child",
      stage: "issue_verify",
      issue_id: "1",
      execution_status: "succeeded",
      result: { outcome: "verified", evaluatedHead: "commit-abc" },
      receipt_path: "/r/verify.json",
      step_index: 10,
    };

    const completedStages = [
      { ...landed, dispatch_id: "d1", issue_id: "1", delivery_attempt: 1 },
      childVerifyRecord,
    ];

    const inspection = inspectDelivery({
      workflow,
      deliveryState,
      completedStages,
    });
    expect(inspection.canFinish).toBe(false);
    expect(inspection.blockingReasons).toContain(
      "Cannot finish workflow: verified root-level acceptance evidence (issue_verify) is missing.",
    );

    expect(() =>
      assertCanFinish({
        workflow,
        deliveryState,
        completedStages,
      }),
    ).toThrow(/issue_verify/);

    // Root-owned verification record (issue_id: "0") satisfies it
    const rootVerifyRecord: CompletionRecordView = {
      ...childVerifyRecord,
      dispatch_id: "v-root",
      issue_id: "0",
      step_index: 11,
    };
    const inspectionWithRoot = inspectDelivery({
      workflow,
      deliveryState,
      completedStages: [...completedStages, rootVerifyRecord],
    });
    expect(inspectionWithRoot.blockingReasons).not.toContain(
      "Cannot finish workflow: verified root-level acceptance evidence (issue_verify) is missing.",
    );
  });
});

describe("F07: root budget contamination prevention", () => {
  it("switching to child preserves root budget without contamination", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.items[0].budgets.delivery_attempts_used = 2;
    seq.items[0].budgets.delivery_attempts_max = 2;
    seq.items[0].budgets.replans_used = 1;

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: {
        delivery_attempts_used: 0,
        delivery_attempts_max: 5,
        replans_used: 0,
        replans_max: 3,
      },
      sequence: seq,
    };

    // Route stage on child "1"
    const result = applyDeliveryDecision({
      workflow,
      deliveryState: state,
      decision: {
        kind: "route_stage",
        nextStage: "stage_2_work",
      },
      completedStages: [],
    });

    // Root budgets MUST remain untouched
    expect(result.nextDeliveryState.rootBudgets.delivery_attempts_used).toBe(0);
    expect(result.nextDeliveryState.rootBudgets.delivery_attempts_max).toBe(5);
    expect(result.nextDeliveryState.rootBudgets.replans_used).toBe(0);
    expect(result.nextDeliveryState.rootBudgets.replans_max).toBe(3);

    // Also verify calculateDeliveryDispatch for child does not contaminate root budgets
    const dispatchRes = calculateDeliveryDispatch(
      workflow,
      result.nextDeliveryState,
      workflow.stages[0], // stage_2_work
      { attempt_intent: "same" },
    );
    expect(
      dispatchRes.nextDeliveryState.rootBudgets.delivery_attempts_used,
    ).toBe(0);
    expect(
      dispatchRes.nextDeliveryState.rootBudgets.delivery_attempts_max,
    ).toBe(5);
  });
});

describe("F08: landing active rework advances cursor atomically", () => {
  it("rejects settling a different issue while active rework is in progress, then advances when rework lands", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.active_rework_issue_id = "1";

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "1",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    // Attempting to settle issue "2" while active rework is in progress for "1" must be rejected
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: state,
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d2",
        },
        completedStages: [{ ...landed, dispatch_id: "d2", issue_id: "2" }],
      }),
    ).toThrow(/active rework issue/);

    // Atomically landing issue "1" clears rework and advances cursor to issue "2"
    const landRecord: CompletionRecordView = {
      ...landed,
      dispatch_id: "d1",
      issue_id: "1",
      delivery_attempt: 1,
    };
    const atomicRes = applyDeliveryDecision({
      workflow,
      deliveryState: state,
      decision: {
        kind: "accept_delivery",
        mode: "landed",
        dispatchId: "d1",
      },
      completedStages: [landRecord],
    });

    expect(atomicRes.nextDeliveryState.currentIssueId).toBe("2");
    expect(
      atomicRes.nextDeliveryState.sequence!.active_rework_issue_id,
    ).toBeNull();
    expect(atomicRes.nextDeliveryState.sequence!.items[0].landed).toBe(true);
  });
});

describe("F09: malformed finalization issues shape", () => {
  it("produces clean blocking reason without throwing TypeError when issues is an object", () => {
    const seq = makeTestDeliverySequence(["1"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d1";
    seq.items[0].land_receipt_path = "/r/d1.json";
    seq.items[0].landed_attempt = 1;
    seq.completed = true;

    const deliveryState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    const verifyRecord: CompletionRecordView = {
      dispatch_id: "v1",
      stage: "issue_verify",
      issue_id: "0",
      execution_status: "succeeded",
      result: { outcome: "verified", evaluatedHead: "commit-abc" },
      receipt_path: "/r/verify.json",
      step_index: 10,
    };

    // Malformed issues shape: object instead of array
    const malformedFinalizeRecord: CompletionRecordView = {
      dispatch_id: "f1",
      stage: "issue_finalize",
      issue_id: "0",
      execution_status: "succeeded",
      result: {
        outcome: "finalized",
        scope: "tree",
        root_issue_id: "0",
        issues: {}, // MALFORMED: object instead of array
      },
      step_index: 11,
    };

    const completedStages = [
      { ...landed, dispatch_id: "d1", issue_id: "1", delivery_attempt: 1 },
      verifyRecord,
      malformedFinalizeRecord,
    ];

    // Must NOT throw TypeError: issues.some is not a function
    const inspection = inspectDelivery({
      workflow,
      deliveryState,
      completedStages,
    });
    expect(inspection.canFinish).toBe(false);
    expect(
      inspection.blockingReasons.some((r) => r.includes("malformed")),
    ).toBe(true);
  });
});

describe("F13: verification after landing in direct and decomposed modes", () => {
  it("succeeds in direct mode after landing without allocating new delivery attempt", () => {
    const seq = makeTestDeliverySequence(["0"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d0";
    seq.items[0].land_receipt_path = "/r/d0.json";
    seq.completed = false;

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
      },
      sequence: seq,
    };

    const verifyStage = workflow.stages.find((s) => s.id === "issue_verify")!;

    // In direct mode with issue landed, verifying MUST NOT throw "already landed"
    // and MUST NOT allocate a new attempt.
    const res = calculateDeliveryDispatch(workflow, state, verifyStage, {
      attempt_intent: "same",
    });

    expect(res.attempt).toBe(1);
    expect(res.deliveryAttempt).toBe(1);
    expect(res.budgets.delivery_attempts_used).toBe(1);
    expect(res.nextDeliveryState.sequence!.items[0].landed).toBe(true);
  });

  it("succeeds in decomposed mode after landing without allocating new delivery attempt", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d1";
    seq.items[0].land_receipt_path = "/r/d1.json";
    seq.items[1].landed = true;
    seq.items[1].land_dispatch_id = "d2";
    seq.items[1].land_receipt_path = "/r/d2.json";
    seq.completed = true;

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: {
        delivery_attempts_used: 0,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
      },
      sequence: seq,
    };

    const verifyStage = workflow.stages.find((s) => s.id === "issue_verify")!;

    // Root verification after sequence completion
    const res = calculateDeliveryDispatch(workflow, state, verifyStage, {
      attempt_intent: "same",
    });

    expect(res.currentIssueId).toBe("0");
    expect(res.budgets.delivery_attempts_used).toBe(0);
    expect(res.attempt).toBe(1); // envelope attempt default Math.max(1, 0)
    expect(res.deliveryAttempt).toBe(0); // actual delivery attempt count remains 0
  });

  const f13Workflow: WorkflowDefinition = {
    ...workflow,
    stages: [
      ...workflow.stages,
      {
        id: "stage_4_refactor_audit",
        logical_task: "pipeline_refactor_audit",
        provider: { type: "skill", target: "pc-pipeline-refactor", args: ["--audit"] },
      },
      {
        id: "stage_4_refactor_execute",
        logical_task: "pipeline_refactor_execute",
        provider: { type: "skill", target: "pc-pipeline-refactor", args: ["--execute"] },
      },
      {
        id: "stage_5_redeliver",
        logical_task: "pipeline_refactor_redeliver",
        provider: { type: "skill", target: "pc-pr-land", args: [] },
      },
      {
        id: "stage_6_research_record",
        logical_task: "research_record",
        provider: { type: "skill", target: "pc-research-state", args: [] },
      },
    ],
  };

  it("rejects attempt_intent: 'new' on every non-content-changing stage", () => {
    const state = defaultDeliveryState();
    const nonAllocatingStageIds = [
      "workspace_prepare",
      "workspace_cleanup",
      "stage_1_plan",
      "stage_2_land",
      "stage_5_redeliver",
      "issue_verify",
      "stage_4_refactor_audit",
      "stage_6_research_record",
      "issue_finalize",
      "scope_replan",
    ];

    for (const stageId of nonAllocatingStageIds) {
      const stageDef = f13Workflow.stages.find((s) => s.id === stageId)!;
      expect(
        () =>
          calculateDeliveryDispatch(f13Workflow, state, stageDef, {
            attempt_intent: "new",
          }),
        `Expected stage '${stageId}' to reject attempt_intent: 'new'`,
      ).toThrow(/Cannot start a new delivery attempt on non-content-changing stage/);
    }
  });

  it("never allocates delivery attempts or clears landing evidence for non-allocating stages in direct and decomposed modes", () => {
    const nonAllocatingToDispatch = [
      "stage_1_plan",
      "workspace_prepare",
      "issue_verify",
      "stage_4_refactor_audit",
      "stage_5_redeliver",
      "stage_6_research_record",
      "issue_finalize",
      "workspace_cleanup",
      "issue_verify",
    ];

    // Decomposed mode: rootBudgets.delivery_attempts_used starts at 0 and remains 0
    const decomposedSeq = makeTestDeliverySequence(["1", "2"], 3);
    decomposedSeq.items[0].landed = true;
    decomposedSeq.items[0].land_dispatch_id = "d1";
    decomposedSeq.items[0].land_receipt_path = "/r/d1.json";
    decomposedSeq.items[1].landed = true;
    decomposedSeq.items[1].land_dispatch_id = "d2";
    decomposedSeq.items[1].land_receipt_path = "/r/d2.json";
    decomposedSeq.completed = true;

    let decomposedState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: {
        delivery_attempts_used: 0,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
      },
      rootLandingEvidence: {
        dispatch_id: "root-land",
        receipt_path: "/r/root-land.json",
        delivery_attempt: 1,
      },
      sequence: decomposedSeq,
    };

    for (const stageId of nonAllocatingToDispatch) {
      const stageDef = f13Workflow.stages.find((s) => s.id === stageId)!;
      const res = calculateDeliveryDispatch(f13Workflow, decomposedState, stageDef, {
        attempt_intent: "same",
      });
      expect(res.budgets.delivery_attempts_used).toBe(0);
      expect(res.attempt).toBe(1);
      expect(res.deliveryAttempt).toBe(0);
      expect(res.nextDeliveryState.rootLandingEvidence).toEqual(
        decomposedState.rootLandingEvidence,
      );
      expect(res.nextDeliveryState.sequence!.items[0].landed).toBe(true);
      expect(res.nextDeliveryState.sequence!.items[1].landed).toBe(true);
      decomposedState = res.nextDeliveryState;
    }

    // Direct mode: rootBudgets.delivery_attempts_used starts at 1 and remains 1
    const directSeq = makeTestDeliverySequence(["0"], 3);
    directSeq.items[0].landed = true;
    directSeq.items[0].land_dispatch_id = "d0";
    directSeq.items[0].land_receipt_path = "/r/d0.json";
    directSeq.completed = false;

    let directState: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
      },
      rootLandingEvidence: {
        dispatch_id: "d0",
        receipt_path: "/r/d0.json",
        delivery_attempt: 1,
      },
      sequence: directSeq,
    };

    for (const stageId of nonAllocatingToDispatch) {
      const stageDef = f13Workflow.stages.find((s) => s.id === stageId)!;
      const res = calculateDeliveryDispatch(f13Workflow, directState, stageDef, {
        attempt_intent: "same",
      });
      expect(res.budgets.delivery_attempts_used).toBe(1);
      expect(res.attempt).toBe(1);
      expect(res.deliveryAttempt).toBe(1);
      expect(res.nextDeliveryState.rootLandingEvidence).toEqual(
        directState.rootLandingEvidence,
      );
      expect(res.nextDeliveryState.sequence!.items[0].landed).toBe(true);
      directState = res.nextDeliveryState;
    }
  });

  it("rejects rework_issue on root-scoped stages while accepting it on item-targetable stages", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d1";
    seq.items[0].land_receipt_path = "/r/d1.json";
    seq.current_index = 1;

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "2",
      rootBudgets: {
        delivery_attempts_used: 0,
        delivery_attempts_max: 3,
        replans_used: 0,
        replans_max: 2,
      },
      sequence: seq,
    };

    const rootScopedStages = [
      "stage_1_plan",
      "issue_verify",
      "stage_4_refactor_audit",
      "stage_4_refactor_execute",
      "stage_5_redeliver",
      "stage_6_research_record",
      "issue_finalize",
      "workspace_cleanup",
    ];

    for (const stageId of rootScopedStages) {
      const stageDef = f13Workflow.stages.find((s) => s.id === stageId)!;
      expect(
        () =>
          calculateDeliveryDispatch(f13Workflow, state, stageDef, {
            rework_issue: "1",
          }),
        `Expected root-scoped stage '${stageId}' to reject rework_issue`,
      ).toThrow(/Cannot target rework_issue/);
    }

    const prepRes = calculateDeliveryDispatch(
      f13Workflow,
      state,
      f13Workflow.stages.find((s) => s.id === "workspace_prepare")!,
      { rework_issue: "1" },
    );
    expect(prepRes.currentIssueId).toBe("1");
    expect(prepRes.budgets.delivery_attempts_used).toBe(1);

    const workRes = calculateDeliveryDispatch(
      f13Workflow,
      state,
      f13Workflow.stages.find((s) => s.id === "stage_2_work")!,
      { rework_issue: "1", attempt_intent: "new" },
    );
    expect(workRes.currentIssueId).toBe("1");
    expect(workRes.budgets.delivery_attempts_used).toBe(2);
    expect(workRes.nextDeliveryState.sequence!.active_rework_issue_id).toBe("1");

    const landRes = calculateDeliveryDispatch(
      f13Workflow,
      workRes.nextDeliveryState,
      f13Workflow.stages.find((s) => s.id === "stage_2_land")!,
      { rework_issue: "1" },
    );
    expect(landRes.currentIssueId).toBe("1");
    expect(landRes.budgets.delivery_attempts_used).toBe(2);
    expect(landRes.nextDeliveryState.sequence!.items[0].stage).toBe("stage_2_land");

    const replanRes = calculateDeliveryDispatch(
      f13Workflow,
      state,
      f13Workflow.stages.find((s) => s.id === "scope_replan")!,
      { rework_issue: "1", originating_stage: "stage_2_work" },
    );
    expect(replanRes.currentIssueId).toBe("1");
    expect(replanRes.nextDeliveryState.sequence!.items[0].budgets.replans_used).toBe(1);
  });
});

describe("F14: child sequence budget inheritance", () => {
  it("child sequence inherits replans_max: 0 when root has 0", () => {
    const pRecord: CompletionRecordView = {
      dispatch_id: "p1",
      issue_id: "100",
      stage: "stage_1_plan",
      step_index: 1,
      execution_status: "succeeded",
      provider: { type: "skill", target: "pc-issue-plan" },
      result: {
        outcome: "decomposed",
        plan: {
          tasks: [
            { number: 101, blockedBy: [] },
            { number: 102, blockedBy: [] },
          ],
        },
      },
      receipt_path: "/r/p1.json",
    };

    const state: DeliveryState = {
      rootIssueId: "100",
      currentIssueId: "100",
      rootBudgets: {
        delivery_attempts_used: 1,
        delivery_attempts_max: 4,
        replans_used: 0,
        replans_max: 0, // Root has replans_max = 0
      },
    };

    const res = applyDeliveryDecision({
      workflow,
      deliveryState: state,
      decision: {
        kind: "accept_plan",
        planDispatchId: "p1",
        nextStage: "stage_2_work",
      },
      completedStages: [pRecord],
    });

    // Children must inherit replans_max = 0 (NOT hardcoded 2!)
    expect(
      res.nextDeliveryState.sequence!.items[0].budgets.replans_max,
    ).toBe(0);
    expect(
      res.nextDeliveryState.sequence!.items[1].budgets.replans_max,
    ).toBe(0);
    expect(
      res.nextDeliveryState.sequence!.items[0].budgets.delivery_attempts_max,
    ).toBe(4);
    expect(
      res.nextDeliveryState.sequence!.items[0].budgets.replans_used,
    ).toBe(0);
  });
});

describe("F16: reject landing record missing delivery_attempt", () => {
  it("rejects landing record when delivery_attempt is missing/undefined", () => {
    const state = defaultDeliveryState();
    const missingAttemptRecord: CompletionRecordView = {
      ...landed,
      delivery_attempt: undefined, // MISSING
    };

    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: state,
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d1",
        },
        completedStages: [missingAttemptRecord],
      }),
    ).toThrow(/lacks required numeric delivery_attempt/);
  });
});

describe("F17: dangling accepted landing reference validation", () => {
  it("throws WorkflowIntegrityError when accepted landing dispatch is missing from completedStages", () => {
    const seq = makeTestDeliverySequence(["1"], 3);
    seq.items[0].landed = true;
    seq.items[0].land_dispatch_id = "d-dangling";
    seq.items[0].land_receipt_path = "/r/d-dangling.json";
    seq.completed = true;

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "0",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    // completedStages does not have "d-dangling"
    expect(() =>
      inspectDelivery({
        workflow,
        deliveryState: state,
        completedStages: [],
      }),
    ).toThrow(WorkflowIntegrityError);

    const seq2 = makeTestDeliverySequence(["1", "2"], 3);
    seq2.items[0].landed = true;
    seq2.items[0].land_dispatch_id = "d-dangling";
    seq2.items[0].land_receipt_path = "/r/d-dangling.json";
    seq2.current_index = 1;
    const d2Record: CompletionRecordView = {
      ...landed,
      dispatch_id: "d2",
      issue_id: "2",
      receipt_path: "/r/d2.json",
      delivery_attempt: 1,
    };
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: {
          ...state,
          currentIssueId: "2",
          sequence: seq2,
        },
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d2",
        },
        completedStages: [d2Record],
      }),
    ).toThrow(WorkflowIntegrityError);
  });
});

describe("F18: invalid sequence cursor validation", () => {
  it("throws WorkflowIntegrityError when current_index is out of range and never falls back to root", () => {
    const seq = makeTestDeliverySequence(["1", "2"], 3);
    seq.current_index = 99; // Out of range for length 2!

    const state: DeliveryState = {
      rootIssueId: "0",
      currentIssueId: "1",
      rootBudgets: { delivery_attempts_used: 1, delivery_attempts_max: 3 },
      sequence: seq,
    };

    // calculateDeliveryDispatch throws WorkflowIntegrityError instead of falling back to root
    expect(() =>
      calculateDeliveryDispatch(workflow, state, workflow.stages[0], {
        attempt_intent: "same",
      }),
    ).toThrow(WorkflowIntegrityError);

    // inspectDelivery throws WorkflowIntegrityError
    expect(() =>
      inspectDelivery({
        workflow,
        deliveryState: state,
        completedStages: [],
      }),
    ).toThrow(WorkflowIntegrityError);

    // applyDeliveryDecision throws WorkflowIntegrityError
    expect(() =>
      applyDeliveryDecision({
        workflow,
        deliveryState: state,
        decision: {
          kind: "accept_delivery",
          mode: "landed",
          dispatchId: "d1",
        },
        completedStages: [landed],
      }),
    ).toThrow(WorkflowIntegrityError);
  });
});

it("settles no-change child rework in an unfinished sequence and accepts a normal merge for the successor", () => {
  const deliveryState = defaultDeliveryState();
  deliveryState.sequence!.active_rework_issue_id = "1";
  const result = {
    commit: "a".repeat(40),
    no_change_base: "b".repeat(40),
    quality_gates: "passed",
    self_review: passingReview,
    external_compute: "none",
  };
  const work: CompletionRecordView = {
    dispatch_id: "w1",
    stage: "stage_2_work",
    issue_id: "1",
    execution_status: "succeeded",
    result,
    receipt_path: "/r/w1.md",
    delivery_attempt: 1,
    step_index: 3,
  };
  const decision: DeliveryDecision = {
    kind: "accept_delivery",
    mode: "no_change",
    dispatchId: "w1",
    reason: "The clean worktree has an empty PR diff and the baseline passes child acceptance.",
  };
  expect(() => applyDeliveryDecision({
    workflow, deliveryState, decision,
    completedStages: [{ ...work, result: { ...result, no_change_base: "not-a-sha" } }],
  })).toThrow(/full target baseline SHA/);
  expect(() => applyDeliveryDecision({
    workflow, deliveryState, decision,
    completedStages: [{ ...work, result: { ...result, self_review: "completed" } }],
  })).toThrow(/lacks completed work evidence/);
  const accepted = applyDeliveryDecision({
    workflow, deliveryState, decision, completedStages: [work],
  });
  expect(accepted.nextStage).toBe("stage_2_work");
  expect(accepted.nextDeliveryState).toMatchObject({
    currentIssueId: "2",
    sequence: { active_rework_issue_id: null, current_index: 1, completed: false },
  });

  const otherLanding = { ...landed, dispatch_id: "d2", issue_id: "2", step_index: 4 };
  const advanced = applyDeliveryDecision({
    workflow, deliveryState: accepted.nextDeliveryState,
    decision: {
      kind: "accept_delivery",
      mode: "landed",
      dispatchId: "d2",
      nextStage: "issue_verify",
    },
    completedStages: [work, otherLanding],
  });
  expect(advanced.nextDeliveryState).toMatchObject({
    currentIssueId: "0",
    sequence: {
      completed: true,
      items: [
        { issue_id: "1", landed: false, no_change_evidence: { dispatch_id: "w1" } },
        { issue_id: "2", landed: true, land_dispatch_id: "d2" },
      ],
    },
  });
});

describe("external_compute durable delivery & work evidence diagnostics", () => {
  const workStage = workflow.stages[0];
  const baseWorkResult = {
    outcome: "implemented",
    commit: "a".repeat(40),
    quality_gates: "passed",
    self_review: passingReview,
  };

  it("rejects string artifact_delivery with field-path diagnostic", () => {
    const evalRes = evaluateWorkEvidence(workStage, {
      execution_status: "succeeded",
      result: {
        ...baseWorkResult,
        external_compute: [
          {
            job_id: "42",
            status: "completed",
            exit_code: "0:0",
            artifact_delivery: "retained_on_hpc",
          },
        ],
      },
    });
    expect(evalRes.missing).toEqual(["external_compute"]);
    expect(evalRes.diagnostics).toContain(
      "result.external_compute[0].artifact_delivery must be a structured delivery object from deliver-artifacts.py (got string)",
    );
  });

  it("accepts deliver-artifacts.py verbatim artifact_delivery with job-level provenance and nested checked_artifacts", () => {
    const evalRes = evaluateWorkEvidence(workStage, {
      execution_status: "succeeded",
      result: {
        ...baseWorkResult,
        external_compute: [
          {
            job_id: "42",
            status: "completed",
            exit_code: 0,
            provenance: "Produced fresh output in job scratch and delivered via deliver-artifacts.py.",
            artifact_delivery: {
              outcome: "delivered",
              project_root: "/project",
              verified_files: 1,
              checked_artifacts: ["/project/results/output.tsv"],
            },
          },
        ],
      },
    });
    expect(evalRes).toEqual({ missing: [], diagnostics: [] });
  });

  it("rejects checked_artifacts outside project_root (e.g. scratch) and mismatched duplicate sets", () => {
    const scratchRes = evaluateWorkEvidence(workStage, {
      execution_status: "succeeded",
      result: {
        ...baseWorkResult,
        external_compute: [
          {
            job_id: "42",
            status: "completed",
            exit_code: 0,
            provenance: "Fresh run",
            artifact_delivery: {
              outcome: "delivered",
              project_root: "/project",
              verified_files: 1,
              checked_artifacts: ["/scratch/job42/output.tsv"],
            },
          },
        ],
      },
    });
    expect(scratchRes.missing).toEqual(["external_compute"]);
    expect(scratchRes.diagnostics).toContain(
      "result.external_compute[0].artifact_delivery.checked_artifacts[0] must be a durable path under project_root '/project' (got \"/scratch/job42/output.tsv\")",
    );

    const mismatchRes = evaluateWorkEvidence(workStage, {
      execution_status: "succeeded",
      result: {
        ...baseWorkResult,
        external_compute: {
          job_id: "42",
          status: "completed",
          exit_code: 0,
          provenance: "Fresh run",
          checked_artifacts: ["/project/results/a.tsv"],
          artifact_delivery: {
            outcome: "delivered",
            project_root: "/project",
            verified_files: 1,
            checked_artifacts: ["/project/results/b.tsv"],
          },
        },
      },
    });
    expect(mismatchRes.missing).toEqual(["external_compute"]);
    expect(mismatchRes.diagnostics).toContain(
      "result.external_compute.checked_artifacts and result.external_compute.artifact_delivery.checked_artifacts must contain identical path sets",
    );
  });

  it("sets DeliveryFacts.artifacts_delivered when external_compute has verified artifact_delivery without artifact_locations", () => {
    const facts = evaluateDeliveryFacts({
      workflow,
      deliveryState: defaultDeliveryState(),
      completedStages: [
        {
          dispatch_id: "w1",
          stage: "stage_2_work",
          issue_id: "1",
          execution_status: "succeeded",
          result: {
            ...baseWorkResult,
            external_compute: [
              {
                job_id: "42",
                status: "completed",
                exit_code: 0,
                provenance: "Delivered via deliver-artifacts.py",
                artifact_delivery: {
                  outcome: "delivered",
                  project_root: "/project",
                  verified_files: 2,
                  checked_artifacts: [
                    "/project/results/a.tsv",
                    "/project/results/b.tsv",
                  ],
                },
              },
            ],
          },
          receipt_path: "/r/w1.md",
          delivery_attempt: 1,
          step_index: 1,
        },
      ],
    });
    expect(facts.external_compute_used).toBe(true);
    expect(facts.artifacts_delivered).toBe(true);
  });
});
