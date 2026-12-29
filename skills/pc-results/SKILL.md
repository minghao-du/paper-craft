---
name: pc-results
description: Organize saved results into figures and tables for a research report, or generate publication figures and table data when pc-manuscript requests them.
---

# Present research results

Run `/pc-results` at any point in a project. By default, review the whole project's current results, produce or refresh the displays and integrate them into the shared report. Honor a narrower question, module or batch. For planning or coverage review alone, work read-only. For generation alone, leave research records unchanged.

Treat requests from [pc-manuscript](../pc-manuscript/SKILL.md) as **generation only** for the specified comparisons. Return checked publication assets and sources to the caller. Leave manuscript edits and table typesetting to the caller.

Follow the project's [paths](../pc-config/templates/project-paths.md) and [execution environment](../pc-workspace/references/environment.md). Use the project's language unless the caller specifies another. Make routine presentation choices independently. Ask only about unresolved choices that change scientific meaning, continuing independent work.

## 1. Reconcile questions with saved results

Read the designated research entry and relevant chapters for questions, planned comparisons, conclusions and limitations. Independently inspect the corresponding analysis outputs, including results absent from the report. Use [pc-artifacts](../pc-artifacts/SKILL.md) to locate prior batches and check their provenance alongside direct sources. An absent report or incomplete index leaves discovery gaps to investigate.

Match results to questions in both directions. Trace affected displays and claims to their inputs. Check conditions, versions, batch identities and [metric comparability](../pc-plot/SKILL.md#metric-comparability) before combining or reusing results. Distinguish superseded runs from valid differences across conditions. Keep partial findings separate from pending work.

Proceed when every in-scope question and consequential output inspected has a counterpart or an explicit gap. Identify uninspected or inaccessible evidence and limit coverage claims accordingly.

## 2. Design the set

Use the [presentation guide](references/presentation.md) to assign each finding a place in the reading order. For a targeted refresh, include affected comparisons and dependent summaries. Reconsider the full set when a question concludes, research direction changes or paper preparation begins.

Before designing or redesigning figures or tables, ask [pc-retrieval](../pc-retrieval/SKILL.md#2-answer) how prior papers present similar comparisons. Pass the project directory, source limits and any verified examples from the caller. Consider how authors align panels, encode uncertainty or group columns. Adopt only conventions that clarify the project's own results.

For each proposed display, identify the reader's comparison, source, choice of medium and what to reuse or change. For a plan only, return these decisions and gaps here. For a review only, audit the existing set in step 4.

## 3. Produce and verify

Reuse verified summaries when definitions match. When the task and project compute policy permit, derive missing summaries from saved data under established definitions in the required environment. For example, recompute a diagnostic for a specified parameter set from archived draws. Preserve the originals and save the inputs' identities, definition and reproducible calculation with the new output.

Treat new fits, simulations, experiments and new statistical analyses as evidence gaps outside display generation. Label unexpected patterns exploratory and propose checks without running new research.

- Use [pc-plot](../pc-plot/SKILL.md) for quantitative figures and its export checks. Default to research drafts unless finished assets are requested. Use [pc-marimo](../pc-marimo/SKILL.md) only when interactive investigation is useful.
- Generate and check scientific tables with the [table guide](references/tables.md).
- Share transformations and builders across research and publication layouts. Keep reproducible source in the project and full outputs at durable artifact locations.

Verify each retained display against current inputs and inspect changed exports at reading size. Check against the examples for copied artwork, traced marks, replicated distinctive layouts or closely paraphrased captions. Redesign or rewrite any such matches. Withhold stale or unverifiable displays from current evidence and identify what prevents verification.

## 4. Audit coverage and update the report

Compare the assembled set against the inventory from step 1 using the [coverage checks](references/presentation.md#coverage-checks). Correct omissions, discrepancies and needless duplication within scope. For review only, return findings with source locations, consequences and proposed repairs. For generation only, return the checked outputs.

By default, use [pc-research-state](../pc-research-state/SKILL.md) for **all** writes in the research home. Supply selected lightweight PNG previews, compact Markdown tables, captions, key observations, conditions, exceptions, limitations and durable sources. Include changes to dependent claims and summaries, obsolete material to retire and unresolved conflicts. Check the resulting chapters for working relative previews, synchronized values and findings understandable from text alone.

Return the scope, changed assets and report paths, reproduction commands, reasons for consequential presentation choices, coverage limits and outstanding scientific decisions.
