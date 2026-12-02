import path from "node:path";
import { isNonEmptyString, isObject, type CompactReport } from "../protocol/index.js";
import {
  isValidCommitSha,
  type CleanupCandidate,
  type DetachedCleanupCandidate,
  type TaskBranchCleanupCandidate,
} from "../../../workspace/src/index.js";
import {
  invalidatesLanding,
  invalidatesVerification,
  hasLegacyFinalizationWorkflow,
  isAuxiliaryStage,
  isCleanupStage,
  isFinalizationStage,
  isLandingStage,
  resolveCanonicalStage,
  SKIPPABLE_LOGICAL_TASKS,
  tryResolveStage,
} from "./definition.js";
import type {
  AssertCanFinishParams,
  CleanupInspection,
  CleanupTarget,
  CompletionRecordView,
  DeliveryFacts,
  DeliveryInspection,
  DeliveryItem,
  DeliveryState,
  GateDisposition,
  GateDispositionsView,
  InspectDeliveryParams,
  NoChangeEvidence,
  PreparedWorkspaceRecord,
  SkippedStageRecord,
  TaskBudgetView,
  WorkflowDefinition,
  WorkflowStage,
} from "./types.js";
import { WorkflowIntegrityError } from "./types.js";

const inFlightOutcomes = new Set(["submitted", "pending", "running", "in_flight"]);
const NON_ACCEPTED_OUTCOMES = new Set([
  "rework_needed",
  "out_of_scope",
  "failed",
  "blocked",
]);

const PIPELINE_PATH_PATTERNS: readonly RegExp[] = [
  /^workflow\//,
  /(^|\/)Snakefile$/,
  /\.smk$/,
  /\.sbatch$/,
  /^config\/(config\.yaml|test\.yaml|schema\.json|profiles\/)/,
];

function isAcceptedCompletion(record: CompletionRecordView): boolean {
  if (record.execution_status !== "succeeded") return false;
  const outcome = record.result?.outcome;
  return typeof outcome !== "string" || !NON_ACCEPTED_OUTCOMES.has(outcome);
}

function hasNonEmptyArtifactLocations(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return isNonEmptyString(value);
}

/** New job handoffs include the durable root and how the current job produced or reused its outputs. */
function hasDurableDelivery(job: Record<string, unknown>, checked: string[]): boolean {
  const delivery = job.artifact_delivery;
  if (
    !isObject(delivery) ||
    delivery.outcome !== "delivered" ||
    !isNonEmptyString(delivery.provenance) ||
    !Number.isSafeInteger(delivery.verified_files) ||
    Number(delivery.verified_files) < 1
  ) {
    return false;
  }
  const root = delivery.project_root;
  if (
    !isNonEmptyString(root) ||
    !path.posix.isAbsolute(root) ||
    root === "/" ||
    path.posix.normalize(root) !== root
  ) {
    return false;
  }
  return checked.every(
    (file) =>
      path.posix.isAbsolute(file) &&
      file.startsWith(root + "/") &&
      path.posix.normalize(file) === file,
  );
}

function hasVerifiedJob(job: unknown, recorded: boolean): boolean {
  if (!isObject(job) || job.status !== "completed" || !isNonEmptyString(job.job_id)) {
    return false;
  }
  return (
    (job.exit_code === 0 || job.exit_code === "0" || job.exit_code === "0:0") &&
    Array.isArray(job.checked_artifacts) &&
    job.checked_artifacts.length > 0 &&
    job.checked_artifacts.every(isNonEmptyString) &&
    ((recorded && job.artifact_delivery === undefined) ||
      hasDurableDelivery(job, job.checked_artifacts))
  );
}

function validateResearchImpactFields(
  result: Record<string, unknown>,
  missing: string[],
): void {
  if (result.research_state_impact === undefined) return;
  if (
    result.research_state_impact !== "required" &&
    result.research_state_impact !== "none"
  ) {
    missing.push("research_state_impact");
    return;
  }
  if (
    result.research_state_impact === "none" &&
    !isNonEmptyString(result.research_impact_reason)
  ) {
    missing.push("research_impact_reason");
  }
}

/** Evidence required to settle a successful implementation delivery. Other conclusions route normally. */
export function missingWorkEvidence(
  stage: WorkflowStage,
  report: Pick<CompactReport, "result" | "execution_status">,
  { recorded = false } = {},
): string[] {
  const result = report.result;
  if (
    stage.logical_task === "issue_verify" &&
    report.execution_status === "succeeded" &&
    result.outcome === "verified"
  ) {
    const verifyMissing: string[] = [];
    validateResearchImpactFields(result, verifyMissing);
    return verifyMissing;
  }

  if (
    stage.logical_task !== "issue_work" ||
    report.execution_status !== "succeeded" ||
    result.outcome === "rework_needed" ||
    result.outcome === "out_of_scope"
  ) {
    return [];
  }

  const missing: string[] = [];
  if (typeof result.outcome === "string" && inFlightOutcomes.has(result.outcome)) {
    missing.push("terminal_outcome");
  }
  if (!isNonEmptyString(result.commit) || !isValidCommitSha(result.commit)) {
    missing.push("commit");
  }
  const gates = result.quality_gates;
  if (gates !== "passed" && !(isObject(gates) && gates.status === "passed")) {
    missing.push("quality_gates");
  }
  if (
    result.self_review !== "completed" &&
    result.self_review !== "inline_docs_only"
  ) {
    missing.push("self_review");
  }
  const compute = result.external_compute;
  if (compute !== "none") {
    const jobs = Array.isArray(compute) ? compute : [compute];
    if (!jobs.length || !jobs.every((job) => hasVerifiedJob(job, recorded))) {
      missing.push("external_compute");
    }
  }
  validateResearchImpactFields(result, missing);
  return missing;
}

export interface ValidatedLandingRecord {
  dispatchId: string;
  issueId: string;
  receiptPath: string;
  deliveryAttempt: number;
  mergedCommit: string;
}

/**
 * Validates that a completion record satisfies the landing contract.
 * F16: Requires known delivery_attempt. If record.delivery_attempt == null, rejects.
 */
export function validateLandingRecord(
  workflow: WorkflowDefinition,
  record: CompletionRecordView,
  expectedIssueId: string,
  expectedAttempt?: number,
): ValidatedLandingRecord {
  const dispatchId = record.dispatch_id;
  if (!isNonEmptyString(dispatchId)) {
    throw new Error("Landing completion record missing dispatch_id.");
  }

  if (record.issue_id == null || !isNonEmptyString(String(record.issue_id))) {
    throw new Error(
      `Landing dispatch '${dispatchId}' lacks issue_id; use a completed record that carries issue_id.`,
    );
  }

  const recordIssue = String(record.issue_id).trim();
  if (recordIssue !== expectedIssueId) {
    throw new Error(
      `Landing dispatch '${dispatchId}' belongs to issue '${recordIssue}', not '${expectedIssueId}'.`,
    );
  }

  const stageDef = resolveCanonicalStage(
    workflow,
    record.stage ?? "stage_2_land",
  );
  if (!isLandingStage(stageDef)) {
    throw new Error(
      `Landing dispatch '${dispatchId}' stage '${String(record.stage)}' is not a landing stage in workflow '${workflow.name}'.`,
    );
  }

  if (record.execution_status !== "succeeded") {
    throw new Error(
      `Landing dispatch '${dispatchId}' did not succeed (execution_status: '${record.execution_status}').`,
    );
  }

  const result = (record.result ?? {}) as Record<string, unknown>;
  if (
    result.outcome !== "landed" ||
    result.merged !== true ||
    !isNonEmptyString(result.mergedCommit)
  ) {
    throw new Error(
      `Landing dispatch '${dispatchId}' does not satisfy the landed outcome contract (requires succeeded, outcome 'landed', merged true, mergedCommit).`,
    );
  }

  if (!isNonEmptyString(record.receipt_path)) {
    throw new Error(`Landing dispatch '${dispatchId}' has no receipt_path.`);
  }

  if (
    record.delivery_attempt == null ||
    typeof record.delivery_attempt !== "number"
  ) {
    throw new Error(
      `Landing dispatch '${dispatchId}' lacks required numeric delivery_attempt.`,
    );
  }

  if (
    expectedAttempt !== undefined &&
    record.delivery_attempt !== expectedAttempt
  ) {
    throw new Error(
      `Landing dispatch '${dispatchId}' delivery attempt (${record.delivery_attempt}) does not match current delivery attempt (${expectedAttempt}) for issue '${expectedIssueId}'.`,
    );
  }

  return {
    dispatchId,
    issueId: recordIssue,
    receiptPath: record.receipt_path.trim(),
    deliveryAttempt: record.delivery_attempt,
    mergedCommit: String(result.mergedCommit).trim(),
  };
}

/**
 * Checks if a landing record has been invalidated by subsequent content-changing work.
 */
export function isLandingInvalidatedBySubsequentWork(
  workflow: WorkflowDefinition,
  completedStages: readonly CompletionRecordView[],
  record: CompletionRecordView,
  issueId: string,
  deliveryAttempt: number,
): CompletionRecordView | undefined {
  const recordStep = record.step_index ?? -1;
  return completedStages.find((e) => {
    if (String(e.issue_id).trim() !== issueId) return false;
    const eAttempt = e.delivery_attempt ?? deliveryAttempt;
    if (eAttempt !== deliveryAttempt) return false;
    if ((e.step_index ?? -1) <= recordStep) return false;

    try {
      const stageDef = resolveCanonicalStage(workflow, e.stage ?? "");
      return invalidatesLanding(stageDef);
    } catch {
      return false;
    }
  });
}

/** Bind the orchestrator's no-change decision to a successful, current work receipt. */
export function validateNoChangeWork(
  workflow: WorkflowDefinition,
  record: CompletionRecordView | undefined,
  issueId: string,
  attempt: number,
  dispatchId: string,
  reason: string,
): NoChangeEvidence {
  if (
    !record ||
    record.dispatch_id !== dispatchId ||
    record.issue_id !== issueId ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    record.delivery_attempt !== attempt ||
    !isNonEmptyString(record.receipt_path) ||
    record.execution_status !== "succeeded"
  ) {
    throw new Error(
      `No-change work dispatch '${dispatchId}' is not a successful receipt for issue '${issueId}' delivery attempt ${attempt}.`,
    );
  }
  const baseCommit = record.result?.no_change_base;
  if (
    !isNonEmptyString(baseCommit) ||
    !isValidCommitSha(baseCommit) ||
    !isNonEmptyString(reason)
  ) {
    throw new Error(
      "No-change acceptance requires a full target baseline SHA and an acceptance rationale.",
    );
  }
  const stage = resolveCanonicalStage(workflow, record.stage ?? "");
  const result = record.result ?? {};
  if (
    stage.logical_task !== "issue_work" ||
    ["rework_needed", "out_of_scope", "failed", "blocked"].includes(
      String(result.outcome),
    ) ||
    !isNonEmptyString(result.commit) ||
    missingWorkEvidence(
      stage,
      { execution_status: "succeeded", result },
      { recorded: true },
    ).length > 0
  ) {
    throw new Error(
      `No-change work dispatch '${dispatchId}' lacks completed work evidence.`,
    );
  }
  return {
    dispatch_id: dispatchId,
    receipt_path: record.receipt_path,
    delivery_attempt: attempt,
    base_commit: baseCommit.toLowerCase(),
    work_commit: result.commit.toLowerCase(),
    reason,
  };
}

export function validateNoChangeEvidence(
  workflow: WorkflowDefinition,
  history: readonly CompletionRecordView[],
  issueId: string,
  evidence: NoChangeEvidence,
): CompletionRecordView {
  const record = history.find(
    (entry) => entry.dispatch_id === evidence.dispatch_id,
  );
  if (!record) {
    throw new WorkflowIntegrityError(
      `Issue '${issueId}' accepted no-change dispatch '${evidence.dispatch_id}' is missing from history.`,
    );
  }
  const validated = validateNoChangeWork(
    workflow,
    record,
    issueId,
    evidence.delivery_attempt,
    evidence.dispatch_id,
    evidence.reason,
  );
  if (
    validated.receipt_path !== evidence.receipt_path ||
    validated.delivery_attempt !== evidence.delivery_attempt ||
    validated.work_commit !== evidence.work_commit ||
    validated.base_commit !== evidence.base_commit
  ) {
    throw new Error(
      `No-change evidence for issue '${issueId}' does not match its accepted work receipt.`,
    );
  }
  const subsequentWork = history.some(
    (entry) =>
      entry.issue_id === issueId &&
      (entry.step_index ?? -1) > (record.step_index ?? -1) &&
      resolveCanonicalStage(workflow, entry.stage ?? "").logical_task ===
        "issue_work",
  );
  if (subsequentWork) {
    throw new Error(
      `No-change evidence for issue '${issueId}' was invalidated by subsequent work.`,
    );
  }
  return record;
}

/** Resolve the accepted delivery reference, including runs saved before no-change delivery. */
export function validateItemDelivery(
  workflow: WorkflowDefinition,
  history: readonly CompletionRecordView[],
  item: DeliveryItem,
): void {
  const issue = String(item.issue_id).trim();
  if (item.no_change_evidence) {
    if (
      item.landed ||
      item.land_dispatch_id ||
      item.land_receipt_path ||
      item.landed_attempt !== undefined
    ) {
      throw new Error(
        `Issue '${issue}' has conflicting no-change and landing evidence.`,
      );
    }
    validateNoChangeEvidence(workflow, history, issue, item.no_change_evidence);
    return;
  }
  if (!item.landed || !item.land_receipt_path || !item.land_dispatch_id) {
    throw new Error(
      `Issue '${issue}' lacks valid landing evidence or an accepted no-change receipt.`,
    );
  }
  const record = history.find(
    (entry) => entry.dispatch_id === item.land_dispatch_id,
  );
  if (!record) {
    throw new WorkflowIntegrityError(
      `Issue '${issue}' accepted landing dispatch '${item.land_dispatch_id}' is missing from history.`,
    );
  }
  validateLandingRecord(workflow, record, issue, item.landed_attempt);
}

type RootVerification =
  | { status: "missing" | "stale" }
  | { status: "current"; receiptPath: string };

export function checkRootVerification(
  workflow: WorkflowDefinition,
  history: readonly CompletionRecordView[],
  root: string,
): RootVerification {
  const latest = history.findLast(
    (record) =>
      tryResolveStage(workflow, record.stage)?.logical_task === "issue_verify" &&
      String(record.issue_id ?? root).trim() === root &&
      record.execution_status === "succeeded" &&
      record.result?.outcome === "verified" &&
      isNonEmptyString(record.result.evaluatedHead) &&
      isNonEmptyString(record.receipt_path),
  );
  if (!latest?.receipt_path) return { status: "missing" };

  const stale = history.some((record) => {
    if ((record.step_index ?? -1) <= (latest.step_index ?? -1)) return false;
    const stage = tryResolveStage(workflow, record.stage);
    return stage ? invalidatesVerification(stage) : false;
  });
  if (stale) return { status: "stale" };
  return { status: "current", receiptPath: latest.receipt_path };
}

/** Defects a finalization worker can fix in its own result. Verification freshness is a separate gate. */
export function missingClosureEvidence(
  result: Record<string, unknown>,
  root: string,
  plannedItems: readonly Pick<DeliveryItem, "issue_id">[],
  verification: RootVerification,
): string[] {
  const missing: string[] = [];
  if (result.scope !== "tree") {
    missing.push('result.scope must be "tree" for root finalization');
  }
  if (result.outcome !== "finalized") {
    missing.push('result.outcome must be "finalized"');
  }
  if (String(result.root_issue_id).trim() !== root) {
    missing.push(`result.root_issue_id must identify root issue '${root}'`);
  }
  if (!Array.isArray(result.issues) || result.issues.length === 0) {
    return [...missing, "result.issues must be a nonempty array"];
  }

  const issueNumbers = new Set<string>();
  let foundRoot = false;
  for (const [index, entry] of result.issues.entries()) {
    const field = `result.issues[${index}]`;
    if (!isObject(entry)) {
      missing.push(`${field} must be an issue object`);
      continue;
    }
    const number = String(
      entry.number ?? entry.issue_id ?? entry.id ?? "",
    ).trim();
    if (number) issueNumbers.add(number);
    else missing.push(`${field}.number must identify the issue`);
    const issue = number ? ` for issue '${number}'` : "";
    if (entry.state !== "CLOSED") {
      missing.push(`${field}.state${issue} must be "CLOSED"`);
    }
    if (!isNonEmptyString(entry.repository)) {
      missing.push(`${field}.repository${issue} is required`);
    }
    if (!isNonEmptyString(entry.acceptance_receipt)) {
      missing.push(`${field}.acceptance_receipt${issue} is required`);
    }
    if (number === root && !foundRoot) {
      foundRoot = true;
      if (
        verification.status === "current" &&
        entry.acceptance_receipt !== verification.receiptPath
      ) {
        missing.push(
          `${field}.acceptance_receipt${issue} does not match the latest valid root issue_verify receipt. Use the single path ${JSON.stringify(verification.receiptPath)}.`,
        );
      }
    }
  }
  if (!foundRoot) missing.push(`result.issues must include root issue '${root}'`);
  for (const item of plannedItems) {
    if (!issueNumbers.has(String(item.issue_id))) {
      missing.push(
        `finalization issues omit planned issue '${item.issue_id}' from result.issues`,
      );
    }
  }
  return missing;
}

export function missingFinalizationEvidence(params: {
  workflow: WorkflowDefinition;
  stage: WorkflowStage;
  deliveryState: Pick<DeliveryState, "rootIssueId" | "sequence">;
  history: readonly CompletionRecordView[];
  issueId: string;
  assignedScope?: string;
  report: Pick<CompactReport, "result" | "execution_status">;
}): string[] {
  const {
    workflow,
    stage,
    deliveryState,
    history,
    issueId,
    assignedScope,
    report,
  } = params;
  const { result } = report;
  if (
    workflow.completion_policy !== "issue_delivery" ||
    !isFinalizationStage(stage) ||
    report.execution_status !== "succeeded" ||
    NON_ACCEPTED_OUTCOMES.has(String(result.outcome))
  ) {
    return [];
  }

  const root = String(deliveryState.rootIssueId).trim();
  const treeClosure =
    result.scope === "tree" ||
    assignedScope === "tree" ||
    (result.scope !== "issue" &&
      assignedScope !== "issue" &&
      issueId.trim() === root);
  if (!treeClosure) return [];

  return missingClosureEvidence(
    result,
    root,
    deliveryState.sequence?.items ?? [],
    checkRootVerification(workflow, history, root),
  );
}

function candidateTargets(candidate: Record<string, unknown>): CleanupTarget[] {
  const targets: CleanupTarget[] = [];
  if (isNonEmptyString(candidate.worktree)) {
    targets.push({ kind: "worktree", path: candidate.worktree.trim() });
  }
  if (isNonEmptyString(candidate.branch)) {
    const branch = candidate.branch.trim();
    const remote = candidate.pushRemote ?? candidate.push_remote;
    targets.push(
      { kind: "local_branch", branch },
      {
        kind: "remote_branch",
        branch,
        remote: isNonEmptyString(remote) ? remote : "origin",
      },
    );
  }
  return targets;
}

function targetKey(target: CleanupTarget): string {
  return JSON.stringify(target);
}

function branchTarget(row: Record<string, unknown>): CleanupTarget | undefined {
  if (!isNonEmptyString(row.branch)) return undefined;
  if (row.scope === "local" && row.remote == null) {
    return { kind: "local_branch", branch: row.branch };
  }
  if (row.scope === "remote" && isNonEmptyString(row.remote)) {
    return { kind: "remote_branch", branch: row.branch, remote: row.remote };
  }
  return undefined;
}

function parseCleanupReport(
  result: CompletionRecordView["result"],
  targets: ReadonlyMap<string, CleanupTarget>,
) {
  if (!result) return undefined;
  const {
    outcome,
    removed_paths,
    removed_branches,
    retained_paths,
    retained_branches,
  } = result;
  if (
    (outcome !== "cleaned" && outcome !== "incomplete") ||
    !Array.isArray(removed_paths) ||
    !Array.isArray(removed_branches) ||
    !Array.isArray(retained_paths) ||
    !Array.isArray(retained_branches)
  ) {
    return undefined;
  }

  const removed = new Set<string>();
  for (const p of removed_paths) {
    if (!isNonEmptyString(p)) return undefined;
    removed.add(targetKey({ kind: "worktree", path: p }));
  }
  for (const row of removed_branches) {
    const target = isObject(row) ? branchTarget(row) : undefined;
    if (!target) return undefined;
    removed.add(targetKey(target));
  }

  const retained = new Map<string, string>();
  for (const row of retained_paths) {
    if (
      !isObject(row) ||
      !isNonEmptyString(row.path) ||
      !isNonEmptyString(row.reason)
    ) {
      return undefined;
    }
    const key = targetKey({ kind: "worktree", path: row.path });
    if (!targets.has(key) || removed.has(key)) return undefined;
    retained.set(key, row.reason);
  }
  for (const row of retained_branches) {
    if (
      !isObject(row) ||
      !isNonEmptyString(row.branch) ||
      !isNonEmptyString(row.reason)
    ) {
      return undefined;
    }
    const target = branchTarget(row);
    if (target) {
      const key = targetKey(target);
      if (!targets.has(key) || removed.has(key)) return undefined;
      retained.set(key, row.reason);
      continue;
    }
    if (row.scope != null || row.remote != null) return undefined;
    const matches = [...targets].filter(
      ([key, tgt]) =>
        tgt.kind !== "worktree" &&
        tgt.branch === row.branch &&
        !removed.has(key),
    );
    if (!matches.length) return undefined;
    for (const [key] of matches) retained.set(key, row.reason);
  }

  if (outcome === "cleaned" && retained.size > 0) return undefined;
  return { outcome, removed, retained };
}

interface CleanupAssessment {
  inspection: CleanupInspection;
  blockingReasons: string[];
}

export function assessCleanup(
  finalization: CompletionRecordView,
  attempts: readonly CompletionRecordView[],
  finalizationStale: boolean,
): CleanupAssessment {
  const closingResult = finalization.result ?? {};
  const inventory = closingResult.candidates;
  const unresolved = closingResult.unresolved;
  const blockingReasons: string[] = [];
  if (!Array.isArray(unresolved) || unresolved.length > 0) {
    blockingReasons.push(
      "Cannot finish workflow: finalization contains unresolved issues.",
    );
  }
  const candidateEntries = Array.isArray(inventory)
    ? inventory.flatMap((candidate: unknown) => {
        if (!isObject(candidate)) return [];
        const targets = candidateTargets(candidate);
        return targets.length ? [{ candidate, targets }] : [];
      })
    : [];
  const validInventory =
    Array.isArray(inventory) && candidateEntries.length === inventory.length;
  if (!validInventory) {
    blockingReasons.push(
      "Cannot finish workflow: reconciled cleanup inventory is missing or malformed.",
    );
  }
  if (finalizationStale) {
    blockingReasons.push(
      "Cannot finish workflow: repeat issue finalization after intervening work.",
    );
    return {
      inspection: { status: "refinalization_required" },
      blockingReasons,
    };
  }
  if (!validInventory || !Array.isArray(unresolved)) {
    return { inspection: { status: "inventory_unavailable" }, blockingReasons };
  }

  const targets = new Map(
    candidateEntries.flatMap(({ targets }) =>
      targets.map((target) => [targetKey(target), target]),
    ),
  );
  const removed = new Set<string>();
  const retained = new Map<string, string>();

  let latestReport: ReturnType<typeof parseCleanupReport>;
  let hasSuccessfulAttempt = false;
  for (const attempt of attempts) {
    latestReport = undefined;
    if (
      attempt.execution_status !== "succeeded" ||
      (attempt.step_index ?? -1) <= (finalization.step_index ?? -1)
    ) {
      continue;
    }

    hasSuccessfulAttempt = true;
    latestReport = parseCleanupReport(attempt.result, targets);
    if (!latestReport) continue;
    for (const key of latestReport.removed) {
      removed.add(key);
      retained.delete(key);
    }
    for (const [key, reason] of latestReport.retained) {
      removed.delete(key);
      retained.set(key, reason);
    }
  }

  const missingEvidence = [...targets].flatMap(([key, target]) =>
    removed.has(key)
      ? []
      : [
          {
            ...target,
            ...(retained.has(key) ? { reason: retained.get(key) } : {}),
          },
        ],
  );
  if (!hasSuccessfulAttempt) {
    blockingReasons.push(
      "Cannot finish workflow: successful cleanup after the latest issue-tree finalization is missing.",
    );
  } else {
    if (latestReport?.outcome !== "cleaned") {
      blockingReasons.push(
        "Cannot finish workflow: delivery complete / cleanup incomplete.",
      );
    }
    if (missingEvidence.length > 0) {
      blockingReasons.push(
        "Cannot finish workflow: reconciled resource lacks cleanup evidence.",
      );
    }
  }
  if (blockingReasons.length === 0) {
    return {
      inspection: { status: "complete", missing_evidence: [] },
      blockingReasons,
    };
  }

  const outstanding = candidateEntries.filter(({ targets }) =>
    targets.some((target) => !removed.has(targetKey(target))),
  );
  const fullInventory =
    !latestReport || !outstanding.length || unresolved.length > 0;
  return {
    inspection: {
      status: attempts.length === 0 ? "first_attempt" : "retry",
      parameters: {
        candidates: fullInventory
          ? inventory
          : outstanding.map(({ candidate }) => candidate),
        unresolved,
      },
      missing_evidence: missingEvidence,
    },
    blockingReasons,
  };
}

export function evaluateDeliveryFacts(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages: readonly CompletionRecordView[];
}): DeliveryFacts {
  const { workflow, deliveryState, completedStages } = params;
  const decomposed = (deliveryState.sequence?.items?.length ?? 0) > 1;
  const no_change_delivery = Boolean(
    deliveryState.rootNoChangeEvidence ||
      deliveryState.sequence?.items?.some((item) => Boolean(item.no_change_evidence)),
  );

  const pipelinePathSet = new Set<string>();
  let refactor_landed = false;
  let external_compute_used = false;
  let artifacts_delivered = false;
  let research_state_impact_required = false;

  for (const record of completedStages) {
    if (!isAcceptedCompletion(record)) continue;
    const def = tryResolveStage(workflow, record.stage);
    const task = def?.logical_task;
    const result = record.result ?? {};

    if (
      Array.isArray(record.observed_changed_paths) &&
      (task === "issue_work" || task === "issue_land")
    ) {
      for (const changedPath of record.observed_changed_paths) {
        if (
          typeof changedPath === "string" &&
          PIPELINE_PATH_PATTERNS.some((pattern) => pattern.test(changedPath))
        ) {
          pipelinePathSet.add(changedPath);
        }
      }
    }

    if (
      task === "pipeline_refactor_execute" ||
      task === "pipeline_refactor_redeliver"
    ) {
      refactor_landed = true;
    }

    if (
      task === "issue_work" &&
      result.external_compute !== undefined &&
      result.external_compute !== "none" &&
      (!Array.isArray(result.external_compute) ||
        result.external_compute.length > 0)
    ) {
      external_compute_used = true;
    }

    if (
      (task === "issue_work" ||
        task === "issue_land" ||
        task === "pipeline_refactor_execute" ||
        task === "pipeline_refactor_redeliver") &&
      hasNonEmptyArtifactLocations(result.artifact_locations)
    ) {
      artifacts_delivered = true;
    }

    if (
      (task === "issue_work" ||
        task === "issue_verify" ||
        task === "issue_land" ||
        task === "pipeline_refactor_execute" ||
        task === "pipeline_refactor_redeliver") &&
      result.research_state_impact === "required"
    ) {
      research_state_impact_required = true;
    }
  }

  const changed_pipeline_paths = [...pipelinePathSet].sort();
  return {
    decomposed,
    pipeline_paths_changed: changed_pipeline_paths.length > 0,
    changed_pipeline_paths,
    refactor_landed,
    no_change_delivery,
    external_compute_used,
    artifacts_delivered,
    research_state_impact_required,
  };
}

export function evaluateGateDispositions(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages: readonly CompletionRecordView[];
  skippedStages?: readonly SkippedStageRecord[];
  facts?: DeliveryFacts;
}): GateDispositionsView {
  const { workflow, deliveryState, completedStages, skippedStages = [] } = params;
  const facts =
    params.facts ??
    evaluateDeliveryFacts({ workflow, deliveryState, completedStages });
  const root = String(deliveryState.rootIssueId).trim();

  let latestInvalidatingStep = -1;
  let latestWorkOrLandStep = -1;
  for (const record of completedStages) {
    const step = record.step_index ?? -1;
    const def = tryResolveStage(workflow, record.stage);
    if (!def) continue;
    if (invalidatesVerification(def) && step > latestInvalidatingStep) {
      latestInvalidatingStep = step;
    }
    if (
      (def.logical_task === "issue_work" || def.logical_task === "issue_land") &&
      step > latestWorkOrLandStep
    ) {
      latestWorkOrLandStep = step;
    }
  }

  const hasCurrentSkip = (logicalTask: string): boolean => {
    const latestSkip = skippedStages.findLast(
      (s) => s.logical_task === logicalTask,
    );
    if (!latestSkip) return false;
    return latestSkip.after_step_index >= latestInvalidatingStep;
  };

  // 1. refactor_audit
  const auditMandatory = facts.pipeline_paths_changed;
  const auditCompleted = completedStages.findLast((record) => {
    const def = tryResolveStage(workflow, record.stage);
    return (
      def?.logical_task === "pipeline_refactor_audit" &&
      isAcceptedCompletion(record) &&
      (record.step_index ?? -1) > latestWorkOrLandStep
    );
  });
  const refactor_audit: GateDisposition = {
    status: auditMandatory ? "mandatory" : "discretionary",
    reason: auditMandatory
      ? `Pipeline paths changed across accepted deliveries: ${facts.changed_pipeline_paths.join(", ")}.`
      : "No pipeline files changed across accepted deliveries.",
    resolved: Boolean(auditCompleted) || (!auditMandatory && hasCurrentSkip("pipeline_refactor_audit")),
    ...(auditCompleted
      ? { via: "completed" as const }
      : !auditMandatory && hasCurrentSkip("pipeline_refactor_audit")
        ? { via: "skipped" as const }
        : {}),
  };

  // 2. issue_verify
  const verifyReasons: string[] = [];
  if (facts.decomposed) verifyReasons.push("decomposed");
  if (facts.refactor_landed) verifyReasons.push("refactor_landed");
  if (facts.no_change_delivery) verifyReasons.push("no_change");
  if (facts.external_compute_used) verifyReasons.push("external_compute");
  if (facts.artifacts_delivered) verifyReasons.push("artifact_locations");
  const verifyMandatory = verifyReasons.length > 0;
  const rootVerification = checkRootVerification(workflow, completedStages, root);
  const verifyCompleted = rootVerification.status === "current";
  const issue_verify: GateDisposition = {
    status: verifyMandatory ? "mandatory" : "discretionary",
    reason: verifyMandatory
      ? `Integrated verification is mandatory (${verifyReasons.join(", ")}).`
      : "Direct code-only delivery without external compute, artifacts, refactor, or no-change baseline.",
    resolved: verifyCompleted || (!verifyMandatory && hasCurrentSkip("issue_verify")),
    ...(verifyCompleted
      ? { via: "completed" as const }
      : !verifyMandatory && hasCurrentSkip("issue_verify")
        ? { via: "skipped" as const }
        : {}),
  };

  // 3. research_record
  const researchMandatory = facts.research_state_impact_required;
  const researchCompleted = completedStages.findLast((record) => {
    const def = tryResolveStage(workflow, record.stage);
    return (
      def?.logical_task === "research_record" &&
      isAcceptedCompletion(record) &&
      (record.step_index ?? -1) > latestInvalidatingStep
    );
  });
  const research_record: GateDisposition = {
    status: researchMandatory ? "mandatory" : "discretionary",
    reason: researchMandatory
      ? "Accepted delivery or verification reported research_state_impact: \"required\"."
      : "No accepted delivery or verification reported required research-state impact.",
    resolved:
      Boolean(researchCompleted) ||
      (!researchMandatory && hasCurrentSkip("research_record")),
    ...(researchCompleted
      ? { via: "completed" as const }
      : !researchMandatory && hasCurrentSkip("research_record")
        ? { via: "skipped" as const }
        : {}),
  };

  return { refactor_audit, issue_verify, research_record };
}

export function assertStageSkipAllowed(
  workflow: WorkflowDefinition,
  deliveryState: DeliveryState,
  completedStages: readonly CompletionRecordView[],
  stageRef: string,
  reason: string,
  skippedStages: readonly SkippedStageRecord[] = [],
): { stage: string; logical_task: string } {
  if (!isNonEmptyString(reason)) {
    throw new Error("Skipping a discretionary gate requires a non-empty reason.");
  }
  const stage = resolveCanonicalStage(workflow, stageRef);
  if (!SKIPPABLE_LOGICAL_TASKS.has(stage.logical_task)) {
    throw new Error(
      `Cannot skip stage '${stage.id}' (${stage.logical_task}): only pipeline_refactor_audit, issue_verify, and research_record gates may be skipped.`,
    );
  }
  const dispositions = evaluateGateDispositions({
    workflow,
    deliveryState,
    completedStages,
    skippedStages,
  });
  const disposition =
    stage.logical_task === "pipeline_refactor_audit"
      ? dispositions.refactor_audit
      : stage.logical_task === "issue_verify"
        ? dispositions.issue_verify
        : dispositions.research_record;

  if (disposition.status === "mandatory") {
    throw new Error(
      `Cannot skip mandatory stage '${stage.id}' (${stage.logical_task}): ${disposition.reason}`,
    );
  }
  return { stage: stage.id, logical_task: stage.logical_task };
}

export function deriveCleanupCandidates(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  preparedWorkspaces: readonly PreparedWorkspaceRecord[];
  completedStages: readonly CompletionRecordView[];
  config?: {
    deliveryTarget?: string;
    baseBranch?: string;
    baseRemote?: string;
    pushRemote?: string;
  };
}): CleanupCandidate[] {
  const {
    workflow,
    deliveryState,
    preparedWorkspaces,
    completedStages,
    config,
  } = params;
  const rootIssueId = String(deliveryState.rootIssueId).trim();
  const candidates: CleanupCandidate[] = [];

  type BranchBucket = {
    issueId: string;
    branch: string;
    worktree: string;
    commit: string;
    created: boolean;
    firstStep: number;
    lastStep: number;
    isRefactor: boolean;
  };
  const branchBuckets = new Map<string, BranchBucket>();
  const detachedBuckets = new Map<
    string,
    {
      issueId: string;
      worktree: string;
      commit: string;
      step: number;
    }
  >();

  for (const prep of preparedWorkspaces) {
    if (prep.kind === "primary_checkout") continue;
    if (prep.kind === "detached_commit") {
      detachedBuckets.set(prep.worktree, {
        issueId: prep.issue_id,
        worktree: prep.worktree,
        commit: prep.commit,
        step: prep.step_index,
      });
      continue;
    }
    if (!prep.branch) continue;
    const isRefactor =
      tryResolveStage(workflow, prep.stage)?.logical_task ===
        "pipeline_refactor_execute" || prep.branch.startsWith("refactor-");
    const existing = branchBuckets.get(prep.branch);
    if (existing) {
      existing.worktree = prep.worktree;
      existing.commit = prep.commit;
      existing.created = existing.created || prep.created;
      existing.lastStep = Math.max(existing.lastStep, prep.step_index);
    } else {
      branchBuckets.set(prep.branch, {
        issueId: prep.issue_id,
        branch: prep.branch,
        worktree: prep.worktree,
        commit: prep.commit,
        created: prep.created,
        firstStep: prep.step_index,
        lastStep: prep.step_index,
        isRefactor,
      });
    }
  }

  const bucketsList = [...branchBuckets.values()];

  for (const bucket of bucketsList) {
    // Upper bound for matching landings/work: before next fresh branch for same issue & category.
    const nextFresh = bucketsList.find(
      (other) =>
        other.branch !== bucket.branch &&
        other.issueId === bucket.issueId &&
        other.isRefactor === bucket.isRefactor &&
        other.firstStep > bucket.firstStep,
    );
    const upperStep = nextFresh ? nextFresh.firstStep : Number.POSITIVE_INFINITY;

    const workRole = bucket.isRefactor
      ? "pipeline_refactor_execute"
      : "issue_work";
    const landRole = bucket.isRefactor
      ? "pipeline_refactor_redeliver"
      : "issue_land";

    const matchingWork = completedStages.findLast(
      (r) =>
        (r.step_index ?? -1) >= bucket.firstStep &&
        (r.step_index ?? -1) < upperStep &&
        String(r.issue_id ?? rootIssueId).trim() === bucket.issueId &&
        tryResolveStage(workflow, r.stage)?.logical_task === workRole &&
        r.execution_status === "succeeded",
    );
    const workCommit = isNonEmptyString(matchingWork?.result?.commit)
      ? String(matchingWork!.result!.commit).trim()
      : undefined;
    const commit =
      workCommit && isValidCommitSha(workCommit) ? workCommit : bucket.commit;

    const matchingLand = completedStages.findLast(
      (r) =>
        (r.step_index ?? -1) >= bucket.firstStep &&
        (r.step_index ?? -1) < upperStep &&
        String(r.issue_id ?? rootIssueId).trim() === bucket.issueId &&
        tryResolveStage(workflow, r.stage)?.logical_task === landRole &&
        r.execution_status === "succeeded" &&
        r.result?.outcome === "landed" &&
        r.result?.merged === true &&
        isNonEmptyString(r.result?.mergedCommit),
    );

    const item = deliveryState.sequence?.items.find(
      (i) => String(i.issue_id) === bucket.issueId,
    );
    const noChange =
      item?.no_change_evidence ??
      (bucket.issueId === rootIssueId
        ? deliveryState.rootNoChangeEvidence
        : undefined);
    const noChangeRecord = noChange
      ? completedStages.find((r) => r.dispatch_id === noChange.dispatch_id)
      : undefined;
    const noChangeInRange =
      noChange &&
      noChangeRecord &&
      (noChangeRecord.step_index ?? -1) >= bucket.firstStep &&
      (noChangeRecord.step_index ?? -1) < upperStep
        ? noChange
        : undefined;

    const sourceReceipt =
      matchingLand?.receipt_path ??
      noChangeInRange?.receipt_path ??
      matchingWork?.receipt_path ??
      "orchestrator";

    const candidate: TaskBranchCleanupCandidate = {
      kind: "task_branch",
      worktree: bucket.worktree,
      branch: bucket.branch,
      commit,
      ...(config?.baseBranch ? { baseBranch: config.baseBranch } : {}),
      ...(config?.deliveryTarget
        ? { deliveryTarget: config.deliveryTarget }
        : {}),
      ...(config?.baseRemote ? { baseRemote: config.baseRemote } : {}),
      ...(config?.pushRemote ? { pushRemote: config.pushRemote } : {}),
      created: bucket.created,
      ownershipEvidence: {
        rootIssueId,
        issue: bucket.issueId,
        source: sourceReceipt,
      },
      consumersFinished: true,
      ...(matchingLand
        ? {
            verifiedMerge: {
              mergedCommit: String(matchingLand.result!.mergedCommit).trim(),
            },
          }
        : noChangeInRange
          ? { noChangeBase: noChangeInRange.base_commit }
          : {}),
    };
    candidates.push(candidate);
  }

  for (const detached of detachedBuckets.values()) {
    const verifyRecord = completedStages.findLast(
      (r) =>
        (r.step_index ?? -1) === detached.step &&
        tryResolveStage(workflow, r.stage)?.logical_task === "issue_verify",
    );
    const candidate: DetachedCleanupCandidate = {
      kind: "detached",
      worktree: detached.worktree,
      commit: detached.commit,
      ...(config?.baseBranch ? { baseBranch: config.baseBranch } : {}),
      ...(config?.deliveryTarget
        ? { deliveryTarget: config.deliveryTarget }
        : {}),
      ...(config?.baseRemote ? { baseRemote: config.baseRemote } : {}),
      ...(config?.pushRemote ? { pushRemote: config.pushRemote } : {}),
      ownershipEvidence: {
        rootIssueId,
        issue: detached.issueId,
        source: verifyRecord?.receipt_path ?? "orchestrator",
      },
      consumersFinished: true,
      verificationCompleted: true,
    };
    candidates.push(candidate);
  }

  return candidates;
}

interface CompletionEvaluation {
  blockingReasons: string[];
  reworkNeeded: boolean;
  cleanup?: CleanupInspection;
  gateDispositions?: GateDispositionsView;
  deliveryFacts?: DeliveryFacts;
}

export function evaluateCompletion(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages: readonly CompletionRecordView[];
  skippedStages?: readonly SkippedStageRecord[];
}): CompletionEvaluation {
  const { workflow, deliveryState, completedStages, skippedStages = [] } = params;
  const blockingReasons: string[] = [];
  const root = String(deliveryState.rootIssueId).trim();

  const unresolvedRework = new Map<
    string,
    { stage: string; issueId: string; stepIndex: number }
  >();

  for (const record of completedStages) {
    const def = tryResolveStage(workflow, record.stage);
    if (def && isAuxiliaryStage(def)) {
      continue;
    }
    const canonicalStage = def?.id ?? record.stage ?? "unknown";
    const issueId = String(record.issue_id ?? root).trim();
    const key = `${issueId}::${canonicalStage}`;
    const outcome = record.result?.outcome;
    const status = record.execution_status;

    if (outcome === "rework_needed") {
      unresolvedRework.set(key, {
        stage: canonicalStage,
        issueId,
        stepIndex: record.step_index ?? 0,
      });
    } else if (
      status === "succeeded" &&
      outcome !== "rework_needed" &&
      outcome !== "failed" &&
      outcome !== "blocked" &&
      outcome !== "out_of_scope"
    ) {
      unresolvedRework.delete(key);
    }
  }

  if (workflow.completion_policy === "issue_delivery") {
    for (const info of unresolvedRework.values()) {
      if (tryResolveStage(workflow, info.stage)?.logical_task !== "issue_land") {
        continue;
      }
      const evidence =
        deliveryState.sequence?.items.find(
          (item) => String(item.issue_id) === info.issueId,
        )?.no_change_evidence ??
        (info.issueId === root ? deliveryState.rootNoChangeEvidence : undefined);
      if (!evidence) continue;
      try {
        const work = validateNoChangeEvidence(
          workflow,
          completedStages,
          info.issueId,
          evidence,
        );
        if ((work.step_index ?? -1) > info.stepIndex) {
          unresolvedRework.delete(`${info.issueId}::${info.stage}`);
        }
      } catch {
        // Delivery checks below report invalid accepted evidence.
      }
    }
  }

  const reworkNeeded = unresolvedRework.size > 0;
  if (reworkNeeded) {
    for (const info of unresolvedRework.values()) {
      blockingReasons.push(
        `Cannot finish workflow: stage '${info.stage}' for issue '${info.issueId}' resulted in 'rework_needed', which has not been resolved by a subsequent successful business run.`,
      );
    }
  }

  if (workflow.completion_policy === "basic") {
    return { blockingReasons, reworkNeeded };
  }

  if (workflow.completion_policy === "issue_delivery") {
    const sequence = deliveryState.sequence;
    if (!sequence) {
      blockingReasons.push(
        "Cannot finish workflow: no delivery sequence exists.",
      );
    } else {
      if (!sequence.completed) {
        blockingReasons.push(
          "Cannot finish workflow: delivery sequence is not completed.",
        );
      }
      if (sequence.active_rework_issue_id) {
        blockingReasons.push(
          `Cannot finish workflow: active rework is in progress for issue '${sequence.active_rework_issue_id}'.`,
        );
      }
      for (const item of sequence.items) {
        try {
          validateItemDelivery(workflow, completedStages, item);
        } catch (error) {
          blockingReasons.push(
            `Cannot finish workflow: ${(error as Error).message}`,
          );
        }
      }
    }

    if (deliveryState.rootNoChangeEvidence) {
      try {
        validateNoChangeEvidence(
          workflow,
          completedStages,
          root,
          deliveryState.rootNoChangeEvidence,
        );
      } catch (error) {
        blockingReasons.push(
          `Cannot finish workflow: ${(error as Error).message}`,
        );
      }
    }

    if (deliveryState.rootLandingEvidence) {
      const rootRec = completedStages.find(
        (e) => e.dispatch_id === deliveryState.rootLandingEvidence!.dispatch_id,
      );
      if (!rootRec) {
        blockingReasons.push(
          `Cannot finish workflow: root accepted landing dispatch '${deliveryState.rootLandingEvidence.dispatch_id}' is missing from history.`,
        );
      } else {
        try {
          validateLandingRecord(
            workflow,
            rootRec,
            root,
            deliveryState.rootLandingEvidence.delivery_attempt,
          );
        } catch (err: unknown) {
          blockingReasons.push(
            `Cannot finish workflow: root landing evidence is invalid: ${(err as Error).message}`,
          );
        }
      }
    }

    const deliveryFacts = evaluateDeliveryFacts({
      workflow,
      deliveryState,
      completedStages,
    });
    const gateDispositions = evaluateGateDispositions({
      workflow,
      deliveryState,
      completedStages,
      skippedStages,
      facts: deliveryFacts,
    });

    const verification = checkRootVerification(workflow, completedStages, root);
    const isLegacy = hasLegacyFinalizationWorkflow(workflow);

    if (isLegacy) {
      if (verification.status === "missing") {
        blockingReasons.push(
          "Cannot finish workflow: verified root-level acceptance evidence (issue_verify) is missing.",
        );
      }
      if (verification.status === "stale") {
        blockingReasons.push(
          "Cannot finish workflow: intervening code changes or landing occurred after root verification; repeat verification is required.",
        );
      }

      const closureRecords = completedStages.filter((e) => {
        const def = tryResolveStage(workflow, e.stage);
        return (
          def &&
          isFinalizationStage(def) &&
          e.execution_status === "succeeded" &&
          e.result?.scope === "tree"
        );
      });

      const closure = closureRecords.at(-1);
      if (!closure) {
        blockingReasons.push(
          "Cannot finish workflow: verified issue-tree closure evidence is missing.",
        );
      } else {
        const defects = missingClosureEvidence(
          closure.result ?? {},
          root,
          sequence?.items ?? [],
          verification,
        );
        for (const defect of defects) {
          blockingReasons.push(
            `Cannot finish workflow: verified issue-tree closure evidence is missing or malformed: ${defect}`,
          );
        }
        if (defects.length === 0 && verification.status === "current") {
          const after = completedStages.slice(
            completedStages.indexOf(closure) + 1,
          );
          const cleanups = after.filter((record) => {
            const stage = tryResolveStage(workflow, record.stage);
            return stage && isCleanupStage(stage);
          });
          const cleanup = assessCleanup(
            closure,
            cleanups,
            cleanups.length !== after.length,
          );
          blockingReasons.push(...cleanup.blockingReasons);
          return {
            blockingReasons,
            reworkNeeded,
            cleanup: cleanup.inspection,
            gateDispositions,
            deliveryFacts,
          };
        }
      }

      return {
        blockingReasons,
        reworkNeeded,
        gateDispositions,
        deliveryFacts,
      };
    }

    // Modern v2.0.0 workflow gates (closure & cleanup run deterministically inside finish)
    if (!gateDispositions.issue_verify.resolved) {
      if (verification.status === "stale") {
        blockingReasons.push(
          "Cannot finish workflow: intervening code changes or landing occurred after root verification; repeat verification is required.",
        );
      } else {
        blockingReasons.push(
          "Cannot finish workflow: verified root-level acceptance evidence (issue_verify) is missing.",
        );
      }
    }

    const hasRefactorAuditStage = (workflow.stages ?? []).some(
      (s) => s.logical_task === "pipeline_refactor_audit",
    );
    if (hasRefactorAuditStage && !gateDispositions.refactor_audit.resolved) {
      blockingReasons.push(
        `Cannot finish workflow: pipeline refactor audit (pipeline_refactor_audit) has not been completed${gateDispositions.refactor_audit.status === "discretionary" ? " or skipped" : ""}.`,
      );
    }

    const hasResearchRecordStage = (workflow.stages ?? []).some(
      (s) => s.logical_task === "research_record",
    );
    if (hasResearchRecordStage && !gateDispositions.research_record.resolved) {
      blockingReasons.push(
        `Cannot finish workflow: research recording (research_record) has not been completed${gateDispositions.research_record.status === "discretionary" ? " or skipped" : ""}.`,
      );
    }

    return {
      blockingReasons,
      reworkNeeded,
      gateDispositions,
      deliveryFacts,
    };
  }

  throw new Error(
    `Cannot finish workflow: unsupported completion policy '${workflow.completion_policy}'.`,
  );
}

export function assertCanFinish(params: AssertCanFinishParams): void {
  const evalResult = evaluateCompletion({
    workflow: params.workflow,
    deliveryState: params.deliveryState,
    completedStages: params.completedStages ?? [],
    skippedStages: params.skippedStages ?? [],
  });

  if (evalResult.blockingReasons.length > 0) {
    throw new Error(evalResult.blockingReasons[0]);
  }
}

export function inspectDelivery(
  params: InspectDeliveryParams,
): DeliveryInspection {
  const {
    workflow,
    deliveryState,
    completedStages = [],
    skippedStages = [],
  } = params;

  if (!deliveryState || !deliveryState.rootIssueId) {
    throw new WorkflowIntegrityError(
      "DeliveryState is missing or lacks rootIssueId.",
    );
  }

  const rootIssueId = String(deliveryState.rootIssueId).trim();
  const sequence = deliveryState.sequence;

  if (sequence && !sequence.completed) {
    const curIdx = sequence.current_index;
    if (
      typeof curIdx !== "number" ||
      curIdx < 0 ||
      curIdx >= sequence.items.length
    ) {
      throw new WorkflowIntegrityError(
        `Invalid sequence cursor: current_index ${curIdx} is out of bounds for sequence of length ${sequence.items.length}.`,
      );
    }
  }

  if (sequence) {
    for (const item of sequence.items) {
      if (item.landed) {
        if (!item.land_dispatch_id) {
          throw new WorkflowIntegrityError(
            `Landed item '${item.issue_id}' lacks land_dispatch_id.`,
          );
        }
        const rec = completedStages.find(
          (e) => e.dispatch_id === item.land_dispatch_id,
        );
        if (!rec) {
          throw new WorkflowIntegrityError(
            `Dangling accepted landing dispatch '${item.land_dispatch_id}' for issue '${item.issue_id}' not found in completed stages.`,
          );
        }
        if (
          rec.issue_id != null &&
          String(rec.issue_id).trim() !== String(item.issue_id).trim()
        ) {
          throw new WorkflowIntegrityError(
            `Accepted landing dispatch '${item.land_dispatch_id}' issue '${rec.issue_id}' does not match item '${item.issue_id}'.`,
          );
        }
      }
    }
  }

  if (deliveryState.rootLandingEvidence) {
    const rec = completedStages.find(
      (e) => e.dispatch_id === deliveryState.rootLandingEvidence!.dispatch_id,
    );
    if (!rec) {
      throw new WorkflowIntegrityError(
        `Dangling accepted root landing dispatch '${deliveryState.rootLandingEvidence.dispatch_id}' not found in completed stages.`,
      );
    }
  }

  const currentIssueId = deliveryState.currentIssueId || rootIssueId;
  const activeReworkIssueId = sequence?.active_rework_issue_id ?? null;
  const sequenceCompleted = Boolean(sequence?.completed);

  let targetBudgets = deliveryState.rootBudgets;
  if (sequence?.items) {
    const item = sequence.items.find(
      (i) => String(i.issue_id) === String(currentIssueId),
    );
    if (item?.budgets) {
      targetBudgets = item.budgets;
    }
  }

  const budgets: TaskBudgetView = {
    delivery_attempts_used: targetBudgets.delivery_attempts_used ?? 0,
    delivery_attempts_max:
      typeof targetBudgets.delivery_attempts_max === "number"
        ? targetBudgets.delivery_attempts_max
        : 3,
    replans_used: targetBudgets.replans_used ?? 0,
    replans_max:
      typeof targetBudgets.replans_max === "number"
        ? targetBudgets.replans_max
        : 2,
    replans_by_stage: targetBudgets.replans_by_stage
      ? { ...targetBudgets.replans_by_stage }
      : undefined,
  };

  const evalResult = evaluateCompletion({
    workflow,
    deliveryState,
    completedStages,
    skippedStages,
  });

  return {
    currentIssueId,
    activeReworkIssueId,
    budgets,
    blockingReasons: evalResult.blockingReasons,
    reworkNeeded: evalResult.reworkNeeded,
    sequenceCompleted,
    canFinish: evalResult.blockingReasons.length === 0,
    ...(evalResult.cleanup ? { cleanup: evalResult.cleanup } : {}),
    ...(evalResult.gateDispositions
      ? { gateDispositions: evalResult.gateDispositions }
      : {}),
    ...(evalResult.deliveryFacts
      ? { deliveryFacts: evalResult.deliveryFacts }
      : {}),
  };
}
