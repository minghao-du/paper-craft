# Default Issue Delivery Workflow

- **Workflow Name**: default
- **Version**: 3.0.0
- **Initial Stage**: stage_1_plan
- **Target**: Coordinate end-to-end issue delivery across 9 cognitive stages (planning, implementation with self-review, landing, pipeline refactoring, integrated verification, research recording, and scope replanning) with kernel-managed environment preparation and checkpointed closure/cleanup.
- **Workflow Definition**: Defined in [default.json](default.json).

Follow the run's workflow snapshot when resuming. The stages below describe the default 3.0.0 snapshot that declares `delivery_complete_stage: stage_4_refactor_audit`.

For legacy 1.x snapshots, consult the run's saved `workflow_snapshot` via `inspect`.

---

## Kernel-Managed Environment, Settlement & Gates

Apply [workspace lifecycle and dispatch](../references/workspaces.md) for every stage. Environment preparation, issue-tree closure, and workspace cleanup are kernel-owned deterministic operations rather than separate LLM workflow stages.

### Automatic `EnvironmentIntent` in `dispatch`

During `dispatch`, the lifecycle kernel derives an `EnvironmentIntent` from the target stage and current delivery state, prepares or validates the target Git directory automatically, and records the resolved environment in `<step_index>-input.json`:

| Logical Task | `EnvironmentIntent` | Kernel Action |
| --- | --- | --- |
| `issue_plan` | `primary_checkout` | Fast-forward clean `base_branch` from `base_remote` (best-effort pre-delivery) and validate persistent primary checkout |
| `issue_work` (initial or post-merge rework) | `fresh_feature_branch` | Create/reset isolated feature worktree & branch from current integrated base, linking `shared_paths` and live `output_paths` symlinks |
| `issue_work` (pre-merge retry/rework) | `reuse_unmerged_feature` | Reuse existing unmerged feature worktree & branch for `current_issue_id` |
| `issue_land` | `reuse_unmerged_feature` | Reuse verified unmerged feature worktree & branch for landing |
| `pipeline_refactor_audit` | `primary_checkout` | Fast-forward clean `base_branch` from `base_remote` and enforce the run's integrated commit (fail fast on mismatch or dirty state) |
| `pipeline_refactor_execute` | `fresh_feature_branch` | Create fresh refactor feature worktree & branch from current integrated base, linking `shared_paths` and live `output_paths` symlinks |
| `pipeline_refactor_redeliver` | `reuse_unmerged_feature` | Reuse refactor feature worktree & branch for redelivery |
| `issue_verify` | `detached_commit` | Prepare detached worktree pinned to integrated base commit (auto-fetching `base_remote/base_branch` if missing locally) with runtime-env symlinks, instance-scoped read-only projections for `output_paths`/non-env `shared_paths` (without exposing `primary_checkout`), and `./scratch/` for temporary verification outputs |
| `research_record` | `primary_checkout` | Fast-forward clean `base_branch` from `base_remote`, enforce the run's integrated commit (fail fast on mismatch/dirty state), and bind persistent checkout + shared research entry |
| `scope_replan` | `primary_checkout` or `reuse_unmerged_feature` | Validate/sync persistent checkout (enforcing integrated commit post-delivery) or active item worktree (item-scoped) |

### Inline `complete` + `resolve` Settlement & Routing

The default snapshot selects `issue_delivery_v1`. Submit the full report without steering flags and follow [the kernel action](../SKILL.md#3-execution-loop). The kernel saves an automatic decision and completion together. Use explicit settlement when judgment is required. The dispatch-ID anchors (`plan_dispatch_id`, `landing_dispatch_id`, and `no_change_dispatch_id`) are mutually exclusive. Standalone `resolve` remains available for pausing (`wait_user`, `halt`), resuming from a pause (bare `resolve --decision continue` resumes without mutating the delivery sequence or current stage), skipping a discretionary gate, or invoking terminal `finish`.

### `GateDisposition` (`mandatory` vs `discretionary`)

**Core principle: correctness > token saving; when in doubt, always dispatch the stage.**

After `delivery_complete_stage` (`stage_4_refactor_audit`), `inspect` reports `gate_dispositions` evaluating whether `stage_4_refactor_audit`, `stage_3_verify`, and `stage_6_research_record` are `mandatory` or `discretionary` based on deterministic run facts:

| Stage | `mandatory` Guardrails (Cannot Skip) | `discretionary` Scope (Skippable via `--skip-stage <stage>`) |
| --- | --- | --- |
| `stage_4_refactor_audit` | Touched Git paths across accepted deliveries hit any pipeline file (`workflow/`, `Snakefile`, `*.smk`, `config/*.yaml`, `config/schema.json`, `config/profiles/`, `workflow/scripts/`). | Zero pipeline files were touched across all accepted deliveries. |
| `stage_3_verify` | Any of: `decomposed` (multi-child delivery), `refactor_landed` (approved pipeline refactor merged), `no_change` (any item delivered with `no_change_base`), `external_compute !== "none"`, or `artifact_locations` non-empty. | Small pure-code `direct` delivery with `external_compute: "none"` and empty `artifact_locations` where `pc-issue-work` self-review and quality gates already cover every parent criterion. |
| `stage_6_research_record` | Any work, verification, or refactor receipt reports `research_state_impact === "required"`. | All applicable receipts report `research_state_impact === "none"` and no scientific findings or decisions require updating shared research state. |

When a gate's disposition is `mandatory`, `--skip-stage <stage>` is rejected by the kernel. Only skip a `discretionary` gate when the rationale clearly confirms no audit, verification, or research recording gap remains; otherwise, dispatch the stage.

### Checkpointed `resolve --decision finish`

When all required stages (or approved skips) are complete, `resolve --decision finish --reason "<reason>"` executes `closeTree` (`packages/issues`) and `cleanup` (`packages/workspace`) deterministically inside the kernel:
- Progress is checkpointed after each completed closure or worktree/branch removal so retries resume without repeating already-settled operations.
- When the run has an integrated commit, `cleanup` also best-effort fast-forwards the primary checkout's `base_branch` from `base_remote` and records the outcome (`synced` or `skipped` with `reason` and optional `manual_sync_command` when a safe Git sync command applies) in `finalization.cleanup.primary_checkout` without blocking completion on dirty or non-`base_branch` primary checkouts.
- If `closeTree` or `cleanup` encounters an unresolvable failure or retained resource (`blocked` or `incomplete`, e.g., dirty/unmerged worktree, non-cleanable ignored files, tampered read-only projection, environment hygiene violation, unresolved ownership, or GitHub API failure), the kernel persists the checkpoint diagnostics and escalates to the Blocker Decision Board. Resolve the blocker and re-run `resolve --decision finish` from the saved checkpoint. Zero-copy fail-closed cleanup never copies files out of worktrees to the primary checkout.

Carry explicit `artifact_locations` into verification and research recording.
For remote compute, advance the delivery sequence only after the current item is accepted
with its required artifact delivery. Follow the
[workspace release rules](../../pc-workspace/references/remote-delivery.md#release-run-resources)
for retained remote run directories. Their cleanup can proceed independently of sequence advancement.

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
- **Environment**: `primary_checkout` prepared automatically by `dispatch`.
- **Inputs**: Root objective, problem context, acceptance criteria, and delivery intent authorizing the planner to create necessary child issues and synchronize their native relationships and parent tasklist.
- **Expected Result**: Native `result.outcome` of `direct` or `decomposed`. For `direct`, include a concise rationale in `result.reason` and the receipt. For `decomposed`, put the ordered children in the full report, for example `"result": {"outcome":"decomposed","plan":{"tasks":[{"number":101,"blockedBy":[]},{"number":102,"blockedBy":[101]}]}}`. Keep the full graph and verified filing evidence in the receipt.
- **Corrections**: For `continue_same_dispatch`, send the diagnostics back to the original planner and resubmit its corrected report against the same receipt. Reuse filed children. A missing or empty receipt is a protocol error. Route `out_of_scope` to scope reassessment without accepting a plan.
- **Acceptance**: Before routing, check the planning evidence. A root `direct` requires a concise rationale grounded in the 3-criterion correctness & risk-driven decomposition standard; a depth-limited `direct` requires verified parent evidence. A `decomposed` plan requires filed children, synchronized relationships and tasklist, and an acyclic dependency graph covering the planned work. For a structurally valid report with incomplete planning evidence, dispatch one fresh planner with the missing evidence and predecessor receipt; if still incomplete, halt to the Decision Board. Pending filing is not permission to implement the root instead.
- **Routing**:
  - Once planning completes and evidence is verified, accept the plan via inline `complete` (or standalone `resolve`) with `--decision continue --plan-dispatch-id "<dispatch_id>" --next-stage stage_2_work --reason "<reason>"`.
  - `direct`: The lifecycle kernel loads the verified planning completion record and builds a single-item sequence containing `root_issue_id`, setting `current_issue_id = root_issue_id` and transitioning `current_stage` to `stage_2_work`.
  - `decomposed`: The planner verifies child issue filing. The lifecycle kernel validates task dependencies and topological order, builds the ordered child delivery sequence, sets `current_issue_id` to the first child issue in the sequence, and transitions `current_stage` to `stage_2_work`. Execute child issues strictly sequentially through the delivery loop. Run landing when the work leaves a deliverable diff. Verification and research recording run at root scope. The root remains the integrated acceptance target.
  - **Plan Acceptance Idempotency**: Replaying the acceptance request with the identical `plan_dispatch_id` returns the previously accepted decision record idempotently; it does not re-initialize the sequence, rewind completed tasks, or unpause subsequent halts. Follow the current top-level `next_action` on `complete --compact`. Use `inspect` after replaying standalone `resolve` or noncompact settlement.
  - **Structural Replanning Boundary**: Structural replanning (modifying, adding, or deleting child tasks in an existing sequence) is outside this initial plan acceptance protocol. Re-submitting `plan_dispatch_id` cannot overwrite an existing delivery sequence. Adjustments to implementation approach without changing the issue structure route via standard `resolve`.
  - Both `resolve` and `dispatch` require an accepted plan to start delivery. A later non-auxiliary completion supersedes an unaccepted proposal. If no proposal remains eligible, resolve the blocker or renew planning before delivery.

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
- **Environment**: `fresh_feature_branch` (initial attempt or post-merge rework) or `reuse_unmerged_feature` (pre-merge retry/rework) prepared automatically by `dispatch`.
- **Inputs**: Current issue ID, acceptance criteria, and scoped predecessor receipts (only upstream receipts relevant to this task).
- **Before dispatch**: Compare relevant upstream findings with the dependent issue's binding requirements and scope. Assign unverified differences to preflight checks. If a confirmed incompatibility prevents acceptance and the dependent issue cannot fix it within scope, defer its dispatch. Target the responsible issue for rework via `rework_issue`, or route to scope reassessment if ownership is unclear. After repair, assess which prior checks the integrated changes invalidate. Reuse valid evidence and require fresh passing results for invalidated checks before resuming dependent work.
- **Expected Result**: The [implementation delivery evidence](../../pc-issue-work/SKILL.md#task-outputs), including `research_state_impact` (`"required"` | `"none"`) and `research_impact_reason`. Note: changed Git paths are collected deterministically by the kernel from Git rather than hand-listed in `result`.
- **Routing**:
  - **Incomplete work**: When `complete` returns `continue_same_dispatch`, follow the [continuation and recovery procedure](../SKILL.md#same-conversation-continuation-for-incomplete-evidence).
  - `succeeded` with a deliverable diff: The kernel selects landing on a positive Git diff and binds the current work receipt. A single delivery attempt covers work and landing.
  - `succeeded` with `result.no_change_base`: Review the current issue and attempt's work receipt, including the resolved target baseline SHA, empty PR diff evidence from the clean worktree, and passing evidence for each issue acceptance criterion. Check that the acceptance evidence applies to the target baseline. If it does, record the Git and acceptance rationale with `--decision continue --no-change-dispatch-id "<work_dispatch_id>" --reason "<rationale>" [--next-stage <stage>] [--skip-stage <stage>]` (symmetric with `--landing-dispatch-id`). The kernel atomically records the no-change delivery and advances `current_issue_id` to the next unsettled child item in topological order (selecting `stage_2_work` unless overridden) or, once all planned items are settled, marks the sequence completed, restores `current_issue_id = root_issue_id`, and routes to `delivery_complete_stage` (`stage_4_refactor_audit`) on initial completion (unless skipped or overridden via `--next-stage`) or the explicit `--next-stage` on targeted rework (or when skipping `delivery_complete_stage` while other gates remain unresolved). If the evidence is insufficient, route back to `stage_2_work` with a new attempt and the missing evidence. When an older receipt reports zero diff but lacks the baseline SHA or structured review evidence, dispatch work to verify the comparison and complete the evidence. Reuse valid computation results from the predecessor receipt. It applies equally to direct delivery, decomposed delivery, and targeted rework.
  - Execution status `blocked` or `failed`: Stay on `current_issue_id` and follow [Halt & Escalation](../SKILL.md#halt--escalation-protocol). Include any `workspace_handoff` obstacle from `complete` in the Decision Board. Resolve `preserved` conditions before retrying. A clean or saved workspace does not authorize a retry.
  - For an approved new attempt or `rework_needed`, dispatch with `attempt_intent: "new"` against this issue's budget. The kernel identifies saved work in the assigned environment. Supply relevant findings. For interrupted work, follow [Dispatch Recovery](../SKILL.md#dispatch-recovery).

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
- **Objective**: Push branch, open/update PR, verify PR hygiene and pre-merge checks via `pr-evidence` (`--enforce-hygiene`), and land (merge) the implementation changes.
- **Environment**: `reuse_unmerged_feature` retaining the verified worktree and latest delivered SHA from `stage_2_work`.
- **Inputs**: Scoped `predecessor_receipts` containing only the current `stage_2_work` receipt with verified worktree and SHA. Pass issue association references (`Refs #<issue>`) without automatic closing keywords. Parent tasklists are updated at `finish` after acceptance, not at landing.
- **Expected Result**: Native `result.outcome`, `merged`, and, for `landed`, `mergedCommit`.
- **Routing**:
  - `landed` with verified merge evidence: Accept the landing with `--decision continue --landing-dispatch-id "<dispatch_id>" --reason "<reason>" [--next-stage <stage>] [--skip-stage <stage>]`.
    - When unsettled child items remain in the delivery sequence, the kernel atomically records the landing, advances `current_issue_id` to the next unsettled child in topological order, and selects `stage_2_work` (unless overridden). Pass only relevant predecessor receipts to the next child's `stage_2_work` and follow its delivery routing.
    - When all planned items are settled, the kernel atomically marks the sequence completed and restores `current_issue_id = root_issue_id`. On initial sequence completion, it defaults to `delivery_complete_stage` (`stage_4_refactor_audit`) unless skipped via `--skip-stage` or overridden via `--next-stage`. Evaluate `inspect.gate_dispositions`: if `stage_4_refactor_audit` is `discretionary` (no pipeline files touched) and clearly unnecessary, you may skip it with `--skip-stage stage_4_refactor_audit` (specifying `--next-stage` explicitly if other gates remain unresolved); otherwise dispatch `stage_4_refactor_audit`.
    - On targeted rework completion (or when skipping `delivery_complete_stage` while other gates remain unresolved), `--next-stage` must be specified explicitly.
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
- **Entry Gate**: All planned items have accepted delivery evidence (verified merge or accepted zero-diff work), and scope has returned to the root. If `inspect.gate_dispositions.stage_4_refactor_audit` is `discretionary` (zero pipeline files touched), it may be skipped via `--skip-stage stage_4_refactor_audit` with explicit rationale; when `mandatory`, dispatch is required.
- **Objective**: Audit touched pipeline scope and generate the migration ledger without modifying code or filesystem structures.
- **Environment**: `primary_checkout` at the integrated base HEAD containing the accepted deliveries.
- **Inputs**: Root objective, scoped delivery receipts that touched pipeline files (or work receipts/baseline for zero-diff items), integrated base HEAD, touched pipeline scope, target pipeline path, and migration ledger template.
- **Expected Result**: Native `result.outcome` (`plan_ready`, `no_change`, or `out_of_scope`). For `plan_ready`, include `ledgerPath` and a concise summary of proposed path mappings and rewiring in `result`.
- **Routing**:
  - `no_change` with audit evidence: Advance toward `stage_3_verify` (or skip `stage_3_verify` only if its `GateDisposition` is `discretionary` and clearly satisfied).
  - `plan_ready`: The kernel pauses automatically. Present the migration ledger summary and path for user confirmation.
    - If approved: Dispatch `stage_4_refactor_execute` with the approved ledger receipt.
    - If skipped/rejected: Record the decision and advance to `stage_3_verify` (or evaluate its `GateDisposition`).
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
- **Environment**: `fresh_feature_branch` prepared automatically by `dispatch` from the current integrated base.
- **Inputs**: Approved migration ledger receipt, target pipeline path, compute environment. Reconcile ledger source paths with the new checkout before changes.
- **Expected Result**: Native `result.outcome` (`completed`, `failed`, or `blocked`) and whether files changed. Receipt records changed files, verification evidence, current worktree state, and remaining consistency work.
- **Routing**:
  - `completed` with changes: Report the full verified commit and [structured review evidence](../../lib/project-quality.md#delivery-review-evidence). The kernel selects redelivery on a positive Git diff.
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
- **Environment**: `reuse_unmerged_feature` retaining the refactor worktree with verified repository, branch, base branch, and commit.
- **Inputs**: Refactor execution receipt (`stage_4_refactor_execute`) with verified repository, worktree, branch, base branch, and commit.
- **Expected Result**: Native `result.outcome` of `landed` with `mergedCommit`.
- **Routing**:
  - Apply Stage 2 landing gates and rework limit (max 3 delivery attempts). Use a fresh refactor specialist for structural repairs. Logic changes require replanning.
  - `landed`: A confirmed refactor merge selects integrated verification automatically. It does not settle a sequence item. The kernel supplies the accepted evidence.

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
- **Entry Gate**: All planned items have accepted delivery evidence, and pipeline audit found no applicable changes, the user declined the refactor plan, or the approved refactor landed. If `inspect.gate_dispositions.stage_3_verify` is `discretionary` (small pure-code `direct` delivery with `external_compute: "none"` and no `artifact_locations`), it may be skipped via `--skip-stage stage_3_verify` with rationale; when `mandatory` (`decomposed`, `refactor_landed`, `no_change`, `external_compute !== "none"`, or `artifact_locations` non-empty), dispatch is required. Remember: correctness > token saving; when in doubt, always dispatch `stage_3_verify`.
- **Objective**: Verify every original parent requirement and acceptance threshold against the final integrated HEAD and combined artifacts (read-only verification; issue closure happens later in kernel `finish`). Check that delivered children collectively fulfill the parent, including cross-child integration.
- **Environment**: `detached_commit` pinned to the integrated base commit prepared automatically by `dispatch`.
- **Inputs**: Parent objective, acceptance criteria, and scoped accepted delivery, audit, and refactor receipts. Supply execution directory and expected SHA; the verifier validates `evaluatedHead` before checks. The kernel supplies both merge receipts and accepted no-change work receipts for the integrated tree.
- **Expected Result**: Native `result.outcome` and `evaluatedHead`.
- **Routing**:
  - `verified`: Every original parent acceptance criterion has passing evidence for that integrated HEAD. Evaluate `inspect.gate_dispositions.stage_6_research_record`: if `mandatory` (`research_state_impact === "required"`), transition to `stage_6_research_record`; if `discretionary` (`research_state_impact === "none"` across receipts), either dispatch `stage_6_research_record` when in doubt or skip via `--skip-stage stage_6_research_record` and invoke `resolve --decision finish`.
  - `rework_needed`: When parent acceptance identifies defects attributable to an existing issue, designate that issue for targeted rework via a new `dispatch` request with `rework_issue` set to that issue ID and `attempt_intent: "new"`. Targeted rework reuses the target issue's work/land loop and its own independent delivery budget, retaining previous attempt history without zeroing. Accept the reworked issue's delivery and restore root scope. Compare the repair's integrated changes with the previous audit and approval scope: when the repair hits pipeline files or affects that scope, select `stage_4_refactor_audit`; otherwise select `stage_3_verify` against the resulting integrated HEAD. For a rework landing, settle via `--decision continue --landing-dispatch-id "<dispatch_id>" --next-stage <stage_4_refactor_audit|stage_3_verify> --reason "<reason>"` (`--next-stage` must be specified explicitly on targeted rework completion). For accepted zero-diff rework, settle via `--decision continue --no-change-dispatch-id "<work_dispatch_id>" --next-stage <stage_4_refactor_audit|stage_3_verify> --reason "<rationale>"`. Gaps that cannot be attributed to an existing issue must be routed to `scope_replan`.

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
- **Entry Gate**: `mandatory` when `research_state_impact === "required"` in any accepted delivery, refactor, or verification receipt; `discretionary` (skippable via `--skip-stage stage_6_research_record` with rationale) when all receipts report `research_state_impact === "none"`.
- **Objective**: Record final research state, artifact locations, and reproduction entry points.
- **Environment**: `primary_checkout` plus the fixed shared research entry.
- **Inputs**: Scoped delivery and verification receipts carrying findings/artifacts, persistent checkout, fixed shared research entry, and durable `artifact_locations`.
- **Expected Result**: Updated record paths and pending decisions in `result`.
- **Routing**:
  - All gates satisfied: Invoke `resolve --decision finish --reason "<reason>"` so the kernel executes checkpointed `closeTree` + `cleanup` and marks the workflow completed. If `finish` reports `blocked` or `incomplete`, follow the [Halt & Escalation Protocol](../SKILL.md#halt--escalation-protocol).
  - Unresolved decisions affecting required acceptance: Return to planning or human steering (`wait_user`).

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

1. Dispatch a fresh replanning provider with a scope-reassessment brief, original acceptance criteria, current authorization, scoped predecessor receipts, and current artifact state. Reassessment only; preserve existing issue-tracker state.
2. Route based on the planner's professional reassessment conclusion:
   | Planning Conclusion | Orchestrator Action |
   | --- | --- |
   | `revised_plan` | Execute the evidenced alternative within existing scope and acceptance criteria. |
   | `optional_improvement` | Record the deferred improvement and continue only when required acceptance remains satisfied. |
   | `decision_required` | Present the necessary scope, acceptance, or prerequisite decision to the user via Blocker Decision Board. |
3. A provider must establish a consistent, verified handoff state before continuing or deferring work after partial modifications. Arrange bounded recovery first when needed. Keep verified delivery evidence and identify any gates invalidated by the revised plan. Structural replanning that modifies, adds, or removes child tasks in an existing delivery sequence is outside this initial plan acceptance protocol; in-place adjustments route via standard `resolve` while preserving delivery sequences and landing evidence.
4. Allow at most 2 automatic replanning dispatches per originating stage and current issue. Track identity across revised task names, repairs, and resumptions. Increment count before dispatch and persist in receipt. A plan requiring expanded authorization or changed acceptance criteria goes directly to human steering. If 2 replans fail to enable progress, present attempted alternatives and remaining decision via Blocker Decision Board. Replanning and delivery-attempt budgets are independent and never reset one another.
