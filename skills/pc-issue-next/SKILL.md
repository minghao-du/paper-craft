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
3. **Project conventions:** Repository guidelines (`CONSTITUTION.md`, `DESIGN.md`) and the [issue brief](../lib/issue-brief.md).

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

**提供 `--focus-file` 时**，直接采用文件指定的任务，跳过候选收集。若同时提供 PR，从 PR 正文、评论和评审中提取该范围内的基线、已定方案、接口和验收要求。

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
4. **Project docs**: Check for `CONSTITUTION.md`, `DESIGN.md`, or `experiments/AGENTS.md` in the repo for conventions.

### Step 3b: Settle the Snakemake file structure (conditional)

If the next-action creates, expands, or refactors a Snakemake workflow, run **Branch 0 (Architecture & Extensibility Planning)** of `/pc-pipeline-snakemake` ([skill source](../pc-pipeline-snakemake/SKILL.md)) before drafting, with an explicit **planning-only** scope: settle `<stage>[/<substage>]` boundaries, experiment axis order, and `_contracts.smk` exports; leave scaffolding, implementation, and execution checks to the implementation task.

Identify existing naming and backend profile conflicts in scope, including affected consumers. Settle any necessary migration authority and acceptance criteria before implementation. Inspect any existing workflow and settle the paths and responsibilities of all files affected by this issue, using `/pc-pipeline-snakemake` as the single source of truth for 6-plane layout conventions.
In Step 4, record the design in a **File structure** subsection of **Proposed implementation**: a project-root-relative tree of the affected files, annotated with each file's responsibility and intended change, plus generated-output path patterns for the affected stages.
Keep the authored-file changes consistent with **Files to modify**, and distinguish generated outputs from files to edit.

**Completion criterion**: Every in-scope file change, `<stage>[/<substage>]` boundary, axis order, `_contracts.smk` export, and stage output pattern has a settled path and defined responsibility.

### Step 3c: Build the discussion ledger

从对话、PR、focus file 及其所依赖的材料提取每项决定、约束、偏好、被排除的方案及理由、假设和待决问题。逐项核对哪些来源细节会改变实现或验收，将其具体内容分配到 [issue brief](../lib/issue-brief.md) 的对应正文章节；对超出范围的台账条目用一句话说明原因。

Carry forward reviewed choices and evidence where applicable. Apply the [decision rationale](../lib/issue-brief.md#decision-rationale) to choices inherited from the source and choices introduced while drafting. Check commands, configurations, defaults, and acceptance gates for decisions the discussion left implicit. Include the rationale in the body. Route missing grounds that could change design or acceptance to the Decision Board.

Collect open questions and unconfirmed assumptions that would change the design or acceptance into one Decision Board with a recommended answer for each. Ask the user before Step 4 and record the answers as **Decisions**; when the caller is another skill or agent, write a pending draft in Step 4 and return the board to the caller. Keep reversible or empirical assumptions in **Assumptions**.

**Completion criterion**: Every ledger entry has a section or an irrelevance reason, and every design-changing question has an answer or keeps the draft pending.

### Step 4: Draft the issue file

Write the draft to the caller-supplied destination or `.paper-craft/issues/drafts/ISSUE-<slug>.md` under the project root, creating the directory if needed.
The slug should be a short kebab-case summary (e.g., `ISSUE-quartet-timing-instrumentation.md`).

Follow the [issue brief](../lib/issue-brief.md) for sections, writing rules, and the reference index. Place every ledger entry in its assigned section.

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

Review the drafted file against the issue brief (or run `/pc-issue-check <draft-path>` in an interactive session).
审后将最终正文与台账和引用索引核对，再按 issue brief 做冷启动检查。凡需打开引用才能确定的任务要求，先从来源补入正文；来源无法解决的关键问题按 Step 3c 处理，草稿保留待定。
When the issue is ready to be published, use `/pc-issue-file <draft-path>` (or `gh issue create --body-file <draft-path>`).

## Quality Requirements & Completion Criteria

1. **Brief conformance:** Every required section of the issue brief is present, with `None.` where empty.
2. **Ledger coverage:** Every ledger entry appears in its assigned section or carries an irrelevance reason.
3. **Duplicate safety:** Pre-drafting and pre-filing duplicate searches confirm no collision with recent open issues.
4. **Checked draft:** Issue draft saved at the resolved destination and verified for completeness.

## Task Outputs

1. **Issue specification draft:** Saved at the resolved destination.
2. **Summary report:** Trigger source, drafted file path, the discussion ledger with each entry's section or irrelevance reason, and any pending Decision Board.
