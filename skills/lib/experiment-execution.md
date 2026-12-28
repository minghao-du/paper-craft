# Experiment execution

The research task sets the question, evidence criteria, scope and resource constraints. The skill executing one experiment is its sole coordinator from preparation through delivery. Use the selected platform for scheduling, resource configuration, transfers and job facts. For retained project outputs, use [workspace artifact management](../pc-workspace/references/environment.md#artifact-handoff) for storage, publication and release. Keep simple runs inline with the existing task output.

## Get credible results early

- Drop work that cannot affect the answer or required checks. Reuse valid results and checks covering the same inputs, code, settings, environment and scope. Recompute only affected branches. Rebuild authorized intermediates when that costs less than verifying reuse. Batch small units when startup or I/O dominates.
- Start all ready, independent computations, checks and transfers concurrently. Refill available capacity as work finishes, within user, project and platform limits. Respect real dependencies, isolate writers and reduce concurrency where contention slows progress. Prioritize work that unlocks other tasks or answers the question early.
- Share interpretable findings as soon as available, with coverage, uncertainty and outstanding work. Preserve required independent review and acceptance.

## Plan and monitor

- Use runtime estimates for planning and monitoring. Set no wall-time limit by default. When the platform requires a limit, use comparable runs or measured progress to size it with headroom. Without better evidence, request **3× the estimate**. Allow more for high variability. Weigh queue delay against restart risk and respect hard limits. Budget using the platform's actual billing and quota rules, including reservations where charged. Keep the [120-second limit for added or changed tests](../pc-test-budget/SKILL.md).
- Adapt checks to queue state, progress, expected milestones and risk. An expired estimate or quiet log prompts diagnosis only. Compare completed units, resource use, logs and output growth. Keep healthy work running. Honor explicit stops and hard limits. Otherwise stop only affected work on confirmed stalls, invalid results or runaway resource use. Preserve valid outputs and resume from checkpoints after repair.

## Validate and deliver

Check completion against the evidence criteria. For routine recomputation, check coverage, failures and key summaries. For central claims and official releases, also verify decisive data and downstream results. Reserve exhaustive file comparisons for required equivalence checks or diagnosing discrepancies. Use existing evidence for unchanged scope and close remaining gaps.

After acceptance, replace a complete, exclusively owned batch only when the task or existing project policy authorizes replacement. Verify staged results before publication. Retire the old batch only after confirming publication and only within that authorization. Preserve other results and follow the [remote artifact declaration](../pc-workspace/references/remote-delivery.md#artifact-declaration) for remote publication.
