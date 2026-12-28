# Native Snakemake executor profiles

Resolve the project compute route and read the selected platform skill before configuring or running a remote workflow. Use the executor and compatible locked dependencies it supports. Keep one profile per executor under `config/profiles/<executor>/config.yaml`. Set the top-level `executor` explicitly.

## Workflow contract

- Represent each independent wildcard unit as a separate job. Express only real dependencies in the DAG so the executor can launch ready jobs concurrently and batch short jobs without hiding their outputs or status. Keep step-level submission scripts and loops out of the workflow.
- Declare each rule's workload requirements with `threads:` and `resources:`. Use `set-threads:` and `set-resources:` for profile overrides. Restrict `localrules` to trivial orchestration work.
- Leave scheduling, concurrency, launch parameters and monitoring to the selected platform skill. Apply explicit user and project limits. Check inherited profile values and command-line overrides on every launch, including retries, for accidental serialization or [unnecessary time limits](../../lib/experiment-execution.md#plan-and-monitor). Do not persist a run-specific limit as a project default.

## Launch and verification

Follow [deployment selection](architecture.md#deployment-selection) and the [remote run lifecycle](../../pc-workspace/references/remote-delivery.md). Resolve the profile, environment and platform-provided options in the staged project. For a prepared Pixi project, the project runner accepts `pipeline --profile "$PROFILE" <target>` with the resolved arguments.

Before execution, verify the effective profile, rule overrides, native executor and worker environments against the platform procedure. Stop on unresolved conflicts. Include platform checks for launchers outside the workflow layout. Complete [smoke validation](smoke.md) through the production route. Record effective settings, identifiers, terminal results and verified outputs. A successful dry-run or launcher exit alone does not verify worker execution.
