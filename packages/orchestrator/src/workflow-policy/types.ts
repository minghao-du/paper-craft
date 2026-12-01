/**
 * Workflow policy types and interfaces.
 * This module owns workflow definition, validation, canonical stage resolution,
 * delivery sequences, attempts/replan budgets, and completion policy verification.
 */

export type CompletionPolicy = "issue_delivery" | "basic";

export interface SkillProvider {
  type: "skill";
  target: string;
  args?: string[];
}

export interface WorkflowStage {
  id: string;
  logical_task: string;
  provider: SkillProvider;
  name?: string;
  auxiliary?: boolean;
  replan?: boolean;
  description?: string;
  template?: string;
  receipt_template?: string;
  scope?: string;
  parameters?: Record<string, unknown>;
  configs?: Record<string, unknown>;
  depends_on?: string | string[];
  dependencies?: string | string[];
  next?: string;
  on_success?: string;
  on_failure?: string;
  next_stage?: string;
  [key: string]: unknown;
}

export interface WorkflowDefinition {
  name: string;
  version?: string;
  initial_stage?: string;
  completion_policy: CompletionPolicy;
  delivery_complete_stage?: string;
  target?: string;
  description?: string;
  stages: WorkflowStage[];
  [key: string]: unknown;
}

export interface IssueBudgets {
  delivery_attempts_used: number;
  delivery_attempts_max: number;
  replans_used?: number;
  replans_max?: number;
  replans_by_stage?: Record<string, number>;
  [key: string]: unknown;
}

export type WorkflowBudgets = IssueBudgets;

export interface LandingEvidence {
  dispatch_id: string;
  receipt_path: string;
  delivery_attempt: number;
  [key: string]: unknown;
}

export interface NoChangeEvidence {
  dispatch_id: string;
  receipt_path: string;
  delivery_attempt: number;
  base_commit: string;
  work_commit: string;
  reason: string;
}

export interface DeliveryItem {
  issue_id: string;
  stage: string;
  status: string;
  budgets: IssueBudgets;
  landed: boolean;
  land_receipt_path?: string;
  land_dispatch_id?: string;
  landed_attempt?: number;
  no_change_evidence?: NoChangeEvidence;
  [key: string]: unknown;
}

export interface DeliverySequence {
  items: DeliveryItem[];
  current_index: number;
  completed: boolean;
  active_rework_issue_id?: string | null;
  [key: string]: unknown;
}

export interface DeliveryState {
  rootIssueId: string;
  currentIssueId: string;
  rootBudgets: IssueBudgets;
  sequence?: DeliverySequence;
  rootLandingEvidence?: LandingEvidence;
  rootNoChangeEvidence?: NoChangeEvidence;
}

export interface TaskBudgetView {
  delivery_attempts_used: number;
  delivery_attempts_max: number;
  replans_used: number;
  replans_max: number;
  replans_by_stage?: Record<string, number>;
}

export interface EvaluatedTask {
  stage: string; // canonical ID
  logicalTask: string;
  provider: SkillProvider;
  auxiliary: boolean;
  replan: boolean;
  issueId: string;
  attempt: number; // envelope attempt count
  deliveryAttempt: number; // delivery round, distinct from replan attempt
  originatingStage?: string;
  receiptTemplate: string;
  scope: string;
  parameters: Record<string, unknown>;
  budgets: TaskBudgetView;
}

export interface DispatchEvaluation {
  task: EvaluatedTask;
  nextDeliveryState: DeliveryState;
}

export interface CompletionRecordView {
  dispatch_id?: string;
  step_index?: number;
  stage?: string;
  attempt?: number;
  delivery_attempt?: number;
  originating_stage?: string;
  issue_id?: string;
  execution_status?: string;
  result?: Record<string, unknown>;
  receipt_path?: string;
  provider?: SkillProvider;
  [key: string]: unknown;
}

export interface EvaluateDispatchParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  request: {
    stage: string;
    objective?: string;
    provider?: SkillProvider;
    scope?: string;
    parameters?: Record<string, unknown>;
    receipt_template?: string;
    attempt_intent?: "same" | "new";
    rework_issue?: string | null;
    originating_stage?: string;
  };
  environmentDefaults?: {
    delivery_target?: string;
    base_remote?: string;
    push_remote?: string;
    worktree_container?: string;
  };
  completedStages?: readonly CompletionRecordView[];
}

export type DeliveryDecision =
  | {
      kind: "accept_plan";
      planDispatchId: string;
      nextStage: string;
    }
  | {
      kind: "accept_no_change";
      workDispatchId: string;
      reason: string;
    }
  | {
      kind: "update_delivery";
      nextStage?: string;
      currentIssueId?: string;
      landing?: { issueId: string; dispatchId: string };
      completeSequence?: boolean;
    };

export interface ApplyDeliveryDecisionParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  decision: DeliveryDecision;
  completedStages: readonly CompletionRecordView[];
}

export interface DeliveryDecisionResult {
  nextDeliveryState: DeliveryState;
  nextStage?: string;
}

export type ApplyDeliveryDecisionResult = DeliveryDecisionResult;

export interface AssertCanFinishParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages: readonly CompletionRecordView[];
}

export interface InspectDeliveryParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages?: readonly CompletionRecordView[];
}

export type CleanupTarget =
  | { kind: "worktree"; path: string }
  | { kind: "local_branch"; branch: string }
  | { kind: "remote_branch"; branch: string; remote: string };

export type CleanupInspection =
  | { status: "refinalization_required" | "inventory_unavailable" }
  | { status: "complete"; missing_evidence: [] }
  | {
      status: "first_attempt" | "retry";
      parameters: {
        candidates: Record<string, unknown>[];
        unresolved: unknown[];
      };
      missing_evidence: Array<CleanupTarget & { reason?: string }>;
    };

export interface DeliveryInspection {
  currentIssueId: string;
  activeReworkIssueId?: string | null;
  budgets: TaskBudgetView;
  blockingReasons: string[];
  reworkNeeded: boolean;
  sequenceCompleted: boolean;
  canFinish: boolean;
  cleanup?: CleanupInspection;
}

export class WorkflowIntegrityError extends Error {
  readonly code = "WORKFLOW_INTEGRITY_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "WorkflowIntegrityError";
  }
}
