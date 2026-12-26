# Workspace lifecycle and dispatch

Apply this contract to every workflow, including custom stages, replanning, repairs, and nested agents.
Each stage in the workflow defines a cognitive logical stage (e.g., `issue_plan`, `issue_work`,
`issue_land`, `pipeline_refactor_audit`, `pipeline_refactor_execute`, `pipeline_refactor_redeliver`,
`issue_verify`, `research_record`, `scope_replan`), decoupled from its execution provider (`type: "skill"`).
Environment preparation (`EnvironmentIntent`) and terminal issue-tree closure + cleanup (`finish`) are
executed deterministically by the lifecycle kernel rather than as separate LLM workflow stages.

Every stage's execution context is explicitly materialized as a Task Input Envelope file
(`<receipt_root>/<step_index>-input.json`) before dispatch, and every provider adheres to the unified
Receipt Contract (`{ execution_status, result, receipt_path, summary }` + Markdown receipt).

Resolve `<workspace-skill-dir>` and `<orchestrator-skill-dir>` to the absolute installed directories
of `pc-workspace` and `pc-orchestrator`, following installation symlinks. `<paper-craft-root>` is
the real checkout root two levels above `<orchestrator-skill-dir>`.

---

## Workspace layout and artifact hygiene

Workflows maintain a strict three-tier layout separating persistent state, disposable code environments,
and durable execution receipts:

```text
<project_root>/                         # Main repository checkout (persistent)
├── .agents/                            # Teamwork and agent configurations
├── research-state/                     # Durable research records (NEVER inside disposable worktrees)
└── ...

<worktree_parent_dir>/                  # Worktree container (e.g. <project_root>-worktrees/)
├── issue-<root_issue_id>/              # Isolated feature worktree (disposable)
│   ├── .git                            # Git worktree reference file
│   └── <codebase_files>                # Source files under development
├── verify-<commit_sha>/                # Detached worktree pinned to base commit (disposable)
└── .paper-craft/receipts/issue-<root_issue_id>/  # <receipt_root> (DURABLE)
    ├── state.json                      # Authoritative state machine snapshot
    ├── 01-input.json                   # Step 1 Task Input Envelope
    ├── 01-stage_1_plan-issue-1-try-1.md # Step 1 Receipt
    ├── 02-input.json                   # Step 2 Task Input Envelope
    ├── 02-stage_2_work-issue-1-try-1.md # Step 2 Receipt
    └── ...
```

### Layout Invariants
1. **Receipt Root Isolation**: Resolve `<receipt_root>` once during workflow initialization, defaulting to
   `<initial-checkout>-worktrees/.paper-craft/receipts/issue-<root_issue_id>/`. `<receipt_root>` MUST reside
   outside disposable worktree roots so that branch switches, worktree pruning, or resets never delete
   envelopes, receipts, or `state.json`.
2. **Atomic Writes**: Envelopes and state files are written atomically using temporary files, buffer flush,
   filesystem sync (`fsync`), and atomic replace to prevent partial-write corruption.
3. **Step Indexing**: Use monotonically increasing step indices (`<step_index>-input.json` and
   `<step_index>-<task_name>-issue-<current_issue_id>-try-<attempt>.md`). The receipt basename serves as `dispatch_id`.
4. **Research State Durability**: Keep project research state (`research-state/`) and permanent documentation
   exclusively within persistent repository checkouts. Disposable worktrees never hold uncommitted research records.

---

## Kernel-Owned Environment Preparation (`EnvironmentIntent`)

During `dispatch`, `workflow-policy` derives an `EnvironmentIntent` from the target stage and current
delivery state, and `run-operations` executes `packages/workspace` preparation/validation deterministically
before writing `<step_index>-input.json` and granting launch:

| `EnvironmentIntent` | Target Stages | Kernel Behaviour |
| --- | --- | --- |
| `primary_checkout` | `issue_plan`, `pipeline_refactor_audit`, `research_record`, root `scope_replan` | Best-effort fast-forwards clean `base_branch` from `base_remote` without creating a disposable worktree; post-delivery, enforces the run's integrated commit (failing fast on HEAD mismatch or dirty/wrong-branch primary state). |
| `fresh_feature_branch` | Initial `issue_work`, post-merge `issue_work` rework, `pipeline_refactor_execute` | Creates/resets an isolated feature worktree and branch from the current integrated base, symlinking pre-existing `shared_paths` and live `output_paths` directories (auto-creating missing primary output directories) while enforcing primary-only runtime environment hygiene. |
| `reuse_unmerged_feature` | `issue_land`, `pipeline_refactor_redeliver`, pre-merge `issue_work` retry/rework, item-scoped `scope_replan` | Reuses and validates the active unmerged feature worktree, branch, and latest delivered SHA. |
| `detached_commit` | `issue_verify` | Prepares an isolated detached worktree (`branch: null`) pinned to the integrated base commit SHA (auto-fetching `base_remote/base_branch` if that commit is not yet present locally), symlinking runtime-environment `shared_paths`, materializing `output_paths` and non-env `shared_paths` as instance-scoped read-only projections (without locking `primary_checkout` or exposing `primary_checkout` in the `issue_verify` envelope), and reserving `./scratch/` for disposable verification outputs. |

### Environment Invariants
- **No Separate `workspace_prepare` Stage**: Specialists launched from a kernel-prepared Task Input Envelope receive an already-validated `environment` block and skip redundant `packages/workspace/src/cli.ts verify` calls.
- **Post-Stage `workspace.verify` Hygiene & Integrity Gate**: On stage completion, `complete` invokes `workspace.verify` to validate checkout identity, primary-only runtime environment hygiene (rejecting local `.venv`/`.conda`/`.pixi`/`renv` directories in worktrees and cross-worktree editable `.pth` leakage in primary environments), and instance-scoped read-only projection integrity for detached views.
- **Explicit Context Preservation**: Request/envelope and completion records preserve `working_directory`, optional `primary_checkout` (omitted on `issue_verify` envelopes), `repository`, `base_branch`, `branch`, and `commit` so retries and resumptions restore the exact directory binding without a separate `context.workspaces` registry.
- **Precondition Failures**: If automatic preparation detects dirty tracked/untracked conflicts, missing base commits, primary checkout HEAD mismatches post-delivery, or branch collisions, `dispatch` fails fast before launch so the Orchestrator can halt to the Decision Board.
- **Manual Fallback**: Direct human or standalone skill invocations outside an orchestrated envelope still use [pc-workspace](../../pc-workspace/SKILL.md) `prepare` and `verify` directly.

---

## Task Input Envelope & binding execution

Context passing is fully structured and file-based. The Orchestrator NEVER concatenates large natural language prompts.
The [lifecycle dispatch operation](../SKILL.md#lifecycle-operations) writes the Task Input Envelope before granting launch authorization.

### Task Input Envelope Schema (v1.0)
The envelope encapsulates 7 mandatory sections:
1. `task`: `{ logical_stage, step_index, attempt, root_issue_id, current_issue_id }`
2. `provider`: `{ type: "skill", target, args }`
3. `environment`: `{ working_directory, primary_checkout?, repository, base_branch, branch, commit }`
4. `inputs`: `{ objective, scope, acceptance_criteria, predecessor_receipts, parameters }`
5. `contract`: `{ receipt_path, receipt_template }`
6. `budgets`: `{ delivery_attempts_used, delivery_attempts_max, replans_used, replans_max }`
7. `schema_version`: `"1.0"`

### Binding Execution Across Providers
- **Skill Providers (Subagents)**:
  Dispatched with the Standardized Slim Prompt directing the agent to read the envelope:
  ```markdown
  You are the specialist agent executing stage: `<logical_stage>`.
  Task Input Envelope: `<receipt_root>/<step_index>-input.json`

  Instructions:
  1. Read the Task Input Envelope at the path above to obtain your full task context, inputs, predecessor receipts, environment, and contract requirements.
  2. Bind your execution to `environment.working_directory` (using `environment.primary_checkout` when referencing unlinked primary-repo assets), read `AGENTS.md` (or `CLAUDE.md` if absent) there plus any project/compute policies it references before running domain commands or editing repository files, and follow the specialized instructions in the installed `<skill_name>` skill’s `SKILL.md`. Project language rules do not override deterministic CLI-generated mechanical receipts.
  3. Complete the assigned objective adhering to `inputs.acceptance_criteria`.
  4. Ensure a durable Markdown receipt exists at `contract.receipt_path` matching `contract.receipt_template` — if a deterministic skill CLI already wrote it, preserve that file verbatim without translating, enriching, or rewriting it.
  5. Return ONLY the standard compact JSON execution report:
  ```json
  {
    "execution_status": "succeeded" | "blocked" | "failed",
    "result": { "outcome": "<domain_outcome>", ... },
    "receipt_path": "<assigned_receipt_path>",
    "summary": "<one_sentence_summary>"
  }
  ```
  ```

### Directory Binding Contract
Supply `environment.working_directory` as an explicit absolute directory. Bind the native launch directory when
supported by the platform adapter. If the platform exposes only a prompt, require explicit command working directories
or `cd "<absolute-directory>" && ...` for each command, plus absolute file paths.
Inject [the environment contract](../../pc-workspace/references/environment.md) into every dispatch.
Require entry validation (skipping redundant `packages/workspace` `verify` only when launched from a kernel-prepared envelope) and the same binding for every nested agent, including read-only reviewers.
Git preparation covers checkout identity and hygiene only. Callers that execute project commands follow
[the runtime contract](../../pc-workspace/references/runtime.md). A queued job can outlive the dispatch.
Preserve its runtime and private recovery controls across stage boundaries. A runtime conflict
returns to the orchestrator for maintenance or rescheduling. Keep the assigned verification SHA fixed.
A request for another environment returns to the orchestrator. Missing or conflicting environment
state blocks professional execution and follows the fail-fast halt protocol.

---

## Unified Receipt Contract

Every execution provider (Specialist Subagent) MUST adhere to the Unified Receipt Contract upon completing execution.

### Compact Execution Report (stdout)
Return only this compact JSON object on standard output:
```json
{
  "execution_status": "succeeded" | "blocked" | "failed",
  "result": {
    "outcome": "<domain_outcome>",
    "worktree": "/path/to/worktree",
    "commit": "<commit_sha>"
  },
  "receipt_path": "/absolute/path/to/receipt.md",
  "summary": "<one-sentence summary of work performed and result>"
}
```

- `succeeded`: The assigned evaluation or work produced a valid professional conclusion. Review findings, unmet
  acceptance criteria, and `out_of_scope` can all be valid conclusions.
- `blocked`: A missing prerequisite, access barrier, or environment conflict prevents completing the assigned task.
  Preserves partial findings and identifies required intervention.
- `failed`: An execution error or unrecoverable defect prevents a reliable result.

### Physical Markdown Receipt
The provider must ensure a complete Markdown receipt exists at `contract.receipt_path` conforming to `subagent-receipt.template.md`.
Receipts record only incremental evidence produced by the dispatch (`## Summary & Decisions`, `## Verification Evidence`, `## Artifacts & Findings`) without duplicating `state.json` metadata headers or compact report JSON.

### Protocol Verification Gate
The Orchestrator checks all 4 report fields (`execution_status`, `result`, `receipt_path`, `summary`) and verifies the
physical presence of the receipt file. If the report is unparseable, missing, or contradictory, the Orchestrator
immediately records the defect via `packages/orchestrator/src/cli.ts complete` and halts to the Blocker Decision Board without guessing missing conclusions.

---

## Checkpointed Closure & Cleanup (`finish`)

After all required cognitive stages (and any approved discretionary skips) satisfy `inspect.finish_check`,
`resolve --decision finish --reason "<reason>"` executes issue-tree closure (`closeTree` from `packages/issues`)
and workspace cleanup (`cleanup` from `packages/workspace`) deterministically inside the kernel.

### Cleanup Resolution
1. **Preflight Check**: Verify `inspect --field finish_check --json` (and `gate_dispositions` if any optional gate remains open) before invoking `resolve --decision finish`.
2. **Deterministic Closure & Cleanup**: The kernel closes accepted issues bottom-up with their verified acceptance receipts, executes zero-copy fail-closed cleanup (unlinking managed `shared_paths` and `output_paths` symlinks without copying files out of worktrees, deleting `cleanable_ignored` caches and detached `./scratch/` plus read-only view manifests, and verifying environment hygiene and projection integrity), removes eligible worktrees plus merged/zero-diff local and remote task branches belonging to the root issue tree, and best-effort fast-forwards the primary checkout's `base_branch` from `base_remote` when an integrated commit exists (recording `finalization.cleanup.primary_checkout` as `synced` or `skipped` with `reason` and optional `manual_sync_command` when a safe Git sync command applies).
3. **Checkpointed Recovery on `blocked` or `incomplete`**:
   - Each closed issue and removed worktree/branch is checkpointed in kernel state so retries never repeat completed operations.
   - If `finish` reports `blocked` or `incomplete` (e.g., dirty/unmerged worktree, unexpected untracked or non-cleanable ignored files, `_ignore/` presence, tampered read-only projection, environment hygiene violation, unresolved resource ownership, or GitHub API failure), the kernel preserves diagnostics and retained resource reasons.
   - Present the retained resources and reasons via the [Decision Board](../SKILL.md#halt--escalation-protocol). Once resolved, re-run `resolve --decision finish --reason "<reason>"` from the saved checkpoint. Failed or interrupted workflows retain their environments for diagnosis.

### Completion Records & Resumption Evidence
Request/envelope files, completion records, and checkpointed `finish` state preserve explicit environment assignments,
closure status, and cleanup results across restarts. Resume by inspecting state (`cli.ts inspect`) and recorded receipts.
Historical receipts retain removed paths as audit history and point to durable evidence for subsequent use.
