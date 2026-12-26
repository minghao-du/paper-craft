---
name: pc-pr-review
description: Run comprehensive pre-merge quality checklist for standalone, external, or unreviewed pull requests
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-pr-review

Review the specified PR revision read-only. Return findings and evidence to the caller. The author owns repairs and the landing operator owns merge actions.

## Working directory

Follow [the environment contract](../pc-workspace/references/environment.md) in the prepared
working directory supplied by the caller. For manual use, select an existing checkout or prepare
one with [pc-workspace](../pc-workspace/SKILL.md) before starting.

## Task Inputs

Before starting the review, ensure the following inputs are available:
1. **PR context / target branch:** PR number, URL, or local feature branch (`gh pr view` or `git branch --show-current`).
2. **Base branch and repository:** Supply the assigned GitHub repository and any expected base branch. Use the PR’s live base when the caller leaves the branch open. Supply the base remote and head repository when reviewing from a fork.
3. **Evaluated commit SHA (optional):** Target commit SHA to review (when dispatched with a specific evaluated revision, the live PR head must match it).
4. **Repository & working directory:** The git checkout / worktree of the PR.
5. **Review focus & acceptance criteria:** Specific issue requirements, acceptance criteria, or prior review feedback to verify against.

## Review Method & Professional Verification Steps

### Step 1: Base branch, PR HEAD & worktree hygiene verification

Resolve a branch or PR URL to a single numbered PR in the assigned GitHub repository. Run
[`capture` from the pull request evidence helper](references/pr-evidence.md), passing the expected
revision when assigned. Keep its JSON as `prEvidence` in the review result. A mismatch in the
assigned checkout or PR identity requires reconciliation before review. Unavailable GitHub
evidence blocks review.

Fetch the recorded base branch from the selected base remote and verify `FETCH_HEAD` equals the
captured `baseCommit`. Review the diff between those exact revisions:

```bash
git diff "<baseCommit>...<commit>" --name-only
```

Use that same range for all changed-file checks. Run `capture` again at handoff and compare its
PR identity and local head with the initial capture. If they changed, return the drift with the
original and observed values. Record the base SHA used for the review diff.

### Step 2: PR metadata audit (Title & Squashed Body)

Fetch PR title and body:
```bash
gh pr view "<prNumber>" --repo "<repository>" --json title,body
```

1. **Evaluate PR title:**
   - Descriptive and concise (under ~70 characters).
   - Describes *what* changed, not *how*.
   - Avoids vague markers like "WIP", branch names, or issue numbers alone.

2. **Evaluate PR body (squashed summary vs historical noise):**
   Evaluate whether the body reads as a clean, coherent summary or as noisy commit history:
   - **Signs of bad (historical/unsquashed) body:**
     - Starts with commit message bullet lists (`* commit message` or `- commit message`).
     - Contains a sequence of past-tense actions reading like a git log.
     - Scattered "Co-Authored-By", "fix typo", "address review", or "WIP" entries.
     - Accumulates one section per review round (e.g. "Reviewer follow-up: ...", "Update:", "History") instead of presenting current truth.
     - Empty or just whitespace.
   - **Signs of good (squashed summary) body:**
     - Has a `## Summary` section with 1-3 bullet points explaining *what* and *why*.
     - Provides enough context for a reader who knows the project but hasn't seen the issue.
     - Has a clear `## Test plan` section.
     - Follows `PROSE-DISCIPLINE.md` and `EVIDENCE-DISCIPLINE.md`.
     - First sentence of each section describes the diff. Where the branch departs from the issue spec, that deviation is stated explicitly.

   Flag unsquashed commit logs or noisy revision history as review defects.

### Step 3: Establish the delivery scope

Resolve the [project quality policy](../lib/project-quality.md#resolve-the-policy) for the captured diff and any claims in the PR or linked issue. Apply the project's additional PR requirements. Include every affected language and any project-specific specialist reviews.

### Step 4: Check for large files and transient cruft in diff

Save the original capture JSON outside the checkout. Run [`hygiene --files-only --review "<absolute capture JSON path>"`](references/pr-evidence.md) against those exact revisions. The helper reads the current project limits from the primary checkout. A size exception cannot authorize forbidden cruft.
Return `rework` for file defects and `blocked` if the configuration or comparison cannot be verified. Include `defects` and `appliedBlobExceptions` in the review report, including exceptions on a passing review.

### Step 5: Quality checks and independent review

Apply the [shared assessment](../lib/project-quality.md#check-the-engineering-requirements) through its evidence and reporting steps. Require a current [source layout decision](../lib/project-quality.md#snakemake-source-layout) in integration mode. Return the applicable report path with the verdict. As an independent reviewer, cover the captured revision and declared use. Report any missing checks, incomplete review or stale evidence that could not be resolved.

### Step 6: PR-specific domain reviews

- **Rendered Notebook Cold Read (conditional):**
  If the PR adds or updates committed `.html` notebook renders:
  Perform a cold read to ensure the stated question and answer are immediately clear from the first screen.
- **Mathematical Documentation (conditional):**
  If the PR implements mathematical, statistical, or algorithmic formulas:
  Verify that mathematical specifications are documented with LaTeX formulas matching the implementation and literature citations.

### Step 7: Synthesize review findings & generate report

Mark only verified items complete. Include scope, purpose and evidence with the results.

```markdown
## Pre-Merge Quality Report

### Review Summary
- Evaluated Commit: `<commit-sha>`
- Base Branch and SHA: `<baseBranch>` at `<baseCommit>`
- Verdict: `<pass | rework | blocked>`

### Quality Checklist
- [ ] PR Head and base branch verified
- [ ] Worktree clean (git status --short -uall emits zero uncommitted changes/cruft)
- [ ] PR Title: descriptive and under 70 characters
- [ ] PR Body: squashed summary (no commit logs or chronological round noise)
- [ ] File checks passed and any applied size exceptions recorded
- [ ] Source layout decision and report path or inapplicability reason
- [ ] Quality checks and applicable code audits: `<results>`
- [ ] Domain-specific audits: `<result or skipped>`

### Findings & Action Items
1. `<Item 1 with file:line reference and severity: blocking vs advisory>`
2. `<Item 2>`
```

## Quality Requirements & Decision Criteria

1. **Pass (`pass`):**
   - All acceptance criteria are satisfied.
   - Worktree is clean and PR metadata (title and squashed body) meets standards.
   - All applicable reviews are free of blocking defects.
   - Zero transient cruft or unauthorized large files.
   - All applicable Step 5 checks and reviews have current passing evidence.
2. **Rework (`rework`):**
   - Actionable defects, test failures, linter/typecheck errors, PR body commit noise, or architectural violations requiring code changes.
   - Detail the defect list and reproduction steps in `findings`.
3. **Blocked (`blocked`):**
   - Review cannot proceed due to external blockers: merge conflicts with upstream base, missing external dependencies, or unresolvable environment failures.

## Task Outputs

1. **Evaluated Commit and PR Evidence:** The verified head SHA (`reviewed_commit`) and the capture JSON (`prEvidence`) identify the evaluated revisions and PR.
2. **Review Report:** Structured report detailing findings, severity, and verification evidence (`findings`).
3. **Review Verdict:** Return `verdict` (`pass`, `rework`, or `blocked`) and the original `prEvidence` together to the caller for guarded landing. Include a concise summary and preserve the reviewed base and head identity.

## Resource Lifecycle

The working directory and branch remain intact for the operator, caller, or developer to address findings or proceed to landing.
