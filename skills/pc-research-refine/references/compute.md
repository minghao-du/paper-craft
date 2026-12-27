# Bound each computation

## Decide what belongs in the run

Prefer existing values or a direct derivation. Inspect launchers, dependencies and hooks before running anything that might trigger upstream work. Read saved inputs in place when possible.

- **Downstream analysis.** Aggregating a large batch, bootstrapping an interval or testing sensitivity to a justified grouping can use the computation allowance. Specify the comparison, sampling unit and decision it informs before running it.
- **Quick verification.** Exceptionally, run a small isolated check essential to interpreting existing evidence, such as reproducing a suspected weighting error on a tiny known case. Require a bounded runtime and an outcome that can settle the question. Keep its provenance separate.
- **Supplementary research.** Defer new conditions, controls, simulations, training, model refits and data collection to the [recommendation criteria](records.md#experiment-recommendations), even if cheap. Never expand a diagnostic into a new experiment series.

## Check both limits before launch

1. Estimate the full cost of **one scientific task** across agents, partitions, job arrays, retries and verification. Sum allocated CPU cores × running hours for each allocation, counting simultaneous allocations separately. Include work already spent on that task. The default ceiling is **10 core-hours per task**. Splitting work cannot reset it. Report the run total separately. GPU work requires explicit authorization and a separate budget.
2. Check actual elapsed time against the shared deadline. Include discovery, staging, HPC queueing, transfers, execution, review, repairs and final reporting. Estimate remaining wall time using observed throughput or a bounded sample, accounting for I/O, memory, serial steps and thread limits. For expensive summaries require demonstrated parallelism. A 10-hour serial job cannot fit. Even 40 cores for 15 minutes uses the full 10 core-hours before additional checks.
3. For necessary processing above the task allowance or a likely deadline overrun, tell the user why, give the estimated core-hours, queue and runtime, propose specific revised limits and wait for explicit approval **for that work only**. Continue independent work within budget. A larger allocation does not extend the deadline. If cost or completion cannot be bounded, defer the task.

## Run and account

Follow the [project execution policy](../../pc-workspace/references/environment.md) and [remote delivery procedure](../../pc-workspace/references/remote-delivery.md) for HPC. Use the configured platform skill to access remote results, submit and monitor eligible work. Pass the remaining limits to workers. Set timeouts, allocation limits and a latest start that leaves room for verification. Avoid nested thread oversubscription.

Record commands, jobs, allocations and measured usage. Label estimates and unknowns. Recheck the clock before retries and during waits. If queueing threatens the deadline, request an extension early. Without approval, cancel only this run's pending or running work before the cutoff, verify its status and report any unconfirmed cancellation with job IDs. Keep partial outputs separate from verified results.
