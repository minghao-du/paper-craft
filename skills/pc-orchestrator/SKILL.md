---
name: pc-orchestrator
description: Pure dispatch orchestrator — coordinate Issue delivery workflows strictly through subagent delegation through specialist skills and fixed lifecycle helpers.
---

# /pc-orchestrator

The Orchestrator coordinates end-to-end Issue delivery strictly through subagent delegation.
It follows kernel actions, supplies task context, and handles decisions that require judgment.

## Execution Discipline & State Authority

The Orchestrator **never performs concrete domain work itself**. It is strictly prohibited from:
- Editing, creating, or modifying repository source code, tests, build configurations, or domain assets directly.
- Running test suites, builds, linters, or repository code execution commands via Bash.
- Performing Git operations (branching, commits, merges, worktrees) or GitHub CLI operations (`gh`).
- Reviewing code diffs or judging domain implementation correctness directly.

All domain work, file modifications, git/PR operations, and specialist judgments are performed
exclusively by dedicated Specialist Subagents.

### Authorized Orchestrator Responsibilities
The Orchestrator's sole responsibilities are:
1. Receiving the root Issue and goal from the user.
2. Maintaining workflow runtime state exclusively via the lifecycle kernel helper (`packages/orchestrator/src/cli.ts`), never editing `<receipt_root>/state.json` directly.
3. Requesting Task Input Envelopes and launch authorization from the kernel and launching specialist subagents through the platform adapter.
4. Checking execution reports and consuming professional conclusions.
5. Following the selected stage and deciding discretionary routes and repairs.
6. Halting and presenting a Blocker Decision Board when blocked, failed, or when retry budgets expire. Request a concise blocker or decision-options summary from a specialist when needed for the board.

---

## Platform Dispatch Adapter & Execution Providers

Workflow stages are executed through modular Execution Providers resolved at runtime. In accordance
with the pure-skill architecture, execution providers are strictly skill-based:

### 1. Execution Provider Resolution & Override Boundaries
For every stage, the Orchestrator evaluates `stage.provider`:
- **`skill` Provider** (`type: "skill"`): Dispatches a specialist through the current platform adapter. Supply the designated skill (`target: "<skill-name>"`) and the absolute Task Input Envelope path in the standardized slim prompt.
- **Provider Override Boundaries**: Role classification depends on `logical_task`, not special stage IDs. Ordinary stages (e.g. `issue_work`, `research_record`, or custom non-sensitive stages) allow explicit runtime provider overrides. However, evidence-sensitive roles (`issue_plan`/`scope_replan`, `issue_land`/`pipeline_refactor_redeliver`, `issue_verify`, `pipeline_refactor_audit`, `pipeline_refactor_execute`) strictly require their dispatch provider `type` and `target` to match the validated workflow definition snapshot. Unauthorized overrides on evidence-sensitive stages are rejected at dispatch time to safeguard critical delivery and acceptance integrity.

### 2. Platform Adapter

Before requesting a launch grant, select the adapter for the current session using [In-session agent platform](../lib/agent-platform.md). Verify that the native tools can launch, await, and continue the same worker. If the adapter is unavailable, halt to the Decision Board with the missing capability. The adapter supplies only worker transport. Provider resolution, workflow routing, envelopes, and report validation use the same contracts on both hosts.

---

## Subagent Dispatch & Receipt Protocol

### Issue Tracking Model
Every workflow maintains two issue identifiers:
- `root_issue_id`: The originating parent Issue assigned to this Orchestrator workflow.
- `current_issue_id`: The specific Issue currently in flight (equals `root_issue_id` for atomic issues; represents child sub-issue during decomposed execution).

### Task Input Envelope Standard

The lifecycle kernel writes the structured Task Input Envelope to
`<receipt_root>/<step_index>-input.json` and assigns its receipt path on each new dispatch.

The Task Input Envelope schema contains 7 top-level sections:
1. `schema_version`: Always `"1.0"`.
2. `task`: `{ "logical_stage": string, "step_index": int, "attempt": int, "root_issue_id": string, "current_issue_id": string }` (`step_index` uniquely identifies every invocation in the run; `attempt` reflects the active issue's current `delivery_attempt` or, on replanning roles, replan count rather than per-stage invocation count).
3. `provider`: `{ "type": "skill", "target": string, "args": string[] }`.
4. `environment`: `{ "working_directory": string, "primary_checkout"?: string, "repository": string, "base_branch": string, "branch": string | null, "commit": string | null }` (`primary_checkout` is omitted on `issue_verify` detached envelopes).
5. `inputs`: `{ "objective": string, "scope": string, "acceptance_criteria": string[], "predecessor_receipts": string[], "parameters": object }`.
6. `contract`: `{ "receipt_path": string, "receipt_template": string }`.
7. `budgets`: `{ "delivery_attempts_used": int, "delivery_attempts_max": int, "replans_used": int, "replans_max": int }`.

The kernel reserves `inputs.parameters.review_evidence` for landing and redelivery. It binds the validated review to the current work or refactor commit under the default transition policy. Never supply it in a request. Without this evidence, use the [PR review fallback](../pc-pr-land/SKILL.md#step-2-pre-merge-gate-orchestrated-vs-manualunreviewed).

Resolve `receipt_root` once from the initial absolute checkout supplied in the task environment,
defaulting to `<initial-checkout>-worktrees/.paper-craft/receipts/issue-<root_issue_id>/`.
An explicit root takes precedence. Keep it fixed across worktrees, stages, and retries.
Use filenames:
- Task Input Envelope: `<receipt_root>/<step_index>-input.json`
- Durable Markdown Receipt: `<receipt_root>/<step_index>-<task_name>-issue-<current_issue_id>-try-<attempt>.md`
Assign a unique, increasing `step_index` to every invocation in the run and retain it on recovery; `task.attempt` (and `-try-<attempt>` in the receipt filename) reflects the active issue's current `delivery_attempt` (or replan count on replanning roles) rather than per-stage invocation count.
Use the receipt basename as `dispatch_id`. Rework tasks also identify `original_dispatch_id`.
Before launch, assign a dedicated absolute JSON path `<receipt_root>/<step_index>-report.json` in the prompt, separate from the Markdown receipt. Keep it fixed for corrections within this dispatch. The assigned paths authorize these writes. Providers create parent directories as needed. Keep envelopes, reports and receipts outside source checkouts and commits.

### Standardized Slim Prompt Standard (~15 lines)

When dispatching a `skill` provider, the Orchestrator sends a concise, standardized prompt (~15 lines).
The subagent reads its full task context directly from `<step_index>-input.json`, eliminating prompt drift:

```markdown
You are the specialist agent executing stage: `<logical_stage>`.
Task Input Envelope: `<receipt_root>/<step_index>-input.json`

Instructions:
1. Read the Task Input Envelope at the path above to obtain your full task context, inputs, predecessor receipts, environment, and contract requirements.
2. Bind your execution to `environment.working_directory` (using `environment.primary_checkout` when referencing unlinked primary-repo assets), read `AGENTS.md` (or `CLAUDE.md` if absent) there plus any project/compute policies it references before running domain commands or editing repository files, and follow `<absolute_provider_skill_path>`. Project language rules for documentation/receipts do not override deterministic CLI-generated mechanical receipts.
3. Complete the assigned objective adhering to `inputs.acceptance_criteria`.
4. Ensure a durable Markdown receipt exists at `contract.receipt_path` matching `contract.receipt_template` — if a deterministic skill CLI already wrote it, preserve that file verbatim without translating, enriching, or rewriting it.
5. Prepare the full JSON execution report with execution_status (succeeded, blocked or failed), result (all required evidence), receipt_path (assigned Markdown path) and summary (one sentence).
6. For large reports, write that JSON to `<absolute_report_path>` and return only the same four fields with result limited to report_path (that absolute JSON path) and key conclusions. For small reports return only the full JSON inline.
```

### Execution Report Contract

The Markdown [receipt](templates/subagent-receipt.template.md) and machine-readable execution report serve different purposes. A small report can travel inline:

```json
{
  "execution_status": "succeeded",
  "result": { "outcome": "verified" },
  "receipt_path": "/absolute/path/to/receipt.md",
  "summary": "Integrated acceptance verified"
}
```

Use the assigned file for large evidence such as per-job deliveries. Preserve every job and its original structured evidence in the full report. Return only a four-field message with identical status, receipt path and summary. Include `result.report_path` and the key conclusions needed for the stage (e.g. verified commit, outcome, blockers or recovery action). The path is a handoff instruction for the Orchestrator. Keep it out of the submitted evidence.

- `succeeded` — The assigned evaluation or work produced a valid professional conclusion.
  Review findings, unmet acceptance criteria, and `out_of_scope` can all be valid conclusions.
- `blocked` — A missing prerequisite, access barrier, or environment conflict prevents
  completing the assigned task. Preserve any partial findings and the required intervention.
- `failed` — An execution error or unrecoverable report defect prevents a reliable result.
  Record known side effects and the last confirmed state.

`result` is an object containing the professional conclusion and fields needed for routing.
Retain native terms such as `direct`, `decomposed`, `landed`, `verified`, `rework_needed`,
`no_change`, and `out_of_scope`. `outcome` and `verdict` inside `result` remain domain fields.
An execution status alone never establishes stage acceptance or completion of the root issue.

Keep full findings, environment, evidence, and predecessor references in the receipt.
For tasks with no named domain outcome, request their concrete completion facts in `result`,
such as the verified implementation commit or updated record paths.

### Report Checks and Protocol Integrity

Before routing, check the four required fields (`execution_status`, `result`, `receipt_path`, and `summary`),
the execution-status enum, an object-valued `result`, the assigned absolute receipt path, and a one-sentence summary.
Match the worker and dispatch, any reported ID, the assigned nonempty Markdown receipt, and the reported environment to the grant. For file handoff, require the exact assigned JSON path and check the full report's identity, status, receipt path, summary and required conclusions against the message and task. Read only the fields needed for these checks and judgment. Leave bulk evidence validation to the kernel. For mismatched identities or inconsistent summaries, halt without submitting either version. Never submit a message summary, a compact CLI response or reconstructed evidence as the report.

#### Same-Conversation Continuation for Incomplete Evidence

1. Submit the full report with `complete --compact --receipt-root "<receipt_root>" --dispatch-id "<dispatch_id>" --report "<absolute_report_path>"` (or pass the full inline JSON to `--report`). An `action: "continue_same_dispatch"` response
   identifies evidence to correct and leaves the dispatch open. Forward `missing_evidence` and
   `diagnostics` (when present) verbatim to the original worker via the adapter, and resubmit
   that worker's corrected full report with the same dispatch ID and assigned paths. Recheck the updated handoff before resubmission. Do NOT
   inspect Paper-Craft source code or guess internal validation rules to diagnose the error
   yourself.
2. For initial `issue_plan`, preserve the verified issue identities and dependencies in `result.plan.tasks` for a decomposed plan. Correct the full report without repeating verified filing. Only accept a current `direct` or `decomposed` proposal after checking its evidence. An `out_of_scope` report calls for reassessment.
3. For `issue_work`, follow the [delivery evidence contract](../pc-issue-work/SKILL.md#task-outputs).
4. For issue work and refactor execution, obtain [structured review evidence](../lib/project-quality.md#delivery-review-evidence) for the verified HEAD from the original worker. If a required review cannot run, have the worker return `blocked` with the recovery action.

If the original worker is unreachable, follow [dispatch recovery](#dispatch-recovery).

If a report is missing, unparseable, contradictory, or the referenced receipt file does not exist,
the Orchestrator follows Constitution's **Fail Fast**:
- Pass a malformed but readable full report for the known active dispatch to `complete --compact --dispatch-id "<dispatch_id>"` so the helper can record the protocol error. The helper also records missing or empty assigned receipts for a correlated active dispatch. Missing or unreadable report files and conflicting IDs leave run state untouched. Never edit `state.json` directly.
- Halt immediately and present the Blocker Decision Board to the user with the observed defect and last confirmed state.
- Do not dispatch speculative repair agents to guess missing conclusions.

---

## Workflow Execution

The Orchestrator coordinates execution by reading a workflow definition and advancing through
its stages as a state machine. It contains no hardcoded stage logic; domain delivery sequences
are fully decoupled into modular workflow files.

Resolve `<skill-dir>` to the real absolute directory containing this `SKILL.md` (follow installation symlinks)
and `<paper-craft-root>` to its checkout root two levels above (lifecycle helpers live at
`<paper-craft-root>/packages/orchestrator/src/cli.ts`). Run `pnpm install` in that checkout once to provide the TypeScript helpers.
The helper commands below use that checkout explicitly and work from any task working directory.

### 1. Workflow Loading & Completion Policy
- **Default workflow**: Load [the default definition](workflows/default.json) and follow its [routing rules](workflows/default.md). When resuming, use the run's workflow snapshot to determine the route.
- **Custom workflow override**: If the user specifies an alternative workflow path in their prompt or configuration, load and follow that workflow definition instead. Unknown workflows fail fast with an error; fallback to default is not permitted.
- **Completion Policy**: Workflow definitions explicitly declare `completion_policy`:
  - `"issue_delivery"`: Enforces issue-tree delivery completion checks (accepting delivery evidence for every planned item, satisfying `GateDisposition` for `stage_4_refactor_audit`, `stage_3_verify`, and `stage_6_research_record` via completion or permitted `--skip-stage`, and executing checkpointed `closeTree` + `cleanup` in `finish` before completing).
  - `"basic"`: Standard completion policy for simple workflows without issue-tree delivery constraints.

### 2. Workflow Entry & Configuration Gate
Before creating task worktrees or dispatching stages, initialize or resume the run in a single call:
1. **Single-Call Entry & Configuration Validation**: Run `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" init --receipt-root "<receipt_root>" --root-issue <root_id> --repo-dir <repo_dir> --require-config` (without a separate pre-check `packages/workspace/src/cli.ts validate` call).
2. **Missing / Invalid Configuration Handling**: If `init --require-config` fails due to missing or invalid `.paper-craft/workspace-config.json`, halt immediately to the Decision Board. Clearly explain the missing configuration and guide the user to run `/pc-config`. Do NOT dispatch stages on the error path.

### 3. Execution Loop

Use `dispatch --compact` and `complete --compact` by default. For v3, submit the full report without routing flags.

1. Handle `action: "continue_same_dispatch"` first. Return corrections to the original worker before any routing.
2. Launch only on a fresh grant (`replayed: false` and `launch_granted: true`). `replayed` refers to the dispatch or completion. Even a fresh completion can include a historical inline `decision_record`. Never relaunch a replayed dispatch or route from a nested decision.
3. Follow the top-level `next_action` on compact responses, including replays, and on `init` and fresh `resolve`. Use `inspect.next_action` on resume without `init`, replayed standalone decisions, or replayed noncompact operations.

- `dispatch` supplies the selected `stage`. Request that stage and launch only on a fresh grant. When a selection is pending, the request may omit `stage`.
- `decide` calls for the judgment or explicit settlement described in the workflow. Use `resolve` with the appropriate evidence and rationale. Never infer a deliverable diff from an absent baseline field.
- `wait_user` requires a Decision Board and actual user input. `blocked` requires recovery or escalation. For `await_worker`, recover the existing worker. `finished` is terminal.

Snapshots without this policy retain explicit routing and caller-supplied predecessor lists.

For each cognitive stage defined in the loaded workflow:
1. **Identify Stage Contract, Scoped Predecessors & Resolve Provider**: Read the stage's `logical_stage`, `provider` (`type: "skill"`, `target`, `args`), inputs, expected revision, expected `result`, and routing rules. Before requesting a grant, check that the applicable target resolves to a readable absolute `SKILL.md` path. Use the bundled skill path for bundled providers and the installed skill location for custom providers. For v3, omit predecessor lists on both landing roles. Verification receives accepted plan, delivery, audit and refactor evidence automatically. Supply only additional external context there. For other roles, select directly relevant receipts, such as deliveries touching pipeline scope for audit. Missing required evidence blocks launch.
2. **Dispatch and Launch (with Automatic `EnvironmentIntent`)**:
   - Write the [dispatch request](#dispatch-request) with a JSON serializer, then run the [`dispatch --compact` operation](#lifecycle-operations). The kernel automatically resolves the stage's state-driven `EnvironmentIntent` (`primary_checkout`, `fresh_feature_branch`, `reuse_unmerged_feature`, or `detached_commit`), prepares/validates the target directory via [Workspace lifecycle and dispatch](references/workspaces.md), and records the bound environment in `<step_index>-input.json`.
   - Launch one fresh specialist subagent only on the fresh grant above. Resolve the returned provider target to its absolute installed `SKILL.md` path. Use that path and the returned envelope path with the [Standardized Slim Prompt](#standardized-slim-prompt-standard-15-lines).
   - Record the returned worker handle immediately in `<receipt_root>/<step_index>-worker.json` with `dispatch_id`, `platform`, and `worker_id`. Include the native parent session ID when the handle is session-scoped and the host exposes it. Serialize to JSON and publish atomically. Reuse an identical record and escalate a conflicting one. The adapter owns this recovery reference. Kernel state remains authoritative for dispatch and completion. Await the final report through the selected adapter.
   - If the response is lost or grants no launch, follow [Dispatch recovery](#dispatch-recovery).
3. **Complete Dispatch, Verify Receipt & Settle/Route Inline**:
   - Run `complete --compact` with the checked full report. Inline steering flags remain available for explicit settlements and older workflows.
     `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" complete --compact --receipt-root "<receipt_root>" --dispatch-id "<dispatch_id>" --report "<absolute_report_path>" [--decision <continue|wait_user|halt|finish> --reason "<reason>" [--next-stage <stage>] [--plan-dispatch-id <dispatch_id>] [--landing-dispatch-id <dispatch_id>] [--no-change-dispatch-id <work_dispatch_id>] [--skip-stage <stage>]]`.
   - On `continue_same_dispatch`, follow the [same-conversation continuation](#same-conversation-continuation-for-incomplete-evidence) before routing.
   - The kernel validates report integrity (the 4 required fields), tags completion with the active dispatch's `issue_id`, physically verifies that the assigned receipt file exists on disk and is non-empty (`st_size > 0`), runs post-stage `workspace.verify` hygiene/integrity checks when applicable, and commits a deterministic decision together with its completion. Explicit settlement remains a separate decision even when requested inline. If malformed, missing, or empty, halt to the Decision Board.
   - Completing a task preserves any existing pause decision (`halt`/`wait_user`). If execution outcome is unknown or in flight, verify against original execution rather than guessing or restarting.
   - Release the worker through the adapter only after the kernel records completion.
4. **Standalone Steering, Gate Dispositions & Routing Rules**:
   - Use standalone `resolve` when steering after a pause (`wait_user` -> `continue`), skipping a discretionary gate (`--skip-stage`), or invoking terminal `finish`. Note that `plan_dispatch_id`, `landing_dispatch_id`, and `no_change_dispatch_id` are mutually exclusive, and bare `resolve --decision continue` only resumes from a pause without mutating the delivery sequence or current stage.
   - **Plan Acceptance Rule**:
     - Accept a completed planning result via `--decision continue --plan-dispatch-id <dispatch_id> --next-stage stage_2_work --reason "<reason>"` (inline on `complete` or via `resolve`). It references an existing succeeded completion record for `issue_plan` by its `dispatch_id`. Passing file paths, raw JSON, or the removed `--plan`/`--child-issue` parameters is rejected.
     - A `direct` planning result initializes a single-item delivery sequence containing `root_issue_id`. A `decomposed` planning result validates task dependencies and constructs the ordered sequence of child issues. In both cases, the first issue in the sequence becomes `current_issue_id`, and `current_stage` transitions to `next_stage`.
     - **Idempotency & Replay**: Repeating the acceptance request with the identical `plan_dispatch_id` returns the previously accepted `DecisionRecord`. Use the current route in the compact response or `inspect` after standalone `resolve` replay. Replaying an acceptance request does not alter control status, does not unpause a subsequent halt/wait_user, and does not rewind stages.
     - **Structural Replanning Boundary**: Structural replanning (modifying, adding, or deleting child tasks in an existing sequence) is outside this initial plan acceptance protocol and cannot overwrite an established delivery sequence via `plan_dispatch_id`. In-place implementation strategy adjustments route via regular `resolve`.
   - **Landing Acceptance Rule**: Accept a merged PR in `stage_2_land` via `--decision continue --landing-dispatch-id <dispatch_id> --reason "<reason>" [--next-stage <stage>] [--skip-stage <stage>]`. The referenced dispatch must be a succeeded completion record for `issue_land` (`pc-pr-land`) whose result satisfies `{ outcome: "landed", merged: true, mergedCommit: "<sha>" }`.
     - When unsettled child items remain in the delivery sequence, the kernel atomically records the landing, advances `current_issue_id` to the next unsettled child in topological order, and selects `stage_2_work` (unless overridden).
     - When all planned items are settled, the kernel atomically marks the sequence completed and restores `current_issue_id = root_issue_id`. On initial sequence completion, it defaults to `delivery_complete_stage` (`stage_4_refactor_audit`) unless skipped or overridden via `--next-stage`. On targeted rework completion (or when skipping `delivery_complete_stage` while other gates remain unresolved), `--next-stage` must be specified explicitly.
     - Note that `stage_5_redeliver` (`pipeline_refactor_redeliver`) is a root-scoped refactor redelivery (not a sequence item), so follow the automatic verification selection without `--landing-dispatch-id`.
   - **No-change Delivery Rule**: Follow the [implementation routing rules](workflows/default.md#stage-21--issue-implementation-stage_2_work). Decide from the current work receipt and record an accepted zero-diff item with `--decision continue --no-change-dispatch-id <work_dispatch_id> --reason "<rationale>" [--next-stage <stage>] [--skip-stage <stage>]` — symmetric with `--landing-dispatch-id` (supporting `--next-stage` and `--skip-stage` when needed). The decision records the work receipt and its `result.no_change_base` and atomically advances `current_issue_id` to the next unsettled child item or completes the sequence and routes in root scope. Identical retries return the original decision record.
   - **Sequence Completion & Mutual Exclusion Rule**: Sequence completion is handled atomically by `--landing-dispatch-id` or `--no-change-dispatch-id` once every planned item has accepted delivery evidence (either verified merge evidence or an accepted no-change work receipt). On initial sequence completion without an explicit `--next-stage`, the workflow snapshot's optional `delivery_complete_stage` selects the next root stage (`stage_4_refactor_audit`) unless skipped via `--skip-stage`. On targeted rework completion (or when skipping `delivery_complete_stage` while other gates remain unresolved), `--next-stage` must be specified explicitly. `plan_dispatch_id`, `landing_dispatch_id`, and `no_change_dispatch_id` are mutually exclusive; bare `resolve --decision continue` only resumes from a pause without mutating the delivery sequence or current stage.
   - **`GateDisposition` & `--skip-stage` Rule**: Inspect `inspect.gate_dispositions` (`mandatory` vs `discretionary`) before skipping `stage_4_refactor_audit`, `stage_3_verify`, or `stage_6_research_record`. **Correctness > token saving; when in doubt, always dispatch the stage.** The kernel rejects `--skip-stage <stage>` when a gate is `mandatory` (e.g., `stage_4_refactor_audit` when pipeline files were touched; `stage_3_verify` when `decomposed`, `refactor_landed`, `no_change`, `external_compute !== "none"`, or `artifact_locations` non-empty; `stage_6_research_record` when `research_state_impact === "required"`). Only skip a `discretionary` gate via `--skip-stage <stage>` with a concrete `--reason` when zero doubt remains.
   - For linear progression, advance to the indicated successor stage.
   - For rework, route to the designated repair role with scoped predecessor findings, tracking consumed retry budgets.
   - For human steering gates defined by the workflow (such as refactoring plan approval or planning decisions), halt and present the Decision Board to the user with the specialist's options summary before proceeding.
   - For scope reassessment, execute the workflow's replanning procedure within allowed replan budgets.
   - For `blocked`, `failed`, or exhausted retry budgets, invoke the [Halt & Escalation Protocol](#halt--escalation-protocol).
5. **Completion Gate (`finish`)**: After all required stages (or approved discretionary skips) succeed, execute `resolve --decision finish --reason "<reason>"`. The kernel runs checkpointed `closeTree` + `cleanup` (including best-effort primary checkout synchronization) deterministically in code. If `finish` reports `blocked` or `incomplete` (e.g., dirty/unmerged worktree, file conflict, unresolved ownership, or GitHub API failure), preserve checkpoint progress and halt to the [Halt & Escalation Protocol](#halt--escalation-protocol) before retrying `resolve --decision finish`. Once `finish` succeeds, check `finalization.cleanup.primary_checkout` returned directly by `finish` (when present): if `status === "skipped"`, report its `reason` and include `manual_sync_command` when provided (do not invent a Git command when `manual_sync_command` is absent). `finish` is terminal once succeeded.

---

## Halt & Escalation Protocol

Halt and present a Decision Board for execution status `blocked` or `failed`,
a workflow human-steering gate (such as refactoring plan approval), a planning conclusion
requiring human steering, a required additional attempt beyond its delivery/replanning allowance,
or an unexpected fatal dispatch failure. A successful final allowed attempt proceeds through its
normal acceptance gates. Valid professional conclusions route according to the loaded workflow
definition. `out_of_scope` enters the workflow's replanning procedure.

- **Preserved Interrupted Work (`workspace_handoff.status === "preserved"`)**: When `complete` reports `workspace_handoff.status === "preserved"`, do NOT ask a worker to create a WIP commit or run `git reset --hard` (retry `dispatch` enforces the predecessor HEAD from the receipt). Halt to the Decision Board listing the unconfirmed paths from `workspace_handoff.reason`; after the user explicitly confirms task-owned safe paths, suspend them via `resolve --decision continue --next-stage stage_2_work --suspend-owned-path "<path>" ...` (or wait for the user to remove/resolve disputed files) before dispatching the next attempt.

### Decision Board Format
When halting, the Orchestrator outputs a structured status board:

```markdown
### ⚠️ Orchestrator Halted: Human Steering Required

- **Root Issue**: #<root_issue_id>
- **Current Issue**: #<current_issue_id>
- **Stage**: <stage_name> (Attempt <attempt>)
- **Reason**: <Clear description of the obstacle, decision required, or plan for review>
- **Completed Receipts**: `<receipt_root>`

#### Options:
1. **[Option 1]**: [Description of option, e.g. Approve plan / Retry with manual fix]
2. **[Option 2]**: [Description of option, e.g. Skip reorganization / Adjust requirements]
3. **[Option 3]**: [Description of option, e.g. Abort workflow / Adjust scope]
```

Wait for the human user's prompt instruction before proceeding.

---

## State Persistence & Session Recovery

- **Opaque Kernel-Owned State Snapshot (`<receipt_root>/state.json`)** — `<receipt_root>/state.json` is an **opaque kernel-owned snapshot** (`schema_version: "1.1"`; legacy `"1.0"` runs are read-only). The Orchestrator interacts with runtime state exclusively through `packages/orchestrator/src/cli.ts`, never reading or modifying `state.json` directly or coupling to its internal storage fields.

### Lifecycle Operations

The lifecycle kernel (`packages/orchestrator/src/cli.ts`) provides five operations:

  - **`init`**: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" init --receipt-root "<receipt_root>" --root-issue <root_id> [--repo-dir <repo_dir>] [--require-config] [--force]`
    Creates workflow run state in `<receipt_root>/state.json` or resumes an existing run, returning the projected `RunInspection` view (including `next_action` on v3 workflows) without exposing internal `state.json` storage fields. When `--require-config` is passed on a new run, `init` validates `.paper-craft/workspace-config.json` in the same call. When an explicit `--receipt-root` already holds a saved run and `--force` is omitted, `init` restores directly from the saved snapshot without resolving project configuration or re-reading external workflow files, rejecting conflicting workflow locators or creation overrides. `init --force` only replaces an unused run directory (including corrupt initialization state with no dispatch artifacts); once work has been dispatched, use a new `--receipt-root` for a new run. Shortcut plan parameters (`--plan`, `--child-issue`, `--current-issue`, `--initial-stage`) are removed and rejected.
  - **`dispatch`**: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" dispatch [--compact] --receipt-root "<absolute_receipt_root>" --request "<absolute_request_path>"`
    Automatically resolves the stage's `EnvironmentIntent` (`primary_checkout`, `fresh_feature_branch`, `reuse_unmerged_feature`, or `detached_commit`), prepares/validates the target Git environment, allocates the step index, and updates attempt budgets in one commit with the envelope and `handed_off` state. Returns `dispatch_id`, `status`, resolved `provider`, `envelope_path`, `receipt_path`, and `launch_granted`. The CLI `--receipt-root` flag is authoritative: task JSON cannot specify `receipt_root`. The skill performs the platform launch.
  - **`complete`**: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" complete [--compact] --receipt-root "<receipt_root>" --report '<full_json|report_path>' [--dispatch-id <id>] [--decision <wait_user|continue|halt|finish> --reason "<reason>" ...]`
    Lifecycle validates `execution_status`, `result`, `receipt_path`, and `summary`. It uses `--dispatch-id` or the report's optional `dispatch_id`. If both are supplied, they must agree. With neither, the resolved `receipt_path` must uniquely match an assigned path in the active dispatch or completed history. Completing an active dispatch requires its assigned receipt to exist and be non-empty. Explicit inline `resolve` flags (`--decision`, `--reason`, `--next-stage`, `--plan-dispatch-id`, `--landing-dispatch-id`, `--no-change-dispatch-id`, `--skip-stage`) record the completion and then apply explicit steering. Only automatic decisions share the completion commit. A malformed report records `protocol_error` when `--dispatch-id` identifies the active dispatch. Unreadable report files and uncorrelated reports leave run state untouched. Identical reports replay a recorded completion even while a later dispatch is active. Conflicting reports are rejected.
  - **`resolve`**: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" resolve --receipt-root "<receipt_root>" --decision <wait_user|continue|halt|finish> --reason "<reason>" [--option "<option>"] [--next-stage <stage>] [--plan-dispatch-id <id>] [--landing-dispatch-id <id>] [--no-change-dispatch-id <work_dispatch_id>] [--skip-stage <stage>] [--suspend-owned-path <path> ...]`
    Records orchestrator steering decisions (v3 `resolve` responses include `next_action`, and `--decision finish` returns the decision record with `finalization` when present). Execution facts (`completed_stages`) and orchestrator decisions (`decisions`) are stored separately. Decisions are strictly constrained to `wait_user`, `continue`, `halt`, or `finish`; explicit stage selection uses `--decision continue --next-stage <stage>` (canonicalizing unique `logical_task` aliases and rejecting ambiguous ones identically to plan acceptance). `--skip-stage <stage>` skips a `discretionary` gate (`stage_4_refactor_audit`, `stage_3_verify`, or `stage_6_research_record`) when permitted by `inspect.gate_dispositions` and is rejected on `mandatory` gates. `--suspend-owned-path <path>` is repeatable on `resolve --decision continue` only after user confirmation to suspend `preserved` uncommitted work on the active issue's interrupted feature worktree. Plan acceptance requires `--decision continue --plan-dispatch-id <id> --next-stage stage_2_work --reason "<reason>"`, which references the recorded planning dispatch, constructs the delivery sequence, and behaves idempotently on repeated submissions without mutating active runtime state. Deprecated `--plan` and `--child-issue` parameters are removed and rejected. `plan_dispatch_id`, `landing_dispatch_id`, and `no_change_dispatch_id` are mutually exclusive dispatch-ID anchors for plan acceptance, PR landing settlement in `stage_2_land`, and no-change delivery settlement in `stage_2_work`; bare `resolve --decision continue` only resumes from a pause without mutating the delivery sequence or current stage. `--decision finish` executes checkpointed `closeTree` + `cleanup` deterministically in code before marking the run terminal.
  - **`inspect`**: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/cli.ts" inspect --receipt-root "<receipt_root>" [--json] [--field <path>]`
    Finishes any interrupted pending storage commit without changing workflow routing and returns the public `RunInspection` view (`next_action`, `current_stage`, `stage_status`, `orchestrator_decision`, `active_dispatch`, `last_decision`, `protocol_error`, active-issue `budgets`, `completed_stages_count`, `blocking_reasons`, `gate_dispositions`, `delivery_facts`, `finish_check`, and conditional `finalization` (containing `closure` and `cleanup`) and `delivery_sequence`; legacy read-only v1.0 runs add `legacy: true`; legacy finalization-stage workflows add top-level `cleanup`). `--field <path>` projects any defined dot-path or array index directly from this `RunInspection` view (e.g. `next_action`, `gate_dispositions`, `finish_check`, `finalization`).

`--compact` changes output only. It adds `replayed` and the current policy route when available, except for unchanged evidence corrections. For accepted issue work it replaces job objects or arrays in `result.external_compute` with `external_compute_job_count` alongside `result` (inside `completion` on dispatch replay). The full record remains available without the flag. Blocked and failed reports retain their result and any workspace handoff for recovery.

### Runtime References

- **Task Input Envelope Helper (`packages/orchestrator/src/envelope-cli.ts`)** — Low-level validation and inspection:
  - Validate: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/envelope-cli.ts" validate "<receipt_root>/<step>-input.json"`
  - Inspect: `node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/orchestrator/src/envelope-cli.ts" show "<receipt_root>/<step>-input.json" [--json] [--field <path>]`
- **Durable File Receipts** — Specialist agents write their evidence, logs, and verification outputs to their assigned `<step_index>-<task_name>-issue-<current_issue_id>-try-<attempt>.md` file using [the receipt template](templates/subagent-receipt.template.md). Receipts remain outside source checkouts.
- **Resumption ($O(1)$)** — To resume an interrupted workflow, the Orchestrator inspects workflow state via `packages/orchestrator/src/cli.ts inspect`:
  1. If valid state exists, restore in-memory tracking from its fields and resume from `current_stage` using recorded receipt references, active dispatch status, and consumed budgets.
  2. If state is missing or corrupted, halt to the Decision Board for human steering rather than guessing past states.
- **External Dashboard**: A dashboard script may observe transcripts for human visibility; the Orchestrator does not query or depend on the dashboard.

### Dispatch Request

Use `objective` to state the task-specific goal. Never weaken, replace or reinterpret the target skill's mandatory requirements, including when they apply.

Write a JSON object to an absolute file path using a JSON serializer. Supply non-empty `request_id` and `objective`. Supply `stage` unless a v3 selection is pending. Assign a unique `request_id` within the run for each intended launch and retain the original request for retries. Static stage configuration (fixed skill provider target, instructions/templates, configs) is extracted directly from the workflow snapshot, but an explicit `provider` (with `type: "skill"` and non-empty `target`) may be passed.

```json
{
  "request_id": "<unique-request-id>",
  "stage": "stage_1_plan",
  "objective": "Establish a filed execution plan for the root issue",
  "provider": {
    "type": "skill",
    "target": "pc-issue-plan",
    "args": []
  }
}
```

Optional string arrays `provider.args`, `acceptance_criteria`, and `predecessor_receipts` default to empty lists. Each provider argument occupies one array element and retains its exact contents. Supply only directly relevant receipts as reference evidence in `predecessor_receipts`. Each must exist and be non-empty. Inside the run’s receipt root, only assigned receipts of completed stages qualify. List order conveys no handoff authority. Optional `scope` is a string defaulting to `""`. Optional `workdir`, `branch`, `commit`, and `receipt_template` are strings (`workdir` and `receipt_template` non-empty; `branch` and `commit` non-empty strings or `null`). When omitted, `dispatch` derives `environment` automatically from the stage's `EnvironmentIntent` and current delivery state; explicit overrides remain checked against `EnvironmentIntent`. The bundled receipt template is used by default.

- `attempt_intent` (`same` default, or `new`) controls delivery-attempt budget allocation rather than stage invocation count: omit `attempt_intent` (default `same`) on every non-content-changing role (planning, landing and redelivery, verification, refactoring audit, research recording, and replanning — including repeat dispatches), on an issue's initial content-changing dispatch (`delivery_attempts_used === 0`), and on same-attempt continuations; pass `new` if and only if starting a subsequent (`attempt >= 2`) content-changing delivery attempt (in-place retry or targeted rework), which consumes one delivery attempt and resets prior accepted delivery evidence for the target issue (non-content-changing roles reject `new`).
- Optional `rework_issue` designates an existing planned issue ID for item-scoped rework (content-changing implementation, landing, or item scope replanning); omit `rework_issue` on root-scoped planning, verification, refactoring, and research-recording roles (which reject `rework_issue`).

Pass all task parameters in the JSON request (without `receipt_root`, which is CLI-only). Unknown fields and invalid values fail request validation. The kernel supplies issue context and allocates the step index, attempts, budgets and output paths.

### Dispatch Recovery

Serialize calls that operate on the same run. The kernel checks request history before checking whether a new dispatch can proceed. Reusing the same `request_id` and original payload returns the existing dispatch with `launch_granted: false`, including the completion record if completed. Changing the payload under the same ID is rejected. `init --force` only replaces an unused run directory (including corrupt initialization state with no dispatch artifacts); once work has been dispatched, start a new run in a fresh `--receipt-root`.

If a response is lost, replay the original request with `--compact` or use `inspect`. Follow the current route. A replayed completion can belong to an older dispatch while `await_worker` refers to a later one. If the active identity is unclear, use `inspect --field active_dispatch`. For `await_worker` or an active dispatch without a policy route, match the saved worker record to the active dispatch ID and current platform before using its nonempty worker handle. For a session-scoped handle, confirm the originating session. If the session identity or handle is missing, require native launch evidence that uniquely ties the worker to the absolute envelope path. A matching task name in a new session is insufficient. Await in-flight execution and submit its verified final report to `complete`. A receipt by itself supplies evidence without establishing what full report the original worker returned.

When the original execution or report cannot be verified, record the observed blocker with `resolve --decision halt` or `wait_user` and preserve the active dispatch and worker reference. Present the last confirmed state and the access or evidence needed to resume. A missing handle, a launch error with uncertain side effects, or an unreachable worker gives no authority to launch a replacement. A new request ID or `attempt_intent: "same"` cannot recover an earlier launch grant. A pause blocks new grants until `resolve --decision continue`. Previously granted dispatches can still execute and complete.

Request a new dispatch for interrupted work only after verifying that the original worker terminated, the kernel accepted its report, and workflow routing or human steering authorized the retry. The kernel reserves `inputs.parameters.resume_receipt` for all `issue_work` dispatches and ignores caller values. Only `issue_delivery_v1` sets it to the absolute path of the interrupted work receipt, which it also includes in `inputs.predecessor_receipts`. Workflows without that policy keep their explicit predecessor lists and receive no automatic handoff. Leave recovery to the specialist. Do not inspect or forward its supporting files or replay requests to locate them.

If an older run has a pending `prepared` dispatch, finish it with the old checkout. Start with a new receipt root only after verifying that the old dispatch was never launched.
