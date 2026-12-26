/**
 * Workflow policy types and interfaces.
 * This module owns workflow definition, validation, canonical stage resolution,
 * delivery sequences, attempts/replan budgets, environment intents, gate dispositions,
 * and completion policy verification.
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
  transition_policy?: "issue_delivery_v1";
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

export type EnvironmentIntent =
  | { kind: "primary_checkout"; minIntegratedCommit?: string }
  | { kind: "fresh_feature_branch"; issueId: string; branch: string }
  | {
      kind: "reuse_unmerged_feature";
      issueId: string;
      branch: string;
      expectedHead?: string;
    }
  | { kind: "detached_commit"; commit?: string; worktree?: string };

export interface GateDisposition {
  status: "mandatory" | "discretionary";
  reason: string;
  resolved: boolean;
  via?: "completed" | "skipped";
}

export interface GateDispositionsView {
  refactor_audit: GateDisposition;
  issue_verify: GateDisposition;
  research_record: GateDisposition;
}

export interface SkippedStageRecord {
  stage: string;
  logical_task: string;
  reason: string;
  after_step_index: number;
  timestamp: string;
}

export interface PreparedWorkspaceRecord {
  step_index: number;
  stage: string;
  issue_id: string;
  kind: EnvironmentIntent["kind"];
  worktree: string;
  branch: string | null;
  commit: string;
  created: boolean;
}

export interface FinalizationClosureIssue {
  repository: string;
  number: number;
  state: "closed";
  reason: "completed";
  url: string;
  receipt: string;
}

export interface FinalizationState {
  closure?: {
    status: "closed";
    verified_closed: FinalizationClosureIssue[];
    completed_at: string;
  };
  cleanup?: {
    status: "cleaned" | "incomplete";
    removed_paths?: string[];
    retained_paths?: Array<{ path: string; reason: string }>;
    removed_branches?: Array<{
      branch: string | null;
      scope: "local" | "remote";
      remote?: string;
      already_absent?: boolean;
    }>;
    retained_branches?: Array<{ branch: string | null; reason: string }>;
    primary_checkout?: {
      status: "synced" | "skipped";
      branch: string | null;
      commit: string;
      target_commit?: string;
      reason?: string;
      manual_sync_command?: string;
    };
    unresolved?: string[];
    completed_at: string;
  };
}

export interface DeliveryFacts {
  decomposed: boolean;
  pipeline_paths_changed: boolean;
  changed_pipeline_paths: string[];
  refactor_landed: boolean;
  no_change_delivery: boolean;
  external_compute_used: boolean;
  artifacts_delivered: boolean;
  research_state_impact_required: boolean;
}

export interface ObservedCompletionFields {
  observed_changed_paths?: string[];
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
  environmentIntent: EnvironmentIntent;
}

export interface DispatchEvaluation {
  task: EvaluatedTask;
  nextDeliveryState: DeliveryState;
}

export interface CompletionRecordView extends ObservedCompletionFields {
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
    branch?: string | null;
    commit?: string | null;
  };
  environmentDefaults?: {
    delivery_target?: string;
    base_remote?: string;
    push_remote?: string;
    worktree_container?: string;
  };
  completedStages?: readonly CompletionRecordView[];
  preparedWorkspaces?: readonly PreparedWorkspaceRecord[];
  context?: {
    branch?: string | null;
    commit?: string | null;
    worktree?: string;
  };
}

export type DeliveryDecision =
  | {
      kind: "accept_plan";
      planDispatchId: string;
      nextStage: string;
    }
  | {
      kind: "accept_delivery";
      mode: "landed" | "no_change";
      dispatchId: string;
      reason?: string;
      nextStage?: string;
      skipStages?: string[];
    }
  | {
      kind: "route_stage";
      nextStage?: string;
      skipStages?: string[];
    };

export interface ApplyDeliveryDecisionParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  decision: DeliveryDecision;
  completedStages: readonly CompletionRecordView[];
  skippedStages?: readonly SkippedStageRecord[];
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
  skippedStages?: readonly SkippedStageRecord[];
}

export interface InspectDeliveryParams {
  workflow: WorkflowDefinition;
  deliveryState: DeliveryState;
  completedStages?: readonly CompletionRecordView[];
  skippedStages?: readonly SkippedStageRecord[];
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
  gateDispositions?: GateDispositionsView;
  deliveryFacts?: DeliveryFacts;
}

export class WorkflowIntegrityError extends Error {
  readonly code = "WORKFLOW_INTEGRITY_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "WorkflowIntegrityError";
  }
}
