# Bound each computation

## Decide what belongs in the run

Prefer existing values or a direct derivation. Inspect launchers, dependencies and hooks before running anything that might trigger upstream work. Read saved inputs in place when possible.

- **Downstream analysis.** Aggregating a large batch, bootstrapping an interval or testing sensitivity to a justified grouping can use the computation allowance. Specify the comparison, sampling unit and decision it informs before running it.
- **Quick verification.** Exceptionally, run a small isolated check essential to interpreting existing evidence, such as reproducing a suspected weighting error on a tiny known case. Require a bounded runtime and an outcome that can settle the question. Keep its provenance separate.
- **Supplementary research.** Defer new conditions, controls, simulations, training, model refits and data collection to the [recommendation criteria](records.md#experiment-recommendations), even if cheap. Never expand a diagnostic into a new experiment series.

## Check budgets before launch

1. Estimate the full cost of **one scientific task** across agents, partitions, job arrays, retries and verification. Sum allocated CPU cores × running hours for each allocation, counting simultaneous allocations separately. Include work already spent on that task. The default ceiling is **10 core-hours per task**. Splitting work cannot reset it. Report the run total separately. GPU work requires explicit authorization and a separate budget.
2. Estimate elapsed time from available measurements or justified bounds. Include queueing, transfers, review, repairs and closeout when assessing a user or project deadline. Track CPU consumption separately. For example, 40 cores for 15 minutes exhaust the task allowance before verification.
3. If necessary work would exceed a hard limit, explain the need, estimated costs and proposed extension. Wait for explicit approval for that work only, continuing independent work within budget. Defer work whose resource use cannot be bounded.

## Run and account

Apply the [experiment execution rules](../../lib/experiment-execution.md) to permitted computation. Pass workers the remaining limits. Record commands, jobs, allocations and measured usage, distinguishing estimates and unknowns. Reassess remaining budgets during monitoring and before retries.

Enforce hard budgets across all workers. If necessary to stay within them, cancel only this run's affected jobs, verify status and report unconfirmed cancellations with job IDs. Keep partial outputs separate from verified results.
