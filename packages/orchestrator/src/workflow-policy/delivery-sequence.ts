import { isNonEmptyString } from "../protocol/index.js";
import { isValidCommitSha } from "../../../workspace/src/index.js";
import {
  allocatesDeliveryAttempt,
  allowsReworkIssue,
  DEFAULT_RECEIPT_TEMPLATE,
  isAuxiliaryStage,
  isContentChangingStage,
  isInitialPlanStage,
  isLandingStage,
  isReplanStage,
  resolveCanonicalStage,
  tryResolveStage,
  validateProviderOverride,
} from "./definition.js";
import {
  assertStageSkipAllowed,
  evaluateCompletion,
  isLandingInvalidatedBySubsequentWork,
  validateItemDelivery,
  validateLandingRecord,
  validateNoChangeWork,
} from "./evidence-and-completion.js";
import type {
  ApplyDeliveryDecisionParams,
  CompletionRecordView,
  DeliveryDecisionResult,
  DeliverySequence,
  DeliveryState,
  DispatchEvaluation,
  EnvironmentIntent,
  EvaluateDispatchParams,
  EvaluatedTask,
  IssueBudgets,
  PreparedWorkspaceRecord,
  SkippedStageRecord,
  WorkflowDefinition,
  WorkflowStage,
} from "./types.js";
import { WorkflowIntegrityError } from "./types.js";

export interface DeliveryDispatchResult {
  currentIssueId: string;
  attempt: number;
  deliveryAttempt: number;
  originatingStage?: string;
  budgets: {
    delivery_attempts_used: number;
    delivery_attempts_max: number;
    replans_used: number;
    replans_max: number;
    replans_by_stage?: Record<string, number>;
  };
  nextDeliveryState: DeliveryState;
}

function parsePositiveIntegerId(raw: unknown, label: string): string {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      throw new Error(`${label} must be a positive integer, got ${raw}.`);
    }
    return String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw new Error(`${label} must be a positive integer, got '${raw}'.`);
    }
    return trimmed;
  }
  throw new Error(`${label} must be a positive integer, got ${typeof raw}.`);
}

function validatePlanOrder(tasks: unknown[], rootIssueId?: string): string[] {
  if (!Array.isArray(tasks) || tasks.length < 2) {
    throw new Error(
      "Decomposed plan must contain an array of at least 2 tasks.",
    );
  }
  const rootStr = rootIssueId != null ? String(rootIssueId).trim() : null;
  const seen = new Set<string>();
  const parsedItems: Array<{ id: string; deps: string[] }> = [];

  for (let idx = 0; idx < tasks.length; idx++) {
    const item = tasks[idx];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Task at index ${idx} must be an object.`);
    }
    const t = item as Record<string, unknown>;
    const rawId =
      t.number !== undefined
        ? t.number
        : t.issue_id !== undefined
          ? t.issue_id
          : t.id;
    if (rawId === undefined || rawId === null) {
      throw new Error(`Task at index ${idx} is missing issue ID/number.`);
    }
    const id = parsePositiveIntegerId(rawId, `Task at index ${idx} issue ID`);
    if (rootStr !== null && id === rootStr) {
      throw new Error(`Task '${id}' cannot be the root issue ID.`);
    }
    if (seen.has(id)) {
      throw new Error(`Duplicate issue ID '${id}' in plan.`);
    }
    seen.add(id);

    let deps: string[] = [];
    const hasBlockedBy =
      t.blockedBy !== undefined || t.blocked_by !== undefined;
    if (hasBlockedBy) {
      const rawDeps = t.blockedBy !== undefined ? t.blockedBy : t.blocked_by;
      if (!Array.isArray(rawDeps)) {
        throw new Error(`Task '${id}' blockedBy must be an array.`);
      }
      deps = rawDeps.map((d, dIdx) =>
        parsePositiveIntegerId(d, `Task '${id}' dependency at index ${dIdx}`),
      );
    }
    parsedItems.push({ id, deps });
  }

  const resolved = new Set<string>();
  for (const { id, deps } of parsedItems) {
    for (const dep of deps) {
      if (dep === id) {
        throw new Error(`Task '${id}' cannot depend on itself.`);
      }
      if (!seen.has(dep)) {
        throw new Error(
          `Plan dependency violation: task '${id}' depends on unknown issue '${dep}' not declared in plan.`,
        );
      }
      if (!resolved.has(dep)) {
        throw new Error(
          `Plan dependency violation: task '${id}' depends on '${dep}', which does not precede it in the plan order.`,
        );
      }
    }
    resolved.add(id);
  }

  return parsedItems.map((item) => item.id);
}

/**
 * Child sequence creation inheriting replans_max and delivery_attempts_max from rootBudgets (F14).
 * Child usage starts strictly at 0.
 */
function makeDeliverySequence(
  ids: string[],
  rootBudgets: IssueBudgets,
  initialStage: string,
): DeliverySequence {
  const deliveryMax =
    typeof rootBudgets.delivery_attempts_max === "number"
      ? rootBudgets.delivery_attempts_max
      : 3;
  const replanMax =
    typeof rootBudgets.replans_max === "number"
      ? rootBudgets.replans_max
      : 2;

  return {
    items: ids.map((issue_id) => ({
      issue_id,
      stage: initialStage,
      status: "pending",
      budgets: {
        delivery_attempts_used: 0,
        delivery_attempts_max: deliveryMax,
        replans_used: 0,
        replans_max: replanMax,
        replans_by_stage: {},
      },
      landed: false,
    })),
    current_index: 0,
    completed: false,
  };
}

/**
 * Evaluates dispatch attempt and delivery state transitions for a task.
 */
export function calculateDeliveryDispatch(
  workflow: WorkflowDefinition,
  deliveryState: DeliveryState,
  stageDef: WorkflowStage,
  request: {
    attempt_intent?: "same" | "new";
    rework_issue?: string | null;
    originating_stage?: string;
  },
  completedStages?: readonly CompletionRecordView[],
): DeliveryDispatchResult {
  const nextDeliveryState: DeliveryState = structuredClone(deliveryState);
  const rootIssueId = String(nextDeliveryState.rootIssueId).trim();

  const isReplan = isReplanStage(stageDef);

  const designated =
    request.rework_issue != null && request.rework_issue.trim() !== ""
      ? String(request.rework_issue).trim()
      : null;

  let targetIssueId: string;

  if (designated !== null) {
    if (!allowsReworkIssue(stageDef)) {
      throw new Error(
        `Cannot target rework_issue '${designated}' on root-scoped stage '${stageDef.id}' (logical_task '${stageDef.logical_task}'). Omit 'rework_issue' when dispatching root-scoped stages.`,
      );
    }
    const inSequence = nextDeliveryState.sequence?.items?.find(
      (i) => String(i.issue_id) === designated,
    );
    const isRoot = designated === rootIssueId;

    if (!inSequence && !isRoot) {
      throw new Error(
        `Cannot attribute rework to issue '${designated}': issue not found in delivery sequence. Gaps that cannot be attributed to an existing issue must be routed to replanning; do not guess attribution or replace plan.`,
      );
    }

    if (
      nextDeliveryState.sequence?.active_rework_issue_id &&
      nextDeliveryState.sequence.active_rework_issue_id !== designated
    ) {
      throw new Error(
        `Cannot switch active rework from issue '${nextDeliveryState.sequence.active_rework_issue_id}' to '${designated}'.`,
      );
    }

    targetIssueId = designated;
  } else if (nextDeliveryState.sequence?.active_rework_issue_id) {
    targetIssueId = String(nextDeliveryState.sequence.active_rework_issue_id);
  } else if (
    nextDeliveryState.sequence &&
    !nextDeliveryState.sequence.completed
  ) {
    const curIdx = nextDeliveryState.sequence.current_index;
    if (
      typeof curIdx !== "number" ||
      curIdx < 0 ||
      curIdx >= nextDeliveryState.sequence.items.length
    ) {
      throw new WorkflowIntegrityError(
        `Invalid sequence current_index: ${curIdx}. Cursor is out of range for sequence of length ${nextDeliveryState.sequence.items.length}.`,
      );
    }
    const curItem = nextDeliveryState.sequence.items[curIdx];
    targetIssueId = String(curItem.issue_id);
  } else {
    targetIssueId = rootIssueId;
  }

  const isRootTarget = targetIssueId === rootIssueId;
  const sequenceItem = nextDeliveryState.sequence?.items.find(
    (item) => String(item.issue_id) === targetIssueId,
  );

  const targetItem = isRootTarget ? undefined : sequenceItem;

  if (!isRootTarget && !targetItem) {
    throw new WorkflowIntegrityError(
      `Target issue '${targetIssueId}' not found in delivery sequence.`,
    );
  }

  const targetBudgets: IssueBudgets = isRootTarget
    ? nextDeliveryState.rootBudgets
    : targetItem!.budgets;

  function resetTargetDelivery(): void {
    const item =
      stageDef.logical_task === "issue_work" ? sequenceItem : targetItem;
    if (item) {
      item.landed = false;
      delete item.landed_attempt;
      delete item.land_receipt_path;
      delete item.land_dispatch_id;
      delete item.no_change_evidence;
      item.status = "pending";
      item.stage = stageDef.id;
    }
    if (isRootTarget) {
      delete nextDeliveryState.rootLandingEvidence;
      if (stageDef.logical_task === "issue_work") {
        delete nextDeliveryState.rootNoChangeEvidence;
      }
    }
  }

  let attempt: number;
  let deliveryAttempt: number;
  let originStage: string | undefined;

  if (!allocatesDeliveryAttempt(stageDef) && request.attempt_intent === "new") {
    throw new Error(
      `Cannot start a new delivery attempt on non-content-changing stage '${stageDef.id}' (logical_task '${stageDef.logical_task}'). Omit 'attempt_intent' (or pass 'same'); only content-changing stages allocate delivery attempts.`,
    );
  }

  if (isReplan) {
    if (request.originating_stage && request.originating_stage.trim() !== "") {
      const originDef = resolveCanonicalStage(
        workflow,
        request.originating_stage,
      );
      originStage = originDef.id;
    } else {
      const candidates = (completedStages ?? []).filter((e) => {
        if (e.issue_id != null && String(e.issue_id).trim() !== targetIssueId) {
          return false;
        }
        try {
          const def = resolveCanonicalStage(workflow, e.stage ?? "");
          if (isAuxiliaryStage(def) || isReplanStage(def)) {
            return false;
          }
          return true;
        } catch {
          return false;
        }
      });

      const latestRecord = candidates.at(-1);
      if (!latestRecord || !latestRecord.stage) {
        throw new Error(
          `Cannot infer originating_stage for replan: no prior non-auxiliary, non-replan completion record found for issue '${targetIssueId}'. Please provide originating_stage explicitly.`,
        );
      }
      const originDef = resolveCanonicalStage(workflow, latestRecord.stage);
      originStage = originDef.id;
    }

    const originDef = resolveCanonicalStage(workflow, originStage);
    if (isReplanStage(originDef)) {
      throw new Error(
        `Replan stage '${originDef.id}' cannot be its own originating stage.`,
      );
    }

    const replanMax =
      typeof targetBudgets.replans_max === "number"
        ? targetBudgets.replans_max
        : 2;
    const byStage = (targetBudgets.replans_by_stage ??= {});
    const used = byStage[originStage] ?? 0;

    if (replanMax <= 0 || used >= replanMax) {
      throw new Error(
        `Budget exceeded: replans used (${used}) reached maximum (${replanMax}) for issue ${targetIssueId} and originating stage ${originStage}.`,
      );
    }

    byStage[originStage] = used + 1;
    targetBudgets.replans_used = (targetBudgets.replans_used ?? 0) + 1;

    attempt = used + 1;
    deliveryAttempt = targetBudgets.delivery_attempts_used || 1;
  } else if (!allocatesDeliveryAttempt(stageDef)) {
    const revisitsNoChangeDelivery =
      stageDef.logical_task === "issue_land" &&
      Boolean(
        sequenceItem?.no_change_evidence ||
          (isRootTarget && nextDeliveryState.rootNoChangeEvidence),
      );
    if (
      stageDef.logical_task === "issue_land" &&
      (targetItem?.landed ||
        (isRootTarget && Boolean(nextDeliveryState.rootLandingEvidence)) ||
        revisitsNoChangeDelivery)
    ) {
      throw new Error(
        `Issue '${targetIssueId}' already has accepted delivery evidence. Modifying a delivered issue requires attempt_intent: 'new'.`,
      );
    }

    if (isLandingStage(stageDef) && targetItem) {
      targetItem.stage = stageDef.id;
      if (!nextDeliveryState.sequence?.active_rework_issue_id) {
        targetItem.status = "pending";
      }
    }

    const used = targetBudgets.delivery_attempts_used ?? 0;
    attempt = Math.max(1, used);
    deliveryAttempt = used;
  } else {
    const isExplicitRework = designated !== null;
    const isActiveRework = Boolean(
      nextDeliveryState.sequence?.active_rework_issue_id,
    );
    const isFirstStartingRework =
      isExplicitRework &&
      nextDeliveryState.sequence?.active_rework_issue_id !== designated;

    const max =
      typeof targetBudgets.delivery_attempts_max === "number"
        ? targetBudgets.delivery_attempts_max
        : 3;

    if (isFirstStartingRework) {
      if (request.attempt_intent !== "new") {
        throw new Error(
          `Starting rework on issue '${designated}' requires attempt_intent: 'new'.`,
        );
      }
      const used = targetBudgets.delivery_attempts_used ?? 0;
      if (used >= max) {
        throw new Error(
          `Budget exceeded: delivery attempts used (${used}) reached maximum (${max}) for issue ${targetIssueId}.`,
        );
      }
      targetBudgets.delivery_attempts_used = used + 1;
      if (nextDeliveryState.sequence) {
        nextDeliveryState.sequence.active_rework_issue_id = targetIssueId;
      }
      resetTargetDelivery();
      deliveryAttempt = targetBudgets.delivery_attempts_used;
      attempt = deliveryAttempt;
    } else if (isActiveRework) {
      if (request.attempt_intent === "new") {
        const used = targetBudgets.delivery_attempts_used ?? 0;
        if (used >= max) {
          throw new Error(
            `Budget exceeded: delivery attempts used (${used}) reached maximum (${max}) for issue ${targetIssueId}.`,
          );
        }
        targetBudgets.delivery_attempts_used = used + 1;
        resetTargetDelivery();
        deliveryAttempt = targetBudgets.delivery_attempts_used;
        attempt = deliveryAttempt;
      } else {
        deliveryAttempt = targetBudgets.delivery_attempts_used;
        attempt = deliveryAttempt;
        if (targetItem) {
          targetItem.stage = stageDef.id;
        }
      }
    } else {
      const revisitsNoChangeDelivery =
        stageDef.logical_task === "issue_work" &&
        Boolean(
          sequenceItem?.no_change_evidence ||
            (isRootTarget && nextDeliveryState.rootNoChangeEvidence),
        );
      if (
        (targetItem?.landed || revisitsNoChangeDelivery) &&
        request.attempt_intent !== "new"
      ) {
        throw new Error(
          `Issue '${targetIssueId}' already has accepted delivery evidence. Modifying a delivered issue requires attempt_intent: 'new'.`,
        );
      }

      const used = targetBudgets.delivery_attempts_used ?? 0;
      if (used === 0) {
        if (max <= 0) {
          throw new Error(
            `Budget exceeded: delivery attempts max (${max}) is exhausted for issue ${targetIssueId}.`,
          );
        }
        targetBudgets.delivery_attempts_used = 1;
        deliveryAttempt = 1;
        attempt = 1;
        if (targetItem) {
          targetItem.stage = stageDef.id;
          targetItem.status = "pending";
        }
      } else if (request.attempt_intent === "new") {
        if (used >= max) {
          throw new Error(
            `Budget exceeded: delivery attempts used (${used}) reached maximum (${max}) for issue ${targetIssueId}.`,
          );
        }
        targetBudgets.delivery_attempts_used = used + 1;
        deliveryAttempt = targetBudgets.delivery_attempts_used;
        attempt = deliveryAttempt;
        resetTargetDelivery();
        if (
          nextDeliveryState.sequence?.completed &&
          stageDef.logical_task === "issue_work"
        ) {
          nextDeliveryState.sequence.active_rework_issue_id = targetIssueId;
        }
      } else {
        deliveryAttempt = used;
        attempt = used;
        if (targetItem) {
          targetItem.stage = stageDef.id;
          targetItem.status = "pending";
        }
      }
    }
  }

  if (
    targetIssueId === rootIssueId &&
    nextDeliveryState.sequence?.items?.length === 1 &&
    nextDeliveryState.sequence.items[0].issue_id === rootIssueId
  ) {
    nextDeliveryState.sequence.items[0].budgets = structuredClone(
      nextDeliveryState.rootBudgets,
    );
  }

  nextDeliveryState.currentIssueId = targetIssueId;

  return {
    currentIssueId: targetIssueId,
    attempt,
    deliveryAttempt,
    originatingStage: isReplan ? originStage : undefined,
    budgets: {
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
    },
    nextDeliveryState,
  };
}

function findLatestCommitForIssue(
  workflow: WorkflowDefinition,
  completedStages: readonly CompletionRecordView[],
  issueId: string,
  logicalTask: string,
  minStepIndex: number,
): string | undefined {
  const match = completedStages.findLast((record) => {
    if ((record.step_index ?? -1) < minStepIndex) return false;
    if (String(record.issue_id ?? "").trim() !== issueId) return false;
    const def = tryResolveStage(workflow, record.stage);
    if (def?.logical_task !== logicalTask) return false;
    const commit = record.result?.commit;
    return isNonEmptyString(commit) && isValidCommitSha(commit);
  });
  const commit = match?.result?.commit;
  return isNonEmptyString(commit) ? commit.trim() : undefined;
}

export function resolveIntegratedCommit(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages?: readonly CompletionRecordView[];
}): string | undefined {
  const { workflow, deliveryState, completedStages = [] } = params;
  let bestStep = -1;
  let bestCommit: string | undefined;

  for (const record of completedStages) {
    const def = tryResolveStage(workflow, record.stage);
    const rawMergedCommit = record.result?.mergedCommit;
    if (
      def &&
      isLandingStage(def) &&
      record.execution_status === "succeeded" &&
      record.result?.outcome === "landed" &&
      isNonEmptyString(rawMergedCommit)
    ) {
      const candidateSha = String(rawMergedCommit).trim();
      if (!isValidCommitSha(candidateSha)) continue;
      const step = record.step_index ?? -1;
      if (step >= bestStep) {
        bestStep = step;
        bestCommit = candidateSha.toLowerCase();
      }
    }
  }

  const noChangeList = [
    ...(deliveryState.sequence?.items
      .map((item) => item.no_change_evidence)
      .filter(Boolean) ?? []),
    ...(deliveryState.rootNoChangeEvidence
      ? [deliveryState.rootNoChangeEvidence]
      : []),
  ];
  for (const nc of noChangeList) {
    if (!nc || !isNonEmptyString(nc.base_commit)) continue;
    const candidateSha = nc.base_commit.trim();
    if (!isValidCommitSha(candidateSha)) continue;
    const ncRecord = completedStages.find(
      (r) => r.dispatch_id === nc.dispatch_id,
    );
    const step = ncRecord?.step_index ?? 0;
    if (step >= bestStep) {
      bestStep = step;
      bestCommit = candidateSha.toLowerCase();
    }
  }

  return bestCommit;
}

export function computeEnvironmentIntent(params: {
  workflow: WorkflowDefinition;
  stageDef: WorkflowStage;
  deliveryStateBefore: DeliveryState;
  deliveryResult: DeliveryDispatchResult;
  request: {
    commit?: string | null;
    parameters?: Record<string, unknown>;
  };
  completedStages?: readonly CompletionRecordView[];
  preparedWorkspaces?: readonly PreparedWorkspaceRecord[];
  context?: {
    branch?: string | null;
    commit?: string | null;
    worktree?: string;
  };
}): EnvironmentIntent {
  const {
    workflow,
    stageDef,
    deliveryStateBefore,
    deliveryResult,
    request,
    completedStages = [],
    preparedWorkspaces = [],
    context,
  } = params;
  const task = stageDef.logical_task;
  const issueId = deliveryResult.currentIssueId;
  const rootIssueId = String(deliveryStateBefore.rootIssueId).trim();

  if (
    task === "issue_plan" ||
    task === "scope_replan" ||
    task === "pipeline_refactor_audit" ||
    task === "research_record"
  ) {
    const minIntegratedCommit = resolveIntegratedCommit({
      workflow,
      deliveryState: deliveryStateBefore,
      completedStages,
    });
    return {
      kind: "primary_checkout",
      ...(minIntegratedCommit ? { minIntegratedCommit } : {}),
    };
  }

  if (task === "issue_verify") {
    const targetHead =
      (isNonEmptyString(request.commit) ? request.commit.trim() : undefined) ??
      resolveIntegratedCommit({
        workflow,
        deliveryState: deliveryStateBefore,
        completedStages,
      }) ??
      (isNonEmptyString(context?.commit) ? context.commit.trim() : undefined);

    const rawWorktree = request.parameters?.worktree;
    const worktree = isNonEmptyString(rawWorktree)
      ? rawWorktree.trim()
      : undefined;

    return {
      kind: "detached_commit",
      ...(targetHead ? { commit: targetHead } : {}),
      ...(worktree ? { worktree } : {}),
    };
  }

  if (task === "pipeline_refactor_execute") {
    return {
      kind: "fresh_feature_branch",
      issueId,
      branch: `refactor-issue-${issueId}-try-${deliveryResult.attempt}`,
    };
  }

  if (task === "pipeline_refactor_redeliver") {
    const latestRefactorPrep = preparedWorkspaces.findLast(
      (prep) =>
        (prep.kind === "fresh_feature_branch" ||
          prep.kind === "reuse_unmerged_feature") &&
        Boolean(prep.branch) &&
        (prep.branch!.startsWith("refactor-") ||
          tryResolveStage(workflow, prep.stage)?.logical_task ===
            "pipeline_refactor_execute"),
    );
    const branch =
      latestRefactorPrep?.branch ??
      (isNonEmptyString(context?.branch) ? context.branch.trim() : undefined) ??
      `refactor-issue-${issueId}-try-${Math.max(1, deliveryResult.deliveryAttempt)}`;
    const expectedHead =
      findLatestCommitForIssue(
        workflow,
        completedStages,
        issueId,
        "pipeline_refactor_execute",
        latestRefactorPrep?.step_index ?? -1,
      ) ??
      latestRefactorPrep?.commit ??
      (isNonEmptyString(context?.commit) ? context.commit.trim() : undefined);

    return {
      kind: "reuse_unmerged_feature",
      issueId,
      branch,
      ...(expectedHead ? { expectedHead } : {}),
    };
  }

  if (task === "issue_land") {
    const latestFeaturePrep = preparedWorkspaces.findLast(
      (prep) =>
        prep.issue_id === issueId &&
        (prep.kind === "fresh_feature_branch" ||
          prep.kind === "reuse_unmerged_feature") &&
        Boolean(prep.branch) &&
        !prep.branch!.startsWith("refactor-"),
    );
    const branch =
      latestFeaturePrep?.branch ??
      (isNonEmptyString(context?.branch) ? context.branch.trim() : undefined) ??
      `issue-${issueId}`;
    const expectedHead =
      findLatestCommitForIssue(
        workflow,
        completedStages,
        issueId,
        "issue_work",
        latestFeaturePrep?.step_index ?? -1,
      ) ??
      latestFeaturePrep?.commit ??
      (isNonEmptyString(context?.commit) ? context.commit.trim() : undefined);

    return {
      kind: "reuse_unmerged_feature",
      issueId,
      branch,
      ...(expectedHead ? { expectedHead } : {}),
    };
  }

  if (task === "issue_work" || isContentChangingStage(stageDef)) {
    const isRootTarget = issueId === rootIssueId;
    const itemBefore = deliveryStateBefore.sequence?.items.find(
      (i) => String(i.issue_id) === issueId,
    );
    const hadAcceptedDeliveryBefore = Boolean(
      itemBefore?.landed ||
        itemBefore?.no_change_evidence ||
        (isRootTarget &&
          (deliveryStateBefore.rootLandingEvidence ||
            deliveryStateBefore.rootNoChangeEvidence)),
    );

    const latestFeaturePrep = preparedWorkspaces.findLast(
      (prep) =>
        prep.issue_id === issueId &&
        (prep.kind === "fresh_feature_branch" ||
          prep.kind === "reuse_unmerged_feature") &&
        Boolean(prep.branch) &&
        !prep.branch!.startsWith("refactor-"),
    );

    const wasLandedAfterPrep = Boolean(
      latestFeaturePrep &&
        completedStages.some((r) => {
          if ((r.step_index ?? -1) <= latestFeaturePrep.step_index) {
            return false;
          }
          if (String(r.issue_id ?? rootIssueId).trim() !== issueId) {
            return false;
          }
          const def = tryResolveStage(workflow, r.stage);
          return (
            def?.logical_task === "issue_land" &&
            r.execution_status === "succeeded" &&
            r.result?.outcome === "landed" &&
            r.result?.merged === true
          );
        }),
    );

    if (
      latestFeaturePrep &&
      !hadAcceptedDeliveryBefore &&
      !wasLandedAfterPrep
    ) {
      const expectedHead =
        findLatestCommitForIssue(
          workflow,
          completedStages,
          issueId,
          "issue_work",
          latestFeaturePrep.step_index,
        ) ?? latestFeaturePrep.commit;
      return {
        kind: "reuse_unmerged_feature",
        issueId,
        branch: latestFeaturePrep.branch!,
        ...(expectedHead ? { expectedHead } : {}),
      };
    }

    const isPostMergeRework =
      hadAcceptedDeliveryBefore ||
      wasLandedAfterPrep ||
      Boolean(
        deliveryStateBefore.sequence?.active_rework_issue_id === issueId &&
          !latestFeaturePrep,
      );

    const branch = isPostMergeRework
      ? `issue-${issueId}-rework-${deliveryResult.deliveryAttempt}`
      : `issue-${issueId}`;

    return {
      kind: "fresh_feature_branch",
      issueId,
      branch,
    };
  }

  const minIntegratedCommit = resolveIntegratedCommit({
    workflow,
    deliveryState: deliveryStateBefore,
    completedStages,
  });
  return {
    kind: "primary_checkout",
    ...(minIntegratedCommit ? { minIntegratedCommit } : {}),
  };
}

const PROTECTED_RUN_KEYS = [
  "delivery_target",
  "base_remote",
  "push_remote",
  "worktree_container",
] as const;

function validateAndResolveProtectedParams(
  environmentDefaults?: Record<string, unknown>,
  stageParameters?: Record<string, unknown>,
  stageConfigs?: Record<string, unknown>,
  requestParameters?: Record<string, unknown>,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};

  const sources: Array<{ name: string; params?: Record<string, unknown> }> = [
    { name: "environmentDefaults", params: environmentDefaults },
    { name: "stage parameters", params: stageParameters },
    { name: "stage configs", params: stageConfigs },
    { name: "request parameters", params: requestParameters },
  ];

  for (const key of PROTECTED_RUN_KEYS) {
    let establishedSource: string | undefined;
    let establishedValue: unknown;

    for (const source of sources) {
      if (!source.params || !(key in source.params)) {
        continue;
      }
      const val = source.params[key];
      if (val === undefined) {
        continue;
      }
      if (val === null) {
        throw new Error(
          `Protected parameter '${key}' in ${source.name} cannot be null.`,
        );
      }
      if (typeof val === "string" && val.trim() === "") {
        throw new Error(
          `Protected parameter '${key}' in ${source.name} cannot be empty string.`,
        );
      }

      if (establishedSource !== undefined) {
        if (establishedValue !== val) {
          throw new Error(
            `Conflicting parameter '${key}': ${source.name} specified '${JSON.stringify(val)}', but ${establishedSource} specified '${JSON.stringify(establishedValue)}'.`,
          );
        }
      } else {
        establishedSource = source.name;
        establishedValue = val;
      }
    }

    if (establishedValue !== undefined) {
      resolved[key] = establishedValue;
    }
  }

  return resolved;
}

/**
 * Pure domain evaluation for task dispatch.
 */
export function evaluateDispatch(
  params: EvaluateDispatchParams,
): DispatchEvaluation {
  const {
    workflow,
    deliveryState,
    request,
    environmentDefaults,
    completedStages,
    preparedWorkspaces,
    context,
  } = params;

  const stageDef = resolveCanonicalStage(workflow, request.stage);
  const resolvedProvider = validateProviderOverride(stageDef, request.provider);

  if (request.scope === null) {
    throw new Error("Dispatch request 'scope' cannot be null.");
  }
  let resolvedScope: string;
  if (request.scope !== undefined) {
    if (typeof request.scope !== "string") {
      throw new Error("Dispatch request 'scope' must be a string.");
    }
    resolvedScope = request.scope;
  } else {
    resolvedScope = stageDef.scope ?? "";
  }

  if (request.receipt_template === null) {
    throw new Error("Dispatch request 'receipt_template' cannot be null.");
  }
  let resolvedReceiptTemplate: string;
  if (request.receipt_template !== undefined) {
    if (
      typeof request.receipt_template !== "string" ||
      !request.receipt_template.trim()
    ) {
      throw new Error(
        "Dispatch request 'receipt_template' cannot be empty string.",
      );
    }
    resolvedReceiptTemplate = request.receipt_template.trim();
  } else {
    resolvedReceiptTemplate =
      stageDef.receipt_template ||
      stageDef.template ||
      DEFAULT_RECEIPT_TEMPLATE;
  }

  const protectedParams = validateAndResolveProtectedParams(
    environmentDefaults,
    stageDef.parameters,
    stageDef.configs,
    request.parameters,
  );

  const rawMerged: Record<string, unknown> = {};
  if (environmentDefaults) {
    for (const [key, value] of Object.entries(environmentDefaults)) {
      if (value !== undefined) {
        rawMerged[key] = value;
      }
    }
  }
  if (stageDef.parameters) {
    for (const [key, value] of Object.entries(stageDef.parameters)) {
      rawMerged[key] = value;
    }
  }
  if (stageDef.configs) {
    for (const [key, value] of Object.entries(stageDef.configs)) {
      rawMerged[key] = value;
    }
  }
  if (request.parameters) {
    for (const [key, value] of Object.entries(request.parameters)) {
      rawMerged[key] = value;
    }
  }
  for (const [key, value] of Object.entries(protectedParams)) {
    rawMerged[key] = value;
  }

  const explicitRequestOrigin = request.originating_stage;
  const explicitParamOrigin = request.parameters?.originating_stage as
    | string
    | undefined;

  let canonicalOriginating: string | undefined;

  if (explicitRequestOrigin && explicitParamOrigin) {
    const originFromReq = resolveCanonicalStage(workflow, explicitRequestOrigin);
    const originFromParam = resolveCanonicalStage(workflow, explicitParamOrigin);
    if (originFromReq.id !== originFromParam.id) {
      throw new Error(
        `Conflicting originating_stage: request specified '${explicitRequestOrigin}' (${originFromReq.id}), but parameters specified '${explicitParamOrigin}' (${originFromParam.id}).`,
      );
    }
    canonicalOriginating = originFromReq.id;
  } else if (explicitRequestOrigin) {
    canonicalOriginating = resolveCanonicalStage(
      workflow,
      explicitRequestOrigin,
    ).id;
  } else if (explicitParamOrigin) {
    canonicalOriginating = resolveCanonicalStage(
      workflow,
      explicitParamOrigin,
    ).id;
  }

  if (canonicalOriginating) {
    const originDef = resolveCanonicalStage(workflow, canonicalOriginating);
    if (isReplanStage(originDef)) {
      throw new Error(
        `Invalid originating_stage '${canonicalOriginating}': replan stage cannot originate from another replan stage.`,
      );
    }
  }

  const deliveryResult = calculateDeliveryDispatch(
    workflow,
    deliveryState,
    stageDef,
    {
      attempt_intent: request.attempt_intent,
      rework_issue: request.rework_issue,
      originating_stage: canonicalOriginating,
    },
    completedStages,
  );

  const finalOriginatingStage =
    deliveryResult.originatingStage ?? canonicalOriginating;

  if (finalOriginatingStage) {
    rawMerged.originating_stage = finalOriginatingStage;
  }

  const environmentIntent = computeEnvironmentIntent({
    workflow,
    stageDef,
    deliveryStateBefore: deliveryState,
    deliveryResult,
    request: {
      commit: request.commit,
      parameters: request.parameters,
    },
    completedStages,
    preparedWorkspaces,
    context,
  });

  const mergedParameters = structuredClone(rawMerged);

  const task: EvaluatedTask = {
    stage: stageDef.id,
    logicalTask: stageDef.logical_task,
    provider: resolvedProvider,
    auxiliary: isAuxiliaryStage(stageDef),
    replan: isReplanStage(stageDef),
    issueId: deliveryResult.currentIssueId,
    attempt: deliveryResult.attempt,
    deliveryAttempt: deliveryResult.deliveryAttempt,
    originatingStage: finalOriginatingStage,
    receiptTemplate: resolvedReceiptTemplate,
    scope: resolvedScope,
    parameters: mergedParameters,
    budgets: deliveryResult.budgets,
    environmentIntent,
  };

  return {
    task,
    nextDeliveryState: deliveryResult.nextDeliveryState,
  };
}

function validateDecisionSkips(params: {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages: readonly CompletionRecordView[];
  skipStages: readonly string[] | undefined;
  existingSkippedStages: readonly SkippedStageRecord[];
  reason: string;
}): {
  decisionSkippedIds: Set<string>;
  effectiveSkippedStages: SkippedStageRecord[];
} {
  const decisionSkippedIds = new Set<string>();
  const effectiveSkippedStages = [...params.existingSkippedStages];
  const afterStepIndex = Math.max(
    -1,
    ...params.completedStages.map((entry) => entry.step_index ?? -1),
  );
  for (const stageRef of params.skipStages ?? []) {
    const validated = assertStageSkipAllowed(
      params.workflow,
      params.deliveryState,
      params.completedStages,
      stageRef,
      params.reason,
      effectiveSkippedStages,
    );
    decisionSkippedIds.add(validated.stage);
    effectiveSkippedStages.push({
      stage: validated.stage,
      logical_task: validated.logical_task,
      reason: params.reason,
      after_step_index: afterStepIndex,
      timestamp: "",
    });
  }
  return { decisionSkippedIds, effectiveSkippedStages };
}

/**
 * Applies a delivery decision atomically.
 * Returns nextDeliveryState and optional nextStage.
 */
export function applyDeliveryDecision(
  params: ApplyDeliveryDecisionParams,
): DeliveryDecisionResult {
  const { workflow, deliveryState, decision, completedStages, skippedStages } =
    params;

  if (decision.kind === "accept_plan") {
    if (workflow.completion_policy === "basic") {
      throw new Error(
        "Cannot accept plan: completion policy 'basic' does not support plan acceptance.",
      );
    }
    if (deliveryState.sequence) {
      throw new Error("Cannot accept plan: delivery sequence already exists.");
    }
    if (
      !decision.nextStage ||
      typeof decision.nextStage !== "string" ||
      !decision.nextStage.trim()
    ) {
      throw new Error(
        "Plan acceptance requires an explicit non-empty 'nextStage'.",
      );
    }
    const nextStageDef = resolveCanonicalStage(workflow, decision.nextStage);
    const initialStage = nextStageDef.id;

    const record = (completedStages ?? []).find(
      (e) => e.dispatch_id === decision.planDispatchId,
    );
    if (!record) {
      throw new Error(
        `Planning dispatch '${decision.planDispatchId}' not found in completed stages.`,
      );
    }

    const rootIssueId = String(deliveryState.rootIssueId).trim();
    if (
      record.issue_id != null &&
      String(record.issue_id).trim() !== rootIssueId
    ) {
      throw new Error(
        `Planning dispatch '${decision.planDispatchId}' belongs to issue '${record.issue_id}', expected root issue '${rootIssueId}'.`,
      );
    }

    if (record.execution_status !== "succeeded") {
      throw new Error(
        `Planning dispatch '${decision.planDispatchId}' execution status is '${record.execution_status}', expected 'succeeded'.`,
      );
    }

    const planStageDef = resolveCanonicalStage(
      workflow,
      record.stage ?? "stage_1_plan",
    );
    if (!isInitialPlanStage(planStageDef)) {
      throw new Error(
        `Stage '${planStageDef.id}' is not an initial planning stage.`,
      );
    }

    const result = record.result ?? {};
    const outcome = result.outcome;
    if (outcome !== "direct" && outcome !== "decomposed") {
      throw new Error(
        `Planning outcome must be 'direct' or 'decomposed', got '${JSON.stringify(outcome)}'.`,
      );
    }

    const planStep = record.step_index ?? -1;
    const subsequentNonAux = (completedStages ?? []).find((e) => {
      if ((e.step_index ?? -1) <= planStep) return false;
      try {
        const def = resolveCanonicalStage(workflow, e.stage ?? "");
        return !isAuxiliaryStage(def);
      } catch {
        return true;
      }
    });
    if (subsequentNonAux) {
      throw new Error(
        `Planning dispatch '${decision.planDispatchId}' invalidated by subsequent execution at step ${subsequentNonAux.step_index}.`,
      );
    }

    let deliverySequence: DeliverySequence;
    let currentIssueId: string;
    const nextRootBudgets: IssueBudgets = structuredClone(
      deliveryState.rootBudgets,
    );

    if (outcome === "direct") {
      const planObj = result.plan as Record<string, unknown> | undefined;
      const directTasks =
        planObj?.tasks ??
        (Array.isArray(result.plan) ? result.plan : undefined) ??
        result.tasks;
      if (Array.isArray(directTasks) && directTasks.length > 0) {
        throw new Error("Direct planning outcome cannot contain tasks.");
      }

      deliverySequence = makeDeliverySequence(
        [rootIssueId],
        nextRootBudgets,
        initialStage,
      );
      const rootItem = deliverySequence.items[0];
      rootItem.budgets.delivery_attempts_used = 0;
      rootItem.budgets.delivery_attempts_max =
        nextRootBudgets.delivery_attempts_max ?? 3;
      rootItem.budgets.replans_used = nextRootBudgets.replans_used ?? 0;
      rootItem.budgets.replans_max =
        typeof nextRootBudgets.replans_max === "number"
          ? nextRootBudgets.replans_max
          : 2;
      if (nextRootBudgets.replans_by_stage) {
        rootItem.budgets.replans_by_stage = structuredClone(
          nextRootBudgets.replans_by_stage,
        );
      }
      nextRootBudgets.delivery_attempts_used = 0;
      currentIssueId = rootIssueId;
      deliverySequence.current_index = 0;
      deliverySequence.completed = false;
    } else {
      const planObj = result.plan;
      if (!planObj || typeof planObj !== "object" || Array.isArray(planObj)) {
        throw new Error(
          "Decomposed planning result must contain a 'plan' object.",
        );
      }
      const rawTasks = (planObj as Record<string, unknown>).tasks;
      if (!Array.isArray(rawTasks) || rawTasks.length < 2) {
        throw new Error(
          "Decomposed plan must contain an array of at least 2 tasks.",
        );
      }

      const taskIds = validatePlanOrder(rawTasks, rootIssueId);
      deliverySequence = makeDeliverySequence(
        taskIds,
        nextRootBudgets,
        initialStage,
      );
      nextRootBudgets.delivery_attempts_used = 0;
      currentIssueId = taskIds[0];
      deliverySequence.current_index = 0;
      deliverySequence.completed = false;
    }

    return {
      nextDeliveryState: {
        rootIssueId,
        currentIssueId,
        rootBudgets: nextRootBudgets,
        sequence: deliverySequence,
        rootLandingEvidence: deliveryState.rootLandingEvidence,
      },
      nextStage: initialStage,
    };
  }

  if (decision.kind === "accept_delivery") {
    if (workflow.completion_policy !== "issue_delivery") {
      throw new Error(
        "Delivery acceptance requires the issue_delivery completion policy.",
      );
    }
    const next = structuredClone(deliveryState);
    const rootIssueId = String(next.rootIssueId).trim();
    const sequence = next.sequence;
    if (!sequence) {
      throw new Error("Cannot accept delivery: no delivery sequence exists.");
    }
    if (!sequence.completed) {
      const curIdx = sequence.current_index;
      if (
        typeof curIdx !== "number" ||
        curIdx < 0 ||
        curIdx >= sequence.items.length
      ) {
        throw new WorkflowIntegrityError(
          `Invalid sequence current_index: ${curIdx}. Cursor is out of range for sequence of length ${sequence.items.length}.`,
        );
      }
    }

    const wasCompletedBefore = Boolean(sequence.completed);
    const wasRework = Boolean(sequence.active_rework_issue_id);

    if (decision.mode === "landed") {
      const dispatchId = String(decision.dispatchId).trim();
      const record = (completedStages ?? []).find(
        (e) => e.dispatch_id === dispatchId,
      );
      if (!record) {
        throw new Error(
          `Landing dispatch '${dispatchId}' not found in completed stages.`,
        );
      }
      if (
        record.issue_id == null ||
        !isNonEmptyString(String(record.issue_id))
      ) {
        throw new Error(
          `Landing dispatch '${dispatchId}' lacks issue_id; use a completed record that carries issue_id.`,
        );
      }
      const issueId = String(record.issue_id).trim();
      const stageDef = resolveCanonicalStage(
        workflow,
        record.stage ?? "stage_2_land",
      );
      if (stageDef.logical_task !== "issue_land") {
        throw new Error(
          `Landing settlement dispatch '${dispatchId}' must be an 'issue_land' stage, got '${stageDef.logical_task}' ('${stageDef.id}'). Use --next-stage for '${stageDef.id}'.`,
        );
      }

      const item = sequence.items.find(
        (i) => String(i.issue_id) === issueId,
      );
      const isRoot = issueId === rootIssueId;
      if (!item && !isRoot) {
        throw new Error(
          `Cannot mark issue '${issueId}' landed: issue not found in delivery sequence.`,
        );
      }
      if (
        sequence.active_rework_issue_id
          ? sequence.active_rework_issue_id !== issueId
          : sequence.completed ||
            sequence.items[sequence.current_index] !== item ||
            !item
      ) {
        throw new Error(
          `Landing acceptance requires the current delivery item or active rework issue, got '${issueId}'.`,
        );
      }

      const currentAttempt = item
        ? (item.budgets?.delivery_attempts_used ?? 1)
        : (next.rootBudgets.delivery_attempts_used ?? 1);

      const validated = validateLandingRecord(
        workflow,
        record,
        issueId,
        currentAttempt,
      );
      const invalidated = isLandingInvalidatedBySubsequentWork(
        workflow,
        completedStages ?? [],
        record,
        issueId,
        currentAttempt,
      );
      if (invalidated) {
        throw new Error(
          `Landing dispatch '${dispatchId}' has been invalidated by subsequent work at step ${invalidated.step_index}.`,
        );
      }

      if (
        item?.no_change_evidence ||
        (isRoot && next.rootNoChangeEvidence)
      ) {
        throw new Error(
          `Issue '${issueId}' already has accepted no-change evidence.`,
        );
      }
      if (item) {
        if (item.landed) {
          if (item.land_dispatch_id !== dispatchId) {
            throw new Error(
              `Issue '${issueId}' is already landed by dispatch '${String(item.land_dispatch_id)}'; refusing different landing evidence from dispatch '${dispatchId}'.`,
            );
          }
        } else {
          item.landed = true;
          item.status = "landed";
          item.stage = "landed";
          item.land_dispatch_id = dispatchId;
          item.land_receipt_path = validated.receiptPath;
          item.landed_attempt = currentAttempt;
        }
      }
      if (isRoot) {
        next.rootLandingEvidence = {
          dispatch_id: dispatchId,
          receipt_path: validated.receiptPath,
          delivery_attempt: currentAttempt,
        };
      }
      if (sequence.active_rework_issue_id === issueId) {
        sequence.active_rework_issue_id = null;
      }
    } else {
      const dispatchId = String(decision.dispatchId).trim();
      const issueId = String(next.currentIssueId).trim();
      const item = sequence.items.find(
        (entry) => String(entry.issue_id) === issueId,
      );
      if (
        sequence.active_rework_issue_id
          ? sequence.active_rework_issue_id !== issueId
          : sequence.completed ||
            sequence.items[sequence.current_index] !== item ||
            !item
      ) {
        throw new Error(
          `No-change acceptance requires the current delivery item or active rework issue, got '${issueId}'.`,
        );
      }
      if (
        item?.landed ||
        item?.no_change_evidence ||
        (issueId === rootIssueId &&
          (next.rootLandingEvidence || next.rootNoChangeEvidence))
      ) {
        throw new Error(
          `Issue '${issueId}' already has accepted delivery evidence.`,
        );
      }

      const record = (completedStages ?? []).findLast((entry) => {
        if (entry.issue_id !== issueId) return false;
        const stage = resolveCanonicalStage(workflow, entry.stage ?? "");
        return !isAuxiliaryStage(stage);
      });
      const budgets =
        issueId === rootIssueId ? next.rootBudgets : item!.budgets;
      const evidence = validateNoChangeWork(
        workflow,
        record,
        issueId,
        budgets.delivery_attempts_used,
        dispatchId,
        decision.reason ?? "",
      );
      if (item) {
        item.no_change_evidence = evidence;
        item.status = "no_change";
        item.stage = "no_change";
      } else {
        next.rootNoChangeEvidence = evidence;
      }
      if (sequence.active_rework_issue_id === issueId) {
        sequence.active_rework_issue_id = null;
      }
    }

    const nextUnsettledIndex = sequence.items.findIndex(
      (entry) => !entry.landed && !entry.no_change_evidence,
    );

    if (nextUnsettledIndex >= 0) {
      const nextItem = sequence.items[nextUnsettledIndex];
      sequence.completed = false;
      sequence.current_index = nextUnsettledIndex;
      next.currentIssueId = String(nextItem.issue_id).trim();

      const { decisionSkippedIds } = validateDecisionSkips({
        workflow,
        deliveryState: next,
        completedStages,
        skipStages: decision.skipStages,
        existingSkippedStages: skippedStages ?? [],
        reason: decision.reason ?? "Stage skip validated via accept_delivery",
      });

      let resolvedNextStage: string;
      if (decision.nextStage) {
        resolvedNextStage = resolveCanonicalStage(
          workflow,
          decision.nextStage,
        ).id;
        if (decisionSkippedIds.has(resolvedNextStage)) {
          throw new Error(
            `Cannot route to stage '${resolvedNextStage}' because it is being skipped in the same decision.`,
          );
        }
      } else {
        resolvedNextStage = resolveCanonicalStage(
          workflow,
          nextItem.stage || "issue_work",
        ).id;
      }

      return {
        nextDeliveryState: next,
        nextStage: resolvedNextStage,
      };
    }

    for (const seqItem of sequence.items) {
      validateItemDelivery(workflow, completedStages, seqItem);
    }
    sequence.completed = true;
    next.currentIssueId = rootIssueId;

    const { decisionSkippedIds, effectiveSkippedStages } =
      validateDecisionSkips({
        workflow,
        deliveryState: next,
        completedStages,
        skipStages: decision.skipStages,
        existingSkippedStages: skippedStages ?? [],
        reason: decision.reason ?? "Stage skip validated via accept_delivery",
      });

    let resolvedNextStage: string | undefined;
    if (decision.nextStage) {
      resolvedNextStage = resolveCanonicalStage(
        workflow,
        decision.nextStage,
      ).id;
      if (decisionSkippedIds.has(resolvedNextStage)) {
        throw new Error(
          `Cannot route to stage '${resolvedNextStage}' because it is being skipped in the same decision.`,
        );
      }
    } else if (
      !wasCompletedBefore &&
      !wasRework &&
      workflow.delivery_complete_stage
    ) {
      const deliveryCompleteId = resolveCanonicalStage(
        workflow,
        workflow.delivery_complete_stage,
      ).id;
      if (!decisionSkippedIds.has(deliveryCompleteId)) {
        resolvedNextStage = deliveryCompleteId;
      }
    }

    if (resolvedNextStage === undefined) {
      const evalResult = evaluateCompletion({
        workflow,
        deliveryState: next,
        completedStages,
        skippedStages: effectiveSkippedStages,
      });
      if (evalResult.blockingReasons.length > 0) {
        throw new Error(
          `Cannot infer next_stage after delivery settlement: ${evalResult.blockingReasons[0]} Provide an explicit --next-stage.`,
        );
      }
    }

    return {
      nextDeliveryState: next,
      ...(resolvedNextStage !== undefined
        ? { nextStage: resolvedNextStage }
        : {}),
    };
  }

  if (decision.kind === "route_stage") {
    const nextDeliveryState: DeliveryState = structuredClone(deliveryState);
    const { decisionSkippedIds } = validateDecisionSkips({
      workflow,
      deliveryState: nextDeliveryState,
      completedStages,
      skipStages: decision.skipStages,
      existingSkippedStages: skippedStages ?? [],
      reason: "Stage skip validated via route_stage",
    });

    let resolvedNextStage: string | undefined;
    if (decision.nextStage) {
      resolvedNextStage = resolveCanonicalStage(
        workflow,
        decision.nextStage,
      ).id;
      if (decisionSkippedIds.has(resolvedNextStage)) {
        throw new Error(
          `Cannot route to stage '${resolvedNextStage}' because it is being skipped in the same decision.`,
        );
      }
    }

    return {
      nextDeliveryState,
      ...(resolvedNextStage !== undefined
        ? { nextStage: resolvedNextStage }
        : {}),
    };
  }

  throw new Error(
    `Unsupported delivery decision kind: '${(decision as { kind: string })?.kind}'.`,
  );
}
