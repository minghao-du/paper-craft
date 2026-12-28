import { isObject } from "../protocol/index.js";
import { isAcceptedCompletion, tryResolveStage } from "../workflow-policy/index.js";
import { nextAction } from "./control.js";
import type { Completion, CompletionView, DispatchResult, RuntimeState } from "./types.js";

function operationView(state: RuntimeState, replayed: boolean) {
  return {
    replayed,
    ...(state.workflow_snapshot.transition_policy ? { next_action: nextAction(state) } : {}),
  };
}

// The persisted route belongs to the original completion. Only the outer
// operation can say what the controller should do now.
function completionView(state: RuntimeState, entry: Completion): CompletionView {
  const view = { ...entry };
  delete view.next_action;
  const { external_compute, ...rest } = entry.result;
  if (
    (Array.isArray(external_compute) || isObject(external_compute)) &&
    isAcceptedCompletion(entry) &&
    tryResolveStage(state.workflow_snapshot, entry.stage)?.logical_task === "issue_work"
  ) {
    return {
      ...view,
      result: rest,
      external_compute_job_count: Array.isArray(external_compute) ? external_compute.length : 1,
    };
  }
  return view;
}

export function completionResponse(
  state: RuntimeState,
  entry: Completion,
  replayed: boolean,
  compact: boolean,
): CompletionView {
  if (!compact) return entry;
  return { ...completionView(state, entry), ...operationView(state, replayed) };
}

export function dispatchResponse(
  state: RuntimeState,
  result: DispatchResult,
  compact: boolean,
): DispatchResult {
  if (!compact) return result;
  const view = operationView(state, !result.launch_granted);
  if (result.status === "completed") {
    return { ...result, ...view, completion: completionView(state, result.completion) };
  }
  return { ...result, ...view };
}
