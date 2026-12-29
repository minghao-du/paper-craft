---
name: pc-manuscript
description: Start, draft, revise, polish or finish a LaTeX research paper (论文写作), incorporate new results, migrate a manuscript to another template, or prepare a cover letter or response to reviewers.
---

# Write the paper as research progresses

Follow the [project paths](../pc-config/templates/project-paths.md). A research project owns its data, analyses and evidence. Each manuscript owns its argument, narrative, citation choices, collaboration rules and submission requirements. Normally work with the current project and its single paper. When several papers share a project, edit only the target paper. When a paper draws on several authorized projects, keep each source's provenance and limits separate. Clarify ambiguous targets or sources before proceeding.

Read the brief, venue requirements, project and manuscript `AGENTS.md`, linked guidance and current draft including author edits. Honor existing local guides such as `misc/writing_guidelines.md` when present. Identify the TeX root, reading order and build recipe. Default to English for a new paper and discuss decisions in the author's language.

Apply the author's current request within venue requirements and team agreements. Resolve material conflicts with the author before changing the affected text. Follow compatible personal preferences from existing user instructions or author-supplied style materials across templates. Use the [example preferences](references/author-preferences.example.md) only on explicit request. Use the paper's established voice for unspecified choices. Style never overrides scientific accuracy, edit permissions or comment preservation.

Read only relevant advice from this installed skill. Use [argument and section guidance](references/writing.md) for structure, results and captions, and [English editing](references/english.md) for prose and polishing. These suggestions yield to the paper's needs. Never copy them into the project, replace local guides or rewrite a draft just because the skill changed.

- **Review or planning** is read-only. Return the assessment without initializing or editing files.
- **Drafting or scientific revision**, including within [pc-research-refine](../pc-research-refine/SKILL.md), authorizes edits and needed assets within scope. Start with even one supported comparison or method. Reframe the argument when warranted.
- **Polishing** changes expression only. **Layout or template migration** changes presentation only. Preserve meaning, numbers, qualifications and attribution. Flag scientific concerns in chat. Use the preservation rules in Step 2 and verify in Step 3. Skip scientific revision and asset generation.
- **Cover letters and responses to reviewers** follow the [correspondence guide](references/correspondence.md). For correspondence alone, verify the relevant claims and deliver just the requested draft.

## 1. Identify what the evidence supports

Identify the question, what the paper can say now and its strongest limitation.

By default, check the paper's questions against relevant research records and saved analyses, including results missing from the report. Accept sources directly from the author. For a named batch, question or passage, trace just its implications throughout the paper. Use the [evidence guide](references/evidence.md) to verify affected claims and look for counterevidence. Distinguish a replacement analysis from a finding under different conditions.

Trace each material change through the title, abstract, methods, results, displays, discussion and supplements wherever affected. Decide which claims to add, revise or retire and [which panels belong in the main text](references/evidence.md#figures-and-tables). Keep this assessment read-only.

For a whole-paper review, include [argument coverage](references/verification.md#argument-coverage) in the read-only assessment. If no edits appear necessary for a full-paper delivery, go straight to Step 3. For a narrower update with no changes, explain why and stop.

## 2. Revise the affected passages together

Re-read affected files before editing. Preserve local edits, bibliography entries, coauthor comments and out-of-scope text. Keep signed comments verbatim even after addressing them. Report which you addressed and leave removal to their authors.

Keep an existing paper in its directory and template unless explicitly asked to migrate. For migration, preserve a recoverable original including uncommitted edits. Transfer the author's text, math, labels, citations, assets, supplements, annotations and author-edited local guidance intact. Reconcile template-specific instructions with the new build and layout. Check against the original before replacing anything.

For a new paper, follow author and venue requirements, then project or personal defaults. Resolve conflicts or a missing selected template with the author. Initialize in a fresh directory (default `manuscript/`). Inspect the template's documented initializer and its effects before running it, or copy the required files from a template directory or publisher kit. Exclude demonstration content. Copy the [article starter](templates/main.tex) as `main.tex` only when no template is specified or configured. Read the resulting paper's local instructions. Keep build inputs and template-specific instructions local so the paper works independently of the upstream template. No ongoing sync is needed.

### Scientific drafting and revision

Before drafting or revising prose or captions, ask [pc-retrieval](../pc-retrieval/SKILL.md#2-answer) how comparable papers handle the same task, such as introducing a comparison or qualifying a finding. Pass each project directory with its own source limits and verified passages. Never widen scope to find examples. Take only general writing techniques from the examples. Set them aside and write from the project's evidence in the author's voice.

Write for readers unfamiliar with the project. Rewrite affected passages in place, replacing superseded wording and cutting repetition. Include only what readers need to understand and judge the argument, including consequential null results, counterexamples and limitations. Leave unwritten sections absent. Keep progress notes, evidence inventories and proposed work in chat.

Reuse verified figures and tables that support the intended comparison. For missing, outdated or unsuitable displays, request **generation only** from [pc-results](../pc-results/SKILL.md#3-produce-and-verify), including authorized summaries of saved data. Pass the [display requirements](references/evidence.md#figures-and-tables), source limits, figure preferences and relevant example locators. Limit remote work to authorized result preparation under project policy. Leave experiments and research records unchanged. Integrate text, citations, floats and captions across affected sections together.

If new evidence changes a conclusion, revise it wherever it appears within scope. Narrow or omit disputed claims, finish independent edits and report any affected passages outside scope. Explain what evidence would resolve important gaps.

## 3. Verify and return

When using examples, check revised prose and captions against them. Rewrite any borrowed phrasing, close paraphrase or imitation of a distinctive argument structure. Independently verify and cite any substantive ideas drawn from prior work.

Run the [revision checks](references/verification.md) and repair mechanical issues within scope. For submission preparation, include the [submission review](references/verification.md#submission-review). For a complete first draft or final paper, also run the [whole-paper checks](references/verification.md#whole-paper-checks) across the main text and supplements. Report scientific issues outside the requested edit without changing them.

Link the root TeX, changed sources, assets and verified current PDF. Give the build command, summarize what changed and flag unresolved decisions, evidence gaps or failed checks and their impact. Follow the [citation delivery rules](references/evidence.md#newly-cited-papers) for new or blocked citations. Keep changes local and uncommitted. Leave submission to the author.
