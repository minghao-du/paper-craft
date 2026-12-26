---
name: pc-config
description: Initialize, audit, or update a managed project's configuration, Pixi notebook launchers, Python/R quality gates, Git hygiene, compute policy and AGENTS.md contracts.
disable-model-invocation: true
---

# /pc-config

Unified configuration, Git hygiene, compute policy, and `AGENTS.md` contract manager for paper-craft-managed research projects.

Resolve `<skill-dir>` to the real absolute directory containing this `SKILL.md` (follow installation symlinks) and `<paper-craft-root>` to its checkout root two levels above. Run TypeScript helpers with:

```bash
node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/<helper-path>" ...
```

## 1. Audit baseline and report project health

Run all three deterministic probes in parallel against `<target-dir>` (defaults to the current repository checkout):

1. `packages/workspace/src/config-cli.ts audit --repo-dir "<target-dir>"`
2. `packages/papers/src/cli.ts check --project "<target-dir>"`
3. `packages/knowledge/src/cli.ts check --project "<target-dir>"`

Using the resolved `primaryCheckout` from `audit`, read all present guidance and configuration files in parallel: root `AGENTS.md` (and `CLAUDE.md` if maintained), `.paper-craft/compute.md`, `PRE-MERGE-CHECKLIST.md`, `workflow/AGENTS.md` (when `workflow/Snakefile` exists), `config/AGENTS.md` (when `workflow/Snakefile` and `config/` exist), `data/AGENTS.md` (when `workflow/Snakefile` and local `data/` exist), `tests/AGENTS.md` (when `tests/` exists), `.gitignore`, `scratch/AGENTS.md` and `experiments/AGENTS.md` when present, and any gate/check scripts referenced by guidance.

Audit every category below against disk evidence and classify each item as `ok`, `missing`, `invalid`, `conflict`, `unowned`, or `not_applicable`:

1. **Workspace configuration (`.paper-craft/workspace-config.json`)**
   - Verify schema `1.0`, valid `base_remote`, `push_remote`, `base_branch`, `delivery_target`, and `worktree_container`.
   - Review `removedCleanupRules` in the audit draft. Remove legacy blanket deletion rules for durable paths and configure durable project output roots through `output_paths` (recommended defaults: `["processed", "results", "logs", "research-state"]`).
   - Verify appropriate `shared_paths` (legacy `.venv`, `.conda`, `renv`, git-ignored `.paper-craft/compute.md`, or read-only input directories like `data/raw`) and `cleanable_ignored` (explicitly disposable regenerable caches/artifacts). For managed Pixi projects ignore `/.pixi` and keep it out of both `shared_paths` and `cleanable_ignored`.
   - Flag any `unknownKeys` (including migrating legacy `default_workflow` to `workflow`).
   - Preserve optional `pr_hygiene.max_blob_bytes_by_path` in the primary checkout's untracked, non-symlinked configuration. All linked worktrees use this same map. Set a positive safe integer byte limit per approved, exact repository-relative path (for example, `{"pr_hygiene":{"max_blob_bytes_by_path":{"vendor/lib/pixi.lock":1048576}}}`). Use canonical slash-separated paths without globs or traversal. Other paths retain the 102400-byte default. These limits never waive forbidden-file checks or a stricter command-line cap.

2. **Git ignore & tracking contract**
   - Require non-trailing-slash `.gitignore` entries and zero Git-tracked files for: `/.paper-craft/workspace-config.json` (migrate out of `.git/info/exclude`), every `shared_paths` and `output_paths` entry (including `/research-state` when maintained in-repo — written without a trailing `/` so directory symlinks match Git ignore rules), and `cleanable_ignored` roots.
   - Require `/_ignore/` for the user-private directory and leave it outside the audit and cleanup scope. For workflow scratch runs, require `/scratch/*` with `!/scratch/AGENTS.md` and keep that guide tracked. Use `git ls-files -- scratch/` to verify only `scratch/AGENTS.md` is tracked when scratch is enabled, and `git check-ignore` on a representative run path to verify the effective rule. Flag cleanup rules covering scratch runs or private paths. Require `/.paper-craft/issues/` and `/.paper-craft/pipeline-refactor/` for their local records.
   - Check that preserved non-Git outputs will remain ignored in the primary checkout after delivery. For mixed roots, scope ignore rules to generated files so project sources keep their tracking policy.
   - Track the optional `.paper-craft/notebooks.json`, `.paper-craft/refs.jsonl`, `.paper-craft/knowledge.json`, and `.paper-craft/compute.md` in Git by default. If the project explicitly git-ignores `.paper-craft/compute.md`, require `.paper-craft/compute.md` in `shared_paths` so linked worktrees retain access.

3. **Two-tier canonical allowlist**
   - **`.paper-craft/`**: Use the audit entry’s `allowed` field for canonical configuration files and local runtime directories. Flag other entries as `unowned` for deletion (`git rm` when tracked).
   - **Repository root**: Inspect `rootEntries` from `audit`. Retain paper-craft paths (`AGENTS.md`, `CLAUDE.md`, `PRE-MERGE-CHECKLIST.md`, `.paper-craft`, `research-state`, `.agents/skills`), files and caches belonging to the project's active language, workflow, Git, and editor toolchains and scientific/sandbox directories (including `src`, `manuscript`, `scratch`, and `experiments` when used), and paths configured in `workspace-config.json` (`shared_paths`, `output_paths`, `cleanable_ignored`) or referenced in `AGENTS.md`. In Snakemake repositories, flag `resources/` as non-canonical (external data belongs in `data/`, derived indexes in `processed/`), and flag all remaining unowned top-level control, config, or state files or dot-directories as `unowned` for deletion.

4. **Compute configuration & policy (`workspace-config.json` `compute` & `.paper-craft/compute.md`)**
   - `audit` flags a missing `compute` key in `.paper-craft/workspace-config.json` (`findings` entry pointing to `/pc-config`). For local-only projects, configure `routes: { cpu: null, gpu: null }`, `backends: {}`, and `local_checks: []`; local-only projects need no `.paper-craft/compute.md`.
   - When remote/hybrid CPU/GPU execution is configured or requested (or `.paper-craft/compute.md` exists), read [references/compute-policy.md](references/compute-policy.md) and verify via `config-cli.ts validate`, `config-cli.ts compute resolve`, and `audit` that `compute` is valid (`routes`, `backends` with readable absolute `platform_skill` `SKILL.md` paths, `transport`/`connection`, nonempty `remote_workspace`, `use_git`, and `local_checks` aligned with quality gates) and that `.paper-craft/compute.md` holds policy text only (zero hardcoded routes, backend connection fields, or local-check tables). `compute set` rejects new legacy raw `pixi` commands in `command`; `audit` flags existing legacy raw `pixi` commands and unready local managed Pixi runtimes.

5. **Research-state home (`research-state/`)**
   - When the project maintains research state in-repo (or initializes one), verify the `/research-state` non-trailing-slash ignore rule, zero tracked files inside it, and existence of `research-state/RESEARCH-STATE.local.md` per [research-state convention](../pc-research-state/references/convention.md). Route substantive content migration to `/pc-research-state`.

6. **Project literature index (`.paper-craft/refs.jsonl`)**
   - Keep global library setup and document imports strictly with `/pc-papers`.
   - Treat an absent `.paper-craft/refs.jsonl` as `ok`; otherwise report unresolved IDs or invalid collection entries from `packages/papers/src/cli.ts check`.

7. **Project knowledge domains (`.paper-craft/knowledge.json`)**
   - Keep global `~/knowledge` setup strictly with `/pc-knowledge`.
   - Treat an absent `.paper-craft/knowledge.json` as `ok`; otherwise report schema `errors` or `missingDomains` from `packages/knowledge/src/cli.ts check --project "<target-dir>"`.

8. **`AGENTS.md` contracts, nested guidance, & quality gates**
   - Audit the project's Pre-Merge Checklist against [project quality](../lib/project-quality.md). Default new research projects to Pixi. Preserve existing toolchains unless migration is requested. For new projects and projects using or adopting Pixi, Python or R, follow [quality toolchains](references/quality-toolchains.md) through audit, setup and verification. Check actual source coverage, runner configuration, dependencies, locks and execution routes. Report tool readiness separately from project results, including when no tests exist.
   - For projects adopting marimo with Pixi, or with a notebook catalog or launch tasks, include [notebook setup](references/notebooks.md) in audit, preview, apply and verification. Preserve existing projects without this opt-in.
   - For Snakemake, trace the [working and committed source layout checks](../lib/project-quality.md#snakemake-source-layout) to authorized runners. Verify each local command with `compute local-check` and flag missing routes.
     - During approved setup, expose the [Pixi tasks](../pc-pipeline-snakemake/references/architecture.md#project-environments) or equivalent runners using the installed analyzer. Register only locally authorized layout commands and their exact scopes in `compute.local_checks` (`loads_workflow: false`).
     - To verify the approved setup, exercise both modes on isolated fixtures. Preflight must detect an untracked violation. Verify that `layout-gate` accepts the committed report for a clean change (`passed`) and flags the violation once committed (`rework`).
   - **Root `AGENTS.md` (and `CLAUDE.md` if maintained)**:
     - Audit the [project path contract](templates/project-paths.md) including its skill-specific probe permissions. Check the guidance without inspecting private files. Preserve project-designated paths for user deliverables.
     - Fixed research-state entry pointer and `/pc-research-state` routing (when applicable), noting that research records alone do not authorize execution.
     - Canonical `.paper-craft/compute.md` pointer covering all phases and subagents (when `compute.md` exists):
       `Before executing project commands in any phase (including check, review, and delegated work), read [.paper-craft/compute.md](.paper-craft/compute.md) and follow its execution boundary and selected platform skill's procedures.`
     - Verbatim exemption for deterministic CLI mechanical receipts (`pc-workspace` `prepare`/`cleanup`) when guidance sets a non-English language or rewriting rule for deliverables.
     - Keep one checklist in `PRE-MERGE-CHECKLIST.md` with a root pointer, or inline in root `AGENTS.md`. Record when to use each entry point and link to the compute policy where present. Keep command composition in the project runner and rules in tool configs.
     - Conflict and bloat cleanup: exempt `worktree_container` and external `.paper-craft/receipts/` from "outside project root" restrictions, remove obsolete external CLI worker rules that contradict in-session subagents ([agent-platform.md](../lib/agent-platform.md)), and align environment rules with [runtime management](../pc-workspace/references/runtime.md). Keep environment writes in the primary checkout per host and project imports in the assigned checkout. Verify every relative Markdown link resolves on disk.
   - **Nested `AGENTS.md`**:
     - When `workflow/Snakefile` exists:
       - Audit `workflow/AGENTS.md` (Stage Registry, global axis order, 6-plane isomorphism, native executor, pure CLI scripts, tiered data immutability, compute alignment) against [workflow-agents.md](../pc-pipeline-snakemake/templates/workflow-agents.md) and [pc-pipeline-snakemake](../pc-pipeline-snakemake/SKILL.md).
       - When `config/` exists, audit `config/AGENTS.md` against [config-agents.md](../pc-pipeline-snakemake/templates/config-agents.md).
       - When local `data/` exists, audit `data/AGENTS.md` against [data-agents.md](../pc-pipeline-snakemake/templates/data-agents.md) and verify `.gitignore` retains `!/data/AGENTS.md` when `/data/*` is ignored.
     - For `scratch/` and `experiments/` only, apply [scratch guidance](templates/scratch-agents.md) and [experiment guidance](templates/experiments-agents.md) to the roots in use. Check that retained topics contain a README with evidence and reproduction details.
     - When `tests/` exists, audit `tests/AGENTS.md` against [tests-agents.md](../pc-test-budget/templates/tests-agents.md) and [pc-test-budget](../pc-test-budget/SKILL.md) (including compute boundary and Snakemake test/smoke layout when `workflow/Snakefile` exists).
     - Flag duplicated verbatim English reference appendices for pruning.

Present a concise Health Table citing each item's status and observed disk evidence. If every item in the requested scope is `ok` or `not_applicable` (with zero `invalid`, `conflict`, or `unowned` items), report compliance (mentioning any out-of-scope findings in one line when invoked with a narrow request) and stop.

**Done:** All three deterministic probes completed, all 8 audit items are classified with disk evidence in the Health Table, and either compliance is reported or every non-`ok` item in scope is queued for resolution.

## 2. Resolve missing decisions in one batch

When the user specifies a narrow target (e.g., `/pc-config update GPU backend`), scope edits to that target plus coupled invariants (`workspace-config.json` `compute` <-> `compute.md` <-> `AGENTS.md` <-> `shared_paths`); otherwise cover all non-`ok` items.

When configuring structured `compute` settings or authoring, updating, or repairing `.paper-craft/compute.md`, read [references/compute-policy.md](references/compute-policy.md) and [templates/compute.md](templates/compute.md).

Ask one consolidated round of questions for decisions that cannot be inferred from disk:

- Local-only vs. remote CPU/GPU backend selection (`routes.cpu`, `routes.gpu`, and GPU model/resource defaults only when required by the platform or specified by the user).
- `transport` (`ssh` or `platform`), `connection` (for `ssh`), and `use_git` (`true` or `false`) on each selected HPC backend.
- `remote_workspace` nonempty project root for any selected backend where it is unknown.
- Authorized local static-check exceptions (`local_checks`: standalone `{ command, scope, loads_workflow }` or managed Pixi `{ runtime: "pixi", task, environment?, scope, loads_workflow }`) when lint, format, typecheck, or build commands should run locally.
- Custom `cleanable_ignored` roots when the user wants explicitly disposable ignored material cleaned on worktree teardown.
- Intended languages and delivery use when initializing an empty or ambiguous project.
- Confirmation to delete flagged `unowned` entries or `git rm --cached` tracked ignored paths.

**Done:** Every decision required for in-scope fixes is established from disk or answered by the user, with any remaining unavailable compute settings named as explicit pending items.

## 3. Preview unified changes and confirm

Present one consolidated diff and action list covering every planned mutation:

- Exact `.paper-craft/workspace-config.json` draft (including `--prune-unknown` key removals, `removedCleanupRules`, and the `compute` JSON payload for `compute set --file`).
- Report unresolved project references and any specific membership changes proposed through [pc-papers](../pc-papers/SKILL.md).
- Exact diffs or initial drafts for `.gitignore`, `.paper-craft/knowledge.json`, `.paper-craft/compute.md`, root `AGENTS.md` (`CLAUDE.md`), nested `AGENTS.md` (`workflow/`, `config/`, `data/`, `tests/`, `scratch/`, `experiments/`), `PRE-MERGE-CHECKLIST.md` or diff-scoped gate scripts (if proposed), and `research-state/RESEARCH-STATE.local.md`.
- Exact `git rm --cached`, `git rm`, and `rm` target paths.
- Quality runner, tool configuration and dependency edits, lockfile generation, install locations and verification commands per execution environment.

Wait for explicit user approval before modifying any file on disk.

**Done:** The user explicitly approves the unified preview (or declines, leaving disk untouched).

## 4. Apply atomically and verify

Re-read every target file immediately before writing; if a file changed concurrently since Step 1, refresh the diff and re-confirm before mutating it.

Execute approved updates:

1. Save `.paper-craft/workspace-config.json` via:
   `packages/workspace/src/config-cli.ts init --repo-dir "<primary-checkout>" --config-json '<approved_json>' --force --prune-unknown`
   (and/or update `compute` atomically after validation via `packages/workspace/src/config-cli.ts compute set --file "<compute-json-path>" --repo-dir "<primary-checkout>"`).
2. Apply approved paper selection changes through [pc-papers](../pc-papers/SKILL.md). Keep missing members until explicitly removed.
3. Apply surgical edits to `.gitignore`, `.paper-craft/knowledge.json`, `.paper-craft/compute.md`, `AGENTS.md` (`CLAUDE.md` if maintained), nested `AGENTS.md` (`workflow/`, `config/`, `data/`, `tests/`, `scratch/`, `experiments/`), and `research-state/RESEARCH-STATE.local.md`.
4. Execute approved `git rm --cached` (retaining local files for `.paper-craft/workspace-config.json` and `research-state/`), `git rm`, and `rm` cleanups.
5. Apply approved quality setup, inspect generated locks and run the toolchain verification probes in each authorized environment. On interruption, report completed changes and resume from the first unsatisfied requirement after re-auditing.

Re-run verification probes in parallel:

- `packages/workspace/src/config-cli.ts audit --repo-dir "<primary-checkout>"`
- `packages/workspace/src/config-cli.ts validate --repo-dir "<primary-checkout>"`
- `packages/workspace/src/config-cli.ts compute resolve --repo-dir "<primary-checkout>"` (and `--route cpu|gpu` / `compute local-check --command "<cmd>"` or `compute local-check --runtime pixi --task <name> [--environment <env>]` for configured routes and local checks)
- Live-verify authorized local static checks on the host (using `compute run-local --runtime pixi --task <name> [--environment <env>] --repo-dir "<checkout>"` for managed Pixi tasks) and confirm they succeed without creating `.pixi/` in the checkout or worktree.
- `packages/papers/src/cli.ts check --project "<primary-checkout>"`
- `packages/knowledge/src/cli.ts check --project "<primary-checkout>"`
- Verify every relative Markdown link in modified guidance files resolves on disk.

When remote compute backends are configured or updated, run bounded, non-interactive, read-only connectivity checks per [references/compute-policy.md](references/compute-policy.md). Report configuration status separately from connectivity status (`verified`, `failed`, or `not checked` with reason), along with clickable links to modified files and the CPU/GPU mapping.

**Done:** `audit`, `validate`, `papers check`, `knowledge check`, and relative-link checks pass with zero remaining configuration defects in scope. Report changed paths, connectivity, tool readiness and actual gate results separately. Identify any unverified route and the outstanding verification before claiming readiness.
