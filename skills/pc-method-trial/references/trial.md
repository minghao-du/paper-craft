# Trial

## Choose the run

- **Feasibility.** For an untried method, start with one candidate on a small meaningful scope. Check whether it runs, produces interpretable results, and meets the analysis step's input and output contract. Summarize likely failure modes and resource cost. A feasibility result is sufficient when the user asks whether a method works.
- **Comparison.** Evaluate the candidates on one fixed subset or the full eligible population. Include the current official method as a baseline when the question is whether to replace it. Reuse baseline outputs only if their provenance and evaluation scope match. Freeze the sample IDs or reproducible selection, data and upstream versions, definitions, splits, seeds, and evaluators as applicable before running. Record meaningful differences in inputs or settings and qualify comparisons that they preclude.
- Select outputs and evaluation criteria that answer the scientific question. Keep findings open when trade-offs, uncertainty, or coverage leave the decision unresolved. A winner, quantitative threshold, or full-population trial is necessary only when the requested decision depends on it.

## Isolate execution

1. Keep the official workflow organized by analysis step. Use temporary space by default. When a question needs maintained code, run manifests, or reusable evidence, keep it under `experiments/<step>/<question>/`. For parameter-only trials, reuse the existing implementation and supply the candidate configuration from the isolated run. For a new implementation, keep its entry point, scripts, and configuration in the trial workspace. Share stable code and read-only inputs as appropriate.
2. Before launch, inspect the effective command and configuration, dry-run the actual entry point where supported, and resolve paths on the execution host, including symlinks and mounted aliases. Give the trial its own writable roots for intermediates, results, logs, workflow metadata, caches, temporary files, and any other side effects. Verify that jobs inherit them and that the resolved write paths are contained in the workspace and disjoint from official roots. Read raw data and provenance-checked upstream artifacts through read-only access. Enforce the boundary with the execution environment's read-only mounts, permissions, or sandbox when available. If trial code can write through a shared path, isolate it or use an isolated copy before launch.
3. Record the command, code and environment versions, exact parameters, upstream provenance, and sample selection needed to reproduce the trial. Keep the evidence used for the decision accessible from the project research record.

For Snakemake, apply the [execution and root checks](../../pc-pipeline-snakemake/references/method-trials.md) to the actual launcher.

## Judge the evidence

For each candidate, report the requested population and the actual units that produced valid outputs. Account for every other unit as missing, excluded, or failed, with reasons. Report counts with denominators and keep the IDs or reproducible manifests. For a comparison, show the shared successful units and calculate paired metrics there, with an explicit denominator. Report retention and failures across the full requested population separately so an attractive result on the overlap cannot conceal selection effects. When the overlap is inadequate or empty, report that limit and leave the ranking unresolved. State which conclusions concern feasibility, which concern the comparison population, and which still require a researcher’s judgment.

The trial is complete when each requested run or blocker is documented, actual coverage and any comparison overlap can be verified, and the evidence supports the stated judgment or explains why it remains open.
