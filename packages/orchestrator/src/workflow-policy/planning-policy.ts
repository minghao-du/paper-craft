import type { CompactReport } from "../protocol/index.js";
import {
  isAuxiliaryStage,
  isInitialPlanStage,
  isReplanStage,
  resolveCanonicalStage,
  tryResolveStage,
} from "./definition.js";
import { parsePlanningResult } from "./planning-result.js";
import type { CompletionRecordView, DeliveryState, WorkflowDefinition, WorkflowStage } from "./types.js";

/** Only a successful initial planning report can require plan corrections. */
export function planningReportDefect(
  workflow: WorkflowDefinition,
  stage: WorkflowStage,
  report: Pick<CompactReport, "execution_status" | "result">,
  rootIssueId: string,
) {
  if (workflow.completion_policy !== "issue_delivery" ||
      !isInitialPlanStage(stage) || report.execution_status !== "succeeded") return;
  const plan = parsePlanningResult(report.result, rootIssueId);
  if (plan.kind === "invalid") return plan;
}

// An auxiliary completion leaves the proposal current. Unknown historical stages
// cannot be assumed auxiliary, so they also supersede earlier proposals.
function latestPrimary(
  workflow: WorkflowDefinition,
  history: readonly CompletionRecordView[],
): CompletionRecordView | undefined {
  return history.findLast((record) => {
    const stage = tryResolveStage(workflow, record.stage);
    return !stage || !isAuxiliaryStage(stage);
  });
}

/** Both routing advice and explicit acceptance must recognize the same proposals. */
function proposal(workflow: WorkflowDefinition, rootIssueId: string, record: CompletionRecordView) {
  const ineligible = (diagnostic: string) => ({ kind: "ineligible" as const, diagnostic });
  const source = `Planning dispatch '${record.dispatch_id}'`;
  if (record.issue_id != null && String(record.issue_id).trim() !== rootIssueId) {
    return ineligible(`${source} belongs to issue '${record.issue_id}', expected root issue '${rootIssueId}'.`);
  }
  if (record.execution_status !== "succeeded") {
    return ineligible(`${source} execution status is '${record.execution_status}', expected 'succeeded'.`);
  }
  const stage = tryResolveStage(workflow, record.stage ?? "stage_1_plan");
  if (!stage || !isInitialPlanStage(stage)) {
    return ineligible(`Stage '${record.stage}' is not an initial planning stage.`);
  }
  const plan = parsePlanningResult(record.result ?? {}, rootIssueId);
  if (plan.kind === "out_of_scope") {
    return ineligible("Planning outcome must be 'direct' or 'decomposed' to accept a plan. Route out_of_scope to scope reassessment.");
  }
  return plan;
}

export function planForAcceptance(
  workflow: WorkflowDefinition,
  rootIssueId: string,
  history: readonly CompletionRecordView[],
  record: CompletionRecordView,
) {
  const plan = proposal(workflow, rootIssueId, record);
  if ("diagnostic" in plan) throw new Error(plan.diagnostic);
  const latest = latestPrimary(workflow, history);
  if (latest && latest.dispatch_id !== record.dispatch_id) {
    throw new Error(
      `Planning dispatch '${record.dispatch_id}' invalidated by subsequent execution at step ${latest.step_index}.`,
    );
  }
  return plan;
}

/** Enforce the same initial-plan prerequisite before routing or granting a launch.
 * Manual workflows retain direct dispatch and their pending-plan routing check. */
export function assertPlanningAllowsStage(
  workflow: WorkflowDefinition,
  delivery: Pick<DeliveryState, "rootIssueId" | "sequence">,
  history: readonly CompletionRecordView[],
  target: string | undefined,
  operation: "dispatch" | "resolve",
): void {
  if (delivery.sequence || workflow.completion_policy !== "issue_delivery") return;
  if (target) {
    const stage = resolveCanonicalStage(workflow, target);
    if (isInitialPlanStage(stage) || isReplanStage(stage) || isAuxiliaryStage(stage)) return;
  }

  const requiresPlan = workflow.transition_policy === "issue_delivery_v1" &&
    isInitialPlanStage(resolveCanonicalStage(workflow, workflow.initial_stage ?? workflow.stages[0].id));
  if (!requiresPlan && operation === "dispatch") return;

  const latest = latestPrimary(workflow, history);
  if (latest) {
    const plan = proposal(workflow, delivery.rootIssueId, latest);
    if (!("diagnostic" in plan)) {
      throw new Error(
        `Planning dispatch '${latest.dispatch_id}' completed with outcome '${plan.kind}' but has not been accepted yet. Accept it with --plan-dispatch-id ${latest.dispatch_id} before routing.`,
      );
    }
  }
  if (requiresPlan) {
    throw new Error("Delivery requires an accepted plan. Complete initial planning or resolve the planning blocker first.");
  }
}
