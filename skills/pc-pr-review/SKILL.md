---
name: pc-pr-review
description: Run comprehensive pre-merge quality checklist for current branch's PR
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-pr-review

Authoritative instructions for conducting a comprehensive quality review before merging a pull request.
This skill can be invoked directly by a human or agent with an ordinary task prompt or parameters.
This skill strictly reviews the specified revision, returns structured conclusions and evidence, and does not modify source code, execute automatic rebase/push operations, or schedule next steps.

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

### Step 3: Check for project-specific checklist & detect project type

First check for custom project guidelines:
1. Look for `PRE-MERGE-CHECKLIST.md` in the repo root.
2. If not found, inspect `AGENTS.md` or `CLAUDE.md` for a "Pre-PR Quality Checklist" or "Pre-Merge Checklist" section.
3. If a project-specific checklist is present, apply its PR-specific requirements. A completed `pc-issue-work` task satisfies the implementation quality gates.

Use the following project indicators to select reviews. The clean-code and code-reuse entries apply only to PRs prepared outside `pc-issue-work`:

| Indicator | Project Type | Reviewers / Skills |
|-----------|--------------|-------------------|
| `workflow/**/*.smk` or `Snakefile` | Snakemake pipeline | `pc-pipeline-snakemake` |
| `*.py` files in `src/` or root | Python project | `pc-review-clean-code` + `pc-review-code-reuse` |
| `package.json` | Node.js / TypeScript | `pc-review-clean-code` + `pc-review-code-reuse` |
| `build.zig` or `*.zig` | Zig project | `pc-review-zig` |
| `go.mod` | Go project | `pc-review-clean-code` + `pc-review-code-reuse` |

When both code audits apply, run them in parallel.

### Step 4: Check for large files and transient cruft in diff

Scan changed files for artifacts that should never be committed:
- **Forbidden cruft:** HTML renders from notebooks (`.html`), binary archives (`.zip`, `.tar`, `.gz`, `.pkl`, `.npy`), cache artifacts (`__pycache__/`, `dist/`, `node_modules/`), large datasets (>100KB).
- **Check file sizes:** For each changed blob present at the reviewed commit, pass
  `<commit>:<path>` as a single argument to `git cat-file -s` and flag sizes above 102400 bytes.
  Flag any detected cruft or oversized files as blocking issues.

### Step 5: Standalone quality checks

Only for PRs prepared outside `pc-issue-work`, run the project-configured type, lint, format, and test checks using the project toolchain and checklist commands. Honor `.paper-craft/compute.md` execution boundaries and use remote results for checks required there. Verify successful completion, compliance with the project's mock policy, and individual test runtimes under 120 seconds.

### Step 6: Test assertions

Inspect changed tests for empty or placeholder bodies, trivial assertions, and silently swallowed exceptions.

### Step 7: Conditional domain reviews

- **Scientific Conclusion Skeptic (conditional):**
  Run `pc-skeptic` on benchmark, accuracy, or comparison claims in standalone PRs. For `pc-issue-work` deliveries, audit only claims the PR introduces or expands beyond the implementation.
- **Rendered Notebook Cold Read (conditional):**
  If the PR adds or updates committed `.html` notebook renders:
  Perform a cold read to ensure the stated question and answer are immediately clear from the first screen.
- **Mathematical Documentation (conditional):**
  If the PR implements mathematical, statistical, or algorithmic formulas:
  Verify that mathematical specifications are documented with LaTeX formulas matching the implementation and literature citations.

### Step 8: Synthesize review findings & generate report

Compile findings into a structured report:

```markdown
## Pre-Merge Quality Report

### Review Summary
- Evaluated Commit: `<commit-sha>`
- Base Branch and SHA: `<baseBranch>` at `<baseCommit>`
- Verdict: `<pass | rework | blocked>`

### Quality Checklist
- [x] PR Head and base branch verified
- [x] Worktree clean (git status --short -uall emits zero uncommitted changes/cruft)
- [x] PR Title: descriptive and under 70 characters
- [x] PR Body: squashed summary (no commit logs or chronological round noise)
- [x] No transient cruft or oversized binaries
- [x] Changed tests contain meaningful assertions and surface unexpected errors
- [ ] Standalone quality checks and applicable code audits: `<results, if applicable>`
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
   - Changed tests pass the Step 6 audit. For standalone PRs, Step 5 checks pass.
2. **Rework (`rework`):**
   - Actionable defects, test failures, linter/typecheck errors, PR body commit noise, or architectural violations requiring code changes.
   - Detail the defect list and reproduction steps in `findings`.
3. **Blocked (`blocked`):**
   - Review cannot proceed due to external blockers: merge conflicts with upstream base, missing external dependencies, or unresolvable environment failures.

## Task Outputs

1. **Evaluated Commit and PR Evidence:** The verified head SHA (`reviewed_commit`) and the capture JSON (`prEvidence`) identify the evaluated revisions and PR.
2. **Review Report:** Structured report detailing findings, severity, and verification evidence (`findings`).
3. **Review Verdict:** The verdict (`pass`, `rework`, or `blocked`) with concise summary reported directly to the caller (or posted as a PR review comment via `gh pr review`).

## Resource Lifecycle

The working directory and branch remain intact for the operator, caller, or developer to address findings or proceed to landing.
