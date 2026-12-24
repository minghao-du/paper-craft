# Agent-First Snakemake Architecture

Canonical specification for modular, autonomous, six-plane isomorphic Snakemake pipelines.

## Six-Plane Isomorphism and Module Depth

Every analytical unit uses the same `<stage>[/<substage>]` prefix across all six planes:

| Plane | Path pattern | Purpose |
| --- | --- | --- |
| Rules | `workflow/rules/<stage>[/<substage>].smk` | Rule definitions and stage-private input helpers |
| Scripts | `workflow/scripts/<stage>[/<substage>]/*.py` | Pure CLI execution scripts for the leaf module |
| Tests | `tests/<stage>[/<substage>]/` | Unit tests for module scripts and helpers |
| Intermediates | `processed/<stage>[/<substage>]/` | Staged artifacts and code-built reference indexes |
| Deliverables | `results/<stage>[/<substage>]/` | Terminal summaries, figures, and manuscript tables |
| Logs | `logs/<stage>[/<substage>]/{rule}/` | Per-rule, per-wildcard stdout/stderr logs |

Structural invariants:
- **Semantic domain nouns**: name every `<stage>` and `<substage>` after a domain concept (`metadata`, `embedding`, `g2p/phylo`), keeping the filesystem free of sequential numeric prefixes (`01_`, `02_`). Let the DAG order execution.
- **Flat leaf script directories**: place scripts directly inside `workflow/scripts/<stage>[/<substage>]/*.py`. Express sub-steps via descriptive script names (e.g., `prepare_features.py`, `fit_model.py`, `summarize_cv.py`), keeping the directory free of temporal-step subfolders (`prepared_data/`, `models/`, `summary/`, `export/`) and `workflow/**/__init__.py`.
- **Four scoped `AGENTS.md` files**: place operational guidance in `workflow/AGENTS.md`, `config/AGENTS.md`, `data/AGENTS.md`, and `tests/AGENTS.md` instead of scattering per-subdirectory `README.md` caches.

## Stage vs. Substage Selection and the 4-Axis Pre-Check

A `<stage>` corresponds to a **domain data contract**—it produces a reusable core scientific entity representation or answers a distinct top-level research question (e.g., `morphology`, `phylogeny`, `g2p`). Name stages by domain entity or question rather than tool names (`dinov2`) or modality prefixes (`morphology_synthesis`).

Run the **4-Axis Future-Perturbation Pre-Check** before creating any stage or module:

| Axis | Perturbation test | Design response |
| --- | --- | --- |
| 1. Entities / subjects | If 1 trait, species, or cohort grows to $N$ | Parameterize as a wildcard (`trait={trait}`) using the N=1 Wildcard Rule; keep one shared module. |
| 2. Controls / baselines | If baselines multiply (image vs. true morphology, raw vs. residual, permutation control) | Parameterize as a partition axis (`modality=`, `track=`); reuse the same module. |
| 3. Method engines | If analytical engines diverge | Shared IO schema -> `model={model}` axis. Distinct DAG topology, runtime environment, or multi-step logic -> place under `<stage>/<substage>` from day 1 (even with 1 initial engine, leaving sibling slots ready). |
| 4. Shared upstream | If multiple branches need a pruned tree, background universe, or index | Extract into an upstream `<stage>` or shared `<stage>/<substage>` (e.g., `g2p/phylo`) rather than embedding inside one engine. |

### Split Threshold and No-Mixed-Depth Invariant

- Keep single-level `<stage>` only for cohesive linear transforms (roughly $\le 5\text{--}6$ rules and $\le 300$ lines in `.smk`).
- Split to `<stage>/<substage>` once a `.smk` exceeds ~5–6 rules (~300 lines) or maintains a second formal method branch with distinct computation. Evaluate temporary alternatives under [method trials](method-trials.md). Replacing one adopted method with another can preserve the existing stage.
- **No-Mixed-Depth**: once `<stage>` adopts `<substage>`, all six planes under `<stage>/` contain exclusively sibling `<substage>` directories/files. Cross-substage aggregation lives in `<stage>/synthesis` or `<stage>/comparison`, leaving zero loose files alongside `<substage>` entries.

## Output Axis Governance and Hive Partitioning

- **Long-table-first**: store small metrics, parameter sweeps, and summaries in tidy long tables (`.parquet` or `.tsv` with explicit columns such as `modality`, `track`, `trait`, `model`) rather than deep directory trees.
- **Rightmost Hive leaves**: when sharding large outputs or figures across directories, place structural artifact group names on the LEFT and `key=value` Hive partitions strictly RIGHTMOST adjacent to files:
  ```text
  <root>/<stage>[/<substage>]/[<artifact_group>/][axis1={v1}/axis2={v2}/]<stem>.<ext>
  ```
  This preserves compatibility with Polars and DuckDB `hive_partitioning=True` scans.
- **Global axis order**: declare one canonical left-to-right axis order in `workflow/AGENTS.md` ordered from coarse experimental setup to fine analytical unit (e.g., `modality -> model -> track -> trait -> fold`).
- **N=1 Wildcard Rule**: even when an MVP processes 1 trait or 1 model, parameterize instance axes as `trait={trait}` or `model={model}` wildcards so scaling to $N$ requires only updating a config list.
- **File formats**: use `.parquet` for intermediate and sharded tables; use `.tsv` or `.csv` for small terminal summary tables.

## Contracts, Dual-Mode Autonomy, and Naming

- **Single contract registry (`workflow/rules/_contracts.smk`)**: abolish `common.smk` and redundant `get_<stage>_cfg()` wrappers. Stage-private input helpers live inside `<stage>[/<substage>].smk`. Cross-stage public outputs live solely in `_contracts.smk` as a thin path-resolution table with zero business logic. See [contracts.smk](../templates/contracts.smk).
- **Dual-mode resolution**:
  - **Default mode**: `contract_input(producer, relpath)` resolves to `{PROCESSED}/{producer}/{relpath}` (or `{RESULTS}` for terminal inputs). Apply `protected()` on expensive frozen upstream outputs, and use `--omit-from` or `--allowed-rules` when executing downstream stages independently without upstream recomputation.
  - **Isolated stage mode (`isolated_stage=<stage>`)**: running `pixi run --as-is --manifest-path "$MANIFEST" pipeline <stage> --configfile config/test.yaml --config isolated_stage=<stage>` resolves upstream cross-stage inputs from `tests/data/smoke/contracts/<upstream>/`. Any stage can therefore be smoke-tested on a single-environment node (e.g., a CPU workstation without GPU PyTorch).
- **Rule and target naming**:
  - Rule names bind 1:1 to their `.smk` path: `<stage>[_<substage>]_<action>` (e.g., `g2p_linear_fit_cv`).
  - Aggregate targets in `workflow/Snakefile`: `all`, `<stage>`, and `<stage>__<substage>`.

## Project environments

New projects follow [Pixi setup](../../pc-config/references/quality-toolchains.md). Include `snakemake`, `snakefmt` and required worker tools in the project lock (use conda-forge then bioconda). These example tasks keep [source layout](../../lib/project-quality.md#snakemake-source-layout) commands fixed for exact local authorization.

```toml
[tasks]
check-layout = 'cd "$INIT_CWD" && python "$PC_ROOT/skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py" --repo-dir . --source-only --baseline "$LAYOUT_BASELINE" --json'
check-layout-committed = 'cd "$INIT_CWD" && python "$PC_ROOT/skills/pc-pipeline-snakemake/scripts/check_pipeline_layout.py" --repo-dir . --baseline "$LAYOUT_BASELINE" --tree "$LAYOUT_CANDIDATE" --json'
pipeline = 'cd "$INIT_CWD" && snakemake'
pipeline-format-check = 'cd "$INIT_CWD" && snakefmt --check workflow/'
pipeline-lint = 'cd "$INIT_CWD" && snakemake --lint'
```

Export `PC_ROOT` as the absolute Paper Craft installation and set `MANIFEST` to the acquired `manifest_path` on the execution host. Named tasks require `same_manifest` and verified checkout-relative execution as in [Pixi setup](../../pc-config/references/quality-toolchains.md).

Scope layout variables to each `pixi run --as-is --manifest-path "$MANIFEST" <task>` invocation. Use the [transfer procedure](smoke.md#git-free-layout-verification) on Git-free hosts.

- For `check-layout` (also when invoked by `check-static`), set `LAYOUT_BASELINE` to the merge base of the assigned target and feature HEAD.
- Run `check-layout-committed` separately on `layout-gate` status `missing`. Set `LAYOUT_BASELINE` and `LAYOUT_CANDIDATE` to its `baseline_tree` and `candidate_tree` without defaults. Save stdout on exit 0 or 1 and repeat `layout-gate` with `--layout-report` pointing to the absolute JSON path.

Pass the manifest path explicitly to child launchers. Choose an environment for the controller and each active rule before submission.

- Prefer the prepared default environment. Workers may use `python`, `Rscript` and binaries directly when the executor propagates the assigned environment. Verify this on a representative child job.
- For conflicts or hardware requirements, select a locked named environment, e.g. `pixi run --as-is --manifest-path "$MANIFEST" -e gpu -x python workflow/scripts/train/model.py`. Ensure the worker has Pixi, the staged manifest and the correct project root. Include all required environments in [runtime acquisition](../../pc-workspace/references/runtime.md) before submitting the DAG and retain them through all pending and running jobs.
- Preserve existing uv, PEP 723 and pinned Conda deployments. Reserve new rule-specific Conda definitions for independent deployment needs that project environments cannot meet. Keep one dependency declaration per workload.
- Resolve shared domain code from the assigned source tree (e.g. `PYTHONPATH=src`). Keep shared modules free of Snakemake imports and configuration parsing. Every script receives inputs, outputs and parameters through CLI flags and never guesses repository roots or reads workflow YAML.

### Deployment selection

A pinned `conda:` definition documents dependencies. Select deployment per backend and target after checking all active rules and the effective profile.

- Enable `--software-deployment-method conda` only when using Snakemake-managed environments with a compatible Conda interface and an allowed preparation route.
- When rules support explicit tool paths, bind verified preinstalled versions through the project options using resolved `environment_paths`. Preserve the pinned definitions. Omit Conda deployment flags only when every affected dependency is otherwise satisfied.
- For other deployment methods, follow the project and platform contracts. Stop before submission if a dependency or deployment mode is unresolved.

## Configuration Purity and List-Driven Sets

- **Roots and scientific params only**: `config/config.yaml` declares top-level roots (`raw_data_dir`, `processed_dir`, `results_dir`, `logs_dir`), `data/` raw anchors, and scientific parameters—zero `processed/` or `results/` path literals.
- **List-driven active sets**: represent active sets as YAML lists (`traits: [...]`, `active_models: [...]`, `modalities: [...]`) rather than iterating dictionary `.keys()`. Snakemake deep-merges dictionaries across `--configfile` overrides, leaving production keys active during `config/test.yaml` runs; lists replace cleanly.
- **List-driven comparisons**: express hyperparameter or method comparisons as list-driven `key=value` axes rather than duplicating files like `*_config2.json`.
- **Single smoke config and one profile per executor**: keep one `config/test.yaml` (no `test-*.yaml` sprawl) and one profile per executor (`config/profiles/<executor>/config.yaml`, expressing rule overrides with `set-resources:` and `set-threads:`).
- **Schema parity**: validate merged config at `Snakefile` startup via `snakemake.utils.validate(config, schema="../config/schema.json")`, declaring `isolated_stage` as an optional string property so isolated smoke invocations validate cleanly.

## Workspace Roots and Sandbox Hygiene

- **`data/` immutability**: `data/<source>/` stores strictly read-only external/uncomputable raw inputs and external databases. Code-built reference indexes, pruned trees, and background universes belong in `processed/<stage>/`, never in `data/` or a top-level `resources/` directory.
- **Workflow evaluation** uses `scratch/<stage>/<topic>/` for quick runs and `experiments/<stage>/<topic>/` for retained evidence. The formal workflow and its tests run independently of both. The user-private `_ignore/` is outside workflow operations.
- **`scripts/` vs. `workflow/scripts/`**: top-level `scripts/` holds repository engineering and gate helpers only (e.g., `check_quality_gates.sh`); pipeline step scripts live in `workflow/scripts/`.
