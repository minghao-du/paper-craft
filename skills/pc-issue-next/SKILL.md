---
name: pc-issue-next
description: Draft the next GitHub issue from a PR follow-up, a focus file, or conversation context
allowed-tools: Agent, Bash, Read, Edit, Write, Glob, Grep, Skill
---

# /pc-issue-next

Draft the next GitHub issue, quality-check it, and produce a clean issue specification file.
The "next" issue may come from any source: a PR decision, a recorded deferral, an idea raised in conversation, or a topic given inline.
There is no requirement that a PR exist.
This skill can be invoked directly by a human or agent with a task prompt or parameters.

## Usage

```
/pc-issue-next <PR-URL-or-number>
/pc-issue-next <PR-URL-or-number> --focus-file <path>
/pc-issue-next --focus-file <path>   # no PR; focus comes from file
/pc-issue-next                       # infer from current conversation
```

The `--focus-file` form lets a caller (e.g. filing a specific deferral or piping in a pre-written description) name the next-action directly, skipping candidate collection and the "ask if ambiguous" step.
The file path points to a plain-text file whose contents are the focus description (one-line or multi-line both OK).
A file is used instead of a CLI string to avoid shell-quoting hazards when the description contains quotes, backticks, or parentheses.

## Task Inputs

Before executing, verify the following inputs:
1. **Source reference:** Optional PR reference (URL or `#NNN`), `--focus-file <path>`, or recent conversation context.
2. **Repository context:** Current repository root and remote configuration (`gh repo view --json nameWithOwner`).
3. **Project conventions:** Documentation and guidelines (`CONSTITUTION.md`, `DESIGN.md`, `PROSE-DISCIPLINE.md`, `EVIDENCE-DISCIPLINE.md`).

## Drafting Procedure

### Step 1: Parse arguments and identify the source

Parse `$ARGUMENTS` as whitespace-separated tokens:
- Extract a PR reference if present (first token that looks like a URL or a `#?NNN` pattern). A PR is optional.
- Extract `--focus-file <path>` if present and read the file contents as the focus description. Strip leading/trailing whitespace but preserve interior content verbatim. If the file is missing or empty, stop and report the error — do not fall back to candidate-picking.

Duplicate-detection is the caller's responsibility — if called twice with the same focus, two issues will be drafted. Callers guard against this by checking the PR for terminal comments or prior follow-up issues before invoking.

Then resolve the source, in this order:
- If a PR URL or number was given, use it (`gh pr view <arg> --json number,title,body,comments,reviews,baseRefName,headRefName`).
- Else if `--focus-file` was given without a PR, the focus is the source — no PR resolution needed.
- Else scan conversation history: the source may be a recently discussed PR, an idea raised in conversation, or a stated topic. Use whichever is most recent and most relevant.
- If still unclear, ask the user what the next issue should be about.

The repo for the new issue is whichever is most natural: the PR's repo if a PR is in play, otherwise the current working directory's repo (inferred via `gh repo view --json nameWithOwner`).

### Step 2: Determine the next-action

**If `--focus-file` was provided**, use the file's contents as the next-action directly. Skip candidate collection. If a PR is also in play, read its body, comments, and review threads only to enrich the motivation (quantitative results, linked issues) — not to override the focus.

**Else if a PR is in play**, read the PR body, comments, and review threads and look for:
- **Explicit next-steps**: "next issue should …", "follow-up:", "TODO for next PR"
- **Decisions with implications**: a hypothesis confirmed/falsified, an approach chosen over alternatives, a scope item deferred
- **Reviewer requests** that were marked out-of-scope for this PR
- **Unfinished checkboxes** in the PR's test plan or task list

Collect these into a bullet list of candidate next-actions. If there are multiple independent next-actions, pick the single most impactful one (ask the user if it's ambiguous).

**Else (no PR, no focus-file)**, use the current conversation as the source. The next-action is whatever the user has been discussing or asked you to file. Skip candidate collection — there is one focus, and it is the topic at hand. Ask the user only if the topic is genuinely ambiguous.

Also gather what's relevant from whichever source is in play:
- The parent issue if referenced (e.g., "Parent: #285")
- Related issues referenced in the PR or conversation
- Key files, data paths, and function names relevant to the next step

### Step 3: Gather supporting context

Use the repo to fill in concrete details:
1. **Code context**: Read key source files mentioned in the PR to understand current state after the PR merges.
2. **Experiment results**: If the PR includes benchmark numbers or experiment outcomes, note them as motivation / baseline.
3. **Existing issues**: Run `gh issue list -R <repo> --limit 20 --json number,title` to check for duplicates or related open issues.
4. **Project docs**: Check for `CONSTITUTION.md`, `DESIGN.md`, or `experiments/CLAUDE.md` in the repo for conventions.

### Step 3b: Settle the Snakemake file structure (conditional)

If the next-action creates, expands, or refactors a Snakemake workflow, run **Branch 0 (Architecture & Extensibility Planning)** of `/pc-pipeline-snakemake` ([skill source](../pc-pipeline-snakemake/SKILL.md)) before drafting, with an explicit **planning-only** scope: settle `<stage>[/<substage>]` boundaries, experiment axis order, and `_contracts.smk` exports; leave scaffolding, implementation, and execution checks to the implementation task.

Inspect any existing workflow and settle the paths and responsibilities of all files affected by this issue, using `/pc-pipeline-snakemake` as the single source of truth for 6-plane layout conventions.
In Step 4, record the design in a **File structure** subsection of **Proposed implementation**: a project-root-relative tree of the affected files, annotated with each file's responsibility and intended change, plus generated-output path patterns for the affected stages.
Keep the authored-file changes consistent with **Files to modify**, and distinguish generated outputs from files to edit.

**Completion criterion**: Every in-scope file change, `<stage>[/<substage>]` boundary, axis order, `_contracts.smk` export, and stage output pattern has a settled path and defined responsibility.

### Step 4: Draft the issue file

Write `ISSUE-<slug>.md` in the current working directory.
The slug should be a short kebab-case summary (e.g., `ISSUE-quartet-timing-instrumentation.md`).

**The issue MUST follow matsengrp standards:**
- **Title** (H1): concise, imperative mood (e.g., "Add timing instrumentation for quartet NNI").
- **🤖** robot emoji as the first character of the body (after the H1 title).
- **Goal.**: Open the prose with a plain-language paragraph, following `PROSE-DISCIPLINE.md`.
- **Motivation**: 2-3 sentences linking back to the source — the PR decision, the conversation, or the focus-file context. Reference the PR by number if one exists. Include quantitative results if relevant.
- **Problem / Root cause**: What gap remains after the source PR.
- **Proposed implementation**: Phased if complex, with numbered phases and explicit phase-gating. Reference exact file paths and function names where possible.
- **Files to modify**: Bulleted list of files with brief description of changes.
- **Test plan**: Concrete test cases with expected outcomes; include a fast test config if the project expects one (< 1 minute).
- **Experiment** (if applicable): Question, Hypothesis, Conditions table, Dataset, Running instructions (exact CLI), Success criteria (quantitative thresholds), Diagnostics.
- **Success criteria**: Numbered, falsifiable, with concrete thresholds.
- **Scope boundaries**: Explicit "In scope" / "Out of scope" lists.
- **Depends on / Blocked by**: If there are dependency relationships.
- **Reference**: End the draft with `## Reference` and build the local index described below.

**Avoid vague language:** Every adjective must have a measurable criterion. No "fast", "scalable", "robust" without numbers.

**Apply prose discipline:** Read `PROSE-DISCIPLINE.md` at the paper-craft repo root before drafting and apply its rules. Apply `EVIDENCE-DISCIPLINE.md` to every number the draft cites. Defaults toward shorter: open with a plain-language **Goal.**, then lead with the deliverable, state each fact once, bullets for enumerations, show the change site (not its surroundings), drop non-contested options, list bug-catching tests (not invariants).

**No hard-wrapping:** Write each paragraph as a single long line. Do NOT insert newlines at 70-80 characters within paragraphs or bullet points. Let GitHub's renderer handle line wrapping. Only use newlines for actual structural breaks (between paragraphs, list items, headings).

#### Local reference index

For every existing material named anywhere in the draft, including in commands, tables, and acceptance criteria, add one entry to the final `## Reference` section using the same name as in the body.
- For a GitHub PR or issue, its GitHub URL alone is sufficient. When citing a specific review or comment, link directly to it.
- For all other materials, spell out the absolute local path. Point scripts and functions to their source files and papers to their readable full text, with the DOI or source link alongside the path when available. Include cited datasets, configurations, results, and project documents. If a required file is only available remotely, locate or save a readable local copy. Prefer a path that will survive cleanup of the current task's worktree.

Check each cited GitHub record or local file for the referenced content. Add a locator such as a function name, paper section, or dataset key when needed.

Mark each planned file or generated output as **to be created** in the body and give its intended path or output pattern. Index the existing inputs and acceptance evidence used to produce or verify it. If required material cannot be located or verified, identify it in the draft and report the gap to the caller. Keep the draft pending until the reference is resolved.

### Step 4b: Re-check for duplicates immediately before filing

Minutes may have passed since Step 3's search (drafting, gathering context). Re-run it now, scoped to what's new:

```bash
gh issue list -R <repo> --state open --search "sort:created-desc" \
  --limit 10 --json number,title,createdAt
```

If any issue created since the Step 3 check has a title or scope that substantially overlaps the draft, stop — do not file.
This is the common failure mode when another agent reached the same "obvious next step" independently while this one was drafting.
Report the collision and ask the user whether to close/link the draft against the existing issue instead of filing a duplicate.

### Step 5: Review the draft and prepare for filing

Review the drafted file (or run `/pc-issue-check ISSUE-<slug>.md` if available) to verify completeness and ensure no vague language.
After review edits, cross-check the final body against its local reference index before marking the draft ready.
When the issue is ready to be published, use `/pc-issue-file ISSUE-<slug>.md` (or `gh issue create --body-file ISSUE-<slug>.md`).

## Quality Requirements & Completion Criteria

1. **Title & framing:** Imperative H1 title, robot emoji at start of body, concise plain-language goal paragraph.
2. **Measurable criteria:** Numbered, falsifiable success criteria with concrete quantitative thresholds.
3. **Explicit boundaries:** Strict "In scope" and "Out of scope" lists preventing creep.
4. **Duplicate safety:** Pre-drafting and pre-filing duplicate searches confirm no collision with recent open issues.
5. **Checked draft:** Issue draft created as `ISSUE-<slug>.md` and verified for completeness.

## Task Outputs

1. **Issue specification draft:** Saved as `ISSUE-<slug>.md` in the working directory.
2. **Summary report:** Key criteria, trigger source, drafted file path, and any open questions for user confirmation.
