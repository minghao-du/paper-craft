---
name: pc-issue-work
description: Implement GitHub issues in an isolated worktree, including formal method evaluation and authorized adoption
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-issue-work

Authoritative instructions for implementing GitHub issue requirements in the designated working directory.
This skill can be invoked directly by a human or agent with an ordinary task prompt.

For a request to adopt a method without a governing issue, use [pc-issue-next](../pc-issue-next/SKILL.md) to draft one. File only with explicit authorization. Resume implementation once the issue exists.

## Task Inputs

Before starting work, ensure the following inputs are available:
1. **Issue context:** Issue number, title, description, and comments from GitHub (`gh issue view <issue> --comments`).
2. **Task brief & objectives:** The specific goals, scope, and instructions provided in the task prompt or assignment.
3. **Environment & working directory:** Prepared absolute working directory, repository identity, feature branch, and base branch. When given a predecessor file, read its environment and verification evidence before starting. Pre-merge rework uses its worktree, branch, base branch, and commit. Post-merge repairs use a fresh assigned worktree and branch from the current base branch. The predecessor provides historical evidence and findings.
4. **Prerequisites & dependencies:** Required external files, weights, datasets, environment variables, or upstream build artifacts.
5. **Rework context (conditional):** If addressing review findings or repair feedback, inspect predecessor findings, previous HEAD SHA, and original constraints.
6. **Interrupted work:** Read the designated `inputs.parameters.resume_receipt` (or the explicitly designated work receipt for a direct invocation) before any new execution. Reconcile [job handoff](#job-handoff) even if you stop in Step 0 or 1. Other receipts supply reference evidence only.

## Implementation Method

### Step 0: Validate the assigned environment

Follow [the environment contract](../pc-workspace/references/environment.md).
Require a prepared feature worktree before implementation.
- **Orchestrated Task Input Envelope:** When launched from a kernel-prepared Task Input Envelope, the lifecycle kernel has already resolved `EnvironmentIntent` and validated the workspace; skip redundant `packages/workspace/src/cli.ts verify` calls and bind directly to `environment.working_directory`.
- **Manual / direct invocation:** Prepare the worktree first with [pc-workspace](../pc-workspace/SKILL.md) and run `packages/workspace/src/cli.ts verify` to validate the assigned repository, branch, expected HEAD, and clean working tree.

Preserve conflicts and return expected and observed values to the caller.
Keep the worktree for review and rework, and record the validated environment before editing.
At **any** `blocked` or `failed` exit, including early stops, complete the [workspace check](../pc-workspace/references/environment.md#workspace-check) and [issue work handoff](../pc-workspace/references/environment.md#issue-work-handoff). Report the original blocker and any separate obstacle to safe handoff.

### Step 1: Input and prerequisite verification

For experiments, apply [experiment execution](../lib/experiment-execution.md) from prerequisite checks through delivery. Identify the [required checks](../lib/project-quality.md#check-the-engineering-requirements) for this issue and resolve their execution routes, including remote tests. Verify all external prerequisites for this delivery before modifying any files.

Before project execution, follow [the runtime contract](../pc-workspace/references/runtime.md).
Report missing dependencies for primary maintenance. Do not install them in the feature worktree.

#### External dependency verification
Inspect the issue requirements for required external inputs — trained models, weights, data tables, or external files.
- When `.paper-craft/compute.md` or configured `compute` settings exist (resolve via `packages/workspace/src/config-cli.ts compute resolve`), use the resolved backend (`remote_workspace`, `environment_paths`), `.paper-craft/compute.md` policy, and project guidance to determine where each input is consumed and its expected path. Otherwise, use the environment and paths specified in the issue.
- Follow the [artifact handoff](../pc-workspace/references/environment.md#artifact-handoff) for prior outputs.
- When a launch depends on an upstream probe, compare its evidence with current compute policy and issue constraints. Identify verified conditions, known incompatibilities and gaps. Treat missing required probe deliverables as blocked prerequisites. For incomplete historical receipts, recover details from project entry points, configuration or durable logs and flag remaining gaps for preflight.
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

For an issue evaluating or comparing analysis methods, apply [method evaluation](references/method-evaluation.md). For an authorized change to the official method, apply [method adoption](references/method-adoption.md) from the decision check through activation and readback. Evaluation alone grants no deployment authority. Keep private probe files outside issue work.

### Step 2: Implementation via TDD red-green loop

- Work inside the validated assigned worktree from Step 0. After Steps 1 and 1b, before editing or claiming zero diff, resolve any [saved issue work](../pc-workspace/references/environment.md#issue-work-handoff) against the current requirements. Include restored changes in testing and review.
- Apply the [test budget](../pc-test-budget/SKILL.md) before adding or changing tests. For behavior that warrants a test, follow the TDD red-green loop:
  1. Write failing tests first at public seams.
  2. Implement minimal code to pass the tests.
  3. Refactor while keeping tests passing.
- Apply the [project quality policy](../lib/project-quality.md) to the intended delivery. Run the [source layout preflight](../lib/project-quality.md#snakemake-source-layout) before remote tests, smoke or production and retain all applicable engineering checks for review. For a failed pipeline, follow incremental recovery before rerunning a DAG.

### Step 3: In-flight execution and passive-first waiting

Before a production launch or retry, bind paths and environments for the current run. Use the same launcher and argument construction for preflight and execution wherever possible. Use the selected platform skill for scheduling, monitoring and recovery. Check the final invocation, effective profile and worker environment against current policy, binding issue decisions and [applicable evidence](../lib/project-quality.md#reuse-evidence-and-report-gaps). Correct stale examples within implementer latitude. Use the smallest authorized checks that cover remaining differences and gaps. Return `blocked` before launch if any required condition remains unresolved.

Run independent checks and commands as soon as their inputs are ready. Wait directly for simple commands when no other work is ready. A tool wait timeout leaves the workload outcome unknown.

For detached jobs:

1. **Track.** Verify submission immediately. Keep one monitor per job. A delegating caller awaits the original worker through the [host adapter](../lib/agent-platform.md). Transfer monitoring only through an authorized [job handoff](#job-handoff) after the original worker is verified terminal and its report accepted.
2. **Plan the next check** using [progress and risk](../lib/experiment-execution.md#plan-and-monitor) and the platform's polling limits. Space checks out during stable queueing or long healthy stages. Shorten waits near transitions, expected finishes, hard limits or on signs of trouble. Before waiting, save one current JSON snapshot per job outside the Git worktree with issue, work unit, job ID or PID, host, working directory, status and accounting commands, success probe, log and expected output paths, state, progress, estimate and basis, last observation and absolute next-check time with time zone.
3. **Wait and observe.** When ready work is exhausted, use [one passive wait](references/passive-wait.md) across jobs until the earliest check or specific completion event. Batch checks for due or signaled jobs. Read new logs or a bounded tail. Update each checked snapshot and recompute the wait. Unrelated wakes leave deadlines intact. On unrecoverable loss of access or inability to wait, record the handoff and return `blocked` with the recovery action.
4. **Recover.** Verify terminal status and exit code for each required unit through the platform. A launcher exit or disappearing job alone leaves success unverified. If accounting lags, schedule a diagnostic check. On confirmed failure, inspect accounting and logs, repair within scope, and resume only affected work. Verify prior termination before resubmitting and update the snapshot. Return `blocked` or `failed` for unresolved blockers or unrecoverable failures.

For remote/HPC runs, validate and publish completed outputs through [remote artifact delivery](../pc-workspace/references/remote-delivery.md). For [verification-only runs](../pc-workspace/references/remote-delivery.md#verification-only-runs), declare a required log or report unless the verified reuse procedure applies.

#### Job handoff

On every `blocked` or `failed` exit, account for all submitted and inherited jobs in the assigned Markdown receipt. For each job, give the work unit, host, job ID or PID, last confirmed state and remaining action. For remote jobs, link the original allocation record and any delivery evidence. Cite verified terminal evidence for finished jobs. For every unresolved job, freeze its latest valid snapshot and link its absolute path. Explicitly record when no jobs remain outstanding. Carry unchanged snapshot paths directly into each subsequent handoff, even on early exits. Write updates to a new file so earlier receipts retain their evidence.

On resumption, read each linked snapshot and match it to the receipt, issue, work unit and execution environment. Inherit each active job’s identity, absolute next-check time and progress unchanged. A handoff triggers no probe or submission. Verify the prior outcome before considering a retry. Follow Step 3 for due checks and platform verification. For verified failures, follow Step 3 recovery. For verified success, resume outstanding validation and delivery from the original outputs.

For missing, conflicting or incomplete historical records, reconcile durable submission and platform evidence under the same probe rules. If you cannot establish ownership, identify every job or determine its next safe action, return `blocked` with the known facts, gaps and recovery action. Never infer that a job needs submission from missing evidence.

### Step 4: Subagent self-review and repair

1. Fix the scope from the merge-base with the assigned base branch through the working tree, including committed, staged, unstaged and new issue files. Include repairs made during remote runs and the producing code, results and claims used in the final delivery, even with zero diff.
2. Read and apply the [shared review policy](../lib/project-quality.md#assign-independent-judgments). Require independent engineering review of code, including unchanged code used for formal runs, and independent scientific review of each computational conclusion produced or relied on. Check prior reviews for coverage and obtain any missing reviews. Wait for all reviewers, resolve evidence gaps with each original reviewer and release them after consuming their results. If required review cannot complete, preserve the work and report `blocked` with the gap and recovery action.
3. Own all repairs. Reconcile findings against the requirements, fix confirmed defects and justify dismissals. Apply the [evidence reuse and re-review rules](../lib/project-quality.md#reuse-evidence-and-report-gaps) through the final revision.

### Step 5: Pre-commit quality gates, workspace check, and commit

Before creating the final delivery commit, pass all applicable project quality gates and maintain zero transient artifacts in git history:
1. **Pre-commit quality gates:** Reconcile the final tree against the project policy. Fill any gaps left by Steps 2 and 4 before staging.
2. **Workspace check:** Complete the [workspace check](../pc-workspace/references/environment.md#workspace-check) before staging.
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

6. **Delivery evidence:** Verify [source layout](../lib/project-quality.md#snakemake-source-layout) against the final committed revision before reporting completion, including direct invocations. Repeat affected verification after repairs.

## Quality Requirements & Completion Criteria

A task is complete only when all criteria are met:
1. **Functional verification:** Map each required behavioral check to passing evidence for the final tree in the receipt. Document any [permitted deferrals](../lib/project-quality.md#check-the-engineering-requirements) separately. Repair failures and rerun affected checks before reporting success.
2. **Static verification:** Every applicable static gate passes for the final tree.
3. **Test budget:** Changed tests meet the project quality policy.
4. **External compute gate (conditional):**
   - Record `external_compute: "none"` in the receipt and full `result` only when the delivery requires and uses no external jobs. Remote tests and audits count even for code-only changes. For reused remote results, cite the original job and delivery evidence.
   - Before completing Step 4, committing or reporting success, verify every required remote job succeeded with its exit status, every required artifact was delivered or verified for reuse at the durable root, and post-run checks passed there. Follow Step 3 and report the structured delivery evidence below.
5. **Workspace check:** Complete Step 5, remove disposable outputs eligible for immediate removal and confirm a clean worktree including staged and untracked files. For direct invocation, [finish the handoff](../pc-workspace/references/environment.md#issue-work-handoff) after verified delivery.
6. **Self-review:** Step 4 is complete for the delivered changes, with evidence for required reviews and any skeptic skip.

## Task Outputs

For orchestrated work, follow the [execution report contract](../pc-orchestrator/SKILL.md#execution-report-contract). The fields below belong in the full JSON report. For large reports, write it to the assigned path and return the four-field summary with `result.report_path` and key conclusions. Preserve every job and its complete delivery evidence in the file.

1. **Git delivery:** Report the full verified feature HEAD. When the acceptance criteria are met using existing code, preserve that HEAD. For a zero-diff handoff, refresh the assigned base from its verified remote, resolve its full commit SHA, confirm a clean worktree (including untracked files), and compare the two pinned revisions with `git diff --quiet --no-ext-diff --ignore-submodules=none <base-sha>...<work-sha> --`. Record `no_change_base: "<base-sha>"` in the full result only on a successful empty comparison. Include the repository, branch, comparison, and the evidence satisfying each acceptance criterion in the receipt. Exit status 1 indicates changes for PR delivery. Diagnose any other nonzero status before reporting the result.
2. **Verification evidence:** For a successful implementation delivery, report:
   - Full verified Git SHA in `commit`
   - `result.self_review` must contain both dimensions for the final commit, including zero-diff work. Follow the [shared rules and examples](../lib/project-quality.md#delivery-review-evidence).
     - `engineering.mode` is `independent` or `inline` (pure text exception). `scientific.mode` is `independent` or `not_applicable` (no computational conclusion produced or relied on).
     - Each `independent` review requires `reviewer_id` and `verdict: "pass"`. Use distinct reviewers. For reuse, retain the original reviewer ID and verdict and supply both `reused_from` and `reuse_reason`.
     - Each exception contains only `mode` and a nonempty `reason`.
   - `quality_gates`: `"passed"` unless the [committed source layout gate](../lib/project-quality.md#snakemake-source-layout) applies. Then return `{"status":"passed","layout_report":"<absolute JSON path>"}` after `layout-gate` accepts the report for its selected trees. A `--source-only` preflight cannot satisfy delivery.
   - `research_state_impact`: `"required"` | `"none"` and `research_impact_reason` (explaining whether new scientific findings, experimental outcomes, or research decisions require updating `research-state/`)
   - `external_compute`: `"none"` only as allowed by the external compute gate above, or one job object / nonempty list covering every required job, including verification. Each job object carries `status: "completed"`, string `job_id` (the scheduler ID or host-qualified process identifier), successful `exit_code` (`0` / `"0"` / `"0:0"`), job-level `provenance` (how this job produced the outputs or verified permitted reuse), and `artifact_delivery` set verbatim to the [structured delivery receipt](../pc-workspace/references/remote-delivery.md#artifactdeliveryreceipt-json-contract) returned by `deliver-artifacts.py`. Job-level `checked_artifacts` is optional when already in `artifact_delivery`; do not duplicate `checked_artifacts` or add `provenance` inside `artifact_delivery`.
   Do NOT hand-list `changed_paths` in the full `result` JSON — the kernel collects touched Git paths deterministically from Git. Keep supporting gate outputs (including pipeline verification tier L1/L2/L3 when applicable), reviews, repairs, finding dispositions, and any skeptic skip reason in the receipt. Report actual blockers or scope decisions through their normal outcomes.
3. **Summary:** Concise report of implementation details and verification evidence.
4. **Environment:** `repository` (`owner/repo`), absolute `working_directory` / `worktree`, `branch`, `baseBranch`, and final verified `commit` SHA. Refresh `commit` after implementation so the next worker can validate the delivered HEAD. Include this context in any assigned result file, including blocked or rework results when available.
5. **Deliverable locations:** Complete [worker delivery](../pc-workspace/references/environment.md#worker-delivery) for required non-Git deliverables and report `artifact_locations` with verification evidence.
6. **Launch handoff (only when validating a launch for downstream use):** Record the exact invocation of the tested project entry point or durable launcher in the receipt. If neither exists, provide the complete parameterized command. Preserve argument order, route, working directory, profile, overrides and environment bindings. Show how to resolve run-specific values and omit secrets. Distinguish verified coverage from untested differences and carry forward still-applicable findings from prior attempts, including incompatible options and why they failed. Flag lasting project constraints for [compute policy review](../pc-config/SKILL.md) before treating them as policy.
7. **Blocked or failed exits (issue work handoff):** On `blocked` or `failed` exits with task-owned uncommitted or untracked changes safe for Git, include `"workspace_handoff": {"owned_paths": ["<repo-relative-path>", ...]}` in the full `result` (per [issue work handoff](../pc-workspace/references/environment.md#issue-work-handoff)) so the kernel can suspend them cleanly for retry; omit it if any change is unsafe, disputed, or in use and report what needs resolution.
