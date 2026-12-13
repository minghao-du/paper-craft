import { isValidCommitSha } from "../../../workspace/src/index.js";
import { tryResolveStage } from "./definition.js";
import type { CompletionRecordView, WorkflowDefinition } from "./types.js";

export type TransitionDecision =
  | { decision: "continue"; next_stage: string; reason: string }
  | { decision: "wait_user"; reason: string };

/**
 * Applied after completion evidence checks. Only kernel-observed Git changes
 * establish a deliverable diff. Leave all discretionary decisions to steering.
 */
export function decideTransition(
  workflow: WorkflowDefinition,
  record: CompletionRecordView,
): TransitionDecision | undefined {
  const { result, observed_changed_paths } = record;
  if (record.execution_status !== "succeeded" || !result) return;

  function advance(task: string, reason: string): TransitionDecision | undefined {
    const targets = workflow.stages.filter((stage) => stage.logical_task === task);
    if (targets.length === 1) {
      return { decision: "continue", next_stage: targets[0].id, reason };
    }
  }

  switch (tryResolveStage(workflow, record.stage)?.logical_task) {
    case "issue_work":
      if (
        observed_changed_paths?.length &&
        result.no_change_base === undefined &&
        (result.outcome === undefined ||
          result.outcome === "implemented" ||
          result.outcome === "completed")
      ) {
        return advance("issue_land", "Implementation has a deliverable Git diff.");
      }
      break;
    case "pipeline_refactor_audit":
      if (result.outcome === "plan_ready") {
        return { decision: "wait_user", reason: "Pipeline migration plan requires user approval." };
      }
      break;
    case "pipeline_refactor_execute":
      if (result.outcome === "completed" && observed_changed_paths?.length) {
        return advance("pipeline_refactor_redeliver", "Approved refactor has a deliverable Git diff.");
      }
      break;
    case "pipeline_refactor_redeliver":
      if (
        result.outcome === "landed" &&
        result.merged === true &&
        typeof result.mergedCommit === "string" &&
        isValidCommitSha(result.mergedCommit)
      ) {
        return advance("issue_verify", "Merged pipeline refactor requires integrated verification.");
      }
  }
}
