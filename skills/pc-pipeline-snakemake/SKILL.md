---
name: pc-pipeline-snakemake
description: Plan, scaffold, audit, and recover Agent-First Snakemake workflows with six-plane isomorphism, contract isolation, Pixi and existing project environments, smoke testing, and native cluster scheduling.
allowed-tools: Bash, Read, Edit, Write, Glob, Grep
---

# /pc-pipeline-snakemake

Authoritative workflow design, scaffolding, auditing, and recovery for Agent-First scientific Snakemake pipelines. Invoke directly with a task prompt, or with `planning-only` scope from `/pc-issue-next`.

## Task Inputs

Confirm the available inputs before acting:
1. **Mode & scope:** Architecture planning (`Branch 0` / `planning-only`), scaffolding (`Branch 1`), pipeline audit (`Branch 2`), or failure recovery (`Incremental recovery`).
2. **Target repository:** Workflow root (`workflow/Snakefile`, `workflow/rules/`, `config/`) or greenfield directory.
3. **Compute boundary:** `.paper-craft/compute.md` (policy), `.paper-craft/workspace-config.json` `compute` settings (`packages/workspace/src/config-cli.ts compute resolve` / `compute local-check`), and site profile settings when running locally or on HPC.

## Standard Directory Layout

Separate version-controlled orchestration (`config/`, `workflow/`, `src/`, `tests/`) from read-only raw inputs (`data/`) and gitignored generated tiers (`processed/`, `results/`, `logs/`):

```text
.
├── AGENTS.md                        # Root discovery pointer (including research-state home)
├── pixi.toml                        # Project tasks and dependencies (new projects)
├── pixi.lock                        # Locked project environments
├── src/<pkg>/                       # (Optional) Shared domain code; zero Snakemake coupling
├── config/
│   ├── AGENTS.md                    # Config purity & list-driven set rules
│   ├── config.yaml                  # Roots, data/ anchors, list-driven sets, scientific params
│   ├── schema.json                  # JSONSchema validation (includes optional isolated_stage)
│   ├── test.yaml                    # Single smoke config routing to processed|results|logs/smoke
│   └── profiles/slurm/config.yaml   # Native SLURM profile (overrides via set-resources)
├── workflow/
│   ├── AGENTS.md                    # Stage Registry, global Hive axis order, SLURM boundary
│   ├── Snakefile                    # Config schema validation, _contracts.smk + rule includes, targets
│   ├── rules/
│   │   ├── _contracts.smk           # Dual-mode cross-stage public contract path table
│   │   └── <stage>[/<substage>].smk # Stage rules & stage-private input helpers
│   ├── scripts/
│   │   └── <stage>[/<substage>]/*.py # Flat pure-CLI scripts
│   └── envs/*.yaml                  # Optional pinned rule environments
├── tests/
│   ├── AGENTS.md                    # Test budget & smoke fixture provenance
│   ├── data/smoke/{raw,contracts}/<stage>/ # Deterministic <50KB fixtures (no .gz/.zip/.tar/.pkl/.npy)
│   └── <stage>[/<substage>]/        # Stage unit tests matching workflow modules
├── data/
│   ├── AGENTS.md                    # Read-only raw source provenance inventory
│   └── <source>/                    # Immutable uncomputable raw inputs & external DBs
├── processed/<stage>[/<substage>]/  # Intermediates & code-built indexes/universes (gitignored)
├── results/<stage>[/<substage>]/    # Terminal deliverables: figures, tables, reports (gitignored)
├── logs/<stage>[/<substage>]/       # Per-rule, per-wildcard logs (gitignored)
├── scratch/<stage>/<topic>/         # Workflow checks, with only scratch/AGENTS.md tracked
├── experiments/<stage>/<topic>/     # Retained experiment evidence and sources outside the formal DAG
├── _ignore/                         # User-private, excluded from the workflow
├── scripts/                         # Repo-level engineering/gate scripts (distinct from workflow/scripts/)
├── manuscript/                      # (Optional) Paper source
└── research-state/RESEARCH-STATE.local.md # Fixed research entry when home is local (gitignored)
```

Read [architecture reference](references/architecture.md) as the single source of truth before designing, modifying, or auditing modules—it specifies **Six-Plane Isomorphism**, **Stage vs. Substage Selection (4-Axis Pre-Check)**, **Output Axis Governance & Hive Partitioning**, **Dual-Mode `_contracts.smk`**, **Project Environments**, and **Config Purity**.

Use the scoped `AGENTS.md` files for formal workflow guidance and a topic README for retained experimental evidence. Preserve `processed/`, `results/`, and `logs/` at the execution host's persistent paths; configure them (plus any extra output roots) via `output_paths` in [project configuration](../pc-config/SKILL.md) and follow [worker delivery](../pc-workspace/references/environment.md#worker-delivery) and [artifact handoff](../pc-workspace/references/environment.md#artifact-handoff) before releasing scratch worktrees.

For informal exploration use [pc-research-probe](../pc-research-probe/SKILL.md) outside the workflow. For issue-based evaluation or authorized adoption use [pc-issue-work](../pc-issue-work/SKILL.md) and the [Snakemake execution checks](references/method-trials.md).

## Runtime selection

Use [project environment selection](references/architecture.md#project-environments) and [runtime management](../pc-workspace/references/runtime.md) before executing tasks. Commands below and in the smoke guide illustrate new Pixi projects. On existing projects use their equivalent locked runners and preserve deployment unless migration is requested.

## Core Quality Contracts

1. **Tiered Hygiene & Immutability**: Route intermediates (and code-built reference indexes) to `processed/<stage>[/<substage>]/`, terminal deliverables to `results/<stage>[/<substage>]/`, and per-rule logs to `logs/<stage>[/<substage>]/{rule}/...log` (`> {log} 2>&1`). Use `temp()` for disposable intermediates and `protected()` on expensive frozen outputs. Keep `data/` strictly read-only and `workflow/` output-free. For reusable batches, follow [pc-artifacts](../pc-artifacts/SKILL.md#register-or-rebuild) for provenance before delivery and optional local indexing after acceptance, outside the DAG. Record scientific findings via [/pc-research-state](../pc-research-state/SKILL.md) following [research-state convention](../pc-research-state/references/convention.md) outside the DAG.
2. **Fail-Fast Schema & Pure Config**: Validate merged config at `Snakefile` startup via `snakemake.utils.validate(config, schema="../config/schema.json")`. Store only top-level roots (`raw_data_dir`, `processed_dir`, `results_dir`, `logs_dir`), `data/` anchors, and scientific parameters in `config/config.yaml`; use YAML lists (`traits`, `active_models`) instead of dict-key iteration.
3. **Contracts & Pure CLI Scripts**: Resolve cross-stage inputs solely via `workflow/rules/_contracts.smk` (supporting `--config isolated_stage=<stage>`); keep stage-private helpers inside `<stage>[/<substage>].smk` (zero `common.smk`). Scripts under `workflow/scripts/` accept 100% of inputs, outputs, and parameters via CLI flags and use their assigned environment.
4. **Environments, Layout & Smoke Validation**: Record the controller and rule environments. Enforce `wildcard_constraints:`, `threads:`, and `resources:` per rule, format with `pixi run --as-is --manifest-path "$MANIFEST" -x snakefmt`, lint with `pixi run --as-is --manifest-path "$MANIFEST" pipeline-lint`, validate structure with `check_pipeline_layout.py`, and select verification gates using the **L1 / L2 / L3 Change-Surface Verification Tiers** in [smoke validation](references/smoke.md#change-surface-verification-tiers-l1--l2--l3) (escalating upward whenever uncertain and recording tier + rationale).
5. **Independent Cluster Jobs (HPC)**: Dispatch all compute steps via native Snakemake executor plugins (`config/profiles/slurm/config.yaml` with `set-resources:` overrides). Keep `threads: 1` as default (justifying multi-core exceptions beside the rule), dispatch each wildcard unit as an independent Slurm job, and follow the platform procedure for controller placement and resource limits. Read [Slurm profiles](references/slurm.md) when authoring or auditing cluster execution.

## Workflows

### Branch 0: Architecture & Extensibility Planning

Use for greenfield pipeline design or `/pc-issue-next` `planning-only` invocations (stops at architecture specification without editing workflow files):
1. Read [architecture reference](references/architecture.md).
2. Run the **4-Axis Future-Perturbation Pre-Check** (entity scaling, baseline/control scaling, engine divergence, shared upstream extraction) for every proposed analytical unit and resolve `<stage>` vs. `<stage>/<substage>` placement.
3. Specify the complete target design:
   - Exact six-plane `<stage>[/<substage>]` module tree and rule/target names (`all`, `<stage>`, `<stage>__<substage>`).
   - Canonical left-to-right Hive partition axis order for `workflow/AGENTS.md` and long-table vs. Hive leaf formats.
   - Public cross-stage entries for `workflow/rules/_contracts.smk` and stage isolation boundaries (`tests/data/smoke/contracts/<stage>/`).
   - Environment selection per module and list-driven `config.yaml` / `schema.json` keys.

**Completion Criterion**: Every proposed module passes the 4-Axis Pre-Check with explicit `<stage>[/<substage>]` assignments, global axis order, `_contracts.smk` exports, environment selections, and standardized targets documented; in `planning-only` mode, zero code or scaffold files are modified.

### Remote execution and verification

Apply the [deployment selection](references/architecture.md#deployment-selection) to planning, smoke tests, production and recovery. Adapt the command examples to the configured launcher and platform. Check the actual client tools needed by dry-runs and audits before selecting the execution node.

- **Before delivery**, check idempotence by repeating the completed target with `-n` in the original run with the same launcher, profile, configuration, paths and intact `.snakemake/` metadata. Investigate unexpected jobs before accepting the run.
- **After delivery or in a fresh checkout**, follow [durable input and result verification](../pc-workspace/references/remote-delivery.md#durable-inputs-and-verification). Check inputs passed via parameters or manifests even when the DAG omits them. If a dry-run targets durable outputs, keep them read-only and inspect all rebuild reasons. A fresh DAG can lack prior metadata. A no-op alone cannot establish provenance. Never force a match by retiming inputs, deleting metadata, restricting triggers to `mtime` or marking all inputs ancient.

### Incremental recovery

When fixing a failed Snakemake run:
1. Inspect the original target, config, execution route, and logs; verify which upstream outputs remain valid under repaired code, inputs, parameters, and environments, preserving valid outputs and `.snakemake/` metadata.
2. Repair the existing DAG, input contracts, or environment pins. Split multi-step bottleneck rules into separate rules with persisted outputs; use `--omit-from` or `--allowed-rules` when resuming downstream without recomputing frozen `protected()` stages.
3. Dry-run (`-n`) the original target through the same launcher and config; inspect every planned job and upstream rebuild reason, preserving normal freshness checks (never `touch` or delete metadata to force reuse).
4. Execute recovery through the same route (`--rerun-incomplete` when needed), verify final artifacts, and complete [smoke validation](references/smoke.md) for the changed chain.

**Completion Criterion**: Original target succeeds and artifact checks pass; recovery command, environment, reused outputs, executed stages, and upstream rebuild reasons are recorded.

### Branch 1: Workflow Scaffolding (Authoring)

When scaffolding a new workflow or adding a stage:
1. **Scaffold Roots & Hygiene**: Create the Standard Directory Layout incrementally and apply [gitignore.template](templates/gitignore.template). Apply the [root path contract](../pc-config/templates/project-paths.md) to the project. For workflow trials, use the [scratch guidance](../pc-config/templates/scratch-agents.md) and [experiment guidance](../pc-config/templates/experiments-agents.md). Configure the controller and tasks following [project environments](references/architecture.md#project-environments). Apply [pc-config](../pc-config/SKILL.md) quality setup for controller and analysis languages, preserving stage-specific environments. Resolve the fixed `/pc-research-state` entry from `AGENTS.md`.
2. **Establish Scoped `AGENTS.md` Files**: Populate `workflow/AGENTS.md` from [workflow-agents.md](templates/workflow-agents.md) (Stage Registry + global Hive axis order), `config/AGENTS.md` from [config-agents.md](templates/config-agents.md), `data/AGENTS.md` from [data-agents.md](templates/data-agents.md), and `tests/AGENTS.md` from [tests-agents.md](../pc-test-budget/templates/tests-agents.md).
3. **Configure Schema & Contracts**: Author `config/schema.json` from [schema.json](templates/schema.json), `config/config.yaml`, `config/test.yaml`, and `workflow/rules/_contracts.smk` from [contracts.smk](templates/contracts.smk).
4. **Author Modules & Scripts**: Construct `workflow/Snakefile` (startup `validate`, `_contracts.smk` first, rule includes, `all`/`<stage>`/`<stage>__<substage>` targets). Author rules and pure-CLI scripts matching [rule.smk](templates/rule.smk) and [script.py](templates/script.py). For HPC, configure `config/profiles/slurm/config.yaml` per [Slurm profiles](references/slurm.md).
5. **Run Quality Gates**:
   - Layout gate: `python3 <skill-dir>/scripts/check_pipeline_layout.py --repo-dir <repo-root>` (resolving `<skill-dir>` to this skill's directory).
   - Syntax & format: `pixi run --as-is --manifest-path "$MANIFEST" pipeline-format-check` and `pixi run --as-is --manifest-path "$MANIFEST" pipeline-lint`.
   - Smoke & tiered validation: apply the L1 / L2 / L3 change-surface verification tiers in [smoke validation](references/smoke.md#change-surface-verification-tiers-l1--l2--l3) (L3 full-chain and/or `--config isolated_stage=<stage>` for new pipelines/stages), then hand validated scientific findings to `/pc-research-state`.

**Completion Criterion**: `check_pipeline_layout.py` exits 0, `snakemake --lint` reports 0 warnings/errors, all scoped `AGENTS.md` files exist, smoke run and artifact checks pass (or unexecuted compute checks are reported explicitly as pending), and cluster profiles pass [Slurm profiles](references/slurm.md) resource inspection.

### Branch 2: Workflow Audit & Refactoring (Auditing)

When reviewing or refactoring an existing Snakemake pipeline *(do not read `templates/` during Steps 1–4)*:
1. **Run Static Layout Gate**: Execute `python3 <skill-dir>/scripts/check_pipeline_layout.py --repo-dir <repo-root>` and inspect all structural findings against [architecture reference](references/architecture.md) (six-plane isomorphism, `<stage>[/<substage>]` depth, no `01_` prefixes, no `common.smk`, no `workflow/**/__init__.py`, no `workflow/report/` or `resources/`).
2. **Audit Config, Contracts & Hygiene**: Verify startup schema validation, pure `config.yaml` (no `processed/`/`results/` literals, list-driven active sets, single `test.yaml`), dual-mode `_contracts.smk`, `data/` immutability, Hive leaf positioning, and smoke fixtures (`< 50KB`, zero archives) per [smoke validation](references/smoke.md).
3. **Audit DAG, Scripts & Cluster Gate**: Check 1:1 rule/target naming, `wildcard_constraints:`, `log:` redirection, pure explicit CLI scripts (zero `config/*.yaml` reads or `Path(__file__).parents`), and `threads:`/`resources:`. For cluster workflows, verify `workflow/AGENTS.md` and evaluate the [Slurm profiles](references/slurm.md) configuration gate. Follow **Incremental recovery** when repairing a failed stage; keep read-only audits free of false execution claims.
4. **Audit Environment Pinning**: Verify the project lock, selected environments and any pinned `workflow/envs/*.yaml` against actual controller and worker invocations with zero unpinned `pip install` commands.
5. **Emit Structured Audit Report**: Read [rule.smk](templates/rule.smk), [script.py](templates/script.py), [contracts.smk](templates/contracts.smk), and scoped `*-agents.md` templates only when writing drop-in replacements. Group findings into **Critical Violations**, **Architectural Improvements**, and **Drop-in Refactorings** (before/after code blocks).

**Completion Criterion**: `check_pipeline_layout.py` and all 4 audit areas are evaluated against the target repo; every defect includes file/line evidence and a drop-in replacement block; cluster gate findings and unexecuted smoke checks are reported explicitly.

## Task Outputs

Deliver: (1) architecture plan (Branch 0), scaffolded codebase (Branch 1), recovery log, or categorized audit report (Branch 2); (2) verification evidence from `check_pipeline_layout.py`, `snakemake --lint`, and smoke execution/artifact checks; and (3) a concise summary to the caller.
