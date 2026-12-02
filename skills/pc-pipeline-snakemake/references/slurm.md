# Slurm Executor Profiles

Use the [Slurm executor plugin](https://snakemake.github.io/snakemake-plugin-catalog/plugins/executor/slurm.html) with a compatible Snakemake version. Add `snakemake-executor-plugin-slurm` to root `pyproject.toml` and `uv.lock`. Snakemake submits every compute rule directly to Slurm; compute nodes require access to rule environments and workflow inputs.

## Native Orchestration

Drive all cluster computation through Snakemake's native executor plugin via a single backend profile (`config/profiles/slurm/config.yaml`):

- Express every computational step as a Snakemake rule declaring `threads:` and `resources:`, letting the DAG handle dependencies and retries instead of step-level `.sbatch` scripts or `--dependency=afterok` loops.
- Launch the controller with `--profile config/profiles/slurm` so Snakemake dispatches each independent wildcard unit as a right-sized Slurm job instead of wrapping local execution (`-j N`) inside a fat-node allocation.
- Adjust per-rule overrides inside `config/profiles/slurm/config.yaml` via `set-resources:` and `set-threads:` rather than duplicating profiles.

## Profile Configuration

Adapt this template into `config/profiles/slurm/config.yaml`. Replace `SITE_PARTITION` and `SITE_ACCOUNT` from project/site configuration; omit `slurm_account` when the site does not use accounts. Numeric values illustrate syntax—size memory, runtime, and concurrency for the workload and site limits.

```yaml
executor: slurm
jobs: 40
default-threads: 1
default-resources:
  slurm_partition: "SITE_PARTITION"
  slurm_account: "SITE_ACCOUNT"
  tasks: 1
  mem_mb: 4096
  runtime: 30
# set-resources:
#   g2p_linear_fit_cv:
#     mem_mb: 16384
#     runtime: 120
```

Launch from the repository root (adding `--software-deployment-method conda` when Conda rules exist):

```bash
uv run snakemake --profile config/profiles/slurm <target>
```

## Controlled Exception: Controller Daemon

When site policy strictly forbids long-lived processes on login nodes, launch only the Snakemake controller as a minimal 1-CPU Slurm job at `config/profiles/slurm/controller.sbatch`:

```bash
#!/usr/bin/env bash
#SBATCH --job-name=snakemake-controller
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=1
#SBATCH --mem=4096M
#SBATCH --time=7-00:00:00
#SBATCH --output=logs/slurm_controller_%j.log

# Minimal controller daemon: orchestrates DAG and dispatches rule jobs via profile.
uv run snakemake --profile config/profiles/slurm "$@"
```

Guardrails for `controller.sbatch`:
- Keep strict single-CPU (`--cpus-per-task=1`) and minimal memory (`<= 4096M`) for DAG orchestration only.
- Dispatch all analytical rules to Slurm via `--profile config/profiles/slurm`; execute zero analytical computation inside the controller allocation.
- Keep `submit.sh` or `run.sbatch` wrappers out of the repository root and `workflow/`.

## Resource Inspection

Review effective rule values together with profile and CLI overrides:

| Setting | Slurm meaning |
| --- | --- |
| `threads` | CPUs per task (`--cpus-per-task`) |
| `tasks` | Tasks / MPI ranks (`--ntasks`) |
| `mem_mb` | Total memory per node (`--mem`), in MB |
| `runtime` | Walltime (`--time`), in minutes |

Inspect `set-threads`, `set-resources`, `cpus_per_task`, and `slurm_extra` for effective changes. When using `mem_mb_per_cpu`, omit `mem_mb` because the two modes are mutually exclusive. Verify site memory-to-CPU limits on resulting allocations, ensure rule bodies/groups do not bundle independent wildcard units into one job, and keep `localrules` restricted to trivial controller metadata operations.

Complete [smoke validation](smoke.md) through the production launch route and the **Independent Cluster Jobs** configuration gate from `SKILL.md` against the production profile. Smoke execution and resource inspection establish separate claims.
