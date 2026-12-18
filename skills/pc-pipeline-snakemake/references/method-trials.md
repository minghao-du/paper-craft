# Running a method trial

Read the project compute policy before any preflight or run. From the project checkout on the authorized execution host, launch Snakemake with a trial-owned working directory via `--directory` or an isolated checkout under the run directory when rules need project-relative paths. Verify metadata, caches and incidental writes stay in that run. A parameter trial can reuse a stage target and its rules. Put the explicit sample list (or manifest consumed by those rules), scientific parameters and all three writable roots in the trial overlay. Expand targets over these samples only. Keep each candidate's output distinct, with a separate run directory when the rules have no method axis. Keep quick scripts and overlays under `scratch/<stage>/<topic>/` and put each candidate run in a fresh `runs/<run-id>/`. Store retained lightweight sources under `experiments/<stage>/<topic>/` and generated data on authorized persistent storage.

## Check the effective configuration before scheduling

When enabling trials in a project, copy the [root check](../templates/trial_roots.smk) next to the main Snakefile. Use a shared trial entry, e.g. `workflow/trial.smk`, which loads the formal rules and requires a run directory on every invocation. The formal Snakefile remains independently executable. For example, for a project whose official paths are defined in `config/config.yaml`:

```python
include: "Snakefile"
include: "trial_roots.smk"

from pathlib import Path
import yaml

project = Path(workflow.basedir).parent
official = yaml.safe_load((project / "config/config.yaml").read_text())
protected = [project / official[key] for key in ("raw_data_dir", "processed_dir", "results_dir", "logs_dir")]
validate_trial_roots(config, config["trial_run_dir"], protected + [Path(config["raw_data_dir"])])
```

Resolve official roots using the project's actual deployment configuration, independently of the trial override. Include any extra read-only upstream and source locations that could overlap the run. Use a fresh or previously verified trial-owned run directory. Add the optional string `trial_run_dir` to the project's config schema when enabling this entry. For a dedicated trial Snakefile call the same check unconditionally. This checks root selection; inspect the targeted rules' concrete outputs, logs, benchmarks, auxiliary files and script arguments for writes outside those roots, including symlinked descendants. Use read-only mounts or equivalent compute isolation when executing tools with implicit writes.

From the project root on a host where the policy permits this local executor preflight, for example:

```sh
project_root="$(pwd -P)"
trial_topic="$project_root/scratch/beak_length/profile_views"
run_dir="$trial_topic/runs/contour-001"
mkdir -p "$trial_topic/runs"
mkdir "$run_dir" || exit 1
snakemake -s "$project_root/workflow/trial.smk" --directory "$run_dir" \
  --cores 1 -n beak_length --configfile "$trial_topic/config.yaml" \
  --config trial_run_dir="$run_dir"
```

In this example, the overlay sets absolute input paths and the three writable roots `processed`, `results`, and `logs` relative to the new working directory. Resolve paths used by the formal Snakefile and trial launcher against the checkout independently of `--directory`, including the official deployment configuration. Pass the same explicit run directory for preflight and execution. Verify the planned samples, target and destinations, then repeat without `-n`. Use the site's regular execution profile. Keep raw data and valid shared upstream artifacts read-only; recompute any cohort-dependent preparation whose inputs have changed. Reserve smoke fixtures for workflow checks.

## Different computation

For additional steps or environments, use the topic's `Snakefile` in `scratch/<stage>/<topic>/` or `experiments/<stage>/<topic>/` as the explicit entry and declare its targets. Import just the required formal rules or invoke the existing pure CLI scripts. Keep trial rules out of the default workflow. Adoption moves the selected implementation and dependencies into the ordinary stage, then runs the formal target, dataset and report checks specified by [method adoption](../../pc-issue-work/references/method-adoption.md).
