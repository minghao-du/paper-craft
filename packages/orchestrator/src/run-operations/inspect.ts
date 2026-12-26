/**
 * Inspect state lifecycle operation.
 */
import path from "node:path";
import { loadRun } from "../run-store/index.js";
import { inspectDelivery, WorkflowIntegrityError } from "../workflow-policy/index.js";
import type { DeliveryInspection } from "../workflow-policy/types.js";
import { toDeliveryState } from "./domain-state.js";
import { isFinished, nextAction } from "./control.js";
import type {
  DecisionRecord,
  FinishCheck,
  InspectOptions,
  RunInspection,
  RuntimeState,
} from "./types.js";

function lastDecisionReason(
  decisions: DecisionRecord[],
  decision: string,
  fallback: string,
): string {
  return (
    [...decisions].reverse().find((d) => d.decision === decision)?.reason ??
    fallback
  );
}

/**
 * Select a nested field by dot-separated path from a projected read view.
 */
export function selectViewField(
  view: unknown,
  fieldPath: string,
  viewName: string,
): unknown {
  const parts = fieldPath.split(".");
  if (fieldPath === "" || parts.some((p) => p === "")) {
    throw new Error(`Field '${fieldPath}' not found in ${viewName}.`);
  }

  let val: unknown = view;
  for (const part of parts) {
    if (Array.isArray(val)) {
      if (!/^(0|[1-9]\d*)$/.test(part)) {
        throw new Error(`Field '${fieldPath}' not found in ${viewName}.`);
      }
      const idx = Number(part);
      if (
        !Number.isSafeInteger(idx) ||
        idx < 0 ||
        idx >= val.length ||
        val[idx] === undefined
      ) {
        throw new Error(`Field '${fieldPath}' not found in ${viewName}.`);
      }
      val = val[idx];
    } else if (val !== null && typeof val === "object") {
      if (
        !Object.hasOwn(val, part) ||
        (val as Record<string, unknown>)[part] === undefined
      ) {
        throw new Error(`Field '${fieldPath}' not found in ${viewName}.`);
      }
      val = (val as Record<string, unknown>)[part];
    } else {
      throw new Error(`Field '${fieldPath}' not found in ${viewName}.`);
    }
  }

  return val;
}

export function buildRunInspection(state: RuntimeState): RunInspection {
  // Legacy 1.0 runs remain read-only with explicit label
  if (state.schema_version === "1.0") {
    const budgets = state.budgets ?? {};
    const active = state.active_dispatch;
    const decisions = state.decisions ?? [];
    const completed = state.completed_stages ?? [];
    const reasons: string[] = ["Legacy run: schema_version '1.0' is read-only."];

    return {
      legacy: true,
      schema_version: "1.0",
      workflow: state.workflow ?? "default",
      root_issue_id: state.root_issue_id,
      current_issue_id: state.current_issue_id,
      current_stage: state.current_stage,
      stage_status: state.stage_status,
      orchestrator_decision: state.orchestrator_decision ?? null,
      active_dispatch: active,
      last_decision: decisions.at(-1) ?? null,
      protocol_error: state.protocol_error ?? null,
      budgets,
      completed_stages_count: completed.length,
      blocking_reasons: reasons,
      finish_check: {
        status: "unavailable",
        reasons: ["Legacy run: schema_version '1.0' is read-only."],
      },
      last_updated: state.last_updated,
      ...(state.delivery_sequence
        ? { delivery_sequence: state.delivery_sequence }
        : {}),
    };
  }

  const active = state.active_dispatch;
  const decisions = state.decisions ?? [];
  const completed = state.completed_stages ?? [];
  const reasons: string[] = [];

  if (state.protocol_error) {
    reasons.push(
      `Protocol error [${state.protocol_error.error_type}]: ${state.protocol_error.message}`,
    );
  }

  if (active) {
    if (active.status === "prepared") {
      reasons.push(
        `Active dispatch '${active.dispatch_id}' is a legacy prepared dispatch without launch authorization.`,
      );
    } else if (["handed_off", "running"].includes(active.status)) {
      reasons.push(
        `Active dispatch '${active.dispatch_id}' has launch authorization and its execution outcome is unconfirmed. Verify the original execution and submit its completion report and durable receipt.`,
      );
    } else {
      reasons.push(
        `Active dispatch '${active.dispatch_id}' is pending in status '${active.status}'.`,
      );
    }
  }

  if (state.orchestrator_decision === "halt") {
    reasons.push(
      `Workflow is halted (new tasks blocked; an authorized task can still be completed): ${lastDecisionReason(decisions, "halt", "Workflow halted")}`,
    );
  } else if (state.orchestrator_decision === "wait_user") {
    reasons.push(
      `Workflow is waiting for user (new tasks blocked; an authorized task can still be completed): ${lastDecisionReason(decisions, "wait_user", "Awaiting user input or prerequisite")}`,
    );
  }

  // Domain delivery inspection
  let deliveryInspection: DeliveryInspection | null = null;
  let domainIntegrityError: string | null = null;
  try {
    deliveryInspection = inspectDelivery({
      workflow: state.workflow_snapshot,
      deliveryState: toDeliveryState(state),
      completedStages: completed,
      skippedStages: state.skipped_stages ?? [],
    });
  } catch (err: unknown) {
    if (
      err instanceof WorkflowIntegrityError ||
      (err &&
        typeof err === "object" &&
        (err as { code?: string }).code === "WORKFLOW_INTEGRITY_ERROR")
    ) {
      domainIntegrityError = `State integrity error: ${err instanceof Error ? err.message : JSON.stringify(err)}`;
      reasons.push(domainIntegrityError);
    } else {
      throw err;
    }
  }

  let finishCheck: FinishCheck;
  if (isFinished(state)) {
    finishCheck = { status: "finished", reasons: [] };
  } else if (domainIntegrityError) {
    finishCheck = { status: "unavailable", reasons: [domainIntegrityError] };
  } else {
    const finishGuards: string[] = [];
    if (active) {
      finishGuards.push(
        `Cannot finish workflow: active dispatch '${active.dispatch_id}' is still in flight.`,
      );
    }
    if (state.protocol_error) {
      finishGuards.push(
        `Cannot finish workflow: active protocol error exists: ${state.protocol_error.message}`,
      );
    }
    const allFinishReasons = [
      ...finishGuards,
      ...(deliveryInspection?.blockingReasons ?? []),
    ];
    if (allFinishReasons.length > 0) {
      finishCheck = { status: "blocked", reasons: allFinishReasons };
    } else {
      finishCheck = { status: "ready", reasons: [] };
    }
  }

  return {
    ...(state.workflow_snapshot.transition_policy ? { next_action: nextAction(state) } : {}),
    schema_version: state.schema_version ?? "1.1",
    workflow: state.workflow ?? "default",
    root_issue_id: state.root_issue_id,
    current_issue_id: deliveryInspection
      ? deliveryInspection.currentIssueId
      : state.current_issue_id ?? state.root_issue_id,
    current_stage: state.current_stage,
    stage_status: state.stage_status,
    orchestrator_decision: state.orchestrator_decision ?? null,
    active_dispatch: active,
    last_decision: decisions.at(-1) ?? null,
    protocol_error: state.protocol_error ?? null,
    budgets: deliveryInspection
      ? (deliveryInspection.budgets as RunInspection["budgets"])
      : null,
    completed_stages_count: completed.length,
    blocking_reasons: reasons,
    finish_check: finishCheck,
    ...(deliveryInspection?.cleanup
      ? { cleanup: deliveryInspection.cleanup }
      : {}),
    ...(deliveryInspection?.gateDispositions
      ? { gate_dispositions: deliveryInspection.gateDispositions }
      : {}),
    ...(deliveryInspection?.deliveryFacts
      ? { delivery_facts: deliveryInspection.deliveryFacts }
      : {}),
    ...(state.finalization ? { finalization: state.finalization } : {}),
    last_updated: state.last_updated,
    ...(state.delivery_sequence
      ? { delivery_sequence: state.delivery_sequence }
      : {}),
  };
}

export function inspectState(o: InspectOptions & { field: string }): unknown;
export function inspectState(o: InspectOptions): RunInspection;
export function inspectState(o: InspectOptions): unknown {
  const root = path.resolve(o.receipt_root);
  const state = loadRun<RuntimeState>(root);
  const inspection = buildRunInspection(state);

  return o.field !== undefined
    ? selectViewField(inspection, o.field, "inspection")
    : inspection;
}
