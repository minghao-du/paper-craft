/**
 * Control-state rules shared by lifecycle operations.
 *
 * Control intent lives in `orchestrator_decision` (halt / wait_user pause the run,
 * continue resumes it, finish ends it). Task results live in `stage_status` and
 * `completed_stages`; an automatic decision cannot release an existing pause.
 */
import type { DecisionRecord, NextAction, RuntimeState } from "./types.js";

export function isFinished(state: RuntimeState): boolean {
  return (
    state.orchestrator_decision === "finish" && state.current_stage === "completed"
  );
}

export function isPaused(state: RuntimeState): boolean {
  return (
    state.orchestrator_decision === "halt" ||
    state.orchestrator_decision === "wait_user"
  );
}

export function assertNotPaused(state: RuntimeState, action: string): void {
  if (isPaused(state)) {
    throw new Error(
      `Cannot ${action}: workflow is paused by decision '${state.orchestrator_decision}'. Run 'resolve --decision continue' to resume (a paused run does not cancel a task with existing launch authorization).`,
    );
  }
}

/**
 * An explicit `resolve --next-stage X` must not be silently overridden by a different
 * main task. A dispatch moves the run out of the pending stage selection.
 * Auxiliary tasks never consume or conflict with the selection.
 */
export function assertMatchesPendingStageDecision(
  state: RuntimeState,
  stage: string,
  auxiliary: boolean,
): void {
  if (auxiliary) return;
  if (state.pending_stage_selection) {
    if (state.pending_stage_selection.stage !== stage) {
      throw new Error(
        `Cannot dispatch stage '${stage}': the latest resolve decision selected next_stage '${state.pending_stage_selection.stage}'. Dispatch that stage, or record a new 'resolve --decision continue --next-stage <stage>' first.`,
      );
    }
    return;
  }
  // Fallback for legacy state without pending_stage_selection
  const selected = [...(state.decisions ?? [])]
    .reverse()
    .find((d) => typeof d.next_stage === "string");
  if (!selected?.next_stage) return;
  const unconsumed =
    state.active_dispatch == null &&
    state.stage_status === "pending" &&
    state.current_stage === selected.next_stage &&
    !(state.completed_stages ?? []).some(
      (c) => c.completed_at >= selected.timestamp,
    );
  if (unconsumed && selected.next_stage !== stage) {
    throw new Error(
      `Cannot dispatch stage '${stage}': the latest resolve decision selected next_stage '${selected.next_stage}'. Dispatch that stage, or record a new 'resolve --decision continue --next-stage <stage>' first.`,
    );
  }
}

/** Apply the same cursor and pause rules for automatic and explicit decisions. */
export function applyControlDecision(state: RuntimeState, record: DecisionRecord, source?: string) {
  const decisionIndex = state.decisions.length;
  const canonicalNextStage = record.next_stage;
  const activeRunning = ["handed_off", "running"].includes(
    state.active_dispatch?.status ?? "",
  );
  let stageStatus = state.stage_status;
  let currentStage = state.current_stage;

  if (record.decision === "halt") {
    if (!activeRunning) stageStatus = "halted";
  } else if (record.decision === "wait_user") {
    if (!activeRunning) stageStatus = "blocked";
  } else {
    stageStatus = activeRunning ? "in_progress" : "pending";
  }

  let nextPendingSelection = state.pending_stage_selection ?? null;
  if (canonicalNextStage) {
    currentStage = canonicalNextStage;
    stageStatus = "pending";
    nextPendingSelection = {
      stage: canonicalNextStage,
      decision_index: decisionIndex,
      ...(source ? { source_dispatch_id: source } : {}),
    };
  }

  return {
    current_stage: currentStage,
    stage_status: stageStatus,
    pending_stage_selection: nextPendingSelection,
    decisions: [...state.decisions, record],
    orchestrator_decision: record.decision,
    last_updated: record.timestamp,
  };
}

export function nextAction(state: RuntimeState): NextAction {
  if (isFinished(state)) return { action: "finished" };
  if (state.protocol_error || state.orchestrator_decision === "halt" ||
      state.stage_status === "failed") return { action: "blocked" };
  if (state.orchestrator_decision === "wait_user") return { action: "wait_user" };
  if (state.active_dispatch) return { action: "await_worker" };
  if (state.stage_status === "blocked") return { action: "blocked" };
  if (state.pending_stage_selection || !state.completed_stages.length) {
    return { action: "dispatch", stage: state.pending_stage_selection?.stage ?? state.current_stage };
  }
  return { action: "decide" };
}
