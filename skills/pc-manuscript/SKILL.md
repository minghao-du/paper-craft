---
name: pc-manuscript
description: Write a complete LaTeX research paper from finished analyses (论文写作), or resume drafting the next section with the author.
---

# Write a research paper from completed results

Start when the author wants to turn completed work into a paper. Work from the available results. Leave research records, experiments and remote systems unchanged. Write in English unless the author or venue specifies another language. Discuss decisions in the author's language.

## 1. Agree on the argument

Read the brief, project guidance, venue instructions, existing TeX and any relevant research records. Follow the [project path rules](../pc-config/templates/project-paths.md). Locate the final analyses, figures, tables and methods. The author can supply these directly.

Use the [evidence guide](references/evidence.md) to check the main comparisons and the closest prior work. If the central result cannot be substantiated, identify the missing source or propose a narrower paper the evidence permits. Resolve scientific choices with the author.

Present a short plan in chat before writing files.

- State the research question, the answer in one sentence, what it adds to prior work and the strongest limitation.
- For each proposed finding, show the comparison, supporting source and proposed figure panel or table. Distinguish existing assets from plots to draw. Account for contradictory results.
- Show the sections in reading order, what each establishes, what belongs in the supplement, and the proposed drafting order. Identify the target TeX root and template.

**Wait for the author to approve the current plan.** Revise it and ask again if it changes. When resuming, use the agreed plan, previous approvals and current files. If the last approved section is unclear, ask where to resume. A file's existence alone does not establish approval.

## 2. Draft one section per approval

Use the author's template, directory and build recipe. For a new paper without a template, copy the [article starter](templates/main.tex) to `manuscript/main.tex`. Preserve existing text, coauthor comments, local edits and bibliography entries. Check the destination before writing.

Default drafting order is **Results → Methods → Introduction → Discussion → title and abstract together**. Give every additional top-level section and supplement its own review before the title and abstract. Follow the approved reading order in the TeX root, independent of drafting order.

1. Read the [writing guide](references/writing.md) for this section. Verify its claims, citations and figures with the evidence guide. Write the full section locally, including its floats and captions. Add only the TeX inputs, assets and bibliography entries needed so far. Leave future sections unwritten.
2. Follow the [build checks](references/verification.md). Re-read the rendered section against its sources and inspect the changes, including deleted lines. Fix errors in this section before review. Identify any dependencies on unwritten sections.
3. Show the author the section text, its figures and tables, and a compact mapping from consequential claims to evidence. Provide the local TeX and preview paths. Ask whether to approve this section or revise it. **Stop here until the author approves this version.**
4. Answer questions without advancing. Apply requested revisions to the current section, show the revised version and wait again. If a change affects an approved claim, show the affected passage and proposed correction separately for renewed approval. Return to the plan if the central argument changes. Once approved, repeat from step 1 for the next section.

## 3. Deliver the complete paper

After the last approval, run the [whole-paper checks](references/verification.md#whole-paper-checks) across the main text and supplements. Repair mechanical issues and rebuild. Route substantive corrections through section review.

Return links to the root TeX, included sources, bibliography, figures, supplements and verified PDF, with the build command. Identify any remaining author decisions or failed checks and their impact. Keep changes local and uncommitted. Leave submission to the author.
