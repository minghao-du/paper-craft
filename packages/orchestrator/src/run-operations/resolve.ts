/**
 * Resolve decision lifecycle operation.
 *
 * Contract: control decisions (halt / wait_user / continue / finish) are separated from
 * domain updates (stage selection, delivery sequence). The whole request is validated
 * before any state is built or committed.
 */
import fs from "node:fs";
import path from "node:path";
import {
  closeTree,
  ghAt,
  GitHubIssues,
  issueNumber,
  repositoryName,
  type Acceptance,
} from "../../../issues/src/index.js";
import {
  cleanup,
  issueWorkScope,
  suspendWork,
  type CleanupRequest,
  type CleanupResult,
} from "../../../workspace/src/index.js";
import { commitRun, loadRun } from "../run-store/index.js";
import {
  applyDeliveryDecision,
  assertCanFinish,
  assertPlanningAllowsStage,
  assertStageSkipAllowed,
  deriveCleanupCandidates,
  hasLegacyFinalizationWorkflow,
  isLandingInvalidatedBySubsequentWork,
  resolveCanonicalStage,
  resolveIntegratedCommit,
  tryResolveStage,
} from "../workflow-policy/index.js";
import type {
  FinalizationClosureIssue,
  FinalizationState,
  SkippedStageRecord,
} from "../workflow-policy/types.js";
import { toDeliveryState, applyNextDeliveryState } from "./domain-state.js";
import {
  applyControlDecision,
  assertNotPaused,
  isFinished,
  nextAction,
} from "./control.js";
import { parseResolveOptions } from "./requests.js";
import type {
  Completion,
  DecisionRecord,
  ResolveFinishHooks,
  ResolveOptions,
  ResolveResult,
  RuntimeState,
} from "./types.js";

const ADVANCE_FIELDS = ["next_stage"] as const;

function hasValue(options: ResolveOptions, field: string): boolean {
  const value = (options as unknown as Record<string, unknown>)[field];
  return value !== undefined && value !== null && value !== false;
}

function assertResolveShape(
  options: ResolveOptions,
  state: RuntimeState,
): void {
  const supplied = ADVANCE_FIELDS.filter((f) => hasValue(options, f));
  const landingGiven = options.landing_dispatch_id != null;
  const noChangeGiven = options.no_change_dispatch_id != null;
  const suspendGiven = options.suspend_owned_paths != null;

  if (
    options.decision !== "continue" &&
    (supplied.length || landingGiven || noChangeGiven)
  ) {
    throw new Error(
      `Decision '${options.decision}' only controls the run and cannot carry ${[
        ...supplied,
        ...(landingGiven ? ["landing_dispatch_id"] : []),
        ...(noChangeGiven ? ["no_change_dispatch_id"] : []),
      ].join(", ")}. Apply delivery updates with 'continue' first${options.decision === "finish" ? ", then finish" : ""}.`,
    );
  }
  if (options.next_stage) {
    resolveCanonicalStage(state.workflow_snapshot, options.next_stage);
  }
  if (
    (supplied.length || landingGiven || noChangeGiven || suspendGiven) &&
    state.active_dispatch
  ) {
    const activeFields = [
      ...supplied,
      ...(landingGiven ? ["landing_dispatch_id"] : []),
      ...(noChangeGiven ? ["no_change_dispatch_id"] : []),
      ...(suspendGiven ? ["suspend_owned_paths"] : []),
    ];
    throw new Error(
      `Cannot change ${activeFields.join(", ")} while dispatch '${state.active_dispatch.dispatch_id}' is active. Complete it first; a pure continue/halt/wait_user is still allowed.`,
    );
  }
}

/** Legacy completions lack issue_id; recover it from their immutable input envelope. */
function withRecoveredIssueIds(
  root: string,
  completed: Completion[],
  landingDispatchId: string | null,
): Completion[] {
  return completed.map((entry) => {
    if (entry.dispatch_id !== landingDispatchId || entry.issue_id) return entry;
    const prefix = String(entry.step_index).padStart(2, "0");
    try {
      const envelope = JSON.parse(
        fs.readFileSync(path.join(root, `${prefix}-input.json`), "utf8"),
      ) as { task?: { logical_stage?: string; current_issue_id?: string } };
      if (
        envelope.task?.logical_stage === entry.stage &&
        envelope.task.current_issue_id
      ) {
        return { ...entry, issue_id: String(envelope.task.current_issue_id) };
      }
    } catch {
      // fall through: delivery validation reports the missing identity
    }
    return entry;
  });
}

function isGitRepoDir(dir?: string): dir is string {
  return Boolean(dir && fs.existsSync(dir) && fs.existsSync(path.join(dir, ".git")));
}

function buildAcceptedIssueList(
  state: RuntimeState,
  repository: string,
): Array<{ repository: string; number: number; receipt: string }> {
  const completed = state.completed_stages ?? [];
  const rootId = String(state.root_issue_id).trim();
  const rootNum = Number(rootId);
  if (!Number.isSafeInteger(rootNum) || rootNum <= 0) {
    throw new Error(`Invalid root_issue_id '${rootId}' for issue-tree closure.`);
  }

  const verifyRecord = completed.findLast((r) => {
    const def = tryResolveStage(state.workflow_snapshot, r.stage);
    return (
      def?.logical_task === "issue_verify" &&
      String(r.issue_id ?? rootId).trim() === rootId &&
      r.execution_status === "succeeded" &&
      r.result?.outcome === "verified" &&
      Boolean(r.receipt_path)
    );
  });

  const rootItem = state.delivery_sequence?.items.find(
    (item) => String(item.issue_id).trim() === rootId,
  );
  const latestSucceededReceipt = (issueId: string): string | undefined =>
    completed.findLast(
      (r) =>
        String(r.issue_id ?? rootId).trim() === issueId &&
        r.execution_status === "succeeded" &&
        Boolean(r.receipt_path),
    )?.receipt_path;

  const rootReceipt =
    verifyRecord?.receipt_path ??
    rootItem?.land_receipt_path ??
    rootItem?.no_change_evidence?.receipt_path ??
    state.root_landing_evidence?.receipt_path ??
    state.root_no_change_evidence?.receipt_path ??
    latestSucceededReceipt(rootId) ??
    "orchestrator-accepted";

  const accepted: Array<{ repository: string; number: number; receipt: string }> = [
    { repository, number: rootNum, receipt: rootReceipt },
  ];
  const seen = new Set<string>([rootId]);

  for (const item of state.delivery_sequence?.items ?? []) {
    const id = String(item.issue_id).trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const num = Number(id);
    if (!Number.isSafeInteger(num) || num <= 0) {
      throw new Error(`Invalid planned issue_id '${id}' for issue-tree closure.`);
    }
    const receipt =
      item.land_receipt_path ??
      item.no_change_evidence?.receipt_path ??
      latestSucceededReceipt(id) ??
      rootReceipt;
    accepted.push({ repository, number: num, receipt });
  }

  return accepted;
}

function summarizeCleanupResult(
  result: CleanupResult,
  defaultPushRemote: string,
) {
  const removed_paths: string[] = [];
  const retained_paths: Array<{ path: string; reason: string }> = [];
  const removed_branches: Array<{
    branch: string | null;
    scope: "local" | "remote";
    remote?: string;
    already_absent?: boolean;
  }> = [];
  const retained_branches: Array<{ branch: string | null; reason: string }> = [];

  for (const entry of result.candidates) {
    if (entry.candidate.worktree) {
      if (
        entry.worktree?.status === "removed" ||
        entry.worktree?.status === "already_absent"
      ) {
        removed_paths.push(entry.candidate.worktree);
      } else if (entry.worktree?.status === "retained") {
        retained_paths.push({
          path: entry.candidate.worktree,
          reason: entry.worktree.reason ?? "Retained",
        });
      }
    }
    if (entry.candidate.kind === "task_branch" && entry.candidate.branch) {
      const branch = entry.candidate.branch;
      if (
        entry.localBranch?.status === "removed" ||
        entry.localBranch?.status === "already_absent"
      ) {
        removed_branches.push({
          branch,
          scope: "local",
          ...(entry.localBranch.status === "already_absent"
            ? { already_absent: true }
            : {}),
        });
      } else if (entry.localBranch?.status === "retained") {
        retained_branches.push({
          branch,
          reason: entry.localBranch.reason ?? "Retained",
        });
      }

      if (
        entry.remoteBranch?.status === "removed" ||
        entry.remoteBranch?.status === "already_absent"
      ) {
        removed_branches.push({
          branch,
          scope: "remote",
          remote: entry.candidate.pushRemote ?? defaultPushRemote,
          ...(entry.remoteBranch.status === "already_absent"
            ? { already_absent: true }
            : {}),
        });
      } else if (entry.remoteBranch?.status === "retained") {
        retained_branches.push({
          branch,
          reason: entry.remoteBranch.reason ?? "Retained",
        });
      }
    }
  }

  return {
    removed_paths,
    retained_paths,
    removed_branches,
    retained_branches,
    ...(result.primaryCheckout
      ? {
          primary_checkout: {
            status: result.primaryCheckout.status,
            branch: result.primaryCheckout.branch,
            commit: result.primaryCheckout.commit,
            ...(result.primaryCheckout.targetCommit
              ? { target_commit: result.primaryCheckout.targetCommit }
              : {}),
            ...(result.primaryCheckout.reason
              ? { reason: result.primaryCheckout.reason }
              : {}),
            ...(result.primaryCheckout.manualSyncCommand
              ? { manual_sync_command: result.primaryCheckout.manualSyncCommand }
              : {}),
          },
        }
      : {}),
  };
}

function attachNextAction(
  nextState: RuntimeState,
  record: DecisionRecord,
): { record: DecisionRecord; state: RuntimeState } {
  if (!nextState.workflow_snapshot.transition_policy) {
    return { record, state: nextState };
  }
  const withAction: DecisionRecord = {
    ...record,
    next_action: nextAction(nextState),
  };
  return {
    record: withAction,
    state: {
      ...nextState,
      decisions: [...nextState.decisions.slice(0, -1), withAction],
    },
  };
}

function withFinishFinalization(
  record: DecisionRecord,
  finalization?: FinalizationState,
): ResolveResult {
  return finalization ? { ...record, finalization } : record;
}

export function resolveDecision(o: ResolveOptions): ResolveResult {
  return resolveOperation(o).record;
}

// Inline completion needs the current state even when resolve replays an older decision.
export function resolveOperation(o: ResolveOptions): { record: ResolveResult; state: RuntimeState } {
  const { hooks, ...rawWithoutHooks } = o as ResolveOptions &
    Record<string, unknown>;
  const options = parseResolveOptions(rawWithoutHooks);
  const root = path.resolve(o.receipt_root);
  const state = loadRun<RuntimeState>(root);
  if (state.schema_version === "1.0") {
    throw new Error(
      "Cannot resolve decision: legacy schema_version '1.0' run does not support writes. Finish it with the previous version or inspect read-only, or start a new run in a new receipt root.",
    );
  }
  if (state.schema_version !== "1.1") {
    throw new Error(
      `Unsupported schema_version '${state.schema_version}'. This version only supports '1.1'.`,
    );
  }
  const expectedPreviousState = JSON.parse(JSON.stringify(state)) as RuntimeState;

  const checkSettlementReplay = (
    accepted: DecisionRecord,
    label: string,
    dispatchId: string,
  ): { record: DecisionRecord; state: RuntimeState } => {
    if (
      accepted.decision !== options.decision ||
      accepted.reason !== options.reason
    ) {
      throw new Error(
        `Conflicting ${label} acceptance retry for dispatch '${dispatchId}'.`,
      );
    }
    if (options.next_stage != null) {
      const reqNext = resolveCanonicalStage(
        state.workflow_snapshot,
        options.next_stage,
      ).id;
      if (reqNext !== accepted.next_stage) {
        throw new Error(
          `Conflicting ${label} acceptance retry for dispatch '${dispatchId}': original next_stage was '${accepted.next_stage ?? "none"}', received '${reqNext}'.`,
        );
      }
    }
    const reqSkips = (options.skip_stages ?? [])
      .map((s) => resolveCanonicalStage(state.workflow_snapshot, s).id)
      .sort();
    const accSkips = [...(accepted.skip_stages ?? [])].sort();
    if (JSON.stringify(reqSkips) !== JSON.stringify(accSkips)) {
      throw new Error(
        `Conflicting ${label} acceptance retry for dispatch '${dispatchId}': skip_stages mismatch.`,
      );
    }
    return { record: accepted, state };
  };

  if (options.no_change_dispatch_id) {
    const accepted = (state.decisions ?? []).find(
      (entry) => entry.no_change_dispatch_id === options.no_change_dispatch_id,
    );
    if (accepted) {
      return checkSettlementReplay(
        accepted,
        "no-change",
        options.no_change_dispatch_id,
      );
    }
  }

  if (options.landing_dispatch_id) {
    const landingDispatchId = String(options.landing_dispatch_id).trim();
    const accepted = (state.decisions ?? []).find(
      (entry) => entry.landing_dispatch_id === landingDispatchId,
    );
    if (accepted) {
      return checkSettlementReplay(accepted, "landing", landingDispatchId);
    }
  }

  if (isFinished(state)) {
    const existing = [...(state.decisions ?? [])]
      .reverse()
      .find((d) => d.decision === "finish");
    if (options.decision === "finish" && existing) {
      return { record: withFinishFinalization(existing, state.finalization), state };
    }
    throw new Error(
      "Workflow is already finished. Use 'inspect' to read it, or start a new run in a new receipt root.",
    );
  }

  // --- Plan Acceptance Branch ---
  if (options.plan_dispatch_id) {
    const targetPlanId = options.plan_dispatch_id;

    if (
      !options.next_stage ||
      typeof options.next_stage !== "string" ||
      !options.next_stage.trim()
    ) {
      throw new Error("Plan acceptance requires an explicit 'next_stage'.");
    }

    const canonicalNextStage = resolveCanonicalStage(
      state.workflow_snapshot,
      options.next_stage,
    ).id;

    const accepted = (state.decisions ?? []).find(
      (d) => d.plan_dispatch_id === targetPlanId,
    );

    if (accepted) {
      if (
        accepted.decision !== options.decision ||
        accepted.next_stage !== canonicalNextStage
      ) {
        throw new Error(
          `Conflicting plan acceptance retry: original accepted decision was '${accepted.decision}' with next_stage '${accepted.next_stage}', received '${options.decision}' with next_stage '${options.next_stage}'.`,
        );
      }
      if (!state.delivery_sequence || !state.delivery_sequence.items?.length) {
        throw new Error(
          "Inconsistent state: plan acceptance record exists but delivery sequence is missing.",
        );
      }
      return { record: accepted, state };
    }

    if (state.active_dispatch) {
      throw new Error(
        `Cannot accept plan while dispatch '${state.active_dispatch.dispatch_id}' is active. Complete it first.`,
      );
    }
    if (state.protocol_error) {
      throw new Error(
        `Cannot accept plan while protocol error '${state.protocol_error.error_type}' is present.`,
      );
    }
    if (state.delivery_sequence) {
      throw new Error(
        "Cannot accept plan: a delivery sequence already exists for this workflow run.",
      );
    }
    const otherAccepted = (state.decisions ?? []).find((d) =>
      Boolean(d.plan_dispatch_id),
    );
    if (otherAccepted) {
      throw new Error(
        `Cannot accept plan '${targetPlanId}': plan '${otherAccepted.plan_dispatch_id}' has already been accepted.`,
      );
    }

    const source = (state.completed_stages ?? []).find(
      (c) => c.dispatch_id === targetPlanId,
    );
    if (!source) {
      throw new Error(
        `Planning dispatch '${targetPlanId}' not found in completed stages.`,
      );
    }

    if (
      !source.receipt_path ||
      typeof source.receipt_path !== "string" ||
      !source.receipt_path.trim()
    ) {
      throw new Error(
        `Planning dispatch '${targetPlanId}' has no valid receipt_path.`,
      );
    }
    const resolvedReceipt = path.resolve(source.receipt_path);
    if (
      !fs.existsSync(resolvedReceipt) ||
      fs.statSync(resolvedReceipt).size === 0
    ) {
      throw new Error(
        `Planning receipt at '${resolvedReceipt}' does not exist or is empty.`,
      );
    }

    const deliveryResult = applyDeliveryDecision({
      workflow: state.workflow_snapshot,
      deliveryState: toDeliveryState(state),
      decision: {
        kind: "accept_plan",
        planDispatchId: targetPlanId,
        nextStage: canonicalNextStage,
      },
      completedStages: state.completed_stages ?? [],
    });

    const now = new Date().toISOString();
    const decisionIndex = (state.decisions ?? []).length;
    const record: DecisionRecord = {
      decision: "continue",
      action: "continue",
      reason: options.reason,
      plan_dispatch_id: targetPlanId,
      next_stage: canonicalNextStage,
      timestamp: now,
    };

    const nextState: RuntimeState = {
      ...state,
      ...applyNextDeliveryState(state, deliveryResult.nextDeliveryState),
      current_stage: canonicalNextStage,
      stage_status: "pending",
      pending_stage_selection: {
        stage: canonicalNextStage,
        decision_index: decisionIndex,
      },
      decisions: [...(state.decisions ?? []), record],
      orchestrator_decision: "continue",
      last_updated: now,
    };

    const committed = attachNextAction(nextState, record);
    commitRun(root, {
      expected_previous_state: expectedPreviousState,
      target_state: committed.state,
    });

    return committed;
  }

  // --- Regular Resolve Branch ---
  assertResolveShape(options, state);

  const landingId =
    options.landing_dispatch_id != null
      ? String(options.landing_dispatch_id).trim()
      : null;

  let canonicalNextStage = options.next_stage
    ? resolveCanonicalStage(state.workflow_snapshot, options.next_stage).id
    : undefined;

  let nextDeliveryState = toDeliveryState(state);
  const completedStages = state.completed_stages ?? [];

  let noChangeBase: string | undefined;
  let settledIssueId: string | undefined;
  if (options.no_change_dispatch_id) {
    if (state.active_dispatch || state.protocol_error) {
      throw new Error(
        "Cannot accept no-change delivery while a dispatch or protocol error is active.",
      );
    }
    assertNotPaused(state, "accept no-change delivery");
    const workDispatchId = options.no_change_dispatch_id;
    const deliveryResult = applyDeliveryDecision({
      workflow: state.workflow_snapshot,
      deliveryState: nextDeliveryState,
      decision: {
        kind: "accept_delivery",
        mode: "no_change",
        dispatchId: workDispatchId,
        reason: options.reason,
        nextStage: canonicalNextStage,
        skipStages: options.skip_stages,
      },
      completedStages,
      skippedStages: state.skipped_stages ?? [],
    });
    const work = completedStages.find(
      (entry) => entry.dispatch_id === workDispatchId,
    )!;
    const receipt = fs.statSync(work.receipt_path, { throwIfNoEntry: false });
    if (!receipt?.isFile() || receipt.size === 0) {
      throw new Error(
        `No-change work receipt '${work.receipt_path}' is missing or empty.`,
      );
    }
    noChangeBase = String(work.result.no_change_base).toLowerCase();
    canonicalNextStage = deliveryResult.nextStage;
    nextDeliveryState = deliveryResult.nextDeliveryState;
  } else if (landingId) {
    const recoveredCompleted = withRecoveredIssueIds(
      root,
      completedStages,
      landingId,
    );
    const deliveryResult = applyDeliveryDecision({
      workflow: state.workflow_snapshot,
      deliveryState: nextDeliveryState,
      decision: {
        kind: "accept_delivery",
        mode: "landed",
        dispatchId: landingId,
        reason: options.reason,
        nextStage: canonicalNextStage,
        skipStages: options.skip_stages,
      },
      completedStages: recoveredCompleted,
      skippedStages: state.skipped_stages ?? [],
    });
    const landRecord = recoveredCompleted.find(
      (entry) => entry.dispatch_id === landingId,
    );
    if (landRecord?.issue_id != null) {
      settledIssueId = String(landRecord.issue_id).trim();
    }
    canonicalNextStage = deliveryResult.nextStage;
    nextDeliveryState = deliveryResult.nextDeliveryState;
  } else if (
    options.decision === "continue" &&
    (canonicalNextStage !== undefined || (options.skip_stages?.length ?? 0) > 0)
  ) {
    if (!state.delivery_sequence) {
      assertPlanningAllowsStage(
        state.workflow_snapshot, nextDeliveryState, completedStages, canonicalNextStage, "resolve",
      );
    } else {
      const activeIssueId = String(
        state.delivery_sequence.active_rework_issue_id ??
          state.current_issue_id,
      ).trim();
      const activeItem = state.delivery_sequence.items.find(
        (i) => String(i.issue_id).trim() === activeIssueId,
      );
      if (activeItem) {
        const currentAttempt = activeItem.budgets?.delivery_attempts_used ?? 1;
        if (
          !activeItem.landed ||
          state.delivery_sequence.active_rework_issue_id === activeIssueId
        ) {
          const recovered = withRecoveredIssueIds(root, completedStages, null);
          const unsettledLand = recovered.findLast((c) => {
            const def = tryResolveStage(state.workflow_snapshot, c.stage);
            return (
              def?.logical_task === "issue_land" &&
              String(c.issue_id ?? "").trim() === activeIssueId &&
              c.delivery_attempt === currentAttempt &&
              c.execution_status === "succeeded" &&
              c.result?.outcome === "landed" &&
              c.result?.merged === true &&
              !isLandingInvalidatedBySubsequentWork(
                state.workflow_snapshot,
                recovered,
                c,
                activeIssueId,
                currentAttempt,
              )
            );
          });
          if (unsettledLand) {
            throw new Error(
              `Landing dispatch '${unsettledLand.dispatch_id}' for issue '${activeIssueId}' succeeded but has not been settled yet. Settle it with --landing-dispatch-id ${unsettledLand.dispatch_id} before routing.`,
            );
          }
        }
      }
    }

    const deliveryResult = applyDeliveryDecision({
      workflow: state.workflow_snapshot,
      deliveryState: nextDeliveryState,
      decision: {
        kind: "route_stage",
        nextStage: canonicalNextStage,
        skipStages: options.skip_stages,
      },
      completedStages,
      skippedStages: state.skipped_stages ?? [],
    });
    canonicalNextStage = deliveryResult.nextStage;
    nextDeliveryState = deliveryResult.nextDeliveryState;
  }

  let accumulatedSkips = [...(state.skipped_stages ?? [])];
  const newSkipRecords: SkippedStageRecord[] = [];
  if (options.skip_stages?.length) {
    const afterStepIndex = Math.max(
      -1,
      ...completedStages.map((entry) => entry.step_index ?? -1),
    );
    const skipNow = new Date().toISOString();
    for (const stageRef of options.skip_stages) {
      const validated = assertStageSkipAllowed(
        state.workflow_snapshot,
        nextDeliveryState,
        completedStages,
        stageRef,
        options.reason,
        accumulatedSkips,
      );
      const skipRecord: SkippedStageRecord = {
        stage: validated.stage,
        logical_task: validated.logical_task,
        reason: options.reason,
        after_step_index: afterStepIndex,
        timestamp: skipNow,
      };
      newSkipRecords.push(skipRecord);
      accumulatedSkips = [...accumulatedSkips, skipRecord];
    }
  }

  if (options.decision === "finish") {
    if (state.active_dispatch) {
      throw new Error(
        `Cannot finish workflow: active dispatch '${state.active_dispatch.dispatch_id}' is still in flight.`,
      );
    }
    if (state.protocol_error) {
      throw new Error(
        `Cannot finish workflow: active protocol error exists: ${state.protocol_error.message}`,
      );
    }
    assertCanFinish({
      workflow: state.workflow_snapshot,
      deliveryState: nextDeliveryState,
      completedStages,
      skippedStages: accumulatedSkips,
    });

    const isLegacy = hasLegacyFinalizationWorkflow(state.workflow_snapshot);
    const finishHooks: ResolveFinishHooks | undefined = hooks;
    const repoCheckoutRaw =
      (state.config_snapshot?.repo_checkout as string | undefined) ||
      (state.context?.repo_checkout as string | undefined) ||
      (state.context?.primary_checkout as string | undefined);
    const repoCheckout = repoCheckoutRaw?.trim()
      ? path.resolve(repoCheckoutRaw.trim())
      : undefined;
    const deliveryTarget =
      (state.config_snapshot?.delivery_target as string | undefined) ||
      (state.context?.delivery_target as string | undefined) ||
      (state.context?.repository as string | undefined) ||
      "local/repo";
    const baseBranch =
      (state.config_snapshot?.base_branch as string | undefined) ||
      (state.context?.base_branch as string | undefined) ||
      "main";
    const baseRemote =
      (state.config_snapshot?.base_remote as string | undefined) ||
      (state.context?.base_remote as string | undefined) ||
      "origin";
    const pushRemote =
      (state.config_snapshot?.push_remote as string | undefined) ||
      (state.context?.push_remote as string | undefined) ||
      "origin";

    const hasGitRepo = isGitRepoDir(repoCheckout);
    const integratedCommit = resolveIntegratedCommit({
      workflow: state.workflow_snapshot,
      deliveryState: nextDeliveryState,
      completedStages,
    });
    const closureApplies =
      state.workflow_snapshot.completion_policy === "issue_delivery" &&
      (Boolean(finishHooks?.closeTree) ||
        (!isLegacy &&
          hasGitRepo &&
          Boolean(deliveryTarget) &&
          deliveryTarget !== "local/repo"));
    const cleanupApplies =
      Boolean(finishHooks?.cleanup) ||
      (!isLegacy &&
        hasGitRepo &&
        ((state.prepared_workspaces?.length ?? 0) > 0 ||
          Boolean(integratedCommit)));

    let workingState: RuntimeState = {
      ...state,
      ...(newSkipRecords.length > 0 ? { skipped_stages: accumulatedSkips } : {}),
    };
    let committedExpected = expectedPreviousState;

    // Checkpoint 1: Issue-tree closure
    if (
      closureApplies &&
      workingState.finalization?.closure?.status !== "closed"
    ) {
      const accepted = buildAcceptedIssueList(workingState, deliveryTarget);
      let verifiedClosed: FinalizationClosureIssue[];
      try {
        if (finishHooks?.closeTree) {
          const closureRes = finishHooks.closeTree({
            repoCheckout: repoCheckout || root,
            repository: deliveryTarget,
            rootIssueId: String(workingState.root_issue_id),
            accepted,
          });
          verifiedClosed = closureRes.verifiedClosed;
        } else {
          const normalizedRepo = repositoryName(deliveryTarget);
          const gh = new GitHubIssues(ghAt(repoCheckout!));
          const normalizedAccepted: Acceptance[] = accepted.map((entry) => ({
            repository: repositoryName(entry.repository),
            number: entry.number,
            receipt: entry.receipt,
          }));
          const closureRes = closeTree(
            gh,
            {
              repository: normalizedRepo,
              number: issueNumber(String(workingState.root_issue_id)),
            },
            normalizedAccepted,
          );
          verifiedClosed = closureRes.verifiedClosed.map((v) => ({
            repository: v.repository,
            number: v.number,
            state: v.state,
            reason: v.reason,
            url: v.url,
            receipt: v.receipt,
          }));
        }
      } catch (error) {
        const errNow = new Date().toISOString();
        const blockedState: RuntimeState = {
          ...workingState,
          stage_status: "blocked",
          last_updated: errNow,
        };
        commitRun(root, {
          expected_previous_state: committedExpected,
          target_state: blockedState,
        });
        throw error;
      }

      const closeNow = new Date().toISOString();
      workingState = {
        ...workingState,
        finalization: {
          ...workingState.finalization,
          closure: {
            status: "closed",
            verified_closed: verifiedClosed,
            completed_at: closeNow,
          },
        },
        last_updated: closeNow,
      };
      commitRun(root, {
        expected_previous_state: committedExpected,
        target_state: workingState,
      });
      committedExpected = JSON.parse(
        JSON.stringify(workingState),
      ) as RuntimeState;
    }

    // Checkpoint 2: Workspace cleanup
    if (
      cleanupApplies &&
      workingState.finalization?.cleanup?.status !== "cleaned"
    ) {
      const candidates = deriveCleanupCandidates({
        workflow: state.workflow_snapshot,
        deliveryState: nextDeliveryState,
        preparedWorkspaces: workingState.prepared_workspaces ?? [],
        completedStages,
        config: {
          deliveryTarget,
          baseBranch,
          baseRemote,
          pushRemote,
        },
      });
      const cleanupRequest: CleanupRequest = {
        sourceCheckout: repoCheckout || root,
        rootIssueId: String(workingState.root_issue_id),
        candidates,
        unresolved: [],
        protectedPaths: [root],
        ...(hasGitRepo && integratedCommit
          ? {
              reconcilePrimary: {
                expectedRepository:
                  deliveryTarget !== "local/repo" ? deliveryTarget : undefined,
                baseRemote,
                baseBranch,
                targetCommit: integratedCommit,
              },
            }
          : {}),
      };

      let cleanupRes: CleanupResult;
      try {
        cleanupRes = finishHooks?.cleanup
          ? finishHooks.cleanup(cleanupRequest)
          : cleanup(cleanupRequest);
      } catch (error) {
        const errNow = new Date().toISOString();
        const errMsg = error instanceof Error ? error.message : String(error);
        const blockedState: RuntimeState = {
          ...workingState,
          stage_status: "blocked",
          finalization: {
            ...workingState.finalization,
            cleanup: {
              status: "incomplete",
              retained_paths: [],
              retained_branches: [],
              unresolved: [errMsg],
              completed_at: errNow,
            },
          },
          last_updated: errNow,
        };
        commitRun(root, {
          expected_previous_state: committedExpected,
          target_state: blockedState,
        });
        throw error;
      }

      const cleanNow = new Date().toISOString();
      const summary = summarizeCleanupResult(cleanupRes, pushRemote);
      if (cleanupRes.outcome !== "cleaned") {
        const incompleteState: RuntimeState = {
          ...workingState,
          stage_status: "blocked",
          finalization: {
            ...workingState.finalization,
            cleanup: {
              status: "incomplete",
              ...summary,
              unresolved: cleanupRes.unresolved,
              completed_at: cleanNow,
            },
          },
          last_updated: cleanNow,
        };
        commitRun(root, {
          expected_previous_state: committedExpected,
          target_state: incompleteState,
        });
        const details = [
          ...summary.retained_paths.map((p) => `${p.path} (${p.reason})`),
          ...summary.retained_branches.map((b) => `${b.branch} (${b.reason})`),
          ...cleanupRes.unresolved,
        ].join("; ");
        throw new Error(
          `Cannot finish workflow: workspace cleanup is incomplete${details ? ` (${details})` : ""}. Resolve retained resources and retry 'resolve --decision finish'.`,
        );
      }

      workingState = {
        ...workingState,
        finalization: {
          ...workingState.finalization,
          cleanup: {
            status: "cleaned",
            ...summary,
            unresolved: cleanupRes.unresolved,
            completed_at: cleanNow,
          },
        },
        last_updated: cleanNow,
      };
    }

    const finishNow = new Date().toISOString();
    const record: DecisionRecord = {
      decision: "finish",
      action: "finish",
      reason: options.reason,
      options: options.options ?? [],
      timestamp: finishNow,
      ...(newSkipRecords.length > 0
        ? { skip_stages: newSkipRecords.map((s) => s.stage) }
        : {}),
    };

    const terminalState: RuntimeState = {
      ...workingState,
      ...applyNextDeliveryState(workingState, nextDeliveryState),
      current_stage: "completed",
      stage_status: "succeeded",
      decisions: [...(workingState.decisions ?? []), record],
      orchestrator_decision: "finish",
      last_updated: finishNow,
    };

    const committed = attachNextAction(terminalState, record);
    commitRun(root, {
      expected_previous_state: committedExpected,
      target_state: committed.state,
    });

    return {
      record: withFinishFinalization(committed.record, committed.state.finalization),
      state: committed.state,
    };
  }

  if (options.suspend_owned_paths?.length) {
    const targetIssueId = nextDeliveryState.currentIssueId;
    const interrupted = completedStages.findLast((c) => {
      const def = tryResolveStage(state.workflow_snapshot, c.stage);
      return (
        def?.logical_task === "issue_work" &&
        String(c.issue_id).trim() === targetIssueId &&
        c.execution_status !== "succeeded"
      );
    });
    const workspace = interrupted
      ? state.prepared_workspaces?.findLast(
          (p) => p.step_index === interrupted.step_index,
        )
      : undefined;
    if (
      !interrupted ||
      !workspace?.branch ||
      (workspace.kind !== "fresh_feature_branch" &&
        workspace.kind !== "reuse_unmerged_feature")
    ) {
      throw new Error(
        `Cannot suspend workspace changes: no interrupted feature workspace found for issue '${targetIssueId}'.`,
      );
    }
    const commit =
      typeof interrupted.result.commit === "string" &&
      interrupted.result.commit.trim()
        ? interrupted.result.commit.trim()
        : workspace.commit;
    const handoff = suspendWork(
      {
        workingDirectory: workspace.worktree,
        branch: workspace.branch,
        commit,
        scope: issueWorkScope(interrupted.receipt_path, workspace.issue_id),
      },
      options.suspend_owned_paths,
    );
    if (handoff.status === "preserved") {
      throw new Error(`Cannot suspend workspace changes: ${handoff.reason}`);
    }
  }

  const now = new Date().toISOString();
  const record: DecisionRecord = {
    decision: options.decision,
    action: options.decision,
    reason: options.reason,
    options: options.options ?? [],
    timestamp: now,
  };
  if (options.no_change_dispatch_id) {
    record.no_change_dispatch_id = options.no_change_dispatch_id;
    record.no_change_base = noChangeBase;
    record.current_issue = nextDeliveryState.currentIssueId;
    if (nextDeliveryState.sequence?.completed) record.complete_sequence = true;
  }
  if (landingId) {
    record.landing_dispatch_id = landingId;
    if (settledIssueId) record.mark_landed = settledIssueId;
    record.current_issue = nextDeliveryState.currentIssueId;
    if (nextDeliveryState.sequence?.completed) record.complete_sequence = true;
  }
  if (canonicalNextStage) record.next_stage = canonicalNextStage;
  if (newSkipRecords.length > 0) {
    record.skip_stages = newSkipRecords.map((s) => s.stage);
  }

  const nextState: RuntimeState = {
    ...state,
    ...applyNextDeliveryState(state, nextDeliveryState),
    ...(newSkipRecords.length > 0 ? { skipped_stages: accumulatedSkips } : {}),
    ...applyControlDecision(state, record),
  };

  const committed = attachNextAction(nextState, record);
  commitRun(root, {
    expected_previous_state: expectedPreviousState,
    target_state: committed.state,
  });

  return committed;
}
