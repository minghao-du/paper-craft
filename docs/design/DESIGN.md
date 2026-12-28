# paper-craft Design Decisions

[简体中文](DESIGN.zh.md)

Technical architecture decisions for paper-craft. These choices anchor the entire system—changing them carries broad consequences.

## Modular Design

Modules follow these principles:

- **Orthogonality and low coupling**: Minimize inter-module dependencies and keep responsibilities strictly orthogonal, preventing intertwined webs of coupling even when interfaces are small, and strictly containing the blast radius of changes.
- **Deep modules and high leverage**: Expose minimal interface surface area (seams) while encapsulating complex implementation and state internally, providing high leverage for callers, ensuring locality for maintainers, and eliminating pass-through layers.

## Knowledge and paper retrieval

Both packages use SQLite FTS5 and BM25 for lexical search. Each owns its searchable fields, ranking policy, and result contract. Paper search returns references by default. Section search finds passages in primary Markdown within the same scope. A paper selection can further narrow a project search. Knowledge retrieves topics within the selected domains and uses the same Markdown interpretation as topic reads to identify sections and excerpts.

Both stores use a shared query contract. Double quotes group consecutive tokens in order. Each search first requires every clause within the selected scope. Only when that yields no hits may a search with multiple clauses accept any whole clause. Each store owns tokenization and applies its result limit after matching.

The paper catalog and its managed files, and the knowledge Markdown files, are authoritative. Each library maintains its own derived index on writes. Search reads a snapshot without scanning source files or repairing the index. Project membership and domain bindings constrain matching and ranking at query time. Each knowledge hit's section, excerpt and digest come from the same snapshot.

The paper document model owns the heading tree and original line ranges. Search indexes each section’s own text once. Outline and read use current Markdown independently of the index, so readers can expand a section to include its descendants even when search is unavailable. A section locator is valid only for its document version. After verifying a passage, cite the paper ID, Markdown path, source hash and exact lines. That citation remains usable across changes to heading parsing while the source stays unchanged.

After external edits or Git sync, use [pc-index](../../skills/pc-index/SKILL.md) or the library's `index` command to reconcile changes. Use `--rebuild` for a full rebuild. Missing or known stale indexes require explicit repair. If indexing fails after a source write commits, preserve the write and report the repair needed.

## Skill and execution boundaries

Users must be able to complete every supported task through a skill without running CLI commands themselves. When one or more CLI commands can complete the same task, users may also run them directly. Invoking the skill lets the agent sequence the commands, check their results, and handle recoverable errors within its authorization. Tasks that require professional judgment may be available exclusively through a skill.

The architecture separates professional task knowledge from workflow policy.

- **Skill**: teaches how to complete a coherent professional task. Specialist skills know neither workflows nor the orchestrator and require no dispatch CLI. Genuine dependencies on other skills are permitted; dispatch-specific modes and workflow routing logic are not. Specialist skills focus on professional collaboration without introducing a separate skill for every operation.
- **Orchestrator**: owns ordering, executor selection, result associations, failure branches and overall completion. It understands failure reasons to choose subsequent work but does not manually copy findings or assemble input fields.

Every skill dispatch starts a new agent conversation, including repeated roles and repair attempts. Context travels through explicit inputs rather than conversation reuse. Professional agents own domain judgments. The Orchestrator owns routing and acceptance. A successfully executed review can conclude that changes are required, and a successful scope assessment can identify work outside its authorization. Detailed evidence stays in file receipts.

The skills enforce contracts through internal scripts and agent instructions. These scripts are skill implementation details; invoking them remains skill execution. Programmatic verification and state machine enforcement guard every dispatch and receipt. Operational limits, report repair, scope reassessment, and recovery procedures belong in the orchestrator skill.

## Stage and skill decoupling

Every workflow stage is executed by a skill. A stage identifies the professional role to dispatch without embedding its implementation:

```json
{
  "provider": { "type": "skill", "target": "<skill-name>", "args": [] }
}
```

The Orchestrator chooses the adapter from the current Codex or Antigravity session. After the lifecycle kernel grants launch, the adapter starts a fresh specialist with the provider skill and the task input envelope, retains the worker handle, and uses that handle for waiting, evidence correction, and recovery within that dispatch. The kernel owns launch authorization, report validation, and workflow state. Fixed helper operations remain part of skill execution. Their location under `packages/` does not introduce another execution provider.

## Configuration and structured data

Project-defined configuration, workflow definitions, state snapshots, task inputs, and execution reports use JSON. Use JSONL only for append-only event or log records and keyed reference catalogs (`refs.jsonl`) that benefit from line-oriented diffs and Git merges, with one complete JSON value per line. JSONL is not a configuration format. Existing project-defined YAML is migrated to JSON; do not introduce YAML for these files. Formats required by external tools, including package-manager files, platform skill metadata, and downstream Snakemake or Conda files, follow those tools' contracts. Markdown instructions and durable receipts remain Markdown.

## Task input envelope

Context passing is fully structured and file-based. The Orchestrator never concatenates large, unstructured free-text prompts across stages. Before dispatching any provider, the Orchestrator materializes the complete execution context as an immutable JSON file at `<receipt_root>/<step_index>-input.json`.

The Task Input Envelope adheres to a standardized 7-block schema (`schema_version: "1.0"`):

```json
{
  "schema_version": "1.0",
  "task": { "logical_stage": "...", "step_index": 0, "attempt": 1, "root_issue_id": "...", "current_issue_id": "..." },
  "provider": { "type": "skill", "target": "...", "args": [] },
  "environment": { "working_directory": "...", "primary_checkout": "...", "repository": "...", "base_branch": "...", "branch": "...", "commit": "..." },
  "inputs": { "objective": "...", "scope": "...", "acceptance_criteria": [], "predecessor_receipts": [], "parameters": {} },
  "contract": { "receipt_path": "...", "receipt_template": "..." },
  "budgets": { "delivery_attempts_used": 0, "delivery_attempts_max": 3, "replans_used": 0, "replans_max": 2 }
}
```

Predecessor receipts provide reference evidence. On an authorized `issue_work` retry under `issue_delivery_v1`, the kernel selects the last non-auxiliary completion only if it was `blocked` or `failed` for the same issue and stage. It includes that receipt once in `inputs.predecessor_receipts` and marks its absolute path in the reserved `inputs.parameters.resume_receipt`. The specialist uses that receipt to recover domain state. The Orchestrator leaves supporting files to the specialist.

This protocol establishes two operational invariants:

- **Standardized slim prompt standard (~15 lines)**: When dispatching LLM subagents, the prompt contains only the assigned stage name, absolute envelope, skill and report paths, directory binding instructions, and the JSON handoff requirements. Domain context, acceptance criteria, predecessor receipts, and budget limits are read directly from the envelope file, eliminating prompt drift.
- **Atomic write and isolation**: Envelopes and state files are written atomically using temporary files, buffer flush, fsync, and atomic replace within `<receipt_root>`. `<receipt_root>` resides outside disposable git worktrees to prevent accidental deletion during branch switches or worktree pruning.

## Deterministic steps within skills

Skill instructions guide agent judgment, routing, and recovery. Fixed helpers perform mechanical work and validate external JSON at runtime; TypeScript types alone do not validate files or agent output.

- **Orchestrator helpers (`packages/orchestrator/`)**: Structured into four cohesive modules and thin CLI entry points:
  - **`run-operations`** owns side-effecting lifecycle orchestration across `init` (including integrated `--require-config` validation), `dispatch` (executing automatic `EnvironmentIntent` workspace preparation/validation before granting launch), `complete` (supporting inline `resolve` flags for single-step settlement and routing), `resolve` (including `--skip-stage` checks and checkpointed `closeTree` + `cleanup` execution during `finish`), and `inspect`.
  - **`workflow-policy`** remains strictly pure (zero filesystem, Git, or GitHub I/O) and owns domain delivery sequence construction, stage definition validation, `EnvironmentIntent` derivation, `GateDisposition` (`mandatory` vs `discretionary`) evaluation, completion policies, retry/replan budgets, and evidence checks.
  - **Protocol**: owns envelope and report structural definitions, schema versioning, pure structural validation, and transport parsing without filesystem access.
  - **RunStore**: owns run directory file layout, atomic commits (state and envelopes), and crash recovery via pending commit records.
  - **CLI (`cli.ts`, `envelope-cli.ts`)**: handles command arguments, input media, and terminal formatting without embedding workflow policies or direct file mutation.
- **Workspace & configuration helpers (`packages/workspace/`)**: TypeScript modules unify `.paper-craft/workspace-config.json` management (`init`, `show`, `validate`, `audit`, `artifact-policy`, `compute resolve`/`local-check`/`run-local`/`set`, `remote-plan` via `config-cli.ts`), shared runtime-environment isolation rules (`env-policy.ts`), structured compute validation and route resolution (`compute-config.ts`), SSH remote run-workspace planning (`remote-plan.ts`), worktree lifecycle (`prepare`, `handoff`, `cleanup` via `cli.ts`), portable policy-agnostic managed Pixi runtime control (`runtime.ts`/`runtime-cli.ts`), primary-only environment hygiene enforcement (`env-hygiene.ts`), and instance-scoped read-only verification view materialization and post-stage verification (`readonly-view.ts`, `verify`).
- **Issue & PR evidence helpers (`packages/issues/`, `packages/pr-evidence/`)**: `packages/issues` manages exact-draft publishing, managed tasklists, and bottom-up `closeTree`/`reopenIssue` operations. `packages/pr-evidence` depends orthogonally on `packages/workspace` Git/remote helpers without coupling to `orchestrator` or review skills, providing `capture`, `verify`, `readback`, `hygiene`, and `land --review-evidence <file> --enforce-hygiene` for guarded squash merges.
- **Specialist helpers (`skills/<skill>/scripts/`)**: Existing professional-task helpers can remain alongside their skill, including Python scripts. Moving orchestrator code does not require rewriting every skill.

Specialist skills determine the scope of engineering and scientific review, coordinate independent reviews and repairs, and judge whether earlier findings still apply. Workflow acceptance and PR landing share a pure review policy in `packages/pr-evidence`. It validates structured evidence and binds it to the delivered commit without consulting run state, Git or platform sessions. It can detect missing or contradictory declarations but cannot independently confirm that a reviewer ran.

`run-operations` collects changed paths from Git. Workflow policy requires the same review evidence to accept issue work (including zero-diff delivery) and pipeline refactor execution. Missing evidence stays with the original worker in the active dispatch. Blocked, failed, rework and out-of-scope reports retain their own routes. Historical records remain replayable. A new no-change settlement still requires review evidence.

Issue publishing owns the exact draft and its archive after creation. Planning and acceptance share the rules for native Issue relationships and managed tasklists. A whole-body draft update must preserve that tasklist or surface a conflict. Experts decide the intended scope and whether each Issue passed acceptance.

Workspace verification compares an assignment with the live checkout. The default workflow projects valid evidence from the current delivery record into the landing envelope’s `inputs.parameters.review_evidence`. Dispatch callers cannot supply or override it. Before merging, `land` requires evidence covering the live PR HEAD. For manual branches or incomplete or stale evidence, `pc-pr-land` must provide a passing `pc-pr-review` verdict with its original PR evidence. Capturing PR identity alone cannot authorize a merge. Orchestrated branches also require `--enforce-hygiene`. Remote readback establishes the merge outcome.

The workspace supplies changed paths, blob sizes and validated local configuration from the primary checkout. PR evidence applies one file policy during review (`hygiene --files-only --review`) and before every merge attempt, including after manual approval. The default limit is 102400 bytes. Only `pr_hygiene.max_blob_bytes_by_path` can raise it for an exact repository-relative path. `--max-blob-bytes` can only tighten limits. Forbidden cruft stays forbidden. Review and landing report the path, size and effective limit for each exception used in `appliedBlobExceptions`. Invalid policy blocks merging, as does loading policy from a Git-tracked file or through a symlink. File violations require rework. Work evidence or `--enforce-hygiene` also triggers PR metadata checks.

On `resolve --decision finish`, `run-operations` executes checkpointed `closeTree` + `cleanup`, preserving completed progress and escalating `blocked` or `incomplete` outcomes to the Decision Board.

A new `dispatch` derives `EnvironmentIntent`, prepares/validates the target environment, and commits the input envelope, attempt accounting, and `handed_off` state together, granting the skill one platform launch. Callers serialize operations on the same run. Each JSON request has a `request_id` unique within the run. `init --force` only replaces an unused run directory (including corrupt initialization state with no dispatch artifacts); once work has been dispatched, a new run must use a new receipt root. Explicit-root `init` restores directly from the saved snapshot and `workflow_locator` without re-reading external workflow files or project configuration. The kernel checks request history before admitting new work. A replay of the original payload returns the existing dispatch or its completion (even while a later dispatch is active) without granting another launch. A different payload under the same ID is rejected. Pausing blocks new grants while existing grants and completions remain valid. `inspect` stays business-observational while still finishing any interrupted storage pending commit and exposing `gate_dispositions`.

For issue delivery, `workflow-policy` interprets initial planning reports before settlement and again at acceptance. A correctable report defect keeps the dispatch open for the original worker. The latest non-auxiliary completion determines whether an unaccepted proposal is current. In `issue_delivery_v1` workflows starting with initial planning, both routing and new dispatch grants require an accepted plan before delivery. Planning, scope reassessment and auxiliary work remain available. Acceptance creates the ordered delivery sequence. Replays preserve earlier decisions.

The skill owns the external stage input and receipt contract. The default `issue_delivery_v1` policy selects deterministic transitions and binds required evidence for landing, redelivery and integrated verification. The kernel commits an automatic decision with its completion. A proposed migration pauses for human approval. The Orchestrator follows `next_action` and uses `resolve` for judgment calls. Only a new dispatch grant authorizes a launch. Snapshots without the policy retain explicit routing and predecessor selection. `init` strictly creates or resumes runs, rejecting shortcut plan inputs. Plan acceptance, PR landing settlement, and no-change delivery settlement are routed through explicit, mutually exclusive dispatch-ID anchors (`plan_dispatch_id`, `landing_dispatch_id`, `no_change_dispatch_id`) without exposing imperative cursor manipulation flags (`--mark-landed`, `--current-issue`, `--complete-sequence`). `run-operations` manages request identity, freshness, and idempotent replay (replays return historic decision records without mutating control states or rolling back stages), while `workflow-policy` internally validates dependencies, constructs direct or decomposed sequences without exporting planning helpers, and owns the delivery sequence cursor invariant and stage-cursor consistency invariant. Preserve lifecycle operation semantics, persisted JSON formats, recovery, and receipt checks when changing implementations.

## Unified receipt contract

Every execution provider concludes by fulfilling the Unified Receipt Contract across two mandatory channels:

```json
{
  "execution_status": "succeeded",
  "result": { "outcome": "verified" },
  "receipt_path": "/path/to/receipt.md",
  "summary": "Execution completed successfully"
}
```

The contract enforces dual reporting:

- **Execution report**: A machine-parseable JSON object returned by the skill agent. `execution_status` is strictly constrained to `"succeeded"`, `"blocked"`, or `"failed"`. Valid professional conclusions (including rework findings or `out_of_scope`) report `"succeeded"`, reserving `"blocked"` for unmet prerequisites and `"failed"` for unrecoverable crashes. The `result` object contains domain-specific routing outcomes (including `research_state_impact` on implementation/verification/refactor outcomes).
- **Durable disk receipt (Markdown)**: Follow `subagent-receipt.template.md` at `contract.receipt_path` to record incremental decisions, verification logs, Git revisions, modified artifacts and relevant predecessor references. Where review applies, include scope, findings and dispositions, re-review or reuse evidence and reasons for skips. Omit duplicate `state.json` metadata and execution report JSON.

For delivery acceptance, `result.self_review` records engineering and scientific review separately. Independent reviews require reviewer identity and a passing verdict. Reuse also requires a reference to the original review and an applicability rationale. Inline engineering review and inapplicable scientific review each require a reason. A bare `completed` declaration cannot satisfy acceptance.

Small reports can travel inline. For large reports the Orchestrator assigns a separate absolute JSON path before launch. The worker writes the full report there, preserving each job and its original delivery evidence. Its four-field message carries the same status, Markdown receipt path and summary, with `result.report_path` and key conclusions in `result`. The Orchestrator verifies dispatch identity, receipt, message consistency and required conclusions, then submits the full report via `complete --dispatch-id <id> --report <path>`. The message alone cannot satisfy the evidence contract.

The Orchestrator checks all four report fields and the assigned receipt file. Correctable gaps in delivery evidence trigger `continue_same_dispatch`. Unparseable reports and missing receipts follow protocol error recovery.

`run-operations` correlates `complete` to the active dispatch or completed history in the loaded run snapshot. The caller and report may each supply a dispatch ID and must agree if both do. Without either ID, the resolved report receipt path must match exactly one assigned receipt path. An unparseable report requires an explicit ID for `run-operations` to record a protocol error against the active dispatch.

The kernel stores the full execution record. The Orchestrator normally requests `dispatch --compact` and `complete --compact` for a view of the operation result and current execution state. Accepted issue work exposes `external_compute_job_count` alongside `result` in place of job payloads. Blockers and failures retain recovery details. Handle evidence corrections first. Otherwise `replayed` identifies historical results and the top-level policy `next_action` gives the current route even on replay. Only a fresh grant permits launch. Default output remains unchanged. Use `inspect` for current routing after replaying standalone `resolve` or noncompact operations.

## Workspace ownership

The orchestrator owns stage progression while `dispatch` automatically resolves state-driven `EnvironmentIntent` (`primary_checkout`, `fresh_feature_branch`, `reuse_unmerged_feature`, `detached_commit`) and invokes `packages/workspace` (`prepare`) before launching cognitive specialists, and `complete` invokes post-stage `workspace.verify` to enforce checkout identity, runtime environment hygiene, and read-only projection integrity.
`packages/workspace` provides the unified TypeScript implementation and CLIs for both workspace lifecycle (`cli.ts`: `prepare`, `verify`, `handoff`, `cleanup`, `runtime`) and configuration/hygiene/compute/remote-plan/artifact-policy (`config-cli.ts`: `init`, `show`, `validate`, `audit`, `artifact-policy`, `compute`, `remote-plan`).
The `pc-workspace` specialist skill serves as the cognitive wrapper for manual CLI usage, constrained-environment fallbacks, and explicit recovery, while domain-specific skills retain their own focused helpers (including Python where appropriate).
Every dispatch, including nested agents, supplies an absolute working directory (with optional `primary_checkout` when anchored to a primary repository, omitted on `issue_verify` detached envelopes) and relevant repository, branch, and revision. Platforms bind the launch directory where supported. Prompt-only adapters require explicit per-command directory binding, reading repository `AGENTS.md` (or `CLAUDE.md`) and referenced policies before executing commands, and skipping redundant `workspace verify` only when launched from a kernel-prepared envelope. Professional skills check data and compute access. Git preparation never installs dependencies.

For new projects, `pc-config` defines Pixi environments and tasks. Existing projects retain their runner. The [Workspace runtime contract](../../skills/pc-workspace/references/runtime.md) governs managed Pixi installations, compatibility and use independently of Git checkout lifetime. Each host maintains its own installation in the primary checkout or durable backend root. Consumers acquire a compatible environment before execution and load project code from the assigned revision. The platform supplies job status. Consumers release after all queued jobs and descendants finish. Runtime conflicts block execution and preserve the assigned SHA.

Runtime-environment isolation is defined once in `packages/workspace/src/env-policy.ts` and shared by `config.ts`, `env-hygiene.ts`, and `readonly-view.ts`. It separates symlink-shared legacy environments (`.venv`, `.conda`, `renv`: primary-only, shareable via `shared_paths`) from primary-manifest-referenced managed `.pixi` (primary-only, forbidden in both `shared_paths` and `cleanable_ignored`, never symlinked in worktrees, and accessed strictly via `runtime` and the primary manifest). `env-hygiene.ts` reports accurate non-`shared_paths` errors when `.pixi` violates isolation.

Managed Pixi execution enforces strict layering: portable `runtime.ts` / `runtime-cli.ts` is policy-agnostic (zero dependency on `compute-config.ts` or `workspace-config.json`) and owns `inspectRuntimeReadiness` (read-only filesystem check with zero subprocesses or writes) plus `runRuntimeTask` / `runtime run --repo-dir <path> --task <name> [--environment <name>]` (atomic `acquire` → `same_manifest` fail-closed check → `--as-is` primary-manifest execution → guaranteed `release`). Workstation-only `config-cli.ts` layers policy authorization on top via `compute local-check --runtime pixi --task <name> [--environment <env>]` and `compute run-local --runtime pixi --task <name> [--environment <env>] [--pixi <abs-path>] --repo-dir "<checkout>"`, composing `compute` authorization with `runtime` synchronous execution.

For managed `issue_work`, the specialist identifies safe, task-owned edits and decides whether to continue them after checking prerequisites. On `blocked` or `failed`, `complete` asks Workspace to save those edits without moving HEAD. Unconfirmed changes stay in place and block reuse. Workspace owns recovery across attempts, scoped to the run, issue, checkout and branch. On reuse, `dispatch` signals pending work without restoring it. Verified delivery releases restored work. Discarding pending work requires explicit authorization. Workspace readiness never authorizes a retry.

Implementation, self-review, and pre-merge repairs share their feature worktree (`fresh_feature_branch` / `reuse_unmerged_feature`), receiving pre-existing `shared_paths` symlinks and live `output_paths` symlinks (auto-creating missing primary directories) so outputs write directly to the primary checkout. Integrated acceptance uses an isolated detached checkout pinned to the integrated commit (`detached_commit`), symlinking runtime-environment `shared_paths`, materializing `output_paths` and non-env `shared_paths` as instance-scoped read-only projections (without locking or exposing `primary_checkout`), and directing temporary verification outputs and logs to `./scratch/`. Post-merge repairs and pipeline refactoring execution use fresh feature worktrees (`fresh_feature_branch`). Research state and planning/audit run on the persistent primary checkout (`primary_checkout`). Remote/HPC workers publish task artifacts at the same relative paths in the producing host’s persistent project and bind required results to the current job or verified reuse; HPC retains complete results and only selected key outputs return locally. During `resolve --decision finish`, kernel `cleanup` runs zero-copy and fail-closed—unlinking managed `shared_paths` and `output_paths` symlinks without copying files out of worktrees, deleting `cleanable_ignored` caches and detached `./scratch/` plus read-only view manifests, enforcing environment hygiene and projection integrity, and retaining any worktree with tracked changes, unexpected untracked/non-cleanable ignored files, `_ignore/`, tampered projections, or hygiene violations for Decision Board resolution. Interrupted or failed work keeps its environments. Runtime state preserves assignments, ownership, and checkpointed cleanup results.

## Compute configuration

The `compute` section in `.paper-craft/workspace-config.json` is the single source of truth for structured compute settings: `routes` (`cpu` and `gpu` backend names or `null`), `backends` (`platform_skill` absolute `SKILL.md` paths, `transport` as `"ssh"` or `"platform"`, `connection` required if and only if `transport` is `"ssh"`, `remote_workspace`, `use_git`, and optional `environment_paths`), and `local_checks` supporting two entry shapes: standalone host commands (`{ command, scope, loads_workflow }`) and managed Pixi named tasks (`{ runtime: "pixi", task, environment?, scope, loads_workflow }`). `.paper-craft/compute.md` holds policy-only prose—execution boundary, four-step platform protocol, one-hour mixed CPU/GPU rule, and local relay rule—with zero route tables, backend connection fields, or local-check exception tables.

Module ownership stays orthogonal inside `packages/workspace`: `compute-config.ts` (zero local imports) owns schema validation (`validateCompute`), route lookup (`resolveRoute`), and local-check matching (`isLocalCheckAllowed`), saved atomically via `saveWorkspaceConfig` (`config-cli.ts compute set`). `compute set` rejects new legacy raw `pixi` command writes (`rejectLegacyPixiCommands: true`), while existing configs remain readable for upgrade safety (`cleanup`, `remote-plan`, and `audit`). `audit.ts` flags missing `compute` keys (without parsing `.paper-craft/compute.md`), legacy raw `pixi` commands, and unready local managed Pixi runtimes via `inspectRuntimeReadiness`. `remote-plan.ts` (`planRemoteRun`, exposed via `config-cli.ts remote-plan`) owns deterministic SSH run-workspace planning—binding `run_root`, `allocate_script`, git-filtered `staging_manifest_path`, baseline `artifact_declaration` (via shared `buildArtifactDeclaration`), `transfer_hint`, and `deliver_command`—while rejecting `transport: "platform"` backends whose lifecycle is owned by their `platform_skill`.

## Workflow decoupling

Specific execution sequences (such as issue delivery, hotfixes, or refactoring) live in JSON workflow files under `skills/pc-orchestrator/workflows/`. The default workflow (`default.json` v3.0.0) contains only the 9 cognitive skill stages (`stage_1_plan`, `stage_2_work`, `stage_2_land`, `stage_4_refactor_audit`, `stage_4_refactor_execute`, `stage_5_redeliver`, `stage_3_verify`, `stage_6_research_record`, `scope_replan`), moving environment preparation and closure/cleanup into kernel operations. The workflow snapshot selects its transition policy. TypeScript helpers implement fixed lifecycle operations; workflow definitions and receipt templates remain skill resources. Resolve resources from the installed skill's real checkout so calls work through installation symlinks and from other working directories.

RuntimeState follows schema_version `1.1`. `run-operations` coordinates execution authorization, automatic environment preparation, active dispatch tracking, inline `complete`+`resolve` settlement, checkpointed `finish`, and atomic storage commits, while `workflow-policy` purely evaluates stage semantics, `EnvironmentIntent`, `GateDisposition` (`mandatory` vs `discretionary` for `stage_4_refactor_audit`, `stage_3_verify`, and `stage_6_research_record`), task parameters, per-issue delivery/replan budgets, delivery evidence freshness, and completion policy assertions. Legacy 1.0 runs remain read-only under inspect and reject writes or restoration.

The issue delivery policy unifies `landed` (`issue_land`) and `no_change` (`issue_work`) item settlement behind symmetric, mutually exclusive dispatch-ID anchors (`landing_dispatch_id` and `no_change_dispatch_id`, alongside `plan_dispatch_id` for planning) without exposing imperative cursor manipulation flags (`--mark-landed`, `--current-issue`, `--complete-sequence`). `workflow-policy` owns the delivery sequence cursor invariant and stage-cursor consistency invariant: for a no-change item, the work specialist records the configured target baseline SHA and evidence of an empty PR diff, and the Orchestrator decides whether the receipt proves the issue criteria at that baseline. An explicit `resolve` (or inline `complete`) records its rationale, checks dispatch, issue, and attempt identity, and atomically settles the item—advancing `current_issue_id` to the next unsettled child in topological order or marking the sequence completed and restoring `current_issue_id = root_issue_id` (routing to `delivery_complete_stage` on initial completion or an explicit `--next-stage` on targeted rework). A no-change item skips landing and marks `stage_3_verify` as `mandatory`. Mandatory gates reject `--skip-stage`; discretionary gates follow correctness > token saving before `resolve --decision finish` runs checkpointed issue-tree closure and workspace cleanup.
