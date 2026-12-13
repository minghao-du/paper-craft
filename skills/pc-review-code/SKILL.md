---
name: pc-review-code
description: Review code for behavioral regressions, broken contracts, missed reuse, and ineffective tests. Use for code review or a focused reuse audit.
---

# /pc-review-code

Review read-only. Follow project guidance, including `.paper-craft/compute.md` when present. Use supplied check results as context. Leave running quality gates and reporting their diagnostics to the caller. A semantic review covers risks that remain even when automated checks pass. Scientific claims belong to [pc-skeptic](../pc-skeptic/SKILL.md).

## Establish scope

Honor the requested checkout, revision range, files and review focus. For a committed change, inspect the specified revisions independently of local edits. For a working tree, include staged, unstaged and new untracked source files alongside any requested branch diff. Without an explicit target, start with pending changes. If the target is empty or ambiguous, identify the missing scope before issuing a verdict.

## Trace consequences

Read the requirements and relevant project contracts. Account for every in-scope change, including deletions. Follow affected callers, implementations and tests far enough to answer the applicable questions.

- **Behavior** — Which supported input or previous use would produce the wrong observable result? Check boundary cases and compatibility with existing data.
- **Contracts** — Do producers and consumers agree on defaults, identifiers, ordering, units, dimensions and missing values? For example, a positional join can assign measurements to the wrong samples after sorting.
- **Reuse** — Search for the existing owner of each changed rule or transformation. Compare semantics before recommending reuse. Show how independent copies diverge or force coordinated changes to preserve one invariant.
- **Failure handling** — Can invalid inputs, partial writes or retries silently corrupt output or leave subsequent runs inconsistent?
- **Tests** — For each changed test and consequential behavior, identify a realistic regression and the assertion that would catch it. Check whether mocks bypass the changed path, expected values repeat the production calculation, or swallowed errors let a broken implementation pass.

## Report

Group findings by cause, highest impact first. Give the changed `file:line`, severity (`Critical` or `Improvement`), triggering condition or concrete maintenance risk, consequence and proposed fix. For reuse findings, also cite the existing owner at `file:line` or `file:function`. Omit style preferences, mechanical rule violations and speculation.

If coverage is incomplete, name the unreviewed scope and what is needed to finish. For a complete review with zero findings, return only:

```text
Reviewed: <scope>
Verdict: pass
```
