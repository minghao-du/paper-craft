---
name: pc-issue-work
description: Implement GitHub issue requirements in an isolated worktree, follow TDD and code standards, and deliver verified changes
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-issue-work

Authoritative instructions for implementing GitHub issue requirements in the designated working directory.
This skill can be invoked directly by a human or agent with an ordinary task prompt.

## Task Inputs

Before starting work, ensure the following inputs are available:
1. **Issue context:** Issue number, title, description, and comments from GitHub (`gh issue view <issue> --comments`).
2. **Task brief & objectives:** The specific goals, scope, and instructions provided in the task prompt or assignment.
3. **Environment & working directory:** Prepared absolute working directory, repository identity, feature branch, and base branch. When given a predecessor file, read its environment and verification evidence before starting. Pre-merge rework uses its worktree, branch, base branch, and commit. Post-merge repairs use a fresh assigned worktree and branch from the current base branch. The predecessor provides historical evidence and findings.
4. **Prerequisites & dependencies:** Required external files, weights, datasets, environment variables, or upstream build artifacts.
5. **Rework context (conditional):** If addressing review findings or repair feedback, inspect predecessor findings, previous HEAD SHA, and original constraints.

## Implementation Method

### Step 0: Validate the assigned environment

Follow [the environment contract](../pc-workspace/references/environment.md).
Require a prepared feature worktree before implementation.
- **Orchestrated Task Input Envelope:** When launched from a kernel-prepared Task Input Envelope, the lifecycle kernel has already resolved `EnvironmentIntent` and validated the workspace; skip redundant `packages/workspace/src/cli.ts verify` calls and bind directly to `environment.working_directory`.
- **Manual / direct invocation:** Prepare the worktree first with [pc-workspace](../pc-workspace/SKILL.md) and run `packages/workspace/src/cli.ts verify` to validate the assigned repository, branch, expected HEAD, and clean working tree.

Preserve conflicts and return expected and observed values to the caller.
Keep the worktree for review and rework, and record the validated environment before editing.

### Step 1: Input and prerequisite verification

Verify that all external prerequisite dependencies and requirements are satisfied before modifying any files.

#### External dependency verification
Inspect the issue requirements for required external inputs — trained models, weights, data tables, or external files.
- When `.paper-craft/compute.md` exists, read it to resolve where each input is consumed and its expected path. Otherwise, use the environment and paths specified in the issue.
- Follow the [artifact handoff](../pc-workspace/references/environment.md#artifact-handoff) for prior outputs.
- Verify each prerequisite file exists and is readable in that environment.
- Resolve [worker delivery](../pc-workspace/references/environment.md#worker-delivery) destinations and prepare for the [workspace check](../pc-workspace/references/environment.md#workspace-check) before running commands that write files.
- For tasks requiring HPC or remote computation, follow [remote run workspaces and artifact delivery](../pc-workspace/references/remote-delivery.md). Before submission, stage the complete run-owned code, bind the job to that allocation, and prepare the artifact declaration.

#### Halt protocol for missing prerequisites
When any prerequisite input is missing, inaccessible, or has an unresolved mapping:
1. **Halt immediately** before modifying files.
2. Never guess missing values, fabricate mock data, or launch unapproved long-running recalculations.
3. Emit the standardized 3-part interactive halt notification:

```markdown
Prerequisite input verification is blocked; the task cannot proceed:
- Input file, consuming environment, expected path, and blocker: `<file, environment, path, missing / inaccessible / unresolved mapping>`
- Dependent operation: `<evaluation script or verification step that requires this file>`
- Action needed: `<provide the file, restore access, or clarify the environment and path; describe the proposed substitute or regeneration plan and request authorization if needed>`
```

4. Report `blocked` outcome with blocker details.

### Step 1b: Issue decisions are binding

The issue's **Decisions** and **Constraints & preferences** bind the implementation; rejected alternatives stay rejected.
- Overturning a Decision or violating a Constraint: return `blocked` naming the item and the reason.
- A choice within **Implementer latitude**: proceed and record it in the receipt (for the PR body).
- An **Assumption** proven false: return `blocked` when it affects acceptance; otherwise record it in the receipt (for the PR body) and proceed.

Record a user's mid-implementation clarification in the receipt (for the PR body). Rewrite the issue body through `/pc-issue-file` update only when a user directly states a new scope or acceptance criterion in the current session, writing the final state without history; when the caller is another skill or agent, return `blocked` and leave the issue update to the caller.

### Step 2: Implementation via TDD red-green loop

- Work inside the validated assigned worktree from Step 0.
- Follow the TDD red-green loop:
  1. Write failing tests first at public seams.
  2. Implement minimal code to pass the tests.
  3. Refactor while keeping tests passing.
- Keep individual test execution well within the project budget (under 120 seconds).
- Ensure all project-configured quality gates pass using the project's local environment (`.venv/bin/`, `uv run`, `node_modules/.bin/`) and honoring `.paper-craft/compute.md`:
  - Static type checks (e.g. `npm run typecheck`, `pyright`, `mypy`)
  - Linting and formatting (e.g. `npm run lint`, `ruff check`, `cargo clippy`)
  - Automated test suite (e.g. `npm test`, `pytest`, `cargo test`)
- When pipeline or Snakemake files (`workflow/`, `Snakefile`, `*.smk`, `config/*.yaml`, `config/schema.json`, `config/profiles/`) are touched, apply the L1 / L2 / L3 change-surface verification tiers in [Snakemake smoke validation](../pc-pipeline-snakemake/references/smoke.md#change-surface-verification-tiers-l1--l2--l3) (escalating upward whenever uncertain, and recording the chosen tier + rationale) and follow incremental recovery before rerunning failed DAGs.

### Step 3: In-flight execution and passive-first waiting

Apply these universal principles to all local and remote computation, training, experiments, test suites, background tasks, and interactive commands:

1. **Maximize synchronous wait before backgrounding (Prevent pseudo-backgrounding):**
   When executing interactive commands expected to finish within normal command timeframes (builds, unit tests, remote probes, git/ssh operations, data transfers), always configure the execution tool's wait timeout to the maximum supported synchronous duration before allowing backgrounding. Never allow a short command (e.g. 10–30s) to prematurely drop into an asynchronous background handle due to an unnecessarily tight timeout.

2. **Passive-first waiting:**
   - Use native completion events or command wait handles when they can observe the exact operation. A host's subagent completion notifications only cover subagents, so a detached job such as a SLURM submission may still require timed checks.
   - Persist the monitoring snapshot below before waiting on a detached job. If a snapshot or predecessor receipt identifies an active job, recover that job and its deadline before considering another submission.
   - Where the host offers a one-shot timer (for example Antigravity `schedule`), arm it for the next check and suspend in the same conversation. Where the host offers only in-turn waits (for example Codex's native sleep or a command wait handle), keep the turn active and wait in bounded slices of up to 60 seconds or the tool's lower limit. Each slice stays within the same absolute next-check deadline. Use a wait handle only if it either observes the exact operation or waits without issuing another status probe. A short slice or unrelated wake-up does not trigger a fresh probe.
   - If no available mechanism can observe the job or wait to its next check, or access is irrecoverably lost, return `blocked` with the monitoring snapshot and the action needed to resume. A job that is submitted, pending, queued, or running cannot count as completed.

3. **Strict zero busy-probing invariants:**
   - **Zero consecutive status calls:** An agent MUST NEVER invoke task-inspection tools, process-checking commands (`ps`, status checks), or log-tailing commands in consecutive turns without an intervening external trigger or an elapsed backoff deadline.
   - **Early returns do not reset deadlines:** If an execution wait handle or status query returns before the scheduled deadline without a definitive terminal state, the agent MUST immediately re-suspend without initiating speculative diagnostic probes.
   - **Log silence is not a stall:** Log silence alone is insufficient evidence of a hang. Progress checks must only fetch bounded tails (<= 20 lines) and never dump full buffers into context.

4. **Tracking, adaptive backoff ladder, and mid-run failure recovery:**
   - Retain exact job ID or PID, execution environment, logs, and completion probe. Distinguish pending, running, failed, and successfully completed states. The success probe must return zero only on verified success. For SLURM, track queue wait and execution separately, and confirm terminal state and exit code through accounting (`sacct`) when a job leaves the queue.
   - Estimate remaining runtime from comparable runs, input size, or measured progress, and mark uncertain estimates. Keep one current monitoring snapshot outside the git worktree with job identity, execution host, status and accounting commands, log and expected output paths, state, progress, estimate, basis, check count, current interval, and absolute next-check time. Resume the exact job and deadline from this snapshot after interruption.
   - Check submission immediately. While queued, start with a 2-minute interval and back off on unchanged healthy queue state. On observing execution start or restart, reset to a 2-minute interval. After healthy running checks, advance through 5, 10, and 20 minutes, then double the interval up to a **12-hour maximum**. Advance only one step per check. Use a 2–5 minute diagnostic interval for a confirmed slowdown or query failure.
   - If a healthy job has a reliable estimated finish before the next routine check, schedule one check at that estimated finish, with at least 2 minutes between timed checks. Keep the current backoff step in the snapshot. If the job is still running when the estimate expires, resume the normal backoff schedule unless fresh progress supports a new finish estimate.
   - At each elapsed deadline, batch a compact status/progress check and read only new log content or a bounded tail. Update the snapshot and return to passive waiting while healthy.
   - **Mid-run failure recovery:** If a check reveals a terminal job failure (`FAILED`, `TIMEOUT`, `OUT_OF_MEMORY`, or non-zero exit code), inspect accounting and a bounded log tail (`<= 20` lines) in this same conversation and worktree. If the failure stems from a recoverable code, path, or resource configuration defect, repair it, resubmit, update the monitoring snapshot, and resume timer-backed waiting. Return `blocked` or `failed` to the caller only for unrecoverable failures or external hard blockers (missing inputs, permissions, or exhausted quota).
5. **Remote/HPC completion and artifact handoff:** Remote/HPC completion requires both (a) verified terminal job or process success with its exit status (for example, Slurm `COMPLETED` with exit code `0:0`) and (b) publishing outputs from the task-owned `scratch` to the durable remote project root via `deliver-artifacts.py` per [remote artifact delivery](../pc-workspace/references/remote-delivery.md) before Step 4/5 completes. Never leave `checked_artifacts` in scratch or report `artifact_delivery` as a free-text string.

### Step 4: Subagent self-review and repair

After implementation and verification finish, complete self-review before the final commit and delivery.

1. Fix the review scope to the issue's full changes from the merge-base with `origin/<baseBranch>`, including committed, staged, unstaged, and new issue files.
2. **Code, workflow, schema, or test changes (subagent review required):** Whenever ANY executable code, workflow rule, schema, or test file changes:
   - Give each reviewer the same absolute working directory, repository, branch, base SHA, current HEAD, changed-file list, issue requirements, and verification evidence. Bind its execution to that directory under the environment contract and keep the reviewed files unchanged while reviewers run.
   - Use the [current session's native subagent tools](../lib/agent-platform.md) to launch **1 independent read-only review subagent** instructed to read and follow [pc-review-clean-code](../pc-review-clean-code/SKILL.md) and then [pc-review-code-reuse](../pc-review-code-reuse/SKILL.md), returning findings and evidence separately for each skill. Resolve skill paths relative to this skill's real installation directory and pass their absolute paths.
   - When the task produces or relies on computational research conclusions, launch a separate read-only subagent in parallel to follow [pc-skeptic](../pc-skeptic/SKILL.md), with the exact claims and supporting artifacts or logs. Otherwise skip `pc-skeptic` and record that no computational research conclusion requires audit.
   - Require each subagent to cover the supplied working-tree scope, including uncommitted and new files, and return findings and evidence for every assigned skill. The implementation agent owns all repairs.
   - Record `self_review: "completed"` in compact `result` once required reviews and repairs pass.
3. **Pure documentation/static-text changes (`inline_docs_only`):** Strictly ONLY when 100% of changed files are pure documentation, comments, or static text (zero executable code, workflow rules, schemas, or test files), you may perform an inline self-review instead of launching a review subagent, verify doc/lint gates (e.g. `pnpm docs:check`), and report `self_review: "inline_docs_only"` with the explicit scope rationale in the receipt.
4. Wait for every required review. Resolve missing review evidence with the original reviewer and release completed reviewers when their results have been consumed. Reconcile findings against the issue scope and repository guidance, fix confirmed defects, and record a reason for dismissed findings or optional suggestions. Re-run configured quality gates after repairs.
5. **Post-repair re-review rule:** After fixes, launch a fresh read-only subagent for affected skills (`pc-review-clean-code`, `pc-review-code-reuse`, or separate `pc-skeptic`) whenever logic, control-flow, or contracts changed. Mechanical naming or constant tweaks with green quality gates may be cleared directly by the worker with explicit rationale in the receipt. Retain unaffected review results with a reason.
6. If a required subagent cannot run, fails, or lacks necessary evidence, preserve completed work and report a blocked outcome with the missing review or evidence and recovery action. Resume the outstanding reviews before declaring completion.

### Step 5: Pre-commit quality gates, workspace check, and commit

Before creating the final delivery commit, pass all applicable project quality gates and maintain zero transient artifacts in git history:
1. **Pre-commit quality gates:** Inspect `PRE-MERGE-CHECKLIST.md` in the repo root, or the `Pre-PR Quality Checklist` / `Pre-Merge Checklist` section in `AGENTS.md` / `CLAUDE.md`, together with `.paper-craft/compute.md` when present. For each required check, reuse its latest passing result from Step 2 or Step 4 when its inputs, command, and required execution environment still match. Run checks with missing, failed, or stale results using the project's declared toolchain in the environment required by `.paper-craft/compute.md` when present. Resolve every failure in scope before staging.
2. **Workspace check:** Complete the [workspace check](../pc-workspace/references/environment.md#workspace-check) before staging. Apply it before reporting a failed or blocked execution as well.
3. **Selective staging:** Stage modified or new source, test, and doc files explicitly using single-file or multi-file explicit paths:
   ```bash
   git add -- <file1> <file2> ...
   ```
   Never use indiscriminate staging commands (`git add .`, `git add -A`, or `git commit -a`).
4. **Pre-commit cached diff audit:** Before creating any commit, audit the staged cache:
   ```bash
   git diff --cached --name-only
   ```
   Inspect all staged paths against forbidden transient patterns (`output/*`, `results/*`, `*.joblib`, `*.pt`, `*.tsv`, `*.csv`, `*.png`). If any forbidden path is staged, unstage it immediately (`git reset HEAD <file>`).
5. **Commit:** Commit only verified source code, tests, and documentation using conventional commit messages.

## Quality Requirements & Completion Criteria

A task is complete only when all criteria are met:
1. **Functional verification:** All new and existing tests pass cleanly.
2. **Static verification:** Configured static analysis, formatting, and lint gates (including any `PRE-MERGE-CHECKLIST.md` or `AGENTS.md`/`CLAUDE.md` pre-merge checklist) pass cleanly after the final Step 4 repair.
3. **Test budget:** All individual tests execute within 120 seconds.
4. **External compute gate (conditional):**
   - **Pure-code / local tasks (no external or HPC jobs required):** Explicitly record `external_compute: "none"` in the receipt and compact `result` (and skip `pc-skeptic` with reason per Step 4).
   - **Tasks requiring HPC or remote computation:** Reporting `execution_status: "succeeded"` or creating the final delivery commit while any required job is `submitted`, `pending`, or `running` is strictly forbidden. Remote/HPC completion requires both (a) verified terminal job or process success with its exit status (for example, Slurm `COMPLETED` with exit code `0:0`) and (b) publishing outputs from the task-owned `scratch` to the durable remote project root via `deliver-artifacts.py` per [remote artifact delivery](../pc-workspace/references/remote-delivery.md) (never leaving `checked_artifacts` in scratch or reporting `artifact_delivery` as a free-text string), with verified output artifacts on the durable root and passing post-run validation checks before Step 4 and Step 5 complete.
5. **Workspace check:** Complete Step 5 and leave the worktree free of unstaged changes and disposable outputs eligible for immediate removal.
6. **Self-review:** Step 4 is complete for the delivered changes, with evidence for required reviews and any skeptic skip.

## Task Outputs

1. **Git delivery:** Report the full verified feature HEAD. When the acceptance criteria are met using existing code, preserve that HEAD. For a zero-diff handoff, refresh the assigned base from its verified remote, resolve its full commit SHA, confirm a clean worktree (including untracked files), and compare the two pinned revisions with `git diff --quiet --no-ext-diff --ignore-submodules=none <base-sha>...<work-sha> --`. Record `no_change_base: "<base-sha>"` in the compact result only on a successful empty comparison. Include the repository, branch, comparison, and the evidence satisfying each acceptance criterion in the receipt. Exit status 1 indicates changes for PR delivery. Diagnose any other nonzero status before reporting the result.
2. **Verification evidence:** For a successful implementation delivery, report:
   - Full verified Git SHA in `commit`
   - `self_review`: `"completed"` (when any code/workflow/schema/test file changed) or `"inline_docs_only"` (strictly for 100% pure documentation/comment/static-text changes)
   - `quality_gates`: `"passed"` (or a summary object with `status: "passed"`)
   - `research_state_impact`: `"required"` | `"none"` and `research_impact_reason` (explaining whether new scientific findings, experimental outcomes, or research decisions require updating `research-state/`)
   - `external_compute`: `"none"` for local work, or one job object / nonempty list covering every required job. Each job object carries `status: "completed"`, string `job_id` (the scheduler ID or host-qualified process identifier), successful `exit_code` (`0` / `"0"` / `"0:0"`), job-level `provenance` (how this job produced the outputs or verified permitted reuse), and `artifact_delivery` set verbatim to the structured JSON object returned by `deliver-artifacts.py` (`{ outcome: "delivered", project_root, verified_files, checked_artifacts }`, per [remote artifact delivery](../pc-workspace/references/remote-delivery.md)). Job-level `checked_artifacts` is optional when already in `artifact_delivery`; do not duplicate `checked_artifacts` or add `provenance` inside `artifact_delivery`.
   Do NOT hand-list `changed_paths` in compact `result` JSON — the kernel collects touched Git paths deterministically from Git. Keep supporting gate outputs (including pipeline verification tier L1/L2/L3 when applicable), reviews, repairs, finding dispositions, and any skeptic skip reason in the receipt. Report actual blockers or scope decisions through their normal outcomes.
3. **Summary:** Concise report of implementation details and verification evidence.
4. **Environment:** `repository` (`owner/repo`), absolute `working_directory` / `worktree`, `branch`, `baseBranch`, and final verified `commit` SHA. Refresh `commit` after implementation so the next worker can validate the delivered HEAD. Include this context in any assigned result file, including blocked or rework results when available.
5. **Deliverable locations:** Complete [worker delivery](../pc-workspace/references/environment.md#worker-delivery) for required non-Git deliverables and report `artifact_locations` with verification evidence.
