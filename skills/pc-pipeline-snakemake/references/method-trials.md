# Running a method trial

Run from the root of an isolated checkout on the execution host so Snakemake metadata, caches and incidental relative writes belong to the trial. A parameter trial can reuse a stage target and its rules. Put the explicit sample list (or manifest consumed by those rules), scientific parameters and all three writable roots in the trial overlay. Expand targets over these samples only. Keep each candidate's output distinct, with a separate run directory when the rules have no method axis. Keep the lightweight sources under `experiments/<stage>/<question>/`; place large generated data on persistent compute storage.

## Check the effective configuration before scheduling

When enabling trials in a project, copy the [root check](../templates/trial_roots.smk) next to the main Snakefile. Use a shared trial entry, e.g. `workflow/trial.smk`, which loads the formal rules and requires a run directory on every invocation. The formal Snakefile remains independently executable. For example, for a project whose official paths are defined in `config/config.yaml`:

```python
include: "Snakefile"
include: "trial_roots.smk"

from pathlib import Path
import yaml

official = yaml.safe_load(Path("config/config.yaml").read_text())
protected = [official[key] for key in ("raw_data_dir", "processed_dir", "results_dir", "logs_dir")]
validate_trial_roots(config, config["trial_run_dir"], [*protected, config["raw_data_dir"]])
```

Resolve official roots using the project's actual deployment configuration, independently of the trial override. Include any extra read-only upstream and source locations that could overlap the run. Use a fresh or previously verified trial-owned run directory. Add the optional string `trial_run_dir` to the project's config schema when enabling this entry. For a dedicated trial Snakefile call the same check unconditionally. This checks root selection; inspect the targeted rules' concrete outputs, logs, benchmarks, auxiliary files and script arguments for writes outside those roots, including symlinked descendants. Use read-only mounts or equivalent compute isolation when executing tools with implicit writes.

From the project root, for example:

```sh
snakemake -s workflow/trial.smk --cores 1 -n beak_length --configfile experiments/beak_length/profile_views/config.yaml --config trial_run_dir=trial-runs/profile_views/contour
```

The overlay's three output roots in this example are `trial-runs/profile_views/contour/{processed,results,logs}`. Pass the same explicit run directory for preflight and execution. Verify the planned samples, target and destinations, then repeat without `-n`. Use the site's regular execution profile. Keep raw data and valid shared upstream artifacts read-only; recompute any cohort-dependent preparation whose inputs have changed. Reserve smoke fixtures for workflow checks.

## Different computation

For additional steps or environments, use `experiments/<stage>/<question>/Snakefile` as the explicit entry and declare its targets. Import just the required formal rules or invoke the existing pure CLI scripts. Keep trial rules out of the default workflow. Adoption moves the selected implementation and dependencies into the ordinary stage, then runs the formal target, dataset and report checks specified by [pc-method-trial](../../pc-method-trial/SKILL.md).
