# Assigned execution environment

Before repository operations, resolve one absolute `working_directory` from the task or supplied
environment file. `worktree` names the same directory in existing environment outputs.
For direct invocation, an explicitly selected current checkout is an assignment too.
Before running any project command or modifying files, read `AGENTS.md` (or `CLAUDE.md` if absent)
in the assigned checkout together with any project or compute policy documents it references,
and strictly follow their execution boundaries and environment rules. Resolve configured backends,
routes, and authorized local checks via `packages/workspace/src/config-cli.ts compute resolve` and
`compute local-check`.
Before executing project code remotely, plan, prepare, and bind a
[remote run workspace](remote-delivery.md#prepare-and-bind-the-run) (using `config-cli.ts remote-plan`
for SSH backends).

**When to run `packages/workspace/src/cli.ts verify`:**
- **Orchestrated Task Input Envelope:** When launched from a kernel-prepared Task Input Envelope, `dispatch` has already resolved `EnvironmentIntent` and prepared/validated `environment.working_directory`; skip redundant `verify` calls and bind directly to the envelope's `environment`.
- **Manual / direct invocation (or recovery without an envelope):** Run the workspace helper's read-only verification before work. Use `clean` when the task requires a clean checkout and `allow-dirty` when its scope includes uncommitted or new files.

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts verify --repo-dir "<absolute-checkout-root>" --cleanliness clean
```

Add `--repository <owner/repo>`, `--base-remote <remote>`, `--branch <name>` or `--detached`,
and `--commit <full-sha>` when assigned (or pass `--input-envelope "<envelope-path>"` during manual envelope recovery). The helper checks the checkout root, base remote identity,
branch or detached HEAD, and any expected full SHA. It uses the assigned or configured base remote
when available, then prefers `upstream` in fork checkouts, `origin`, or the sole configured remote.
Record the returned checkout, repository, branch, and commit. On failure, return the expected and
observed values to the caller for preparation or reconciliation.

Bind the agent's launch directory when the platform supports it. Use an explicit working directory for
each command or an explicit `cd "<absolute-path>" && ...` in that command, and resolve file operations
against the assigned root. A directory change in one command or another agent does not set subsequent
execution context. Use `git -C` and explicit GitHub repository selection where appropriate.

Any nested agent receives the same directory, repository, branch, relevant revision, and task-specific
working-tree scope. Apply this contract recursively. Return requests for a different environment to the
caller before dispatching work there. Record the actual environment and refreshed HEAD on completion.

Resolve one fixed research entry shared across checkouts from project guidance. Pass required artifact
locations as absolute local paths or host-qualified remote paths. When `.paper-craft/workspace-config.json`
configures `shared_paths` and `output_paths`, `pc-workspace` prepares linked worktrees as follows:

- **Feature worktrees (`fresh_feature_branch` / `reuse_unmerged_feature`):** `output_paths` (e.g. `processed`, `results`, `logs`, `research-state`) are live symlinks to primary-checkout directories (auto-created in the primary checkout if absent), and `shared_paths` (e.g. `.venv`, git-ignored `.paper-craft/compute.md`, read-only `data/raw`) are symlinked from pre-existing primary-checkout targets (without creating missing primary targets). Use `environment.primary_checkout` (when supplied) to locate unlinked read-only assets in the primary checkout.
- **Detached verification worktrees (`detached_commit` / `issue_verify`):** `primary_checkout` is unexposed, runtime-environment `shared_paths` are symlinked, and `output_paths` plus non-env `shared_paths` are materialized as instance-scoped read-only projections. Direct all temporary verification outputs and logs to `./scratch/` (or `$TMPDIR`).
- **Primary-only runtime environments:** Before executing managed Pixi project tasks, follow [shared project runtimes](runtime.md) even with a prepared envelope. Acquire on the execution host and retain through all consumers. A missing or incompatible runtime blocks use. Route maintenance to the authorized primary checkout or durable backend root. For shared legacy environments reprepare links after `skipped_absent`. Preserve existing project environments (for uv, sync only in primary with `uv sync --no-install-project`). Load source from the assigned checkout, never through editable bindings in shared environments.

Preserve the unique research home and retained artifacts independently of disposable code worktrees. Confirm a recovered shared environment is usable on its host before launching work that depends on it. Assigned external result files authorize writes at their exact paths.

## Artifact handoff

Resolve prior outputs from supplied delivery receipts' `artifact_locations`. Use explicit paths to read
inputs at their source when supported. For fixed worktree input paths, use configured `shared_paths`
via `pc-workspace` and route missing mappings through `/pc-config` for review and approval.

### Worker delivery

Before launch, identify the task's required files or output sets and the subset requested locally.
Use an empty, task-owned output directory on the execution host, keeping inputs, environments, and
control scripts outside it.

- **HPC / remote work:** Follow [remote run workspaces and artifact delivery](remote-delivery.md)
  to stage run-owned code, bind output scratch, publish artifacts, and release run resources.
- **Local work:** For experiments, [validate the output set](../../lib/experiment-execution.md#validate-and-deliver)
  against the producing task before delivery. For other tasks, verify each required output. When
  working in a feature worktree with configured `output_paths` symlinks, writes to those paths land
  directly in the primary checkout. Stage replacements separately until validated. For unlinked
  locations, publish to the same relative path in the primary checkout using physical verification.
  Workspace `cleanup` is zero-copy and
  fail-closed—it unlinks managed symlinks and retains worktrees with any uncleaned or conflicting
  non-cleanable files.

Record absolute local or host-qualified remote destinations in `artifact_locations`, together with
the job/revision, checks, and any approved reuse evidence. A missing result, conflict, or failed
transfer keeps delivery incomplete.

### Independent verification

Use the declared artifact locations, or the caller's explicit paths for manual verification without
receipts. In a `detached_commit` verification worktree, `output_paths` and non-env `shared_paths`
are instance-scoped read-only projections and `primary_checkout` is unexposed; treat projected
evidence as read-only and direct all active reproduction/verification temporary outputs and logs to
`./scratch/` (or `$TMPDIR`). Run engineering checks and reproduction from the assigned integrated
HEAD. For remote checks, prepare a new run through the
[same lifecycle](remote-delivery.md#prepare-and-bind-the-run), directing new outputs and logs to
independent run-owned scratch.

### Workspace check

Inspect task outputs on the execution host after both successful and failed jobs. Preserve logs
and partial results. Before releasing any resource, establish ownership, finished writers and
consumers, and the disposition of all material. Retain and report unknown entries, conflicting
destinations and unverified transfers to the user. Report workspace disposition separately from
scientific acceptance. Reserve the [cleanup protocol](../SKILL.md#5-cleanup-protocol) for final release.

## Issue work handoff

Use only a verified feature worktree assigned to this implementation. On assignment failure,
report the mismatch without authorizing changes. Keep the worktree registered across interruptions.

**Interrupted work.** Before reporting `blocked` or `failed`, check HEAD and inspect
`git status --porcelain --untracked-files=all`. Report the full verified HEAD in `result.commit`
when it advanced through this task's own commits. If HEAD changed unexpectedly, record the mismatch
in the receipt and withhold handoff authorization.

Authorize suspension only once writers and consumers have finished and **every** staged, unstaged
and untracked change belongs to the task and is safe to store in Git. For managed work, list each
changed file as a literal repository-relative path in the compact result, for example
`"workspace_handoff": {"owned_paths": ["src/model.py", "tests/test_model.py"]}`.
This declaration covers unfinished work only. Keep secrets, logs, data and outputs out of it.
If any change is unsafe, disputed or in use, omit the declaration, leave everything in place and
report what needs resolution. Never force a clean worktree or commit unverified changes to enable a retry.

**Managed work.** Completion handles suspension and releases restored work after verified delivery.
If `inputs.parameters.workspace_handoff.status` is `saved`, leave it pending through prerequisite
and scope checks. Before implementation, use the current assignment to resume compatible work.

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts handoff resume --input-envelope "<envelope-path>"
```

Use `abandon` in place of `resume` only with explicit authorization to discard saved work. If the
decision is unclear, return `blocked` and keep the saved work available. Recover active jobs before
changing files they use.

**Direct work.** Choose a unique scope for the task, record it in the receipt and reuse it across
interruptions. Supply the verified feature HEAD for each operation.

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts handoff "<operation>" --repo-dir "<feature-worktree>" --branch "<branch>" --commit "<full-sha>" --scope "<task-scope>"
```

Use `inspect` before implementation, then apply the same `resume` or `abandon` decision for saved work.
On interruption, use `suspend` with one `--owned-path "<file>"` per authorized file. Use `finish`
only after verified delivery. Record the returned status in the receipt.

`clean` means no pending work, `saved` retains work for continuation, and `restored` makes it
available for review in the worktree. On `preserved` or command failure, stop and report the reason
and recovery action. Keep the worktree and any saved work intact.
