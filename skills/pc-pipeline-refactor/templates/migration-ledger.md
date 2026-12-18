# Pipeline Migration Ledger

**Pipeline Root**: `<repo-root>`  
**Ledger Location**: `<repo-root>/.paper-craft/pipeline-refactor/migration-ledger.md`
**Remote Environment**: `<remote-ssh-alias>:<remote-repo-root>` (or `N/A`)  
**Target Architecture Reference**: `pc-pipeline-snakemake`  
**Date**: `<YYYY-MM-DD>`  

## 1. Architectural Debt Summary

List identified discrepancies between the existing pipeline and `pc-pipeline-snakemake` standards:

- [ ] **Sequential Number Prefixes**: Rules, scripts, or outputs prefixed with `01_`, `02_`, etc.
- [ ] **Module Depth, Temporal Subfolders & Import Debt**: Modules deeper than 2 levels (`<stage>[/<substage>]`), mixed-depth `<stage>.smk` + `<stage>/` collisions, temporal subfolders (`prepared_data/`, `models/`, `summary/`, `export/`) inside leaf script directories, `workflow/**/__init__.py`, or cross-stage Python shared code outside `src/<pkg>/`.
- [ ] **6-Plane Asymmetry & Partitioning Debt**: `<stage>[/<substage>]` mismatches across `workflow/rules/`, `workflow/scripts/`, `tests/`, `processed/`, `results/`, and `logs/`; missing Hive `key=value` leaf partitioning; stale `workflow/AGENTS.md` Stage Registry.
- [ ] **Contracts, Config & Profile Bloat**: Monolithic `workflow/rules/common.smk` instead of `workflow/rules/_contracts.smk`; hardcoded `processed/`/`results/` paths in `config/config.yaml`; multiple `config/test-*.yaml` files instead of `config/test.yaml`; multiple `*-slurm` profiles instead of `config/profiles/slurm/config.yaml`.
- [ ] **Non-Canonical Roots & Data Hygiene**: Legacy `resources/` or `workflow/report/` roots, outputs/scratch in `data/`, plural/singular naming mismatches, or missing nested `AGENTS.md` files (`workflow/`, `config/`, `data/`, `tests/`).
- [ ] **Stale Environment Artifacts**: Dangling scratch directories or unpartitioned root logs.
- [ ] **Cluster Orchestration Debt**: Standalone `.sbatch` scripts, shell submission loops, or monolithic allocations wrapping local execution instead of `config/profiles/slurm/config.yaml`.

---

## 2. Path Migration Matrix

Map every path relocation explicitly before performing any filesystem operations.

| Category | Source Path | Target Path | Action | Local | Remote HPC |
| :--- | :--- | :--- | :--- | :---: | :---: |
| Stage Rule | `workflow/rules/01_g2p_susie.smk` | `workflow/rules/g2p/susie.smk` | Rename / Move | [ ] | [ ] |
| Contracts Helper | `workflow/rules/common.smk` | `workflow/rules/_contracts.smk` (+ stage helpers) | Split / Move | [ ] | [ ] |
| Leaf Script Module | `workflow/scripts/g2p/susie/prepared_data/fit.py` | `workflow/scripts/g2p/susie/fit.py` | Move | [ ] | [ ] |
| Shared Python Package | `workflow/scripts/common/io_utils.py` (`workflow/**/__init__.py`) | `src/<pkg>/io_utils.py` (Delete `__init__.py`) | Move / Delete | [ ] | [ ] |
| Processed (Hive Leaf) | `processed/g2p_susie/{trait}/` | `processed/g2p/susie/track=raw/trait={trait}/...` | Move | [ ] | [ ] |
| Results Plane | `results/01_g2p/` | `results/g2p/susie/` | Move | [ ] | [ ] |
| Test Plane & Smoke | `tests/test_susie.py` | `tests/g2p/susie/test_susie.py` | Move | [ ] | [ ] |
| Config & Profiles | `config/test-fast.yaml`, `config/profiles/h100-slurm/` | `config/test.yaml`, `config/profiles/slurm/config.yaml` | Consolidate | [ ] | [ ] |
| Non-Canonical Roots | `resources/ref.fa`, `workflow/report/` | `data/ref/ref.fa` (or `processed/...`), Delete `workflow/report/` | Move / Delete | [ ] | [ ] |
| Log Directory | `logs/unpartitioned.log` | `logs/g2p/susie/{rule}/{wildcards}.log` | Relocate | [ ] | [ ] |
| Cluster Orchestration | `scripts/run_cluster.sbatch` | `config/profiles/slurm/config.yaml` (Extract resources to rules, Delete `.sbatch`) | Delete | [ ] | [ ] |

> **Action Types**:
> - `Rename`: Git move / filesystem rename within the same parent folder.
> - `Move`: Relocation into the 6-plane `<stage>[/<substage>]` or `src/<pkg>/` hierarchy.
> - `Split` / `Consolidate`: Divide monolithic `common.smk` into `_contracts.smk` + stage helpers, or merge `test-*.yaml` / `*-slurm` profiles.
> - `Delete`: Safely purge confirmed dead or temporary files.

---

## 3. Breaking Changes

List legacy paths or interfaces depended on by consumers outside the repository (`None` if there are no known external consumers). Copy non-empty entries into the Phase 5 commit message body before deleting this ledger on `completed`.

| Legacy Path / Interface | New Path | Known External Consumers | Required Follow-up |
| :--- | :--- | :--- | :--- |
| `<legacy-path-or-key>` | `<target-path-or-key>` | `<external repo / script / team or None>` | `<action for caller>` |

---

## 4. Code & Configuration Rewiring Matrix

Record all code, configuration, rule, and test modifications required by the path relocations.

| File Path | Search Target / Hardcoded Path | Rewired Replacement Path | Status |
| :--- | :--- | :--- | :---: |
| `config/config.yaml` | hardcoded `processed/` / `results/` paths & scalar switches | derived stage paths & list-driven axes | [ ] |
| `config/test.yaml` | `config/test-*.yaml` | single `config/test.yaml` pointing to `tests/data/smoke/` | [ ] |
| `workflow/Snakefile` | `rules/01_g2p_susie.smk`, `rules/common.smk` | `rules/_contracts.smk`, `rules/g2p/susie.smk` | [ ] |
| `workflow/rules/g2p/susie.smk` | `scripts/g2p/susie/prepared_data/fit.py`, `#SBATCH -c 8 --mem 32G` | `scripts/g2p/susie/fit.py`, `threads: 8` / `mem_mb=32768`, `processed/g2p/susie/track=raw/trait={trait}/...` | [ ] |
| `workflow/scripts/g2p/susie/fit.py` | `from workflow.scripts.common import ...` | `from <pkg>.io_utils import ...` | [ ] |
| `workflow/AGENTS.md` | missing or stale stage list | updated Stage Registry & global axis order | [ ] |
| `config/profiles/slurm/config.yaml` | `*-slurm` profiles / `sbatch submit_all.sh` | single `executor: slurm` profile configuration | [ ] |
| `tests/g2p/susie/test_susie.py` | `old/test/fixture/path` | `tests/data/smoke/{raw,contracts}/g2p/...` | [ ] |

---

## 5. Environment Sanitization & Purge List

Enumerate dead artifacts to remove on local and remote environments:

Git worktree cleanup candidates are returned separately to the caller for `pc-workspace`.
- **Obsolete Root Logs**:
  - [ ] `<path>`
- **Retired Cluster Submission Scripts & Profiles**:
  - [ ] Local: `<path>` (e.g. `submit.sbatch`, `run_all.sh`, `config/profiles/*-slurm/`)
  - [ ] Remote: `<path>`
- **Non-Canonical Roots, `__init__.py` & Temporal Subfolders**:
  - [ ] `<path>` (e.g. `workflow/**/__init__.py`, `workflow/report/`, empty `resources/` or `prepared_data/`)

---

## 6. Verification Sign-Off

All gates must pass before finalizing the refactor (delete this ledger file at `ledgerPath` once `completed`):

- [ ] **Layout Validator**: `python3 <skills-root>/pc-pipeline-snakemake/scripts/check_pipeline_layout.py --repo-dir <repo-root>` exits 0 with zero violations.
- [ ] **Small-Data Tests**: Affected-target dry-runs, executions with `config/test.yaml`, and relevant unit/smoke tests pass with representative fixtures covering the changed paths and dependencies.
- [ ] **Native Cluster Execution**: Verified cluster DAG resolution via the project runner with `snakemake --profile config/profiles/slurm -n`; zero standalone step `.sbatch` scripts or duplicate `*-slurm` profiles remain.
- [ ] **Production Paths**: Actual local/remote mappings and input locations match the ledger; active references use the intended paths.
- [ ] **Cutover**: Legacy paths are absent locally and on remote HPC, no compatibility symlinks remain at legacy paths, and repository search confirms zero shims (no aliased/dual-read config keys, forwarding rules, re-export/import shims, old/new path fallbacks, or `test-*.yaml` / `*-slurm` aliases).
- [ ] **Production DAG Checks**: Record any risk requiring expanded checks, their targets and results, or why none are needed in `verificationEvidence`. Required checks pass; unfinished checks and uncovered production behavior are explicit.
- [ ] **Compute Boundary Guard**: The actual test execution environment and platform procedure conform to the project's `.paper-craft/compute.md` policy and configured `compute` routes (`packages/workspace/src/config-cli.ts compute resolve` / `compute local-check`).
- [ ] **Repository Status**: `git status` clean with no untracked file debris or uncommitted staged fragments, and any Breaking Changes recorded in the commit message body.
