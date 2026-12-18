# Slurm Executor Profiles

Use the [Slurm executor plugin](https://snakemake.github.io/snakemake-plugin-catalog/plugins/executor/slurm.html) with a compatible Snakemake version. Add `snakemake-executor-plugin-slurm` to the locked controller environment on Linux. Snakemake submits every compute rule directly to Slurm; compute nodes require access to rule environments and workflow inputs.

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
  # mem_mb: 4096  # Only where site policy permits explicit memory requests.
  runtime: 30
# set-resources:
#   g2p_linear_fit_cv:
#     mem_mb: 16384
#     runtime: 120
```

## Controller placement

Apply [deployment selection](architecture.md#deployment-selection) and the platform's node requirements. Run the controller from the staged project root with the resolved environment, profile and tool overrides. For example, with the [prepared Pixi environments](architecture.md#project-environments) and no extra deployment flags:

```bash
pixi run --as-is --manifest-path "$MANIFEST" pipeline --profile config/profiles/slurm <target>
```

If site policy requires a controller job, request one CPU for orchestration and follow site memory and walltime rules. A tracked controller template may live at `config/profiles/slurm/controller.sbatch`. For isolated runs, prepare and submit the actual launcher from the run's `control/` directory with logs there, then enter `code/` inside the job. Follow the [run lifecycle](../../pc-workspace/references/remote-delivery.md) for child environment checks. Keep analytical steps in their own executor jobs.

## Resource Inspection

Check the effective submission options for both controller and workers against site policy. Include executor defaults, rule resources, profile and CLI overrides. Where explicit memory requests are prohibited, verify that the executor emits no memory flags. Stop affected submissions on a conflict.

| Setting | Slurm meaning |
| --- | --- |
| `threads` | CPUs per task (`--cpus-per-task`) |
| `tasks` | Tasks / MPI ranks (`--ntasks`) |
| `mem_mb` | Total memory per node (`--mem`), in MB |
| `runtime` | Walltime (`--time`), in minutes |

Inspect `set-threads`, `set-resources`, `cpus_per_task`, and `slurm_extra` for effective changes. When using `mem_mb_per_cpu`, omit `mem_mb` because the two modes are mutually exclusive. Verify site memory-to-CPU limits on resulting allocations, ensure rule bodies/groups do not bundle independent wildcard units into one job, and keep `localrules` restricted to trivial controller metadata operations.

Complete [smoke validation](smoke.md) through the production launch route and the **Independent Cluster Jobs** configuration gate from `SKILL.md` against the production profile. Smoke execution and resource inspection establish separate claims.
