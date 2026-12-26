---
name: pc-pr-land
description: Create or update PR, invoke pre-merge review, verify target HEAD commit, and land guarded merge
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-pr-land

Authoritative instructions for managing pull request delivery: creating or updating the PR, enforcing PR hygiene and pre-merge checks (invoking `pc-pr-review` for manual/unreviewed branches), verifying target HEAD commit, and executing guarded squash merge.
This skill can be invoked directly by a human or agent with an ordinary task prompt.

## Task Responsibilities

`pc-pr-land` is responsible for:
1. Creating or updating the PR on GitHub for the designated feature branch with a clean squashed title (`<= 72` chars, non-WIP) and body (`## Summary`, `## Test plan`, `Refs #<issue>` without auto-closing keywords).
2. For orchestrated branches with current quality gates and kernel-supplied review evidence, running `packages/pr-evidence/src/cli.ts` `capture` + `land --enforce-hygiene` directly.
3. For manual or unreviewed branches: invoking `pc-pr-review` to evaluate the PR head commit before landing.
4. If hygiene checks, merge gates, or review findings indicate defects or require changes, returning structured `rework_needed` findings without taking over implementation.
5. Note: `pc-pr-land` does NOT reclaim or delete worktrees; workspace lifecycle is managed by the orchestrator kernel on `finish` or manually via [pc-workspace](../pc-workspace/SKILL.md).

## Task Inputs

1. **Branch & Base branch:** Feature branch name (`branch`) and base branch to merge into (`baseBranch`, defaults to the repository default branch).
2. **Issue context:** Issue number and association references (e.g. `Refs #<issue>`). Issue closure follows acceptance verification.
3. **Repository & working directory:** Target repository (`repository`, `owner/repo`), absolute `worktree`, feature/base branches, and delivered `commit` SHA. Read these from a supplied predecessor file. Direct invocation may supply them in the task prompt.
4. **Prior review (optional):** Passing verdict and the original `prEvidence` JSON from `pc-pr-review`. A prior SHA alone requires a new review.
5. **Fork context (when applicable):** Base Git remote, head repository, and the Git remote that publishes to it.

## Verification & Landing Method

### Step 0: Validate the delivered environment

Follow [the environment contract](../pc-workspace/references/environment.md) in the assigned
absolute checkout. Validate the repository, branch, clean working tree, and delivered commit
before publishing. For direct invocation, resolve a missing commit from local HEAD and a missing
base branch from the destination repository’s default. Select the base and publish remotes for
the assigned repositories. Use explicit repository and PR identifiers in GitHub commands.

### Step 1: Create or update pull request

Find PRs for the branch in the destination repository, including completed PRs:

```bash
gh pr list --repo "<repository>" --head "<branch>" --state all \
  --json number,url,state,headRefName,headRepository,headRepositoryOwner,headRefOid,baseRefName
```

Select the unique PR for the base branch, head branch, and head repository, including the fork
owner. An ambiguous or conflicting match requires reconciliation. For an existing merged PR,
run the [evidence helper’s `readback`](../pc-pr-review/references/pr-evidence.md) against the
delivered commit and the selected identity. Report a confirmed merge as landed with the observed merge commit.
A closed, unmerged PR is blocked.

Publish the verified branch to its assigned push remote:

```bash
git push --set-upstream "<push remote>" "<branch>"
```

If publishing fails, preserve the checkout and report the conflict. Any history rewrite requires
explicit task authorization and `--force-with-lease`. Prepare a clean squashed PR title
(`<= 72` chars, descriptive, no `WIP`) and body file outside the checkout with real newlines:
- `## Summary` (1–3 concise bullets explaining *what* and *why*)
- `## Test plan` (concrete verification gates/commands run)
- `Refs #<issue>` (without auto-closing keywords such as `Closes`/`Fixes`, because acceptance verification owns issue closure)

If no PR exists, create it with the destination repository, explicit base, and head branch (qualifying the head with fork owner when applicable):

```bash
gh pr create --repo "<repository>" --base "<baseBranch>" --head "<branch or owner:branch>" \
  --title "<concise title <= 72 chars>" --body-file "<absolute PR body file>"
```

If an open PR already exists, update its title/body (`gh pr edit`) when needed so it stays clean and squashed.

### Step 2: Pre-merge gate (Orchestrated vs Manual/Unreviewed)

Derive the [required checks and permitted deferrals](../lib/project-quality.md#check-the-engineering-requirements) from the project policy, delivered changes and any linked issue. Match each required check to [passing evidence](../lib/project-quality.md#reuse-evidence-and-report-gaps) for the delivered HEAD, scope and claims. Verify the prerequisite and plan for each deferral. Missing results or unsupported deferrals require review through `pc-pr-review` even when review and layout previously passed. On both paths, preserve the assigned HEAD and PR identity checks and resolve all evidence gaps before Step 3.

- **Orchestrated branch with current evidence** (the assigned envelope supplies `inputs.parameters.review_evidence` for the delivered HEAD and the predecessor covers the current scope, claims and quality gates):
  Save that object verbatim to a separate absolute JSON file outside the checkout. Never reconstruct it from the receipt or an old `self_review` string. Run [`capture` from the pull request evidence helper](../pc-pr-review/references/pr-evidence.md) to save the capture JSON outside the checkout, then proceed directly to Step 3 with `land --enforce-hygiene`.
- **Manual branch or missing, incomplete or stale review evidence**:
  Invoke `pc-pr-review` with execution bound to the same absolute `working_directory` / `worktree`, supplying the repository, base remote, base branch, numbered PR, head repository, branch, and delivered commit as the expected evaluated SHA.
  - Require a `pass` verdict and its original `prEvidence` capture for the same PR, base and head. Reuse a supplied passing review only when it includes that evidence and still covers the delivery. Save the original capture for verification and readback, and `{"verdict":"pass","prEvidence":<original capture object>}` as a separate review evidence file. Use absolute JSON paths outside the checkout.
  - A missing envelope projection (including legacy runs), conflicting evidence or changed claims require this path. If the landing helper rejects review evidence, obtain the missing independent review before another merge attempt. Never synthesize a passing verdict from a capture.

#### Handling review or hygiene findings
- If `pc-pr-review` verdict is **`rework`** or `land` returns **`rework_needed`**:
  - **Do NOT attempt to implement code fixes.**
  - Extract the review/hygiene findings, defect list, and evaluated commit SHA.
  - Return outcome `rework_needed` with:
    - `merged: false`
    - `findings`: structured review/hygiene findings and defect items
    - `evaluatedCommit`: evaluated HEAD commit SHA
    - `prNumber` and `prUrl`
- If review verdict or helper outcome is **`blocked`**:
  - Return outcome `blocked` with blocker explanation and `merged: false`.

### Step 3: Land the verified PR

On both paths, verify the [integration layout decision](../lib/project-quality.md#snakemake-source-layout) against the fetched live base and delivered HEAD. Reuse a matching report from the receipt or review. Recover missing evidence before merging and pass `--layout-report "<absolute path>"` to `land` when applicable. A blocking finding returns `rework_needed`. If the base moves, refresh evidence for the new comparison.

Run the [landing command](../pc-pr-review/references/pr-evidence.md) in the assigned checkout with
`--review <capture path>`, `--review-evidence <review evidence path>`, destination repository, numbered PR, assigned identity flags, `--issue <number>`
for an assigned issue, and `--enforce-hygiene` for orchestrated branches to enforce PR title and squashed body checks.
Every merge attempt verifies a clean worktree and rechecks file sizes and forbidden cruft against current project policy, including after a manual `pass`. Preserve `appliedBlobExceptions` from the helper in the landing report. Invalid policy blocks the attempt. Use the helper’s
JSON result even on a nonzero exit. Report `landed` only with the observed merge commit, return
`rework_needed` on hygiene/check defects, and report the reason on `blocked`. An open or queued PR
remains pending. If readback is unavailable after a merge attempt, resume with read-only `readback` first.
Each subsequent authorized landing attempt revalidates the required checks and hygiene gate.

## Quality Requirements & Completion Criteria

1. **When landed:**
   - File checks and review gate passed (`land --enforce-hygiene` on orchestrated branches, or `pc-pr-review` `pass` on manual/unreviewed branches).
   - Real-time PR HEAD matched evaluated commit SHA.
   - Guarded squash merge succeeded on GitHub with verified `mergedCommit` SHA.
   - `merged` is `true`.
2. **When rework needed:**
   - Review findings or defects identified.
   - Implementation is NOT modified by `pc-pr-land`.
   - Complete findings, evaluated commit SHA, and PR context returned with `merged: false`.

## Task Outputs

When review or delivery detects HEAD drift, preserve the delivered `commit` and record the observed local/remote SHAs with the findings. Rework must reconcile the mismatch explicitly.

Every result includes the available environment fields (`repository`, absolute `working_directory` / `worktree`, `branch`, `baseBranch`, `commit`). Persist them with review findings in any assigned result file so the next worker can resume directly. Keep the implementation commit separate from `mergedCommit`.

For a landed delivery with required non-Git deliverables, reference the supplying work receipt and carry its durable `artifact_locations` into the landing receipt.

1. **Landed outcome (`landed`):**
   - `prNumber`: PR number
   - `prUrl`: PR URL
   - `merged`: `true`
   - `mergedCommit`: Merge commit SHA
   - `summary`: Landing summary
2. **Rework needed outcome (`rework_needed`):**
   - `prNumber`: PR number
   - `prUrl`: PR URL
   - Include the observed merge state when available.
   - `findings`: Review findings and defect details
   - `evaluatedCommit`: Evaluated commit SHA
   - `summary`: Reason rework is required
3. **Blocked outcome (`blocked`):**
   - Report the observed merge state. Preserve `mergeState: "unknown"` when the merge attempt could not be reconciled.
   - `summary`: Blocker explanation
