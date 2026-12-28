import { evaluateReview, type ReviewEvidence } from "../../../pr-evidence/src/review-policy.js";
import { isValidCommitSha } from "../../../workspace/src/index.js";
import { isAuxiliaryStage, resolveCanonicalStage } from "./definition.js";
import { resolveIntegratedCommit } from "./delivery-sequence.js";
import { isAcceptedCompletion, validateItemDelivery, validateLandingRecord } from "./evidence-and-completion.js";
import type { CompletionRecordView, DeliveryState, EvaluatedTask, WorkflowDefinition } from "./types.js";

interface RecordView extends CompletionRecordView {
  dispatch_id: string;
  receipt_path: string;
  stage: string;
  result: Record<string, unknown>;
  step_index: number;
}

interface EvidenceContext {
  workflow: WorkflowDefinition;
  delivery: DeliveryState;
  history: readonly RecordView[];
  planId?: string;
  sourceId?: string;
  task: Pick<EvaluatedTask, "stage" | "logicalTask" | "issueId" | "deliveryAttempt" | "environmentIntent">;
  commit?: string | null;
  supplied: string[];
}

// Landing is bound to one handoff. Never fall back past a failed or stale work record.
function landingWork(context: EvidenceContext, role: string): RecordView {
  const { workflow, history, sourceId, task, commit } = context;
  const work = history.findLast((record) =>
    record.issue_id === task.issueId &&
    resolveCanonicalStage(workflow, record.stage).logical_task === role,
  );
  const sha = work?.result.commit;
  const intent = task.environmentIntent;
  const head = intent.kind === "reuse_unmerged_feature" && intent.expectedHead;
  if (
    !work || !isAcceptedCompletion(work) ||
    work.delivery_attempt !== task.deliveryAttempt ||
    (sourceId && sourceId !== work.dispatch_id) ||
    work.result.no_change_base !== undefined ||
    typeof sha !== "string" || !isValidCommitSha(sha) ||
    (head && head.toLowerCase() !== sha.toLowerCase()) ||
    (commit && commit.toLowerCase() !== sha.toLowerCase())
  ) {
    throw new Error(
      `Missing or incompatible ${role} receipt for issue ${task.issueId}, attempt ${task.deliveryAttempt} and delivery HEAD.`,
    );
  }
  return work;
}

function verificationReceipts(context: EvidenceContext): string[] {
  const { workflow, history, planId, delivery, commit } = context;
  const role = (record: RecordView) => resolveCanonicalStage(workflow, record.stage).logical_task;
  const plan = history.find((record) => record.dispatch_id === planId);
  if (!plan || role(plan) !== "issue_plan" || !delivery.sequence?.completed) {
    throw new Error("Verification requires an accepted plan and settled delivery sequence.");
  }
  const paths = [plan.receipt_path];
  for (const item of delivery.sequence.items) {
    validateItemDelivery(workflow, history, item);
    const id = item.no_change_evidence?.dispatch_id ?? item.land_dispatch_id;
    const record = history.find((entry) => entry.dispatch_id === id)!;
    paths.push(record.receipt_path);
  }

  // Preserve integrated refactors across later targeted repairs. Omit failed proposals.
  const root = history.filter((entry) => entry.issue_id === delivery.rootIssueId && isAcceptedCompletion(entry));
  const audit = root.findLast((entry) => role(entry) === "pipeline_refactor_audit");
  if (audit) paths.push(audit.receipt_path);
  for (const entry of root) {
    if (role(entry) === "pipeline_refactor_redeliver" && entry.result.outcome === "landed") {
      const execution = root.findLast((candidate) =>
        candidate.step_index < entry.step_index &&
        candidate.delivery_attempt === entry.delivery_attempt &&
        role(candidate) === "pipeline_refactor_execute",
      );
      validateLandingRecord(workflow, entry, delivery.rootIssueId);
      if (!execution) {
        throw new Error(`Incomplete refactor delivery evidence for '${entry.dispatch_id}'.`);
      }
      paths.push(execution.receipt_path, entry.receipt_path);
    }
  }
  const head = resolveIntegratedCommit({
    workflow, deliveryState: delivery,
    completedStages: history.filter((entry) => paths.includes(entry.receipt_path)),
  });
  const intent = context.task.environmentIntent;
  if (!head || (commit && head !== commit.toLowerCase()) ||
      (intent.kind === "detached_commit" && intent.commit && head !== intent.commit.toLowerCase())) {
    throw new Error("Verification requires the integrated HEAD of the accepted deliveries.");
  }
  return paths;
}

/** Bind only the evidence required by the selected policy. Keep request identity untouched. */
export function requiredPredecessors(context: EvidenceContext): {
  receipts: string[];
  reviewEvidence?: ReviewEvidence;
  resumeReceipt?: string;
} {
  const { workflow, supplied, task, history } = context;
  if (workflow.transition_policy !== "issue_delivery_v1") return { receipts: supplied };
  if (task.logicalTask === "issue_work") {
    // A retry may consume a new attempt. Only auxiliary work is transparent:
    // never search past a later success, another issue, or a change of stage.
    const previous = history.findLast((record) =>
      !isAuxiliaryStage(resolveCanonicalStage(workflow, record.stage)),
    );
    if (
      previous?.stage === task.stage && previous.issue_id === task.issueId &&
      (previous.execution_status === "blocked" || previous.execution_status === "failed")
    ) {
      const resumeReceipt = previous.receipt_path;
      return { receipts: [...new Set([...supplied, resumeReceipt])], resumeReceipt };
    }
    return { receipts: supplied };
  }
  if (task.logicalTask === "issue_land" || task.logicalTask === "pipeline_refactor_redeliver") {
    const work = landingWork(context, task.logicalTask === "issue_land" ? "issue_work" : "pipeline_refactor_execute");
    const receipt = work.receipt_path;
    if (supplied.some((path) => path !== receipt)) {
      throw new Error(`Landing requires only the current predecessor receipt '${receipt}'.`);
    }
    // A legacy handoff still identifies the branch but cannot waive a PR review.
    const { evidence } = evaluateReview(work.result.self_review, work.result.commit);
    return { receipts: [receipt], reviewEvidence: evidence };
  }
  if (task.logicalTask === "issue_verify") {
    const paths = new Set(verificationReceipts(context));
    for (const path of supplied) {
      if (!paths.has(path) && history.some((entry) => entry.receipt_path === path)) {
        throw new Error(`Unaccepted verification predecessor '${path}'.`);
      }
      paths.add(path);
    }
    return { receipts: [...paths] };
  }
  return { receipts: supplied };
}
