# Default Issue Delivery Workflow

- **Workflow Name**: default
- **Version**: 1.1.0
- **Initial Stage**: stage_1_plan
- **Target**: Coordinate end-to-end issue delivery from planning through implementation, landing, pipeline refactoring, integrated verification, and state recording.
- **Workflow Definition**: Defined in [default.json](default.json).

Follow the run's workflow snapshot when resuming. The stages below describe the default snapshot that declares `delivery_complete_stage: stage_4_refactor_audit`.

For earlier default snapshots without that field, complete the sequence with `stage_3_verify` first. Select it explicitly on the final landing. Accepted zero-diff work selects it automatically. After verification passes, select the audit. Audit `no_change` or a declined plan leads to research recording. If refactoring lands, repeat root verification on the updated HEAD, then proceed to research recording when it passes.

---

## Environment assignments & lifecycle

Apply [workspace lifecycle and dispatch](../references/workspaces.md) before every professional task.
Environment preparation and cleanup are defined as decoupled logical tasks (`workspace_prepare` and `workspace_cleanup`), executable via dedicated skill subagents.

| Logical Task | Assigned environment | Preparation Requirement |
| --- | --- | --- |
| `issue_plan` | Explicit existing repository checkout | Validated persistent checkout |
| `issue_work` | Prepared isolated feature worktree | Fresh or existing feature worktree for `current_issue_id` |
| `issue_land` | Same feature worktree | Retain verified worktree and latest delivered SHA |
| `issue_verify` | Prepared detached worktree | Detached worktree pinned to integrated base commit |
| `pipeline_refactor_audit` | Integrated checkout | Checked-out integrated base HEAD with accepted delivery evidence |
| `pipeline_refactor_execute` | Fresh refactor feature worktree | Prepared branch/worktree from current integrated base |
| `pipeline_refactor_redeliver` | Same refactor worktree | Retain refactor worktree with latest delivered SHA |
| `research_record` | Validated persistent checkout | Persistent checkout plus fixed shared research entry |
| `issue_finalize` | Retained persistent checkout | Accepted verification and research receipts |
| `workspace_cleanup` | Retained persistent checkout | Reconciled issue-tree resources, including evidenced historical resources |

Carry explicit artifact locations into verification and research recording. After all professional stages succeed, dispatch `issue_finalize`, then `workspace_cleanup`. Finish only after verified issue closure and zero retained cleanup targets.

---

## Auxiliary Stage — Workspace Preparation (`workspace_prepare`)

- **Stage ID**: `workspace_prepare`
- **Logical Task**: `workspace_prepare`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-workspace",
      "args": []
    }
  }
  ```
- **Objective**: Prepare and validate the Git execution directory (persistent checkout, isolated feature worktree, or pinned detached worktree) required for the target logical stage.
- **Inputs**: Target repository, base branch, requested feature branch or commit SHA, and workspace configuration.
- **Contract**: Writes Markdown receipt to `contract.receipt_path` and emits `{ execution_status, result: { repository, working_directory, worktree, branch, baseBranch, commit, created }, receipt_path, summary }`.
- **Routing**:
  - `succeeded`: Record environment in `<receipt_root>/state.json` under `context.workspaces` and proceed to the scheduled professional stage.
  - `blocked` or `failed`: Halt immediately and present Blocker Decision Board.

---

## Stage 1 — Planning and Decomposition (`stage_1_plan`)

- **Stage ID**: `stage_1_plan`
- **Logical Task**: `issue_plan`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-issue-plan",
      "args": []
    }
  }
  ```
- **Objective**: Determine whether subissues are needed and establish a filed, dispatch-ready execution plan.
- **Environment**: Explicit existing repository checkout validated by `workspace_prepare`.
- **Inputs**: Root objective, problem context, acceptance criteria, and delivery intent authorizing the planner to create necessary child issues and synchronize their native relationships and parent tasklist.
- **Expected Result**: Native `result.outcome` of `direct` or `decomposed`. The receipt contains the stage table, candidate disposition reasons, and parent-requirement coverage required by `pc-issue-plan`. For `decomposed`, include real child issue IDs and `blockedBy` dependencies in the compact result and preserve the full graph and verified filing evidence in the receipt.
- **Acceptance**: Before routing, check the planning evidence. A root `direct` requires one cohesive stage and reasons why other candidates lack separate acceptance checkpoints; a depth-limited `direct` requires verified parent evidence. A `decomposed` plan requires filed children, synchronized relationships and tasklist, and an acyclic dependency graph covering the planned work. For a structurally valid report with incomplete planning evidence, dispatch one fresh planner with the missing evidence and predecessor receipt; if still incomplete, halt to the Decision Board. Pending filing is not permission to implement the root instead.
- **Routing**:
  - Once planning completes and evidence is verified, the Orchestrator accepts the plan via `resolve --receipt-root "<receipt_root>" --decision continue --plan-dispatch-id "<dispatch_id>" --next-stage stage_2_work --reason "<reason>"`.
  - `direct`: The lifecycle kernel loads the verified planning completion record and builds a single-item sequence containing `root_issue_id`, setting `current_issue_id = root_issue_id` and transitioning `current_stage` to `stage_2_work`.
  - `decomposed`: The lifecycle kernel validates task dependencies, topological order, and child issue filing evidence, builds the ordered child delivery sequence, sets `current_issue_id` to the first child issue in the sequence, and transitions `current_stage` to `stage_2_work`. Execute child issues strictly sequentially through the delivery loop. Run landing when the work leaves a deliverable diff. Verification and finalization run at root scope. The root remains the integrated acceptance target.
  - **Plan Acceptance Idempotency**: Replaying the acceptance request with the identical `plan_dispatch_id` returns the previously accepted decision record idempotently; it does not re-initialize the sequence, rewind completed tasks, or unpause subsequent halts. Query active runtime state with `inspect`.
  - **Structural Replanning Boundary**: Structural replanning (modifying, adding, or deleting child tasks in an existing sequence) is outside this initial plan acceptance protocol. Re-submitting `plan_dispatch_id` cannot overwrite an existing delivery sequence. Adjustments to implementation approach without changing the issue structure route via standard `resolve`.
  - A successful plan completes planning only.

---

## Stage 2 — Issue Delivery Loop

Deliver the `current_issue_id` through the implementation stage and, when there is a deliverable diff, the landing stage.

### Stage 2.1 — Issue Implementation (`stage_2_work`)
- **Stage ID**: `stage_2_work`
- **Logical Task**: `issue_work`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-issue-work",
      "args": []
    }
  }
  ```
- **Objective**: Implement required code/tests for `current_issue_id` satisfying all acceptance criteria, including the subagent self-review and repairs required by `pc-issue-work`.
- **Environment**: Prepared isolated feature worktree for `current_issue_id` validated by `workspace_prepare`.
- **Inputs**: Current issue ID, acceptance criteria, predecessor receipts, and accepted workspace preparation with an explicit execution directory.
- **Expected Result**: The [implementation delivery evidence](../../pc-issue-work/SKILL.md#task-outputs) and recorded environment.
- **Routing**:
  - **Incomplete work**: When `complete` returns `continue_same_dispatch`, follow the [continuation and recovery procedure](../SKILL.md#same-conversation-continuation-for-incomplete-evidence).
  - `succeeded` with a deliverable diff: Transition to `stage_2_land`, passing the implementation receipt to the landing provider. A single delivery attempt covers work and landing.
  - `succeeded` with `result.no_change_base`: Review the current issue and attempt's work receipt, including the resolved target baseline SHA, empty PR diff evidence from the clean worktree, and passing evidence for each issue acceptance criterion. Check that the acceptance evidence applies to the target baseline. If it does, record the Git and acceptance rationale with `resolve --decision continue --no-change-dispatch-id "<work_dispatch_id>" --reason "<rationale>"`. The lifecycle records the no-change delivery and selects the next pending item, the configured initial completion stage, or root verification after targeted rework. If the evidence is insufficient, route back to `stage_2_work` with a new attempt and the missing evidence. When an older receipt reports zero diff but lacks the baseline SHA, dispatch work to verify the comparison and complete the evidence. Reuse valid computation results from the predecessor receipt. The Orchestrator makes this decision using the work receipt. It applies equally to direct delivery, decomposed delivery, and targeted rework.
  - `failed` or `rework_needed`: Execution stops and stays on `current_issue_id`. The orchestrator may explicitly initiate the next attempt for this issue via a new `dispatch` request with `attempt_intent: "new"`, which consumes only that issue's independent delivery budget. Other issues in the delivery sequence are unaffected, and previous attempt history is preserved without zeroing.

### Stage 2.2 — Landing and Merge (`stage_2_land`)
- **Stage ID**: `stage_2_land`
- **Logical Task**: `issue_land`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-pr-land",
      "args": []
    }
  }
  ```
- **Objective**: Review, verify pre-merge checks, and land (merge) the implementation changes.
- **Environment**: Same feature worktree with verified worktree and latest delivered SHA.
- **Inputs**: Implementation receipt with verified worktree and SHA. Pass issue association references without automatic closing keywords. Parent tasklists are updated after acceptance, not landing.
- **Expected Result**: Native `result.outcome`, `merged`, and, for `landed`, `mergedCommit`. The provider validates and uses predecessor worktree and SHA.
- **Routing**:
  - `landed` with verified merge evidence: Record merge evidence. For a child issue, advance directly to the next child issue in the ordered delivery sequence (`stage_2_work`), without child-level independent verification or finalization. Child issues with a deliverable diff rely on merge evidence for sequence progression; final closure verification is unified at root finalization. If children remain in the delivery sequence, pass the predecessor receipts to the next child’s `stage_2_work` and follow its delivery routing. On the last initial landing, add `--complete-sequence` to the landing acceptance decision and omit `--next-stage`. This returns scope to the root and selects the snapshot’s `delivery_complete_stage` (`stage_4_refactor_audit`). The same gate applies when the last item instead has accepted no-change evidence. Carry the root objective and all delivery receipts forward.
  - `rework_needed` or `failed`: Execution stays on `current_issue_id`. Routes to a fresh `stage_2_work` execution with `attempt_intent="new"`, consuming one delivery attempt from that issue's independent budget (maximum 3 delivery attempts per issue). Switching targets, run recovery, and post-merge repairs never zero consumed attempts. When budget is exhausted, further attempts are blocked.
  - `blocked`: Execution status `blocked` when prerequisites prevent landing; halt to Blocker Decision Board.

Accept a landing for `landed` with verified merge evidence.

---

## Stage 3 — Pipeline Reorganization

Organize touched pipeline files under scientific invariance with a human steering gate on proposed structural changes.

### Stage 3.1 — Pipeline Refactoring Audit & Plan (`stage_4_refactor_audit`)
- **Stage ID**: `stage_4_refactor_audit`
- **Logical Task**: `pipeline_refactor_audit`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-pipeline-refactor",
      "args": [
        "--audit"
      ]
    }
  }
  ```
- **Entry Gate**: All planned items have accepted delivery evidence (verified merge or accepted zero-diff work), and scope has returned to the root.
- **Objective**: Audit touched pipeline scope and generate the migration ledger without modifying code or filesystem structures.
- **Environment**: Integrated checkout at the base HEAD that contains the accepted deliveries.
- **Inputs**: Root objective, all accepted delivery receipts, integrated base HEAD, touched pipeline scope, target pipeline path, and migration ledger template. Use the work receipts and baseline for zero-diff items.
- **Expected Result**: Native `result.outcome` (`plan_ready`, `no_change`, or `out_of_scope`). For `plan_ready`, include `ledgerPath` and a concise summary of proposed path mappings and rewiring in `result`.
- **Routing**:
  - `no_change` with audit evidence: Select `stage_3_verify` against the audited integrated HEAD. For deliveries with no touched pipeline scope, record the delivery evidence that established the empty scope.
  - `plan_ready`: Record `resolve --decision wait_user` and present the migration ledger summary and path for user confirmation.
    - If approved: Dispatch `stage_4_refactor_execute` with the approved ledger receipt.
    - If skipped/rejected: Record the decision and select `stage_3_verify` against the audited integrated HEAD.
    - If scope adjustments requested: Dispatch replan or adjust scope.
  - `out_of_scope`: Route to `scope_replan`. Require rationale, affected objectives, and partial-change state in receipt.

### Stage 3.2 — Pipeline Refactoring Execution (`stage_4_refactor_execute`)
- **Stage ID**: `stage_4_refactor_execute`
- **Logical Task**: `pipeline_refactor_execute`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-pipeline-refactor",
      "args": [
        "--execute"
      ]
    }
  }
  ```
- **Objective**: Execute approved migration ledger atomically under scientific invariance.
- **Environment**: Fresh branch/worktree prepared from the current integrated base by `workspace_prepare`.
- **Inputs**: Approved migration ledger receipt, target pipeline path, compute environment. Reconcile ledger source paths with the new checkout before changes.
- **Expected Result**: Native `result.outcome` (`completed`, `failed`, or `blocked`) and whether files changed. Receipt records changed files, verification evidence, current worktree state, and remaining consistency work.
- **Routing**:
  - `completed` with changes: Transition to `stage_5_redeliver` after required checks.
  - `failed` or `blocked`: Present Decision Board.

---

## Stage 4 — Re-delivery of Pipeline Changes (`stage_5_redeliver`)

- **Stage ID**: `stage_5_redeliver`
- **Logical Task**: `pipeline_refactor_redeliver`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-pr-land",
      "args": []
    }
  }
  ```
- **Objective**: Deliver refactored pipeline files.
- **Environment**: Same refactor worktree with verified repository, branch, base branch, and commit.
- **Inputs**: Refactor receipt with verified repository, worktree, branch, base branch, and commit.
- **Expected Result**: Native `result.outcome` of `landed` with `mergedCommit`.
- **Routing**:
  - Apply Stage 2 landing gates and rework limit (max 3 delivery attempts). Use a fresh refactor specialist for structural repairs. Logic changes require replanning.
  - `landed`: Use `resolve --decision continue --next-stage stage_3_verify` in root scope. Pin its workspace to the integrated HEAD that includes the refactor merge and pass the merged commit and re-delivery receipt alongside the previously accepted delivery evidence.

---

## Stage 5 — Integrated Acceptance Verification (`stage_3_verify`)

- **Stage ID**: `stage_3_verify`
- **Logical Task**: `issue_verify`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-issue-verify",
      "args": []
    }
  }
  ```
- **Entry Gate**: All planned items have accepted delivery evidence. The pipeline audit found no applicable changes, the user declined the plan, or the approved refactor landed.
- **Objective**: Verify every original parent requirement and acceptance threshold against the final integrated HEAD and combined artifacts. Check that the delivered children collectively fulfill the parent, including cross-child integration; child receipts support this verification but do not replace it.
- **Environment**: Isolated detached worktree pinned to the integrated base commit prepared by `workspace_prepare`.
- **Inputs**: Parent objective, acceptance criteria, accepted delivery and audit receipts, and refactor execution and re-delivery receipts when applicable. Supply execution directory and expected SHA; the verifier validates and records them before checks. Pass both merge receipts and accepted no-change work receipts as delivery evidence for the integrated tree. Carry the accepted no-change baseline and receipt as issue and workspace ownership evidence into finalization and cleanup inventory reconciliation.
- **Expected Result**: Native `result.outcome` and `evaluatedHead`.
- **Routing**:
  - `verified`: Every original parent acceptance criterion has passing evidence for that integrated HEAD; transition to `stage_6_research_record`. Missing evidence or unmet criteria keep parent acceptance incomplete, even when all children are closed.
  - `rework_needed`: When parent acceptance identifies defects attributable to an existing issue, the orchestrator designates that issue for targeted rework via a new `dispatch` request with `rework_issue` set to that issue ID and `attempt_intent: "new"`. Targeted rework reuses the target issue's work/land loop and its own independent delivery budget, retaining previous attempt history without zeroing. Accept the reworked issue’s delivery and restore root scope. Compare the repair’s integrated changes with the previous audit and approval scope, including pipeline layout, entry points, and path mappings. When the repair affects that scope, select `stage_4_refactor_audit` with a rationale and repeat the audit and any approval and delivery it requires. Otherwise select `stage_3_verify` against the resulting integrated HEAD. For a rework landing, combine `--complete-sequence` with the explicit `--next-stage` in the landing acceptance decision. Accepted zero-diff rework selects root verification automatically. If separately evidenced changes affect the audit scope, select the audit in a subsequent `resolve` before verification. Reuse the other accepted delivery receipts. Gaps that cannot be attributed to an existing issue must be routed to replanning (`scope_replan`); the kernel rejects unattributable rework targets rather than guessing attribution or replacing the plan.

---

## Stage 6 — Research Records & State Finalization (`stage_6_research_record`)

- **Stage ID**: `stage_6_research_record`
- **Logical Task**: `research_record`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-research-state",
      "args": []
    }
  }
  ```
- **Objective**: Record final research state, artifact locations, and reproduction entry points.
- **Environment**: Validated persistent checkout plus the fixed shared research entry.
- **Inputs**: Completed delivery and verification receipts, validated persistent checkout, fixed shared research entry, and durable artifact locations.
- **Expected Result**: Updated record paths and pending decisions in `result`.
- **Routing**:
  - All gates satisfied: Dispatch `issue_finalize` for the root and all descendants, then `workspace_cleanup` with its reconciled resource inventory.
  - Unresolved decisions affecting required acceptance: Return to planning or human steering.

---

## Auxiliary Stage — Issue Finalization (`issue_finalize`)

- **Stage ID**: `issue_finalize`
- **Logical Task**: `issue_finalize`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-issue-verify",
      "args": []
    }
  }
  ```
- **Objective**: Execute the acceptance-backed closure task in its [closure contract](../../pc-issue-verify/references/closure.md).
- **Environment**: Retained persistent checkout, with durable acceptance and research receipts.
- **Inputs**: Root issue, current closure target, accepted integrated SHA, workspace preparation, acceptance and delivery receipts, and historical records. For root finalization, include completed research recording.
- **Gate**: Unified closure reconciliation happens after integrated acceptance and research recording. Child issues do not run independent finalize stages during Stage 2; their closed states and the parent tasklist are verified together during root finalization.
- **Result**: Use the [closure result contract](../../pc-issue-verify/references/closure.md) for issue fields, acceptance receipt paths, and the reconciled cleanup inventory.
- **Routing**: On `continue_same_dispatch`, follow the [same-conversation continuation](../SKILL.md#same-conversation-continuation-for-incomplete-evidence). If inspection reports missing or stale root verification, route to root verification before retrying finalization. Inspection offers cleanup after root finalization backed by current root verification.

---

## Auxiliary Stage — Workspace Cleanup (`workspace_cleanup`)

- **Stage ID**: `workspace_cleanup`
- **Logical Task**: `workspace_cleanup`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-workspace",
      "args": [
        "--cleanup"
      ]
    }
  }
  ```
- **Objective**: Remove eligible worktrees and merged local and remote task branches belonging to the root issue tree, including evidenced historical resources; retain changed or still-used resources with reasons.
- **Inputs**: Use the `cleanup.parameters` returned by `inspect` (e.g. `inspect --field cleanup.parameters --json`) according to the [cleanup resolution protocol](../references/workspaces.md#cleanup-resolution). Confirm durable artifact locations and completed-consumer status before dispatch.
- **Contract**: Writes cleanup receipt to `contract.receipt_path` and emits `{ execution_status: "succeeded", result: { outcome: "cleaned" | "incomplete", removed_paths: [...], retained_paths: [...], removed_branches: [...], retained_branches: [...] }, receipt_path, summary }`.
- **Routing**:
  - Follow the [cleanup resolution protocol](../references/workspaces.md#cleanup-resolution) through `finish_check.status: ready`. Preserve closed issues and accepted delivery.

---

## Stage — Replanning for Scope Boundaries (`scope_replan`)

When any stage reports `out_of_scope`:

- **Stage ID**: `scope_replan`
- **Logical Task**: `scope_replan`
- **Default Provider**:
  ```json
  {
    "provider": {
      "type": "skill",
      "target": "pc-issue-plan",
      "args": [
        "--replan"
      ]
    }
  }
  ```

1. Dispatch a fresh replanning provider with a scope-reassessment brief, original acceptance criteria, current authorization, predecessor receipts, current artifact state, and a validated planning checkout with explicit directory binding. Reassessment only; preserve existing issue-tracker state.
2. Route based on the planner's professional reassessment conclusion:
   | Planning Conclusion | Orchestrator Action |
   | --- | --- |
   | `revised_plan` | Execute the evidenced alternative within existing scope and acceptance criteria. |
   | `optional_improvement` | Record the deferred improvement and continue only when required acceptance remains satisfied. |
   | `decision_required` | Present the necessary scope, acceptance, or prerequisite decision to the user via Blocker Decision Board. |
3. A provider must establish a consistent, verified handoff state before continuing or deferring work after partial modifications. Arrange bounded recovery first when needed. Keep verified delivery evidence and identify any gates invalidated by the revised plan. Structural replanning that modifies, adds, or removes child tasks in an existing delivery sequence is outside this initial plan acceptance protocol; in-place adjustments route via standard resolve while preserving delivery sequences and landing evidence.
4. Allow at most 2 automatic replanning dispatches per originating stage and current issue. Track identity across revised task names, repairs, and resumptions. Increment count before dispatch and persist in receipt. A plan requiring expanded authorization or changed acceptance criteria goes directly to human steering. If 2 replans fail to enable progress, present attempted alternatives and remaining decision via Blocker Decision Board. Replanning and delivery-attempt budgets are independent and never reset one another.
