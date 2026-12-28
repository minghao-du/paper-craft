---
name: pc-pipeline-refactor
description: Refactor existing workflow pipeline layouts into 6-plane isomorphic <stage>[/<substage>] modules, consolidate configs, profiles, and contracts, and execute atomic dual-environment clean-cutover path migrations across local and remote HPC without backward compatibility
disable-model-invocation: true
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-pipeline-refactor

Refactor existing scientific computing workflows from ad-hoc, flat, or sequentially numbered directory layouts into clean, modular, tiered architectures adhering to [pc-pipeline-snakemake](../pc-pipeline-snakemake/SKILL.md).
Keep code and data paths consistent across the affected environments. Move data in place on its owning host.
This skill can be invoked directly by a human or agent with a target path or task prompt.

## Working directory

Follow [the environment contract](../pc-workspace/references/environment.md) in the prepared
working directory supplied by the caller. For manual use, select an existing checkout or prepare
one with [pc-workspace](../pc-workspace/SKILL.md) before starting.

## Refactoring Scope & Scientific Invariance

For the supplied target and scope, apply these constraints.

- **Scope discipline:** The task strictly reorganizes only the workflow and pipeline files involved in the current work (`scope`), and syncs path references in affected rules, configs, and scripts.
- **Scientific invariance:** Preserves all scientific methods, computational logic, algorithmic choices, analytical parameters, results, and conclusions.
- **Operability checks:** Performs necessary structural, path, and operability checks (e.g. DAG dry-run `snakemake -n`, syntax verification, small-data smoke checks) without re-running unrelated computation.
- **Clean cutover:** Apply `cutover` to everything in scope. Record consumers outside the repository that depend on legacy paths or interfaces in the ledger's Breaking Changes and leave their follow-up to the caller.
- **Out-of-scope guardrail:** If computational logic changes or scientific parameter alterations are required, do NOT alter them or expand the task. Report `out_of_scope` with the rationale.
- **Professional conclusions:**
  - `completed`: Pipeline files reorganized and paths synced with verification evidence (`changedFiles`, `verificationEvidence`). Include the [execution outputs](#task-outputs).
  - `plan_ready`: Audit completed and migration ledger generated for caller/human review (`ledgerPath` defaulting to `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md`, `proposedChanges`, `summary`). No files moved or modified.
  - `no_change`: The supplied scope contains no pipeline work or its layout already conforms. Record the evidence for that finding in `verificationEvidence`.
  - `out_of_scope`: Computational or scientific logic changes required. Identify affected objectives, rationale, changes already made, current consistency, and remaining recovery work.
  - `blocked`: Environment, dependency, or permissions barrier.

## Task Inputs

For an orchestrated audit, start with the accepted delivery receipts and integrated HEAD to establish which pipeline paths are in scope. If the evidence establishes an empty pipeline scope, report `no_change` with that evidence and finish the audit.

When the scope contains pipeline work, ensure the following inputs are available:
1. **Target pipeline & repository path:** Directory root of the target workflow (e.g. `workflow/`, `Snakefile`, `config/`).
2. **Refactoring brief & scope:** Specific stages, rules, scripts, or structural debt targeted for migration.
3. **Approved migration ledger (optional for execution pass):** Pre-approved migration ledger path (defaults to `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md`) or predecessor receipt when executing a previously confirmed plan.
4. **Compute environment:** Local workstation environment and remote HPC backend/connection details resolved from `.paper-craft/workspace-config.json` (`packages/workspace/src/config-cli.ts compute resolve`) and policy in `.paper-craft/compute.md`.
5. **Migration ledger template:** Template located at [templates/migration-ledger.md](templates/migration-ledger.md).

## Core Principles

- **`ledger`**: The explicit source-to-target path mapping that gates every filesystem operation, saved by default at `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md`.
  Never move, rename, or delete files without an approved ledger.
  The ledger is a working file: delete it once the migration is `completed`.
- **`cutover`**: One-way, complete migration with no backward compatibility.
  Every path and interface ends with exactly one name, the target one; the legacy one is removed in the same migration and every in-repository consumer uses the target.
  Shims are excluded: symlinks at legacy paths, aliased or dual-read config keys, forwarding rules under old names, re-export modules or import shims, code that falls back between old and new paths, and retained `test-*.yaml` or legacy executor aliases.
- **`isomorphism`**: 6-plane structural symmetry (`<stage>[/<substage>]`) across `workflow/rules/`, `workflow/scripts/`, `tests/`, `processed/`, `results/`, and `logs/`, with max 2 semantic levels and Hive `key=value` leaf partitioning per [pc-pipeline-snakemake architecture](../pc-pipeline-snakemake/references/architecture.md).
- **`atomic`**: Dual-environment execution where local repository changes and remote HPC data assets migrate in lockstep.
  Avoid half-migrated states where code expects new paths while compute clusters host old directories.
- **`native-executor`**: Snakemake manages independent work units through one profile per executor (`config/profiles/<executor>/config.yaml`).
  Move workload requirements into rules and profile settings. Retire step submission scripts, submission loops and duplicate executor profiles. Keep independent units separate.
- **`dry-run`**: Dependency planning via `snakemake -n`, without executing analysis jobs.
  Building the DAG still takes time and queries the filesystem; select checks by the migration risks in Phase 5.
- **`sanitize`**: Cleanup of unpartitioned root logs and obsolete intermediate artifacts identified in the ledger.

---

## The 5-Phase Refactoring Protocol

```
Phase 1: Audit & Inventory  ──>  Phase 2: Migration Ledger  ──>  Phase 3: Code Rewiring
                                                                        │
Phase 5: Verification & Commit  <──  Phase 4: Atomic Migration & Sanitize  <─┘
```

### Phase 1: Audit & Inventory

Benchmark the target repository against [pc-pipeline-snakemake](../pc-pipeline-snakemake/SKILL.md) and [architecture.md](../pc-pipeline-snakemake/references/architecture.md), and reuse a full layout report only if it covers the current tree and environment. Otherwise run the layout validator:

```bash
python3 <skills-root>/pc-pipeline-snakemake/scripts/check_pipeline_layout.py --repo-dir <repo-root>
```

Inspect both local repository structure and remote HPC working directories for structural debt:
1. **Sequential Number Prefixes**: `01_`, `02_` stage prefixes in `workflow/rules/`, `workflow/scripts/`, `summary/`, or output roots.
2. **Module Depth, Temporal Subfolders & Import Debt**: Modules deeper than 2 semantic levels (`<stage>[/<substage>]`), mixed-depth collisions (`<stage>.smk` alongside `<stage>/`), temporal-step subfolders (`prepared_data/`, `models/`, `summary/`, `export/`) inside leaf script directories, `workflow/**/__init__.py` files, or cross-stage Python shared utilities inside `workflow/` instead of `src/<pkg>/`.
3. **6-Plane Asymmetry & Partitioning Debt**: `<stage>[/<substage>]` mismatches across `workflow/rules/`, `workflow/scripts/`, `tests/`, `processed/`, `results/`, and `logs/`; missing Hive `key=value` leaf partitioning (e.g., `track=raw/trait={trait}/`) on multi-axis outputs; stale `workflow/AGENTS.md` Stage Registry entries.
4. **Contracts, Config & Profile Bloat**: Monolithic `workflow/rules/common.smk` instead of `workflow/rules/_contracts.smk` and stage-local helpers; hardcoded `processed/`/`results/` paths or scalar flags in `config/config.yaml` instead of derived stage paths and list-driven axes; scattered `config/test-*.yaml` files instead of a single `config/test.yaml`; multiple profiles for one executor instead of a single `config/profiles/<executor>/config.yaml`.
5. **Non-Canonical Roots & Data Hygiene**: Legacy `resources/` or `workflow/report/` directories; outputs or scratch files in `data/`; singular/plural root mismatches; missing `/.paper-craft/pipeline-refactor/` in `.gitignore`; missing `workflow/AGENTS.md`, `config/AGENTS.md`, `data/AGENTS.md` (when local `data/` exists, plus `!/data/AGENTS.md` when `/data/*` is ignored), or `tests/AGENTS.md`.
6. **Log Smells & Abandoned Scratch**: Unpartitioned logs in repository root or parent `logs/` without `<stage>[/<substage>]/` and rule/wildcard partitioning; obsolete scratch directories on remote hosts. Return Git worktree cleanup candidates to the caller for `pc-workspace`.
7. **Workflow Orchestration Debt**: Standalone step submission scripts, shell submission loops, or monolithic allocations wrapping local `snakemake -j` execution instead of `config/profiles/<executor>/config.yaml`.

**Completion Criterion**:
Every structural debt item and `check_pipeline_layout.py` finding across all planes (`data/`, `processed/`, `results/`, `logs/`, `workflow/`, `config/`, `tests/`, `src/`, and cluster scripts) is cataloged with exact file paths.
If an audit finds that the reviewed layout conforms, return `no_change` with the audit evidence. Continue to Phase 2 when the audit identifies structural changes to propose.

---

### Phase 2: Migration Ledger Generation

Synthesize audit findings into an explicit migration contract before touching code or filesystem structures.
Ensure `.paper-craft/pipeline-refactor/` exists under the target repository root, then populate the migration ledger at `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md` (or caller-supplied ledger path) following the template in [templates/migration-ledger.md](templates/migration-ledger.md).

The ledger must specify:
1. **Source-to-Target Mappings**: Map all affected paths. Use one directory pair or unambiguous pattern for a uniform move, listing exceptions separately.
2. **Action Specifications**: Mark each action as `Rename`, `Move`, `Split`, `Consolidate`, or `Delete`.
3. **Dual-Environment Scope**: Indicate whether each path applies to Local, Remote HPC, or both.
4. **Code and Orchestration Rewiring Matrix**: Enumerate every configuration file (`config/config.yaml`, `config/test.yaml`, `config/schema.json`), workflow definition (`Snakefile`, `workflow/rules/_contracts.smk`, `workflow/rules/**/*.smk`), `src/<pkg>/` import, `workflow/AGENTS.md` Stage Registry update, test fixture, profile (`config/profiles/<executor>/config.yaml`), and retired step submission script or non-canonical root (`resources/`, `workflow/report/`).
5. **Sanitization Plan**: Specify dead scratch directories, unpartitioned logs, `workflow/**/__init__.py`, temporal leaf subfolders, `workflow/report/`, and retired step submission scripts scheduled for removal. Report Git worktree candidates separately for caller-managed cleanup.
6. **Breaking Changes**: Legacy paths or interfaces that consumers outside the repository depend on, with known consumers and required follow-up (`None` when there are none).

**Completion Criterion**:
The migration ledger is reviewed and confirmed with the user or caller.
When invoked for audit, return `plan_ready` with the ledger path and summary, then stop before applying the migration.
When invoked with an approved ledger (caller-supplied path or `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md`) or when confirmed by the interactive caller, proceed to Phase 3.
No file is moved, converted, or deleted until the ledger is settled.

---

### Phase 3: Code and Rule Rewiring

Update code, rules, configurations, and test suites directly in place to use the target paths and interfaces specified in the ledger, removing legacy definitions rather than adding shims.
Keep code changes strictly scoped to path and interface rewiring, preserving business logic and analytical parameters.

Execution steps:
1. **Configuration & Profiles**: Replace hardcoded `processed/`/`results/` paths and scalar switches in `config/config.yaml` (and `config/schema.json`) with derived stage path conventions and list-driven experiment axes; consolidate `config/test-*.yaml` into a single `config/test.yaml`; merge duplicate profiles for each executor into a single `config/profiles/<executor>/config.yaml`.
2. **Contracts & Workflow Rules**: Split `workflow/rules/common.smk` into `workflow/rules/_contracts.smk` (cross-stage artifact contracts) and stage-local helpers. Update `include:` directives in `workflow/Snakefile` to semantic `<stage>.smk` or `<stage>/<substage>.smk` rules (resolving mixed-depth `<stage>.smk` + `<stage>/` collisions and removing `01_` prefixes). Update rule `input:`, `output:`, and `log:` directives to 6-plane `<stage>[/<substage>]` paths with Hive `key=value` leaf partitioning.
3. **Scripts & Shared Python (`src/<pkg>/`)**: Move cross-stage Python shared code out of `workflow/` into `src/<pkg>/`, remove temporal-step subfolders (`prepared_data/`, `models/`, `summary/`, `export/`) inside leaf script directories and any `workflow/**/__init__.py`, and update rule `script:` or `shell:` paths to `workflow/scripts/<stage>[/<substage>]/<script>.py`.
4. **Tests & Nested Guidance**: Update unit test paths (`tests/<stage>[/<substage>]/`) and smoke/contract fixtures (`tests/data/smoke/{raw,contracts}/<stage>/`). Update `workflow/AGENTS.md` Stage Registry and ensure `config/AGENTS.md`, `data/AGENTS.md`, and `tests/AGENTS.md` match current templates.
5. **Workflow Resource Declarations**: Move workload requirements from legacy submission scripts into rule `threads:` and `resources:` (e.g., `mem_mb`, `runtime`). Mark legacy step submission scripts, `workflow/report/`, and non-canonical `resources/` files for relocation or removal in Phase 4.
6. **Target Git Hygiene**: Ensure `.gitignore` includes `/.paper-craft/pipeline-refactor/` (and `!/data/AGENTS.md` when `/data/*` is ignored) so migration ledgers stay uncommitted and nested `AGENTS.md` stays tracked.

**Completion Criterion**:
Zero references to legacy paths, `common.smk`, `test-*.yaml`, `resources/`, `workflow/report/`, or `workflow/**/__init__.py` remain in `workflow/`, `config/`, `src/`, and `tests/`.
A repository-wide text search confirms no stale paths or `cutover` shims persist.

---

### Phase 4: Atomic Dual-Environment Migration & Sanitization

Execute filesystem relocations across local and remote environments as specified in the migration ledger.
Check destinations for conflicts before moving anything. Prefer atomic renames. When crossing filesystems, verify the copy before removing the source. Preserve unrelated data and coordinate cutover across environments.

Execution sequence:
1. **Local Filesystem Relocation**:
   - Use `git mv` for all tracked files (rules, scripts, `src/<pkg>/` modules, configs, test suites, nested `AGENTS.md`) to preserve Git commit history.
   - Reorganize local test and smoke fixtures into `tests/<stage>[/<substage>]/` and `tests/data/smoke/{raw,contracts}/<stage>/`.
   - Relocate any needed files from `resources/` into `data/` (external inputs) or `processed/` (derived indexes), and remove `workflow/**/__init__.py`, `workflow/report/`, and empty temporal leaf folders.
2. **Remote HPC Filesystem Relocation**:
   - Use the configured platform procedure.
   - Create required target `<stage>[/<substage>]` and Hive `key=value` directories (`mkdir -p`).
   - Move production datasets, intermediate processed features, and result directories into the 6-plane hierarchy, leaving no legacy directories or compatibility symlinks behind.
3. **Environment Sanitization**:
   - Purge unpartitioned root logs, dead scratch directories, duplicate executor profiles, `test-*.yaml`, and retired submission scripts identified in the ledger.
   - Consolidate orphan log files into partitioned folders under `logs/<stage>[/<substage>]/`.

**Completion Criterion**:
Both local and remote filesystems match the migration ledger exactly.
No orphan files, dangling directories, or broken symlinks remain.

---

### Phase 5: Verification & Commit

Verify the changed paths and dependencies through the execution environment resolved via `packages/workspace/src/config-cli.ts compute resolve`, the policy in `.paper-craft/compute.md`, and the selected platform skill's procedures.

Verification steps:
1. **Tiered Layout & Smoke Verification (L1 / L2 / L3):**
   - Apply the **L1 / L2 / L3 Change-Surface Verification Tiers** in [Snakemake smoke validation](../pc-pipeline-snakemake/references/smoke.md#change-surface-verification-tiers-l1--l2--l3) (escalate upward whenever uncertain and record the tier + rationale in `verificationEvidence`):
     - Run `python3 <skills-root>/pc-pipeline-snakemake/scripts/check_pipeline_layout.py --repo-dir <repo-root>` and confirm zero structural violations.
     - Use the [project runtime](../pc-workspace/references/runtime.md) for formatting checks, lint and a dry run. With managed Pixi, run tasks `pipeline-format-check`, `pipeline-lint` and `pipeline -n --configfile config/test.yaml` via the acquired environment. Preserve equivalent commands for existing runners. Apply the smoke tiers (L2 for pure rule/config/path rewiring; add `isolated_stage` smoke if rule CLI/shell wiring changed; escalate to L3 full/subgraph `config/test.yaml` smoke + artifact checks if `_contracts.smk` schema or runtime configuration such as `pixi.toml`, `pixi.lock` or `workflow/envs/*.yaml` changed).
     - Run the project’s applicable unit tests for moved or rewired modules in every affected language.
     - Set `PROFILE` to the selected executor profile. Verify `snakemake --profile "$PROFILE" -n` through the project runner and check for standalone step scripts using the platform procedure.
2. **Production Path & Cutover Checks**:
   - Batch-check the approved mappings and inputs in place using [risk-based validation](../lib/experiment-execution.md#validate-and-deliver). Verify intact moves using filesystem evidence and check affected consumers. Confirm legacy paths are absent on both local and remote filesystems and active code/config contain only canonical targets with zero stale references or `cutover` shims.
3. **Risk-Based Expansion**:
   - Expand DAG checks only for a specific migration risk the fixtures and path checks cannot cover, such as production-only sample discovery or a changed production configuration branch. Record the risk, target, and result in `verificationEvidence`.
   - Check the affected target or a supported batch first; expand to the full production DAG when that risk requires it, rather than checking every stage by default.
   - If a check stops making progress, identify the bottleneck and remaining question, then narrow it where coverage permits. Continue necessary checks and report unfinished checks as incomplete.
4. **Project quality and independent review**:
   - Read and apply the [project quality assessment](../lib/project-quality.md), including the [shared review policy](../lib/project-quality.md#assign-independent-judgments), to the full migration before committing. Require independent engineering review of the rewiring and any code used for formal runs, and independent scientific review of each computational conclusion produced or relied on. Check prior reviews against the final code, results and claims, even with zero diff, and obtain any missing reviews.
   - Credit matching smoke and test results above. Resolve findings within the approved ledger, repeat affected checks and reviews, and include their evidence in `verificationEvidence`. For any unmet requirement, including incomplete review, keep the ledger intact and report `blocked` with the gap and recovery action.
5. **Git Tree Inspection & Commit**:
   - Inspect `git status` and `git diff --stat` to verify that only expected path migrations and rewiring changes are staged.
   - Commit changes with a descriptive message summarizing structural changes, unnumbered 6-plane `<stage>[/<substage>]` modules, `_contracts.smk`, `src/<pkg>/` extraction, and profile/config consolidation. When the ledger's Breaking Changes section lists external consumers (`!= None`), include those Breaking Changes in the commit message body so they remain in Git history.
   - Verify the [committed source layout and record its report](../lib/project-quality.md#snakemake-source-layout) before pushing to the remote tracking branch. Preserve the separate full audit above.
6. **Ledger Cleanup (`completed` only)**:
   - Once all verification gates pass, changes are pushed, and the outcome is `completed`, delete the temporary migration ledger generated by this run at `ledgerPath`. Preserve caller-supplied ledgers unless their cleanup was authorized.
   - Keep the ledger intact when returning `plan_ready`, `out_of_scope`, or `blocked`, or when any check remains incomplete.

**Completion Criterion**:
`check_pipeline_layout.py`, affected-target small-data runs, and relevant tests pass; zero standalone step submission scripts, legacy paths, compatibility symlinks, or `cutover` shims remain; and the ledger's real path mappings are verified.
Any production DAG checks required by an identified risk pass; record their results and any production behavior not covered by the verification in `verificationEvidence`.
Local Git working tree is clean, synchronized with upstream, and the temporary migration ledger file is deleted on `completed`.

## Quality Requirements & Completion Criteria

1. **Approved ledger gate:** No filesystem operations executed without an explicit, confirmed migration ledger.
2. **6-plane isomorphism:** `<stage>[/<substage>]` symmetry across `workflow/rules/`, `workflow/scripts/`, `tests/`, `processed/`, `results/`, and `logs/` (max 2 levels, Hive `key=value` leaf partitioning, zero `workflow/**/__init__.py` or temporal leaf subfolders), verified by `check_pipeline_layout.py`.
3. **Native execution:** Zero standalone step submission scripts, duplicate executor profiles, or submission loops; all compute steps managed natively via `config/profiles/<executor>/config.yaml`.
4. **Data preservation & clean cutover:** Production data and intermediate artifacts are moved intact without recomputation, while legacy paths, interfaces, and `cutover` shims are removed.
5. **Verified execution & ledger cleanup:** Small-data smoke runs pass, DAG dry-run resolves without errors, and the working migration ledger file is deleted upon `completed`.

## Task Outputs

1. **Refactored workflow codebase:** Reorganized rules, scripts, configs, and cluster profiles.
2. **Git commits:** Clean commits preserving history (`git mv`), including any Breaking Changes in the commit message body.
3. **Verification logs:** Small-data smoke execution output and DAG dry-run logs.
4. **Report to caller:** Report the git diff summary or changed files list and verification logs directly to the caller.
   For `completed` execution only, report the full verified HEAD SHA in `result.commit` and both dimensions in `result.self_review` per the [shared rules and examples](../lib/project-quality.md#delivery-review-evidence).
   - `engineering.mode` is `independent` or `inline` (pure text exception). `scientific.mode` is `independent` or `not_applicable` (no computational conclusion produced or relied on).
   - Each `independent` review requires `reviewer_id` and `verdict: "pass"`. Use distinct reviewers. For reuse, retain the original reviewer ID and verdict and supply both `reused_from` and `reuse_reason`.
   - Each exception contains only `mode` and a nonempty `reason`.
