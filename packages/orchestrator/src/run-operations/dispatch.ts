import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  getRemoteUrl,
  isValidCommitSha,
  prepare,
  verifyAssignedEnvironment,
  WorkspaceError,
  type WorkspaceOverrides,
} from "../../../workspace/src/index.js";
import { commitRun, loadRun } from "../run-store/index.js";
import { evaluateDispatch } from "../workflow-policy/index.js";
import type {
  EnvironmentIntent,
  PreparedWorkspaceRecord,
} from "../workflow-policy/types.js";
import { createEnvelope } from "./envelope.js";
import { toDeliveryState, applyNextDeliveryState } from "./domain-state.js";
import {
  assertNotPaused,
  assertMatchesPendingStageDecision,
  isFinished,
} from "./control.js";
import {
  parseDispatchRequest,
  parseHistoricalDispatchRequest,
} from "./requests.js";
import type {
  DispatchOptions,
  DispatchResult,
  NormalizedDispatchRequest,
  RuntimeState,
} from "./types.js";

function isGitCheckoutDir(dir: string): boolean {
  return fs.existsSync(dir) && fs.existsSync(path.join(dir, ".git"));
}

function isHostedGitUrl(url: string): boolean {
  if (/^(?:https?|ssh|git):\/\//i.test(url)) return true;
  return !url.startsWith("/") && !url.startsWith(".") && /^[^/\\]+:[^/\\]/.test(url);
}

function readGitHeadAndBranch(dir: string): {
  branch: string | null;
  commit: string;
} {
  const rev = spawnSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], {
    cwd: dir,
    encoding: "utf8",
  });
  const commit = (rev.stdout ?? "").trim();
  if (rev.status !== 0 || !isValidCommitSha(commit)) {
    throw new Error(`Cannot resolve HEAD commit in Git checkout '${dir}'.`);
  }
  const sym = spawnSync("git", ["symbolic-ref", "--quiet", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
  });
  const ref = (sym.stdout ?? "").trim();
  const branch =
    sym.status === 0 && ref.startsWith("refs/heads/")
      ? ref.slice("refs/heads/".length)
      : null;
  return { branch, commit };
}

function resolveRefCommit(dir: string, ref: string): string | null {
  const rev = spawnSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
    cwd: dir,
    encoding: "utf8",
  });
  const sha = (rev.stdout ?? "").trim();
  return rev.status === 0 && isValidCommitSha(sha) ? sha : null;
}

function resolveDispatchEnvironment(
  request: NormalizedDispatchRequest,
  context: Record<string, unknown>,
  config: Record<string, unknown>,
): {
  workingDirectory: string;
  resolvedBranch: string | null;
  resolvedCommit: string | null;
} {
  const defaultWorkingDirectory = path.resolve(
    (context.worktree as string | undefined) ||
      (context.working_directory as string | undefined) ||
      (config.repo_checkout as string | undefined) ||
      process.cwd(),
  );
  const workingDirectory = path.resolve(
    request.workdir || defaultWorkingDirectory,
  );
  const inheritContextRef = workingDirectory === defaultWorkingDirectory;
  const resolvedBranch =
    request.branch !== undefined
      ? request.branch
      : inheritContextRef
        ? ((context.branch as string | null | undefined) ?? null)
        : null;
  const resolvedCommit =
    request.commit !== undefined
      ? request.commit
      : inheritContextRef
        ? ((context.commit as string | null | undefined) ?? null)
        : null;

  return {
    workingDirectory,
    resolvedBranch,
    resolvedCommit,
  };
}

function materializeEnvironmentIntent(params: {
  intent: EnvironmentIntent;
  step: number;
  stage: string;
  issueId: string;
  repoCheckout: string;
  repository: string;
  baseBranch: string;
  baseRemote: string;
  pushRemote?: string;
  worktreeContainer?: string;
  worktreeContainerResolved?: string;
  preparedWorkspaces: readonly PreparedWorkspaceRecord[];
}): {
  workingDirectory: string;
  resolvedBranch: string | null;
  resolvedCommit: string;
  preparedRecord: PreparedWorkspaceRecord;
} {
  const {
    intent,
    step,
    stage,
    issueId,
    repoCheckout,
    repository,
    baseBranch,
    baseRemote,
    pushRemote,
    worktreeContainer,
    worktreeContainerResolved,
    preparedWorkspaces,
  } = params;

  const overrides: WorkspaceOverrides = {
    ...(repository ? { deliveryTarget: repository } : {}),
    ...(baseRemote ? { baseRemote } : {}),
    ...(pushRemote ? { pushRemote } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(worktreeContainer ? { worktreeContainer } : {}),
  };
  const expectedRepository =
    repository && repository !== "local/repo" ? repository : undefined;
  const containerResolved = worktreeContainerResolved
    ? path.resolve(worktreeContainerResolved)
    : path.resolve(repoCheckout, worktreeContainer || "../project-worktrees");

  if (intent.kind === "primary_checkout") {
    try {
      const verified = verifyAssignedEnvironment({
        workingDirectory: repoCheckout,
        repository: expectedRepository,
        baseRemote,
        requireClean: false,
      });
      return {
        workingDirectory: verified.workingDirectory,
        resolvedBranch: verified.branch,
        resolvedCommit: verified.commit,
        preparedRecord: {
          step_index: step,
          stage,
          issue_id: issueId,
          kind: "primary_checkout",
          worktree: verified.workingDirectory,
          branch: verified.branch,
          commit: verified.commit,
          created: false,
        },
      };
    } catch (error) {
      if (
        error instanceof WorkspaceError &&
        error.code === "REPOSITORY_NOT_FOUND"
      ) {
        let allowLocalFallback = repository === "local/repo";
        if (!allowLocalFallback && baseRemote) {
          try {
            const url = getRemoteUrl(repoCheckout, baseRemote);
            if (!isHostedGitUrl(url)) {
              allowLocalFallback = true;
            }
          } catch {
            // Remote unavailable; preserve original WorkspaceError unless local/repo.
          }
        }
        if (allowLocalFallback) {
          const { branch, commit } = readGitHeadAndBranch(repoCheckout);
          const resolvedRoot = fs.realpathSync(repoCheckout);
          return {
            workingDirectory: resolvedRoot,
            resolvedBranch: branch,
            resolvedCommit: commit,
            preparedRecord: {
              step_index: step,
              stage,
              issue_id: issueId,
              kind: "primary_checkout",
              worktree: resolvedRoot,
              branch,
              commit,
              created: false,
            },
          };
        }
      }
      throw error;
    }
  }

  if (
    intent.kind === "fresh_feature_branch" ||
    intent.kind === "reuse_unmerged_feature"
  ) {
    const existingPrep =
      intent.kind === "reuse_unmerged_feature"
        ? preparedWorkspaces.findLast(
            (p) => p.issue_id === intent.issueId && p.branch === intent.branch,
          )
        : undefined;
    const targetPath =
      existingPrep?.worktree ?? path.join(containerResolved, intent.branch);
    const prepared = prepare({
      sourceCheckout: repoCheckout,
      target: {
        kind: "branch",
        branch: intent.branch,
        path: targetPath,
        ...(intent.kind === "reuse_unmerged_feature" && intent.expectedHead
          ? { expectedHead: intent.expectedHead }
          : {}),
      },
      overrides,
      ...(expectedRepository ? { expectedRepository } : {}),
    });
    return {
      workingDirectory: prepared.path,
      resolvedBranch: prepared.branch,
      resolvedCommit: prepared.commit,
      preparedRecord: {
        step_index: step,
        stage,
        issue_id: issueId,
        kind: intent.kind,
        worktree: prepared.path,
        branch: prepared.branch,
        commit: prepared.commit,
        created: prepared.disposition === "created",
      },
    };
  }

  // detached_commit
  const targetCommit =
    intent.commit ||
    resolveRefCommit(repoCheckout, `${baseRemote}/${baseBranch}`) ||
    resolveRefCommit(repoCheckout, "HEAD") ||
    "";
  const targetPath = intent.worktree
    ? path.resolve(intent.worktree)
    : path.join(containerResolved, `verify-issue-${issueId}-step-${step}`);
  const prepared = prepare({
    sourceCheckout: repoCheckout,
    target: {
      kind: "detached",
      commit: targetCommit,
      path: targetPath,
    },
    overrides,
    ...(expectedRepository ? { expectedRepository } : {}),
  });
  return {
    workingDirectory: prepared.path,
    resolvedBranch: null,
    resolvedCommit: prepared.commit,
    preparedRecord: {
      step_index: step,
      stage,
      issue_id: issueId,
      kind: "detached_commit",
      worktree: prepared.path,
      branch: null,
      commit: prepared.commit,
      created: prepared.disposition === "created",
    },
  };
}

export function dispatchTask(options: DispatchOptions): DispatchResult {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("Dispatch options must be a JSON object");
  }
  const { receipt_root, ...requestInput } = options;
  if (typeof receipt_root !== "string" || !receipt_root.trim()) {
    throw new Error("--receipt-root is required");
  }
  const root = path.resolve(receipt_root);

  const rawRequestId = (requestInput as Record<string, unknown>).request_id;
  const requestId =
    typeof rawRequestId === "string" ? rawRequestId.trim() : undefined;

  const state = loadRun<RuntimeState>(root);
  if (state.schema_version === "1.0") {
    throw new Error(
      "Cannot dispatch task: legacy schema_version '1.0' run does not support writes. Finish it with the previous version or inspect read-only, or start a new run in a new receipt root.",
    );
  }
  if (state.schema_version !== "1.1") {
    throw new Error(
      `Unsupported schema_version '${state.schema_version}'. This version only supports '1.1'.`,
    );
  }

  const active = state.active_dispatch;
  const activeReplay =
    requestId !== undefined &&
    requestId !== "" &&
    active?.request?.request_id === requestId;
  const completed =
    activeReplay || requestId === undefined || requestId === ""
      ? undefined
      : (state.completed_stages ?? []).find(
          (entry) => entry.request?.request_id === requestId,
        );
  const replay = activeReplay ? active : completed;

  let request: NormalizedDispatchRequest;

  if (replay) {
    const idVersion = replay.request_identity_version;
    if (idVersion === 2) {
      request = parseDispatchRequest(requestInput);
    } else if (idVersion === undefined || idVersion === 1) {
      request = parseHistoricalDispatchRequest(requestInput);
    } else {
      throw new Error(
        `Unrecognized request_identity_version '${idVersion}'.`,
      );
    }

    if (!isDeepStrictEqual(replay.request, request)) {
      throw new Error(
        `Conflicting dispatch request: request_id '${request.request_id}' is already associated with different content.`,
      );
    }

    if (completed) {
      if (!completed.provider || !completed.envelope_path) {
        throw new Error(
          `Completed dispatch '${completed.dispatch_id}' is missing replay metadata.`,
        );
      }
      return {
        dispatch_id: completed.dispatch_id,
        step_index: completed.step_index,
        attempt: completed.attempt,
        stage: completed.stage,
        status: "completed",
        launch_granted: false,
        provider: completed.provider,
        envelope_path: completed.envelope_path,
        receipt_path: completed.receipt_path,
        completion: completed,
      };
    }

    if (active) {
      if (active.status === "prepared") {
        throw new Error(
          `Cannot dispatch task: legacy dispatch '${active.dispatch_id}' is prepared without a launch grant. Finish it with the previous version or verify it was never launched and start a new run in a new receipt root.`,
        );
      }
      if (!active.provider) {
        throw new Error(
          `Active dispatch '${active.dispatch_id}' is missing replay metadata.`,
        );
      }
      return {
        dispatch_id: active.dispatch_id,
        step_index: active.step_index,
        attempt: active.attempt,
        stage: active.task_name,
        status: active.status,
        launch_granted: false,
        provider: active.provider,
        envelope_path: active.envelope_path,
        receipt_path: active.receipt_path,
      };
    }
  }

  request = parseDispatchRequest(requestInput);

  if (active) {
    throw new Error(
      `Cannot dispatch task: Active dispatch '${active.dispatch_id}' already has launch authorization. Verify the original execution and submit its completion report with 'complete'.`,
    );
  }

  if (isFinished(state)) {
    throw new Error(
      "Cannot dispatch task: Workflow is completed. Start a new run in a new receipt root.",
    );
  }
  assertNotPaused(state, "dispatch a task");

  const context = state.context ?? {};
  const config = state.config_snapshot ?? {};

  for (const item of request.predecessor_receipts) {
    if (typeof item !== "string" || !item.trim()) {
      throw new Error("Predecessor receipt path must be a non-empty string.");
    }
    const receipt = path.resolve(item);
    if (!fs.existsSync(receipt)) {
      throw new Error(`Predecessor receipt does not exist on disk: ${receipt}`);
    }
    if (fs.statSync(receipt).size === 0) {
      throw new Error(`Predecessor receipt at ${receipt} is empty.`);
    }
    const relative = path.relative(root, receipt);
    const internal =
      relative === "" ||
      (!relative.startsWith(`..${path.sep}`) &&
        relative !== ".." &&
        !path.isAbsolute(relative));
    if (
      internal &&
      !(state.completed_stages ?? []).some(
        (entry) => path.resolve(entry.receipt_path ?? "") === receipt,
      )
    ) {
      throw new Error(
        `Predecessor receipt '${receipt}' does not match any completed stage in this workflow run.`,
      );
    }
  }

  const evaluation = evaluateDispatch({
    workflow: state.workflow_snapshot,
    deliveryState: toDeliveryState(state),
    request: {
      stage: request.stage,
      objective: request.objective,
      provider: request.provider,
      scope: request.scope,
      parameters: request.parameters,
      receipt_template: request.receipt_template,
      attempt_intent: request.attempt_intent,
      rework_issue: request.rework_issue,
      originating_stage: request.parameters?.originating_stage as
        | string
        | undefined,
      branch: request.branch,
      commit: request.commit,
    },
    environmentDefaults: {
      delivery_target:
        (state.config_snapshot?.delivery_target as string | undefined) ||
        (context.delivery_target as string | undefined) ||
        (context.repository as string | undefined),
      base_remote:
        (state.config_snapshot?.base_remote as string | undefined) ||
        (context.base_remote as string | undefined),
      push_remote:
        (state.config_snapshot?.push_remote as string | undefined) ||
        (context.push_remote as string | undefined),
      worktree_container:
        (state.config_snapshot?.worktree_container as string | undefined) ||
        (context.worktree_container as string | undefined),
    },
    completedStages: state.completed_stages ?? [],
    preparedWorkspaces: state.prepared_workspaces ?? [],
    context: {
      branch: (context.branch as string | null | undefined) ?? undefined,
      commit: (context.commit as string | null | undefined) ?? undefined,
      worktree:
        (context.worktree as string | undefined) ??
        (context.working_directory as string | undefined),
    },
  });
  const task = evaluation.task;

  assertMatchesPendingStageDecision(state, task.stage, task.auxiliary);

  const step = state.next_step_index ?? 1;
  const prefix = String(step).padStart(2, "0");
  const dispatchId = `${prefix}-${task.stage}-issue-${task.issueId}-try-${task.attempt}`;
  const receiptPath = path.join(root, `${dispatchId}.md`);
  const envelopeFilename = `${prefix}-input.json`;
  const envelopePath = path.join(root, envelopeFilename);

  const repository =
    (state.config_snapshot?.delivery_target as string | undefined) ||
    (state.context?.delivery_target as string | undefined) ||
    (state.context?.repository as string | undefined) ||
    "local/repo";
  const baseBranch =
    (state.config_snapshot?.base_branch as string | undefined) ||
    (state.context?.base_branch as string | undefined) ||
    "main";
  const baseRemote =
    (state.config_snapshot?.base_remote as string | undefined) ||
    (state.context?.base_remote as string | undefined) ||
    "origin";
  const pushRemote =
    (state.config_snapshot?.push_remote as string | undefined) ||
    (state.context?.push_remote as string | undefined);
  const worktreeContainer =
    (state.config_snapshot?.worktree_container as string | undefined) ||
    (state.context?.worktree_container as string | undefined);
  const worktreeContainerResolved = state.config_snapshot
    ?.worktree_container_resolved as string | undefined;

  const primaryCheckoutRaw =
    (state.config_snapshot?.repo_checkout as string | undefined) ||
    (state.context?.repo_checkout as string | undefined) ||
    (state.context?.primary_checkout as string | undefined);
  const primaryCheckout = primaryCheckoutRaw?.trim()
    ? path.resolve(primaryCheckoutRaw.trim())
    : undefined;

  let workingDirectory: string;
  let resolvedBranch: string | null;
  let resolvedCommit: string | null;
  let preparedRecord: PreparedWorkspaceRecord | undefined;

  if (!request.workdir && primaryCheckout && isGitCheckoutDir(primaryCheckout)) {
    const materialized = materializeEnvironmentIntent({
      intent: task.environmentIntent,
      step,
      stage: task.stage,
      issueId: String(task.issueId),
      repoCheckout: primaryCheckout,
      repository,
      baseBranch,
      baseRemote,
      pushRemote,
      worktreeContainer,
      worktreeContainerResolved,
      preparedWorkspaces: state.prepared_workspaces ?? [],
    });
    workingDirectory = materialized.workingDirectory;
    resolvedBranch = materialized.resolvedBranch;
    resolvedCommit = materialized.resolvedCommit;
    preparedRecord = materialized.preparedRecord;
  } else {
    const env = resolveDispatchEnvironment(request, context, config);
    workingDirectory = env.workingDirectory;
    resolvedBranch = env.resolvedBranch;
    resolvedCommit = env.resolvedCommit;
  }

  const envelope = createEnvelope({
    schema_version: "1.0",
    task: {
      logical_stage: task.stage,
      step_index: step,
      attempt: task.attempt,
      root_issue_id: String(state.root_issue_id ?? "0"),
      current_issue_id: String(task.issueId),
    },
    provider: task.provider,
    environment: {
      working_directory: workingDirectory,
      ...(primaryCheckout ? { primary_checkout: primaryCheckout } : {}),
      repository,
      base_branch: baseBranch,
      branch: resolvedBranch,
      commit: resolvedCommit,
    },
    inputs: {
      objective: request.objective,
      scope: task.scope,
      acceptance_criteria: request.acceptance_criteria,
      predecessor_receipts: request.predecessor_receipts,
      parameters: task.parameters,
    },
    contract: {
      receipt_path: receiptPath,
      receipt_template: task.receiptTemplate,
    },
    budgets: {
      delivery_attempts_used: task.budgets.delivery_attempts_used,
      delivery_attempts_max: task.budgets.delivery_attempts_max,
      replans_used: task.budgets.replans_used,
      replans_max: task.budgets.replans_max,
    },
  });

  const nextPendingSelection = task.auxiliary
    ? (state.pending_stage_selection ?? null)
    : null;

  const nextState: RuntimeState = {
    ...state,
    ...applyNextDeliveryState(state, evaluation.nextDeliveryState),
    ...(preparedRecord
      ? {
          prepared_workspaces: [
            ...(state.prepared_workspaces ?? []),
            preparedRecord,
          ],
        }
      : {}),
    current_stage: task.stage,
    stage_status: "in_progress",
    next_step_index: step + 1,
    pending_stage_selection: nextPendingSelection,
    originating_stage_for_replan: task.originatingStage ?? null,
    active_dispatch: {
      dispatch_id: dispatchId,
      step_index: step,
      task_name: task.stage,
      issue_id: String(task.issueId),
      attempt: task.attempt,
      delivery_attempt: task.deliveryAttempt,
      originating_stage: task.originatingStage,
      status: "handed_off",
      authorized: true,
      envelope_path: envelopePath,
      receipt_path: receiptPath,
      provider: task.provider,
      request,
      request_identity_version: 2,
    },
    last_updated: new Date().toISOString(),
  };

  commitRun(root, {
    expected_previous_state: state,
    target_state: nextState,
    envelope: {
      filename: envelopeFilename,
      content: envelope,
    },
  });

  return {
    dispatch_id: dispatchId,
    step_index: step,
    envelope_path: envelopePath,
    receipt_path: receiptPath,
    attempt: task.attempt,
    status: "handed_off",
    launch_granted: true,
    stage: task.stage,
    provider: task.provider,
  };
}
