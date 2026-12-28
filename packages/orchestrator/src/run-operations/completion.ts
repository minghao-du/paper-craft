/**
 * Completion lifecycle operation.
 */
import fs from "node:fs";
import path from "node:path";
import {
  finishWork,
  issueWorkScope,
  suspendWork,
  isValidCommitSha,
  verifyAssignedEnvironment,
  verifyLayoutGate,
  WorkspaceError,
} from "../../../workspace/src/index.js";
import { commitRun, loadRun } from "../run-store/index.js";
import {
  decideTransition,
  isAcceptedCompletion,
  evaluateWorkEvidence,
  missingFinalizationEvidence,
  planningReportDefect,
  resolveCanonicalStage,
} from "../workflow-policy/index.js";
import { compareCompleteReports, parseResolveOptions } from "./requests.js";
import { parseReportInput, ProtocolError, isObject, isNonEmptyString } from "../protocol/index.js";
import { applyControlDecision, isPaused, nextAction } from "./control.js";
import { completionResponse } from "./responses.js";
import { resolveOperation } from "./resolve.js";
import type {
  CompactReport,
  CompletedDispatch,
  CompletionView,
  CompleteOptions,
  DecisionRecord,
  ResolveOptions,
  RuntimeState,
} from "./types.js";

interface IncompleteWork {
  action: "continue_same_dispatch";
  dispatch_id: string;
  missing_evidence: string[];
  diagnostics?: string[];
  execution_status?: never;
}

function resolveWorkingDirectoryForDispatch(
  state: RuntimeState,
  envelopePath?: string,
  stepIndex?: number,
): string | undefined {
  if (envelopePath && fs.existsSync(envelopePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(envelopePath, "utf8")) as {
        environment?: { working_directory?: string };
      };
      if (isNonEmptyString(parsed.environment?.working_directory)) {
        return path.resolve(parsed.environment.working_directory);
      }
    } catch {
      // Fall through to prepared_workspaces / config_snapshot.
    }
  }
  if (stepIndex !== undefined) {
    const prep = state.prepared_workspaces?.findLast(
      (p) => p.step_index === stepIndex,
    );
    if (prep?.worktree) return path.resolve(prep.worktree);
  }
  const repoCheckout = state.config_snapshot?.repo_checkout;
  return isNonEmptyString(repoCheckout) ? path.resolve(repoCheckout) : undefined;
}

function isGitCheckoutDir(dir?: string): dir is string {
  return Boolean(dir && fs.existsSync(dir) && fs.existsSync(path.join(dir, ".git")));
}

function resolveBaseEnvironmentRefs(state: RuntimeState): {
  baseRemote: string;
  baseBranch: string;
} {
  const baseRemote =
    (state.config_snapshot?.base_remote as string | undefined) ||
    (state.context?.base_remote as string | undefined) ||
    "origin";
  const baseBranch =
    (state.config_snapshot?.base_branch as string | undefined) ||
    (state.context?.base_branch as string | undefined) ||
    "main";
  return { baseRemote, baseBranch };
}

function verifyWorktreeWithDiffFallback(
  workdir: string,
  baseRemote: string,
  baseBranch: string,
  collectDiff: boolean,
) {
  const verify = (diffBaseRef?: string) => verifyAssignedEnvironment({
    workingDirectory: workdir,
    baseRemote,
    requireClean: false,
    checkHygiene: true,
    diffBaseRef,
  });
  if (collectDiff) {
    for (const baseRef of [`${baseRemote}/${baseBranch}`, baseBranch]) {
      try {
        return { ...verify(baseRef), baseRef };
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "COMMAND_FAILED") continue;
        throw err;
      }
    }
  }
  // Preserve hygiene verification even when Git cannot supply a diff.
  return { ...verify(), baseRef: baseBranch };
}

function resolveExpectedVerifyCommit(
  state: RuntimeState,
  envelopePath: string | undefined,
  stepIndex: number | undefined,
  result: Record<string, unknown>,
): string | undefined {
  if (envelopePath && fs.existsSync(envelopePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(envelopePath, "utf8")) as {
        environment?: { commit?: unknown };
      };
      const envCommit = parsed.environment?.commit;
      if (isNonEmptyString(envCommit) && isValidCommitSha(envCommit.trim())) {
        return envCommit.trim();
      }
    } catch {
      // Fall through to prepared_workspaces / evaluatedHead.
    }
  }
  if (stepIndex !== undefined) {
    const prepCommit = state.prepared_workspaces?.findLast(
      (p) => p.step_index === stepIndex,
    )?.commit;
    if (isNonEmptyString(prepCommit) && isValidCommitSha(prepCommit.trim())) {
      return prepCommit.trim();
    }
  }
  if (
    isNonEmptyString(result.evaluatedHead) &&
    isValidCommitSha(result.evaluatedHead.trim())
  ) {
    return result.evaluatedHead.trim();
  }
  return undefined;
}

/** Inline flags may confirm a selected route or pause it, never skip approval. */
function completionDecision(
  state: RuntimeState,
  entry: CompletedDispatch,
  steering?: ResolveOptions,
): DecisionRecord | undefined {
  if (isPaused(state)) return;
  const automatic = decideTransition(state.workflow_snapshot, entry);
  const timestamp = entry.completed_at;
  if (steering && (steering.decision === "halt" || steering.decision === "wait_user")) {
    if (steering.next_stage) throw new Error("A pause cannot select a next stage.");
    return {
      decision: steering.decision,
      action: steering.decision,
      reason: steering.reason,
      options: steering.options ?? [],
      timestamp,
    };
  }
  if (!automatic) return;
  if (steering) {
    const confirmsRoute =
      automatic.decision === "continue" && steering.decision === "continue" &&
      steering.next_stage &&
      resolveCanonicalStage(state.workflow_snapshot, steering.next_stage).id === automatic.next_stage &&
      !steering.plan_dispatch_id && !steering.landing_dispatch_id &&
      !steering.no_change_dispatch_id && !steering.skip_stages;
    if (!confirmsRoute) {
      throw new Error("Inline steering conflicts with the automatic transition. Submit the report without steering.");
    }
  }
  return {
    ...automatic,
    action: automatic.decision,
    reason: steering?.reason ?? automatic.reason,
    options: steering?.options ?? [],
    timestamp,
  };
}

export function completeDispatch(
  o: CompleteOptions,
  { compact = false } = {},
): CompletionView | IncompleteWork {
  const explicitId = o.dispatch_id?.trim();
  if (o.dispatch_id !== undefined && !explicitId) {
    throw new Error("--dispatch-id must be a non-empty string when provided");
  }

  const root = path.resolve(o.receipt_root);
  let steering: ResolveOptions | undefined;
  if (o.inline_resolve !== undefined) {
    const rest: Record<string, unknown> = { ...o.inline_resolve };
    delete rest.hooks;
    steering = parseResolveOptions({
      receipt_root: root,
      ...rest,
    });
  }

  const state = loadRun<RuntimeState>(root);
  if (state.schema_version === "1.0") {
    throw new Error(
      "Cannot complete dispatch: legacy schema_version '1.0' run does not support writes. Finish it with the previous version or inspect read-only, or start a new run in a new receipt root.",
    );
  }
  if (state.schema_version !== "1.1") {
    throw new Error(
      `Unsupported schema_version '${state.schema_version}'. This version only supports '1.1'.`,
    );
  }
  const expectedPreviousState = JSON.parse(JSON.stringify(state));

  let dispatchId = explicitId;
  const active = state.active_dispatch;
  const history = state.completed_stages ?? [];

  const reject = (errorType: string, message: string): never => {
    if (dispatchId && active?.dispatch_id === dispatchId) {
      const now = new Date().toISOString();
      try {
        commitRun(root, {
          expected_previous_state: expectedPreviousState,
          target_state: {
            ...state,
            protocol_error: {
              error_type: errorType,
              message,
              dispatch_id: dispatchId,
              timestamp: now,
            },
            last_updated: now,
          },
        });
      } catch {
        // the original protocol error is more useful than a secondary storage failure
      }
    }
    throw new Error(message);
  };

  let report: CompactReport;
  try {
    report = parseReportInput(o.report);
  } catch (error) {
    if (!(error instanceof ProtocolError)) throw error;
    return reject(error.code ?? "invalid_report", error.message);
  }

  if (explicitId && report.dispatch_id && report.dispatch_id !== explicitId) {
    throw new Error(
      `dispatch_mismatch: Requested dispatch_id '${explicitId}' does not match report dispatch_id '${report.dispatch_id}'.`,
    );
  }

  const reportReceipt = path.resolve(report.receipt_path);
  dispatchId ??= report.dispatch_id;
  if (dispatchId === undefined) {
    const matches = (active ? [active, ...history] : history).filter(
      (entry) => entry.receipt_path && path.resolve(entry.receipt_path) === reportReceipt,
    );
    const [match] = matches;
    if (!match) {
      throw new Error(`No dispatch has assigned receipt_path '${report.receipt_path}'.`);
    }
    if (matches.length > 1) {
      throw new Error(
        `Multiple dispatches have assigned receipt_path '${report.receipt_path}'. Specify --dispatch-id or report.dispatch_id.`,
      );
    }
    dispatchId = match.dispatch_id;
  }

  function respond(current: RuntimeState, entry: CompletedDispatch, replayed: boolean) {
    // A policy replay never reapplies steering. Manual workflows retain explicit resolve.
    const skipSteering = replayed ? current.workflow_snapshot.transition_policy : entry.next_action;
    if (!skipSteering && o.inline_resolve) {
      const { state, record } = resolveOperation({ receipt_root: root, ...o.inline_resolve });
      return completionResponse(state, { ...entry, decision_record: record }, replayed, compact);
    }
    return completionResponse(current, entry, replayed, compact);
  }

  const settled = history.findLast((entry) => entry.dispatch_id === dispatchId);
  if (settled) {
    if (compareCompleteReports(settled, report)) {
      return respond(state, settled, true);
    }
    throw new Error(
      `Conflicting report for already settled dispatch '${settled.dispatch_id}': execution_status, result, receipt_path, or summary differs. The recorded completion is unchanged.`,
    );
  }

  if (!active) {
    throw new Error("No active dispatch in flight to complete.");
  }

  if (active.dispatch_id !== dispatchId) {
    throw new Error(
      `dispatch_mismatch: Active dispatch ID '${active.dispatch_id}' does not match requested '${dispatchId}'.`,
    );
  }

  if (active.status !== "handed_off" && active.status !== "running") {
    return reject(
      "not_handed_off",
      `Cannot complete dispatch '${active.dispatch_id}': legacy prepared state has no launch authorization. Finish it with the previous version or verify it was never launched and start a new run.`,
    );
  }

  const assignedReceipt = path.resolve(active.receipt_path);
  if (assignedReceipt !== reportReceipt) {
    return reject(
      "receipt_mismatch",
      `Report receipt_path '${report.receipt_path}' does not match assigned receipt_path '${active.receipt_path}'.`,
    );
  }

  const stage = resolveCanonicalStage(state.workflow_snapshot, active.task_name);
  const { missing, diagnostics } = evaluateWorkEvidence(stage, report);
  if (missing.length) {
    return {
      action: "continue_same_dispatch",
      dispatch_id: dispatchId,
      missing_evidence: missing,
      ...(diagnostics.length > 0 ? { diagnostics } : {}),
    };
  }

  if (!fs.existsSync(assignedReceipt)) {
    return reject(
      "receipt_missing",
      `Receipt file missing on disk at: ${assignedReceipt}`,
    );
  }

  if (fs.statSync(assignedReceipt).size === 0) {
    return reject(
      "receipt_empty",
      `Receipt file at ${assignedReceipt} is empty (0 bytes).`,
    );
  }

  const defect = planningReportDefect(state.workflow_snapshot, stage, report, state.root_issue_id);
  if (defect) {
    return {
      action: "continue_same_dispatch",
      dispatch_id: dispatchId,
      missing_evidence: [defect.field],
      diagnostics: [defect.diagnostic],
    };
  }

  const missingFinalization = missingFinalizationEvidence({
    workflow: state.workflow_snapshot,
    stage,
    deliveryState: { rootIssueId: state.root_issue_id, sequence: state.delivery_sequence },
    history,
    issueId: String(active.issue_id ?? state.root_issue_id),
    assignedScope: (active.request?.scope ?? stage.scope)?.trim(),
    report,
  });
  if (missingFinalization.length > 0) {
    return { action: "continue_same_dispatch", dispatch_id: dispatchId, missing_evidence: missingFinalization };
  }

  const { baseRemote, baseBranch } = resolveBaseEnvironmentRefs(state);

  let observedChangedPaths: string[] | undefined;
  if (
    (stage.logical_task === "issue_work" ||
      stage.logical_task === "pipeline_refactor_execute") &&
    report.execution_status === "succeeded"
  ) {
    const workdir = resolveWorkingDirectoryForDispatch(
      state,
      active.envelope_path,
      active.step_index,
    );
    if (isGitCheckoutDir(workdir)) {
      const hasValidCommit =
        isNonEmptyString(report.result.commit) &&
        isValidCommitSha(report.result.commit.trim());
      try {
        const verified = verifyWorktreeWithDiffFallback(
          workdir,
          baseRemote,
          baseBranch,
          hasValidCommit,
        );
        observedChangedPaths = verified.changedPaths;
        if (isAcceptedCompletion(report)) {
          if (verified.commit !== report.result.commit) {
            return {
              action: "continue_same_dispatch", dispatch_id: dispatchId,
              missing_evidence: ["commit"],
              diagnostics: [`Review evidence requires the delivered HEAD ${verified.commit}.`],
            };
          }
          const gates = report.result.quality_gates;
          const layout = verifyLayoutGate({
            workingDirectory: workdir,
            baseRef: verified.baseRef,
            headCommit: verified.commit,
            integration: false,
            reportPath: isObject(gates) && isNonEmptyString(gates.layout_report)
              ? gates.layout_report : undefined,
          });
          if (layout.status !== "not_applicable" && layout.status !== "passed") {
            return {
              action: "continue_same_dispatch", dispatch_id: dispatchId,
              missing_evidence: ["quality_gates.layout_report"],
              diagnostics: [layout.reason],
            };
          }
        }
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "WORKTREE_CONFLICT") {
          return {
            action: "continue_same_dispatch",
            dispatch_id: dispatchId,
            missing_evidence: [err.message],
          };
        }
        throw err;
      }
    }
  }

  if (
    stage.logical_task === "issue_verify" &&
    report.execution_status === "succeeded"
  ) {
    const workdir = resolveWorkingDirectoryForDispatch(
      state,
      active.envelope_path,
      active.step_index,
    );
    const expectedCommit = resolveExpectedVerifyCommit(
      state,
      active.envelope_path,
      active.step_index,
      report.result,
    );
    if (
      isGitCheckoutDir(workdir) &&
      expectedCommit &&
      isValidCommitSha(expectedCommit)
    ) {
      try {
        verifyAssignedEnvironment({
          workingDirectory: workdir,
          baseRemote,
          branch: null,
          commit: expectedCommit,
          requireClean: true,
          checkHygiene: true,
        });
      } catch (err) {
        return reject(
          "readonly_violation",
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  const completedAt = new Date().toISOString();
  const entry: CompletedDispatch = {
    dispatch_id: active.dispatch_id,
    step_index: active.step_index,
    stage: active.task_name,
    attempt: active.attempt,
    delivery_attempt: active.delivery_attempt ?? active.attempt,
    originating_stage: active.originating_stage,
    ...(active.issue_id ? { issue_id: String(active.issue_id) } : {}),
    execution_status: report.execution_status,
    result: report.result,
    receipt_path: assignedReceipt,
    summary: report.summary,
    completed_at: completedAt,
    ...(active.request?.request_id ? { request: active.request } : {}),
    ...(active.provider ? { provider: active.provider } : {}),
    ...(active.request_identity_version !== undefined
      ? { request_identity_version: active.request_identity_version }
      : {}),
    ...(observedChangedPaths !== undefined
      ? { observed_changed_paths: observedChangedPaths }
      : {}),
    envelope_path: active.envelope_path,
  };

  const nextStatus =
    report.result.outcome === "rework_needed"
      ? "needs_rework"
      : report.execution_status;

  const nextState: RuntimeState = {
    ...state,
    completed_stages: [...history, entry],
    active_dispatch: null,
    protocol_error:
      state.protocol_error &&
      state.protocol_error.dispatch_id &&
      state.protocol_error.dispatch_id !== dispatchId
        ? state.protocol_error
        : null,
    stage_status: nextStatus,
    last_updated: completedAt,
  };

  if (state.workflow_snapshot.transition_policy) {
    const decision = completionDecision(state, entry, steering);
    if (decision) {
      entry.decision_record = decision;
      Object.assign(nextState, applyControlDecision(nextState, decision, entry.dispatch_id));
    }
    if (decision || !steering || isPaused(state)) {
      entry.next_action = nextAction(nextState);
    }
  }

  // Bind writes to the kernel's original feature assignment, never to a
  // worker-supplied directory. Validate receipt and steering before Git I/O.
  const workspace = state.prepared_workspaces?.findLast((p) => p.step_index === active.step_index);
  if (
    stage.logical_task === "issue_work" && workspace?.branch &&
    (workspace.kind === "fresh_feature_branch" || workspace.kind === "reuse_unmerged_feature")
  ) {
    const { commit, workspace_handoff: declaration, outcome } = report.result;
    const context = {
      workingDirectory: workspace.worktree,
      branch: workspace.branch,
      commit: isNonEmptyString(commit) ? commit.trim() : workspace.commit,
      scope: issueWorkScope(assignedReceipt, workspace.issue_id),
    };
    if (report.execution_status !== "succeeded") {
      const owned = isObject(declaration) ? declaration.owned_paths : undefined;
      entry.workspace_handoff = suspendWork(context,
        Array.isArray(owned) && owned.every(isNonEmptyString) ? owned : []);
    } else if (
      workspace.kind === "reuse_unmerged_feature" &&
      outcome !== "rework_needed" && outcome !== "out_of_scope"
    ) {
      const delivery = finishWork(context);
      if (delivery.status === "preserved") {
        return { action: "continue_same_dispatch", dispatch_id: dispatchId,
          missing_evidence: [delivery.reason ?? "Resolve outstanding workspace changes before delivery."] };
      }
    }
  }

  commitRun(root, {
    expected_previous_state: expectedPreviousState,
    target_state: nextState,
  });

  return respond(nextState, entry, false);
}
