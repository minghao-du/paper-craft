# Smoke Validation

A smoke run verifies DAG wiring, environment resolution, and contract schemas using small deterministic fixtures through the production workflow. It checks integration, not production runtime, memory sizing, or scientific accuracy.

## Change-Surface Verification Tiers (L1 / L2 / L3)

Run examples under the [prepared project environments](architecture.md#project-environments), using equivalent project commands for existing runners. Run the independent [source layout gate](../../lib/project-quality.md#snakemake-source-layout) at every tier, before expensive execution and at delivery.

Select the verification tier matching the change surface. **Escalate upward whenever uncertain** and record the chosen tier (`L1`, `L2`, or `L3`) and rationale in the receipt or verification report:

| Tier | Change Surface | Required Verification Gates |
| --- | --- | --- |
| **L1** | Script-internal changes under `workflow/scripts/` or `src/` (including Python and R) with zero changes to rule CLI flags, `_contracts.smk`, rules, config schema, or runtime environments. | Relevant unit tests and static checks for each affected language using the project checklist. |
| **L2** | Rule, config, or path rewiring (`workflow/rules/**/*.smk`, `Snakefile`, `config/*.yaml`) without `_contracts.smk` schema changes or runtime environment changes. | `pixi run --as-is --manifest-path "$MANIFEST" pipeline-format-check`, `pixi run --as-is --manifest-path "$MANIFEST" pipeline-lint`, and `pixi run --as-is --manifest-path "$MANIFEST" pipeline -n <target> --configfile config/test.yaml`. Add `isolated_stage` smoke execution only if rule CLI/shell wiring changed. |
| **L3** | New pipeline or stage/substage, `_contracts.smk` contract schema change, `config/schema.json` change, or runtime environment change (including `pixi.toml`, `pixi.lock` or `workflow/envs/*.yaml`). | All L1/L2 checks plus full-chain or affected-subgraph `config/test.yaml` smoke execution and output artifact schema/content checks below. |

## Git-free layout verification

Where source staging is permitted but the check runs remotely, use the [layout command](../../lib/project-quality.md#snakemake-source-layout) for the selected baseline and candidate with `--export-sources "<new external directory>"` in place of `--json` and output redirection. This only stages the source pair and a checksummed manifest. Transfer that directory and the same installed analyzer through the approved remote route. Keep Git metadata off the execution host.

Run `python3 "<analyzer>" --snapshot "<transferred directory>" --json` there. Retrieve its unedited JSON and exit status through the project's verification handoff. Evaluate the report locally against the assigned trees. On transfer mismatch, restage the sources before retrying.

## Fixture Layout and Size Limits

Keep small, deterministic fixtures under `tests/data/smoke/` with provenance or generation commands documented in `tests/AGENTS.md` or an adjacent manifest:

- **`tests/data/smoke/raw/<stage>/`**: minimal raw inputs replacing `data/` for full-chain smoke runs.
- **`tests/data/smoke/contracts/<stage>/`**: minimal upstream contract artifacts enabling independent single-stage smoke runs via `_contracts.smk`.

Fixture hygiene (aligned with `/pc-pr-review`):
- Keep every committed fixture file **under 50 KB (`51200` bytes)** and in plain or lightweight formats (`.tsv`, `.csv`, `.json`, `.fasta`, `.txt`, or tiny `.parquet` well under 50 KB).
- Keep the repository free of compressed or binary archive blobs (`.gz`, `.zip`, `.tar`, `.pkl`, `.npy`).

## Configuration and Dual-Mode Execution

Use the single smoke config `config/test.yaml` (no `test-*.yaml` variants):
- Route roots to `processed_dir: "processed/smoke"`, `results_dir: "results/smoke"`, and `logs_dir: "logs/smoke"`, preserving the `<stage>[/<substage>]/` hierarchy beneath each smoke root.
- Override active experimental sets (`traits`, `active_models`, `modalities`) as **YAML lists** so Snakemake replaces production lists cleanly rather than deep-merging dictionary keys.
- Cover relevant workflow branches with reduced sample counts, replicates, and iterations using production rules, scripts, environments, and launchers.

Use the project's production launcher and [deployment selection](architecture.md#deployment-selection) for both modes. Adapt the examples to the resolved environment, tool overrides and profile. For remote runs place the smoke roots under output scratch.

1. **Full-chain smoke** (raw fixtures -> final deliverables):
   ```bash
   pixi run --as-is --manifest-path "$MANIFEST" pipeline <target> --configfile config/test.yaml
   ```
2. **Isolated stage smoke** (upstream contracts from `tests/data/smoke/contracts/<upstream>/`):
   ```bash
   pixi run --as-is --manifest-path "$MANIFEST" pipeline <stage> --configfile config/test.yaml --config isolated_stage=<stage>
   ```
   Use isolated stage mode when testing a single stage or substage (`g2p__linear --config isolated_stage=g2p__linear`) on a single-environment node (for example, a CPU workstation lacking upstream GPU PyTorch dependencies).

## Execute and Inspect

1. Check `.paper-craft/compute.md` (when present), resolve routes/backends via `packages/workspace/src/config-cli.ts compute resolve`, and read the selected platform skill before execution; the compute boundary applies to smoke tests.
2. Dry-run the target with `-n` using the selected deployment and verify every planned output and log stays isolated under the smoke roots:
   ```bash
   pixi run --as-is --manifest-path "$MANIFEST" pipeline -n <target> --configfile config/test.yaml
   ```
3. Before production or when validating a changed chain, reuse [matching smoke evidence](../../lib/project-quality.md#reuse-evidence-and-report-gaps) where it covers the required tier and execution route. For gaps, execute the same target without `-n` from clean smoke output roots.
4. Inspect exit status, logs, and every required output artifact: verify expected schema, columns, row counts, and non-empty identifiers (file existence alone is insufficient). Account for `temp()` intermediates through downstream artifacts and logs.

**Done:** Record the exact command, execution mode (`full-chain` or `isolated_stage=<stage>`), environment, fixture/config, executed stages, and artifact-check results. Dry-runs and unit tests alone leave smoke validation pending; an unavailable execution route leaves the check pending rather than shifting it to another machine.
