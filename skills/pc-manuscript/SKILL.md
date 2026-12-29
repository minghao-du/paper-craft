---
name: pc-manuscript
description: Draft, update or finish a LaTeX research paper (论文写作) when the author asks to write during research, incorporate new results or revise an existing manuscript.
---

# Write the paper as research progresses

Treat a request to draft or revise the manuscript as authorization to edit it and generate the necessary assets within the requested scope. For review or planning alone, return a read-only assessment. Start with whatever the evidence supports, even a single comparison or an established method. Write for a reader who has never seen the project. Use English unless the author or venue specifies another language. Discuss decisions in the author's language.

## 1. Identify what the evidence supports

Follow the [project paths](../pc-config/templates/project-paths.md). Read the brief, project and venue guidance, and current manuscript including author edits. Identify the question, what the paper can say now and its strongest limitation. For a new paper, identify the template, TeX root and reading order.

By default, check the paper's questions against relevant research records and saved analyses, including results missing from the report. Accept sources directly from the author. For a named batch, question or passage, trace just its implications throughout the paper. Use the [evidence guide](references/evidence.md) to verify affected claims and look for counterevidence. Distinguish a replacement analysis from a finding under different conditions.

Trace each material change through the argument, including the title, abstract, methods, results, displays, discussion and supplements wherever affected. Identify the claims to add, revise or retire and the displays to reuse, refresh or create. Leave experiments, remote systems and research records unchanged.

For a whole-paper review, include [argument coverage](references/verification.md#argument-coverage) in the read-only assessment. If no edits appear necessary for a full-paper delivery, go straight to Step 3. For a narrower update with no changes, explain why and stop.

## 2. Revise the affected passages together

Re-read affected files. Use the author's template, directory and build recipe. For a new paper without a template, copy the [article starter](templates/main.tex) to `manuscript/main.tex`. Preserve coauthor comments, local edits, bibliography entries and text outside the requested scope.

Before drafting or revising prose or captions, ask [pc-retrieval](../pc-retrieval/SKILL.md#2-answer) how comparable papers handle the same task, such as introducing a comparison or qualifying a finding. Pass the project directory, source limits and any verified passages from the literature check. Take only general writing techniques from the examples. Set them aside and write from the project's evidence in the author's voice.

Follow the [writing guide](references/writing.md). Rewrite affected passages in place, replacing superseded wording and cutting repetition. Include only what readers need to understand and judge the argument, including consequential null results, counterexamples and limitations. Leave unwritten sections absent. Keep progress notes, evidence inventories and proposed work in chat.

Reuse verified figures and tables. For missing, outdated or unsuitable displays, call [pc-results](../pc-results/SKILL.md) for **generation only** using the [figure and table guidance](references/evidence.md#figures-and-tables). Pass along source limits and relevant example locators. Integrate the text, citations, floats and captions across all affected sections in one pass.

If new evidence changes a conclusion, revise it wherever it appears within scope. Narrow or omit disputed claims, finish independent edits and report any affected passages outside scope. Explain what evidence would resolve important gaps.

## 3. Verify and return

Check revised prose and captions against the examples. Rewrite any borrowed phrasing, close paraphrase or imitation of a distinctive argument structure. Independently verify and cite any substantive ideas drawn from prior work.

Run the [revision checks](references/verification.md) and repair mechanical issues. For a complete first draft or final paper, also run the [whole-paper checks](references/verification.md#whole-paper-checks) across the main text and supplements.

Link the root TeX, changed sources, assets and current PDF. Give the build command, summarize what changed and flag unresolved decisions, evidence gaps or failed checks and their impact. Keep changes local and uncommitted. Leave submission to the author.
