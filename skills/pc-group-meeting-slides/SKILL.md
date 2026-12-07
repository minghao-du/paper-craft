---
name: pc-group-meeting-slides
description: Create or update slides for a weekly research group meeting (组会汇报) from project results, processed data, and research-state records.
---

# Weekly group meeting slides

Work from the project root. Use the directory designated by the user or project guidance for the working deck. If none is designated, use `slides/` at the project root. Update the existing deck in its native format and language, preserving useful slides, annotations, and figures. If the user supplies a previous deck elsewhere, use it as the starting point for the working copy. For a first report, create a locally runnable Chinese Slidev deck with preview/build scripts. Use the default content layout from `/Users/Minghao/Code/slides-template/theme-minghao/` for Slidev slides.

Write slide content as plain Markdown headings, paragraphs, and lists. Reuse an existing project figure when it helps answer the question and matches the data being discussed. Before adding a card, columns, or other extra layout, explain what the default text layout cannot convey. Before drawing any new figure, including a scientific plot from project data, explain what it will show and why text and existing figures are insufficient. Wait for the user's explicit approval of the specific addition before implementing it. This also applies to targeted edits.

## Select the evidence

Start with the questions left open at the last meeting. Read the project's designated research-state entry and follow relevant records into `results/` and `processed/`. Identify the runs, cohorts, filters, metrics, and baselines behind each proposed comparison. Verify numerical claims against the underlying outputs. When records disagree, check whether versions or populations explain the difference. Show a material unresolved discrepancy as a question with the evidence for each reading.

Review the old deck against this evidence. Keep enough context for colleagues to interpret the update. Replace or remove superseded results and revise any later slides that depend on them. If a previously presented error changes the group's understanding, put a short correction beside the new evidence. Correct the presentation within the deck directory.

Include a result when it answers a live question, changes confidence in a conclusion, explains a failure, or affects the next experiment. Omit repetitive runs and incidental diagnostics. A null result or failed experiment can deserve several slides when it changes the decision.

When the same method is applied to several datasets, cohorts, or conditions, choose one representative case and explain its results in enough detail for colleagues to understand how to read the analysis. Summarize the other cases in text, naming each case and giving its actual outcome. Group cases with similar findings and include key values when they clarify the comparison. State any exception explicitly.

## Plan and write the weekly deck

For a new deck or a weekly update, follow the outline and authoring steps below even if the resulting changes fit on one or two slides. For an explicitly targeted edit (such as correcting a unit or enabling table scrolling), edit the working deck directly and verify the change.

1. The main agent independently drafts one outline around the group's scientific questions, changes in conclusions, quantitative comparisons, and material exceptions. Identify the representative case, evidence, and discussion point for each topic. Include any proposed extra layouts or new figures and the reason for each so the user can approve them with the outline. Present the outline to the user and wait for explicit approval. If the user requests changes, revise the outline and resubmit it for approval.
2. Once the user explicitly approves the current outline, the main agent alone writes or updates the deck in the resolved deck directory, prepares its figures, tables, and scripts, and verifies the finished presentation.

## Build for discussion

Organize each topic around the group's question, the evidence, and what remains open. Use a precise finding or unresolved question as the slide title. Use existing plots, tables, or representative images when colleagues need to inspect the evidence directly. Put units, sample sizes, and comparison conditions beside the visual wherever they affect interpretation.

Use as few words as the evidence allows, with no character or slide limit. Give an important result enough room for an overview, a subgroup comparison, or a diagnostic example as warranted. Omit speaker notes and narration. Put any qualification needed to interpret a finding beside the evidence. Use familiar research terminology and explain ambiguous metrics in place. End at the concrete question or decision the evidence supports.

Make the comparison and its main finding or question apparent at a glance on the first screen. Break the page where the discussion moves to a new question. In an interactive deck, keep related evidence together at a legible size even when it extends below the first screen. For example, place the overall trend above its subgroup table on the same page. Use the template's built-in scrolling where available. If detailed evidence requires a custom scroll area or pannable viewport, include it in the layout proposal. For fixed-page formats, continue the figure or table on another page at readable scale.

Reuse trustworthy project figures and extraction code. Use [pc-plot](../pc-plot/SKILL.md) when drawing an approved quantitative figure or reviewing a plot for the deck. When generating approved figures or extracting tables, save reusable scripts in the deck’s `scripts/` directory; keep the resulting figures and tables with the deck. Resolve inputs relative to the project and outputs relative to the deck. Keep source paths, run selections, and the reproduction command with each extraction or plotting script. Credit reused project outputs in a short caption when needed for identification. Generate measured values and scientific plots from the data.

## Verify and deliver

Run changed extraction and plotting scripts, check displayed values against their sources, then build Slidev or render the existing format. Open the changed pages in presentation view and check images and labels at viewing size. On interactive pages, scroll to the bottom, move wide tables to the last column, and pan large figures to their edges. Confirm the last row, axis labels, and legends are reachable and legible. Deliver the deck path and how to open or preview it. Deliver the interactive deck by default. When a PDF is requested, paginate scrollable content and inspect the exported pages for complete rows, columns, and figures. Mention material corrections and unresolved evidence that the group should discuss.
