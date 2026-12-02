# Issue brief

An issue is the implementer's only evidence. The worker never sees the discussion that produced it, so each issue is a self-contained brief.

**Cold-start test:** A fresh agent holding only the issue, the repository, and the materials in `## Reference` can implement and accept the work without asking questions or reopening settled decisions. Include everything that agent needs, not everything that was said.

## Sections

Write an imperative H1 title, an opening paragraph starting with `🤖 **Goal.**`, and the remaining sections as `##` headings in order. Keep every required section; write `None.` when it has no content so an empty section reads as checked rather than forgotten.

1. **Goal.** (required) — A plain-language paragraph of three to five sentences for a scientist who knows the field but not the project: what we will be able to do afterwards. Keep symbols, issue numbers, and project jargon in the technical body unless the opening cannot stand without them.
2. **Motivation** (required) — Two or three sentences linking to the source: the PR by number, the conversation, or the focus file. Include quantitative results where relevant.
3. **Problem / Root cause** (required) — The gap that remains.
4. **Decisions** (required) — Each settled choice with its rationale. For every alternative actually raised and rejected, name it and the reason it lost, so the implementer does not re-propose it.
5. **Constraints & preferences** (required) — How the in-scope work must be done: tools, naming, conventions, and methods the user ruled out. Work excluded from the issue belongs in **Out of scope** instead.
6. **Proposed implementation** (required) — Numbered phases with explicit gates when complex. Name exact file paths and function names. Add a **File structure** subsection when the work changes a Snakemake workflow.
7. **Files to modify** (required) — Bullets with the intended change to each file.
8. **Test plan** (required) — Tests that catch implementation mistakes, with expected outcomes. Include a fast config (< 1 minute) when the project expects one.
9. **Experiment** (when applicable) — Question, Hypothesis, Conditions table, Dataset, Running instructions (exact CLI), Diagnostics.
10. **Success criteria** (required) — Numbered, falsifiable criteria with concrete thresholds and the command that checks each.
11. **Scope boundaries** (required) — **In scope** and **Out of scope** lists.
12. **Implementer latitude** (required) — Choices specific to this issue that the implementer may make freely, and the points where it must stop and report. General deviation rules live in `/pc-issue-work`.
13. **Assumptions** (required) — Drafting assumptions the user has not confirmed, each with its rationale.
14. **Terminology** and **Worked examples** (when applicable, as separate `##` sections) — Terms coined in discussion; concrete inputs and outputs discussed.
15. **Depends on / Blocked by** (when applicable).
16. **Reference** (required) — The [local reference index](#local-reference-index).

## Writing rules

- **Completeness over brevity.** The cold-start test sets the length.
- **Lead with the deliverable.** After the Goal, the technical body's first sentence says what will exist afterwards, then why, for a reader who knows the project but not this thread.
- **State each fact once within the body.** A value that can change (host state, SHAs, line numbers, counts, flags) appears exactly once, preferably inside the runnable command the prose points to.
- **Pin every adjective.** "Fast", "scalable", "robust", and "clean" each carry a threshold or a binary observable.
- **Bullets for enumerations, prose for arguments.**
- **Show the change site.** Quote the exact line or signature being changed, not its enclosing function.
- **Write the final state.** Describe the finished artifact in the present tense, with no "Update:" notes or history. When the story changes, rewrite the body.
- **Keep labels true.** After changing a section, re-read its heading and the title against the new content.
- **Bind every number.** State the population, unit, and producing command in the same sentence, and re-derive numbers taken from a subagent or an earlier design round before citing them.
- **One line per paragraph.** Write each paragraph and bullet as a single line; newlines mark only structural breaks.

## Local reference index

For every existing material named anywhere in the draft, including in commands, tables, and acceptance criteria, add one entry to the final `## Reference` section using the same name as in the body.
- For a GitHub PR or issue, its GitHub URL alone is sufficient. When citing a specific review or comment, link directly to it.
- For all other materials, spell out the absolute local path. Point scripts and functions to their source files and papers to their readable full text, with the DOI or source link alongside the path when available. Include cited datasets, configurations, results, and project documents. If a required file is only available remotely, locate or save a readable local copy. Prefer a path that will survive cleanup of the current task's worktree.

Check each cited GitHub record or local file for the referenced content. Add a locator such as a function name, paper section, or dataset key when needed.

Mark each planned file or generated output as **to be created** in the body and give its intended path or output pattern. Index the existing inputs and acceptance evidence used to produce or verify it. If required material cannot be located or verified, identify it in the draft and report the gap to the caller. Keep the draft pending until the reference is resolved.
