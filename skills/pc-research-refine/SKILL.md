---
name: pc-research-refine
description: Autonomously refine a research manuscript (研究精炼) through successive rounds of drafting, evidence checks and revision, starting from existing results or methods when no draft exists.
---

# Refine the manuscript

Run `/pc-research-refine` in a research project. **The manuscript is the deliverable.** By default, take responsibility for the whole paper. Honor narrower instructions such as “Results only” or “no new computation”. For an assessment alone, use [pc-research-check](../pc-research-check/SKILL.md) read-only.

**Let the evidence determine the story.** A weaker, reversed or negative conclusion can be the most valuable improvement. Preserve counterexamples and uncertainty. Never select conditions for significance or inflate novelty.

The request authorizes reversible downstream edits without per-round approval. Keep original results, upstream workflows, core methods, research plans and skills unchanged. Leave changes uncommitted. Do not create Issues or PRs, merge or submit the paper.

## 1. Establish what the paper can say

Record the start time. At **60 elapsed minutes** including queueing, reassess progress, remaining value and costs. Continue useful work without cancelling jobs or requesting an extension solely for reaching this checkpoint. Respect user and project deadlines and reserve capacity for verification, rollback and closeout. Stop after **20 attempted rounds**. Apply the [compute limits](references/compute.md) to every agent and command, including **10 CPU core-hours per task**. Honor tighter limits. Only explicit user approval can extend a budget. Defer supplementary experiments to closeout, even if cheap.

Follow [project paths](../pc-config/templates/project-paths.md) and the [assigned environment](../pc-workspace/references/environment.md), including direct checkout verification and compute policy. Open a [private run log](references/records.md) and check earlier decisions. Record the revision, relevant local changes and source batches. Resolve shared paths before editing. A linked worktree can write directly into the primary checkout.

Follow [pc-manuscript](../pc-manuscript/SKILL.md) to identify the target paper, author instructions and build recipe. Read the draft in publication order, including displays and supplements. Use the pre-task draft, including author edits, as the baseline for final delivery. Identify the question, promised contribution, evidence for each major claim and what remains unanswered. With no draft, start from the research brief.

Independently inspect relevant research records, analysis code and saved outputs, including results omitted from the paper. Distinguish completed from ongoing work. Use [pc-artifacts](../pc-artifacts/SKILL.md) to locate batches, reuse verified versions, conditions and provenance and check gaps at durable sources, including HPC. Mark inaccessible evidence unknown. Never rerun a producer to fill an access gap.

## 2. Choose the most consequential manuscript problem

**With no draft, one verified comparison or documented method is enough to start drafting.** With a draft, prioritize confirmed errors and unsupported claims, then what most affects a reader's ability to judge the paper. A buried contribution, missing section, disconnected argument or redundant figure can warrant a round on its own, even with unchanged results.

Look for omitted findings, heterogeneity, reversals, missing cases, misleading denominators or weights and disagreements across outputs. If a pooled gain vanishes within sites, check site composition and reconsider what the abstract and Results attribute to the method.

When useful, dispatch parallel **read-only** agents for discovery, statistical critique, visual inspection or manuscript review. Pass the same scope, sources, checkout, baseline, execution rules and remaining budgets. Consolidate findings and coordinate all writes centrally.

For each candidate, name the passage, display or missing argument, what readers need to understand and how to check the improvement. A concrete doubt about a key claim can justify verification alone. Drop cosmetic preferences, unrelated discoveries, redundant checks and previously rejected ideas without a changed premise. If none qualifies, go to step 5, even at zero rounds.

## 3. Draft or revise one coherent argument

Check the clock, remaining rounds and task cost. Start only if execution, review and closeout fit. Count each candidate when started, including failed attempts. Count all supporting work and dependent edits together. Save recoverable copies, including uncommitted edits. Isolate candidate outputs from live results and other sessions.

Use **pc-manuscript** to draft or revise the paper. Aim for a complete first draft, writing every section the evidence supports and leaving the rest unwritten. Reframe even the central argument when warranted. Carry changes through every affected passage, citation, figure, table, caption and supplement in scope.

Choose supporting work by the decision it informs in the paper.

- Use [pc-retrieval](../pc-retrieval/SKILL.md#scope-contract) for prior work, methods and counterevidence. Pass project and source limits throughout. Use `open` for unrestricted literature gaps, starting locally and sending only public terms externally.
- Use the project's analysis stack for reproducible downstream summaries and statistics, or [pc-marimo](../pc-marimo/SKILL.md) for reusable interactive work. Record units, exclusions, denominators, comparisons, uncertainty and selection effects. Label post-hoc work exploratory. Save checked derived data separately.
- Reuse verified displays. For new or revised ones, supply saved results and comparison and aggregation rules to [pc-results](../pc-results/SKILL.md) in **generation only** mode or [pc-plot](../pc-plot/SKILL.md) for a focused plot. Integrate them through pc-manuscript.

## 4. Verify the improvement in context

Read the affected argument against the baseline. What can a reader now understand or judge more accurately? Trace numbers, units and citations to sources. For changed manuscripts, run the [revision checks](../pc-manuscript/references/verification.md#revision-checks), including building the paper and inspecting affected pages. Check related research records. Self-review suffices for local prose edits.

Require a **separate agent** for new statistical analyses, new scientific findings, changed core conclusions or substantial narrative restructuring. Give it the source evidence and candidate, ask it to challenge the method, try competing explanations and trace the argument. Use [pc-skeptic](../pc-skeptic/SKILL.md) where appropriate. Resolve material objections and recheck within budget. If independent review is unavailable, withhold the affected change and disclose the gap.

Record each outcome and reason.

- **Verified improvement.** Recheck destinations for concurrent edits, apply the change to actual project files and read it back. Keep formal outputs reproducible without scratch. Route all shared research updates through [pc-research-state](../pc-research-state/SKILL.md). Report out-of-scope inconsistencies.
- **Environment blocks the build.** Keep otherwise verified sources, show the affected passages and paths and identify the missing dependency and unchecked output. Never present a stale PDF as current.
- **Claim confirmed or explanation ruled out.** Keep accurate text intact. Record the decisive evidence and what it settled. A separate analysis or asset alone does not establish a manuscript improvement.
- **Failed, scientifically unverified or low-value change.** Discard the candidate and restore only this round's own edits. On conflicts preserve others' work and report affected paths.

## 5. Reassess and deliver the paper

Reassess [argument coverage](../pc-manuscript/references/verification.md#argument-coverage) within scope. Return to step 2 while a distinct, material improvement or unresolved key claim can be addressed within budget. Never restart to reset the budget. Before delivering a complete first draft or final paper, run the [whole-paper checks](../pc-manuscript/references/verification.md#whole-paper-checks).

Close the [run log and optional recommendations](references/records.md) once, even after zero rounds. In the user's language, identify any serious errors or unsupported conclusions up front. Follow [pc-manuscript's final delivery instructions](../pc-manuscript/SKILL.md#3-verify-and-return) once for the whole task. Explain what changed for readers and which key claims were confirmed unchanged. Distinguish limited access from finding nothing worth changing. Briefly report attempted rounds, elapsed time, core-hours, stop reason, original result integrity and other files produced.
