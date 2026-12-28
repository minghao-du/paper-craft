# Project compute policy

## Execution boundary

Use the configured remote backend as the project runtime. Treat the local checkout as a place to edit and inspect files, without assuming a local runtime or toolchain is provisioned. This boundary applies in every phase, including check and review, and to every subagent.

Route tests, business code, scientific computations, minimal reproductions, checks that load the project runtime or workflow (including DAG dry-runs), and programmatic artifact validation through the configured remote routes. Inspect command entry points and hooks and route by what they execute, regardless of command name.

Static checks such as lint, format, typecheck, and build may run locally only within the exact command and scope authorized in `workspace-config.json` `compute.local_checks` (verified via `compute local-check`). If a check loads the workflow (as a workflow linter may do) or otherwise crosses the remote execution boundary above, local execution requires explicit user authorization (`loads_workflow: true` in `compute.local_checks`). Other skills' check instructions do not grant an exception. If the allowed local tools are unavailable, run the check through the configured remote route.

If the needed route is unconfigured, its skill or required environment is missing, or its backend is inaccessible, stop the affected execution and report what is needed. GPU requirements must not silently fall back to CPU or a local accelerator.

## Platform execution

For experiments, follow [experiment execution](../../lib/experiment-execution.md) across backends. Apply this protocol to every remote operation, including connection, environment preparation, transfers, workload execution, monitoring, and retrieval.

1. Resolve the configured backend via `compute resolve` using the routing rules below. Read its platform skill and the references required by the applicable procedure.
2. Construct the operation using that procedure and complete its prerequisites. Keep platform rules in the platform skill; `.paper-craft/workspace-config.json` supplies project backend settings. Use only its permitted fallback procedures; if it does not establish a permitted procedure or execution target, stop the affected operation and report the gap. Before executing project code, apply the [remote run workspace lifecycle](../../pc-workspace/references/remote-delivery.md) from the installed `pc-workspace` skill.
3. Before a workload starts, verify its actual execution target and CPU/GPU allocation mode using the platform skill's checks in the context that will run it. Connection success alone does not establish an eligible execution target.
4. Check the result against the platform procedure's completion criteria. Keep the selected procedure, target verification, and job identifiers where applicable in the existing execution output or work log.

## Routes and configuration source

Obtain routes (`cpu`, `gpu`), backend definitions (`platform_skill`, `transport`, `connection`, `remote_workspace`, `use_git`, `environment_paths`), and authorized local checks (`local_checks`) strictly by running the workspace config CLI—never infer these values from markdown:

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/config-cli.ts compute resolve [--route cpu|gpu] --repo-dir <checkout>
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/config-cli.ts compute local-check --command "<cmd>" --repo-dir <checkout>
```

Run every GPU stage on the configured GPU backend in GPU mode.
Route CPU stages to the configured CPU backend by default. In a mixed CPU/GPU task, a continuous CPU stage with an estimated total wall time of at most one hour may run on the GPU backend only after switching its allocation/billing mode to CPU-only. Merely running CPU code in GPU mode does not qualify.
Sum consecutive CPU steps as one stage for this routing decision. An overrun alone does not interrupt a running stage. A CPU stage exceeding one hour, or a GPU backend without CPU-only mode, requires the configured CPU backend.

The platform skill owns connection, dependency preparation, transfers, scheduling, resource sizing, monitoring, and result retrieval.
Keep secrets in the platform's authentication mechanism.
Resolve pending settings in `.paper-craft/workspace-config.json` via `/pc-config` before executing an affected task.

## Source and data

Local source files are authoritative. Stage the complete source needed by each run in its own directory using `remote-plan` (for SSH backends) and the platform skill's transfer procedure. Keep HPC run directories and their durable project root (`remote_workspace`) Git-free.
Transfer only required code and inputs, keeping credentials and local environments out of uploads.
Use the platform procedure to bind resolved `environment_paths` to the project's launchers and tool options. Verify interpreter, source and tool selection in the actual execution context, including workers. Report missing mappings before launch.
For runs that reuse durable inputs, verify their content against the assigned revision and accepted evidence. Keep those paths read-only and separate from producer outputs. Recheck delivered results against their input records from the durable root.
Produce outputs in task-owned scratch. Publish retained outputs in the persistent remote workspace under the [artifact declaration](../../pc-workspace/references/remote-delivery.md#artifact-declaration). Retrieve only the key results selected by the task. Preserve and report unresolved conflicts or unclassified scratch entries before cleanup.

## Mixed workloads

Handle CPU and GPU stages explicitly using their configured platform skills and stage the required intermediate artifacts between them.
When stages move between backends, transfer the required files directly if supported. Otherwise retrieve them to the local machine, then upload them to the destination backend, following each platform skill's transfer procedure.
This policy does not automatically distribute an existing workflow across platforms.
Changes to workflow execution are a separate implementation task.
