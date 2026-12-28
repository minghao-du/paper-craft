---
name: pc-research-refine
description: Autonomously refine existing research results (研究精炼), uncover overlooked findings and apply verified improvements across analyses, figures, research records and manuscript sections, even before a draft exists.
---

# Refine research from existing results

Run `/pc-research-refine` directly in a research project. Work across the current scientific question by default. Honor a narrower brief such as “Results only” or “no new computation”. For an assessment alone, use [pc-research-check](../pc-research-check/SKILL.md) read-only.

**Let the evidence determine the story.** A weaker, reversed or negative conclusion can be the most valuable improvement. Preserve counterexamples and uncertainty. Never select conditions for significance or inflate novelty.

The request authorizes reversible downstream edits without per-round approval. Keep original results, upstream workflows, core methods, research plans and skills unchanged. Leave changes uncommitted. Do not create Issues or PRs, merge or submit the paper.

## 1. Establish the baseline

Record the start time. At **60 elapsed minutes** including queueing, reassess progress, remaining value and costs. Continue useful work without cancelling jobs or requesting an extension solely for reaching this checkpoint. Respect user and project deadlines and reserve capacity for verification, rollback and closeout. Stop after **20 attempted rounds**. Apply the [compute limits](references/compute.md) to every agent and command, including **10 CPU core-hours per task**. Honor tighter limits. Only explicit user approval can extend a budget. Defer supplementary experiments to closeout, even if cheap.

Follow [project paths](../pc-config/templates/project-paths.md) and the [assigned environment](../pc-workspace/references/environment.md), including direct checkout verification and compute policy. Open a [private run log](references/records.md) and check earlier decisions. Record the revision, relevant local changes, source batches and existing outputs. Resolve shared paths before editing. A linked worktree can write directly into the primary checkout.

Read the goal, relevant research records, completed and ongoing work, analysis code, saved results, displays and any draft. Use [pc-artifacts](../pc-artifacts/SKILL.md) to locate batches, reuse verified versions, conditions and provenance where they still apply and check gaps at the durable sources, including HPC. Mark inaccessible evidence unknown. Never rerun a producer to fill an access gap.

## 2. Find the strongest opportunity

Form an independent reading of the data before accepting the manuscript's interpretation. Look for hidden heterogeneity, reversals, missing cases, misleading denominators or weights, unsupported inferences and disagreements across outputs. For example, if a pooled gain vanishes within sites, check site composition before attributing the gain to the method.

When useful, dispatch parallel **read-only** agents for discovery, statistical critique, visual inspection or manuscript review. Pass the same scope, sources, checkout, baseline, execution rules and remaining budgets. Consolidate findings and coordinate all writes centrally.

Prioritize confirmed errors, overlooked scientific findings, stronger evidence or clearer limits, then displays and narrative. Prefer the smallest change that materially improves what readers can infer. Name the evidence, expected benefit and check that could disprove it. Drop cosmetic preferences, redundant checks and previously rejected ideas without a changed premise. **Stop immediately if none qualifies**, including at zero rounds.

## 3. Complete one scientific improvement

Before each attempt, check the clock, remaining rounds and task cost. Start only if execution, review and closeout fit. Count a round when starting a candidate, including failed attempts. Treat the analysis and all dependent changes as one round. Save recoverable copies of affected files, including uncommitted edits. Isolate candidate outputs from live results and other sessions.

- **Analysis.** Use the project's analysis stack for reproducible transformations, summaries and justified downstream statistics. Use [pc-marimo](../pc-marimo/SKILL.md) for reusable interactive work. Record units, exclusions, denominators, comparisons, uncertainty and selection effects. Label post-hoc work exploratory. Save checked derived data separately before building displays.
- **Presentation.** Request [pc-results](../pc-results/SKILL.md) in **generation only** mode for figures and tables from saved results, or [pc-plot](../pc-plot/SKILL.md) for a focused plot. Supply the comparison and aggregation rules. Remove redundancy and move material between the main text and supplements when this clarifies the evidence.
- **Writing.** Ask [pc-manuscript](../pc-manuscript/SKILL.md) to draft or revise as much as the evidence and scope support, from a single section to a full first paper. A missing draft alone creates no obligation to write. Reframe even the central argument when warranted. Use [pc-retrieval](../pc-retrieval/SKILL.md#scope-contract) for relevant prior work, methods and counterevidence. Pass the project and source limits throughout. Use `open` for unrestricted literature gaps, starting locally and sending only public terms externally.

## 4. Verify before keeping the change

Test the intended improvement against the baseline. Trace affected numbers, units and citations to sources, inspect changed figures at reading size and check dependent text, captions, tables, supplements and records together. Self-review suffices for local prose edits.

Require a **separate agent** for new statistical analyses, new scientific findings, changed core conclusions or substantial narrative restructuring. Give it the source evidence and candidate, ask it to challenge the method, try competing explanations and trace the argument. Use [pc-skeptic](../pc-skeptic/SKILL.md) where appropriate. Resolve material objections and recheck within budget. If independent review is unavailable, withhold the affected change and disclose the gap.

Record the outcome and reason for each attempt.

- **Verified benefit without material regression.** Recheck destinations for concurrent edits, apply the change to the actual project files and read it back. Preserve informative null results. Route **all** shared research updates through [pc-research-state](../pc-research-state/SKILL.md). Keep formal outputs reproducible without scratch. Report out-of-scope inconsistencies.
- **Ruled-out explanation.** Retain the minimum evidence needed to avoid repeating it.
- **Failed, unverified or low-value change.** Discard the candidate and restore only this round's own edits. On conflicts preserve others' work and report the affected paths.

## 5. Reassess and finish

Update opportunities from what changed. Return to step 3 only for a distinct worthwhile candidate that can be completed and checked safely. Stop when only new experiments, cosmetic changes or blocked work remain, after failure without another clear opportunity, or when a hard limit precludes further work. Never restart to reset the budget.

Close the [run log and optional recommendations](references/records.md) once, even after zero rounds. In the user's language, lead with serious errors, unsupported conclusions or unresolved risks. Briefly give attempted rounds, elapsed time, core-hours, stop reason, verified changes and paths, original result integrity and links to files actually produced. Distinguish limited access from finding nothing worth changing.
