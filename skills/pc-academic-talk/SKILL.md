---
name: pc-academic-talk
description: Create or revise formal academic talk slides (学术报告) presenting the speaker's own research at a conference, invited seminar, or thesis defense (答辩).
---

# Formal academic talks

For weekly research updates, use [pc-group-meeting-slides](../pc-group-meeting-slides/SKILL.md). For a specific edit to a working talk, make the requested change directly and verify the affected slides, notes, and exports. For a new talk or a substantial revision, agree on the outline before production.

## Establish the occasion and evidence

Read the invitation, venue requirements, project guidance, and relevant past talks. Identify the audience and what they already know, the presentation language, the net speaking time, and the separate Q&A allowance. Ask together for missing details that would change the plan. Subtract Q&A only when it is part of the stated slot.

Use the designated working directory or default to `talks/YYYY-MM-DD-<slug>/` under the project root, using the event date. Use `talks/<slug>/` when undated. Preserve talks as given. Start a new working copy when adapting one for another occasion.

Trace proposed findings through the manuscript and research records to the underlying outputs. Recompute project numbers, including sample counts, with the same populations, filters, units, and baselines. Check cited results against the original paper, using [pc-retrieval](../pc-retrieval/SKILL.md) when needed. Flag unresolved discrepancies and provisional claims to the user and keep them out of the talk. If a central claim fails this check, narrow the question to what the evidence supports.

## Agree on a timed outline

1. Open with the scientific stakes, the gap, and the question the talk will answer. Number the agenda by question. Start each item with a bold topic followed by the question in the audience's language. Assign each result to the question it answers.
2. Open each group with its question as the title. Preview 2–4 results in a grid of boxed panels, each with a one-line finding above its figure. Expand them in reading order. Split larger groups by subquestion. For a single result, go straight to the figure and put the finding there. A short talk can combine agenda and overview.
3. Close the main talk by answering the opening question, stating the contribution and where the answer stops applying. Put full derivations, secondary robustness checks, and answers to likely audience questions in backup slides after the close.

Present the outline with each slide's purpose or claim, evidence, proposed figure and layout, and speaking time. Show the main total against the available time, excluding backup slides. Identify figures to create and why. Wait for explicit approval of the current outline, resubmitting revisions for approval. Then produce the agreed slides, figures, and layouts together. Return for a decision if the evidence changes the agreed argument.

## Build for projection

Honor the venue template and preserve the native format of an existing deck where compatible. Otherwise start a local Slidev deck with `theme-minghao` (see `~/Code/slides-template/theme-minghao/README.md`). Provide preview, build, and PDF export scripts. Fit each slide on one fixed screen. Split dense material across slides before labels become too small to read.

**Introduce concepts on screen.** Phrase overview findings in familiar language. Define new terms before use and give each unfamiliar model or statistic a lead-in slide. Write out the equation, explain each symbol, and build derived quantities one step at a time. Keep recurring symbols, scales, and color meanings consistent across slides. Record recurring notation and its defining slide in `notes/notation.md`.

**Show how to read the evidence.** Start with the simplest direct comparison that could answer the question. When a derived measure is needed, explain what the direct comparison leaves unresolved. On each detailed data slide, use short ordered steps to explain which observations enter, what changes per observation, and how values are pooled. Label axes, units, sample sizes, what each point, bar, or cell represents, and what intervals mean. Keep conditions that change interpretation beside the figure. Check that each overview caption preserves the scope and exceptions of its detail slide.

Reuse verified figures at projection size. Use [pc-plot](../pc-plot/SKILL.md) to draw or review quantitative figures. Keep local figure assets in `figures/` and reusable extraction and plotting code in `scripts/` alongside the deck. Record relative input paths, run selections, and reproduction commands. Credit borrowed figures on screen.

**Write what the speaker will say.** For data figures, start the slide notes with a short cue naming the axes and observational unit. Skip that cue for schematics. In natural spoken sentences, guide attention to the comparison, explain the finding and exceptions, then lead into the next question. Keep delivery within the slide's time. Separate backup slide pointers and a final *Further reading* list of paper locators, scripts, and outputs from the spoken text.

## Verify and deliver

1. Rerun changed scripts and check values across figures, overviews, and notes. After edits, reread the two slides on either side with their notes and follow affected references throughout the deck. Fix broken definitions, ordering, contradictions, and backup pointers.
2. Build the deck and export an audience PDF including backup slides. Inspect the presentation and PDF at viewing size. Check every reveal, figure, label, and page boundary. Verify the PDF stands on its own without scrolling, animation, or private notes.
3. Give a fresh read-only reviewer only the PDF and slide source. Ask them to read the PDF first, restate each question and answer, identify each data figure's axes and marks, then check the source for undefined terms, misleading summaries, density, and broken transitions. If independent review is unavailable, run the same checks yourself and disclose the fallback.
4. Estimate delivery time from the spoken notes, allowing for pauses and figure walkthroughs. Trim or move secondary detail to backup if over time. Fix review findings, rebuild, and recheck affected pages and timing.

Deliver paths to the editable deck, speaker notes, and projection PDF, how to preview and rebuild, the estimated speaking time, and where backup slides begin. Report any outstanding verification gaps.
