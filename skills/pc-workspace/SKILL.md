---
name: pc-workspace
description: Prepare, validate, reuse, or clean up local Git workspaces and isolated remote run directories. Deploy and maintain managed Pixi runtimes. Suspend and resume interrupted issue work.
allowed-tools: Bash, Read, Write, Glob, Grep
---

# /pc-workspace

Manage Git working directories for implementation, review, integrated verification, and manual use.
`pc-workspace` follows the **Kernel-Wrapper Pattern**: deterministic workspace operations are implemented in `packages/workspace` (`packages/workspace/src/cli.ts` for workspace lifecycle and `packages/workspace/src/config-cli.ts` for configuration, compute resolution, and remote planning, requiring Node.js >= 22), while this document serves as the cognitive wrapper for manual/standalone CLI invocations, constrained-environment fallbacks, and recovery.

**Orchestrated vs Manual Boundary:**
- **Orchestrated workflow runs (`pc-orchestrator` v2.0.0):** The lifecycle kernel automatically resolves each cognitive stage's `EnvironmentIntent` inside `dispatch` (calling `packages/workspace` preparation/validation directly before launch) and executes checkpointed `cleanup` inside `resolve --decision finish`. Separate `workspace_prepare` and `workspace_cleanup` LLM stages are not dispatched, and specialists launched from a kernel-prepared Task Input Envelope skip redundant `verify` calls.
- **Manual / standalone / fallback use:** Invoke `packages/workspace/src/cli.ts` (`prepare`, `verify`, `handoff`, `cleanup`, `runtime`) and `packages/workspace/src/config-cli.ts` (`init`, `show`, `validate`, `audit`, `artifact-policy`, `compute resolve`, `compute local-check`, `compute run-local`, `compute set`, `remote-plan`) directly when working outside an orchestrated workflow, debugging/recovering retained resources, running configuration/hygiene audits, resolving compute routes, running authorized local managed Pixi tasks, planning remote runs, or running in a constrained environment.

Prepared means that Git repository identity, absolute path, branch, revision, and required cleanliness are verified. Consuming tasks check compute access and data and request [shared project runtimes](references/runtime.md) for managed Pixi execution. Use this same procedure for manual environment maintenance, acquisition, release and recovery. Git preparation never installs dependencies. For Git-free hosts use [portable runtime deployment and diagnosis](references/runtime-deployment.md) for setup, upgrades and helper binding.
To check an existing assignment, use [read-only verification](references/environment.md).
For interrupted implementation, use the [issue work handoff](references/environment.md#issue-work-handoff) on the assigned feature worktree. It returns workspace status separately from the task receipt.
For remote execution, follow [remote run workspaces and artifact delivery](references/remote-delivery.md)
from allocation through release. Use the configured platform skill for remote operations and job facts.

---

## 1. Envelope & Programmatic Invocation

When `packages/workspace/src/cli.ts` is invoked with a Task Input Envelope file (`<receipt_root>/<step>-input.json`) for manual envelope preparation or cleanup recovery:

### Standard Envelope Invocation
Run the CLI helper with the assigned input envelope:

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts prepare --input-envelope "<envelope_path>"
```

### Automated Kernel Actions
Cleanup envelopes (`cleanup --input-envelope`) route to §5 before preparation.

When invoked with `prepare --input-envelope`, the CLI automatically:
1. Loads and parses the input envelope (`schema_version: "1.0"`).
2. Extracts source checkout (`environment.working_directory`, falling back to `environment.primary_checkout` when resolving detached/branch worktrees), base branch (`environment.base_branch`), issue identity (`task.current_issue_id` or `task.root_issue_id`), branch (`environment.branch`), integrated revision (`environment.commit`), explicit worktree target (`inputs.parameters.worktree` if specified), and receipt path (`contract.receipt_path`).
3. Validates source repository cleanliness, resolves default base branch from GitHub facts, and checks branch ref formats.
4. Prepares or reuses the target worktree, enforces primary-only runtime environment hygiene (rejecting local `.venv`/`.conda`/`.pixi`/`renv` in worktrees and cross-worktree editable `.pth` leakage in primary environments), and materializes configured git-ignored `shared_paths` and `output_paths`:
   - When `environment.branch` is `null` (or omitted) and `environment.commit` is present, prepares a detached verification worktree pinned to `environment.commit`, preserving `task.current_issue_id` / `task.root_issue_id` as receipt audit metadata rather than treating them as a feature-branch target. Detached worktrees symlink runtime-environment `shared_paths`, materialize `output_paths` and non-env `shared_paths` as instance-scoped read-only projections (without locking `primary_checkout`), and reserve `./scratch/` for disposable temporary outputs and logs.
   - Otherwise prepares or reuses `<resolved-container>/issue-<number>` (or explicit `inputs.parameters.worktree`), treating co-present `environment.branch` + `environment.commit` as `expected_head`. Feature worktrees create live symlinks for `output_paths` (auto-creating missing primary-checkout directories) and symlink pre-existing `shared_paths` from the primary checkout.
5. Writes the standard Markdown receipt file to `contract.receipt_path` adhering to the unified receipt contract.
6. Emits the compact JSON report to stdout.

When the CLI emits a compact JSON report referencing `receipt_path` (on exit `0` `succeeded`, or exit `1` `blocked` due to a precondition check rather than missing runtime), capture and return that stdout JSON verbatim to the Orchestrator immediately. Keep the CLI-generated Markdown receipt at `contract.receipt_path` and its JSON `summary` verbatim—do not read `contract.receipt_path`, translate or rewrite it for project `AGENTS.md` language rules, or run extra manual Git/filesystem verification commands. Only invoke §3/§4 when the CLI itself cannot run or fails envelope/argument validation before producing a receipt.

---

## 2. Compact Report & Receipt Contract

### Compact Report (stdout)
The kernel emits a machine-parseable JSON object:

```json
{
  "execution_status": "succeeded",
  "result": {
    "repository": "owner/repo",
    "working_directory": "/path/to/worktree",
    "worktree": "/path/to/worktree",
    "branch": "issue-12",
    "baseBranch": "main",
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "created": true,
    "outcome": "prepared"
  },
  "receipt_path": "/path/to/receipts/01-workspace-prepare-receipt.md",
  "summary": "Prepared feature worktree for issue 12 at /path/to/worktree"
}
```

- **`succeeded`**: Environment prepared or verified cleanly; receipt written.
- **`blocked`**: Preconditions unmet (e.g. uncommitted dirty files in source or target, missing predecessor commit, conflicting active branch checkout).
- **`failed`**: Unrecoverable Git or environment error (corrupted envelope, invalid repository remote).

### Markdown Receipt (`contract.receipt_path`)
When `--receipt-path` or `--input-envelope` writes a receipt file, the kernel writes:
- Metadata header: `root_issue_id`, `current_issue_id`, `task_type` (`prepare` or `cleanup`), `execution_status`.
- `## Compact Report`: JSON report block.
- `## Artifacts`: `working_directory`, `repository`, `worktree`, `baseBranch`, `branch`, `commit`.
- `## Verification`: Creation/reuse status, Git status checks, and repository identity verification.
- `## Task Result`: Operational summary and worktree registration details.
- `## Current State and Feedback`: Cleanliness confirmation and any non-fatal diagnostics.
- `## Recovery and Budgets`: Origin stage and execution attempt details.

---

## 3. Direct / CLI Flag Invocation (Manual & Backward Compatibility)

When invoked manually without an envelope, the CLI accepts explicit arguments:

```bash
PC_WORKSPACE="node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts"

# Feature worktree by issue number
$PC_WORKSPACE prepare --repo-dir "<checkout>" --issue <number> [--receipt-path "<path>"] [--base-remote <remote>] [--delivery-target <target>] [--worktree-container <dir>]

# Feature worktree by explicit branch and destination
$PC_WORKSPACE prepare --repo-dir "<checkout>" --branch "<branch>" --worktree "<absolute-path>" [--base "<base>"]

# Rework requiring verified predecessor HEAD
$PC_WORKSPACE prepare --repo-dir "<checkout>" --issue <number> --expected-head "<delivered-commit>"

# Integrated verification (detached HEAD pinned to full commit SHA)
git -C "<checkout>" fetch origin "+refs/heads/<base>:refs/remotes/origin/<base>"
$PC_WORKSPACE prepare --repo-dir "<checkout>" --base "<base>" --worktree "<absolute-path>" --commit "<full-sha>" [--receipt-path "<path>"]

$PC_WORKSPACE runtime run --repo-dir "<checkout>" --task <name> [--environment <env>]

# Configuration, audit, compute, remote-plan, and artifact policy subcommands
PC_CONFIG="node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/config-cli.ts"
$PC_CONFIG init --repo-dir "<checkout>" [--defaults | --config-json '<json>' --force --prune-unknown]
$PC_CONFIG show --repo-dir "<checkout>"
$PC_CONFIG validate --repo-dir "<checkout>"
$PC_CONFIG audit --repo-dir "<checkout>"
$PC_CONFIG artifact-policy --repo-dir "<checkout>"
$PC_CONFIG compute resolve [--route cpu|gpu] --repo-dir "<checkout>"
$PC_CONFIG compute local-check --command "<cmd>" --repo-dir "<checkout>"
$PC_CONFIG compute local-check --runtime pixi --task <name> [--environment <env>] --repo-dir "<checkout>"
$PC_CONFIG compute run-local --runtime pixi --task <name> [--environment <env>] [--pixi <abs-path>] --repo-dir "<checkout>"
$PC_CONFIG compute set --file "<json>" --repo-dir "<checkout>"
$PC_CONFIG remote-plan --route <cpu|gpu> --checkout "<checkout>" [--repo-dir "<checkout>"]
```

When `--receipt-path` is provided, a Markdown receipt is generated and a standard compact report is emitted.

---

## 4. Fallback Procedure for Constrained Environments

If CLI execution is blocked by environment constraints (e.g., Node runtime unavailable), the subagent must execute the manual fallback procedure while preserving contract compliance:

1. **Validate Source**:
   ```bash
   git -C "<source-checkout>" status --porcelain --untracked-files=all
   ```
   Halt if uncommitted modifications exist.
2. **Fetch Base Branch**:
   ```bash
   git -C "<source-checkout>" fetch <base_remote> "+refs/heads/<base>:refs/remotes/<base_remote>/<base>"
   ```
3. **Create or Validate Worktree**:
   - *Feature worktree*:
     ```bash
     git -C "<source-checkout>" worktree add -b <branch> "<target-path>" "refs/remotes/<base_remote>/<base>"
     ```
   - *Detached verification worktree*:
     ```bash
     git -C "<source-checkout>" worktree add --detach "<target-path>" "<commit-sha>"
     ```
4. **Verify Target Cleanliness & Identity**:
   ```bash
   git -C "<target-path>" status --porcelain
   git -C "<target-path>" rev-parse HEAD
   ```
5. **Write Markdown Receipt**:
   Write the receipt to `contract.receipt_path` using the template at `contract.receipt_template`.
6. **Return Compact JSON Report**:
   Output the standard compact report `{ execution_status, result, receipt_path, summary }` to the caller.

---

## 5. Cleanup Protocol

`cleanup` authorizes removal of assigned worktrees and delivered task branches with verified issue-tree ownership. Run the cleanup subcommand with the cleanup envelope from the retained persistent checkout.

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts cleanup --input-envelope "<envelope_path>"
```

Return the CLI's stdout compact JSON verbatim once it emits a report referencing `receipt_path`; preserve the CLI-written Markdown receipt and JSON `summary` verbatim without translating, enriching, or running extra Git/filesystem verification commands.

Reconcile creation, delivery, and verification receipts with live registrations and durable artifact locations. Supply the evidenced issue-tree inventory in `inputs.parameters.candidates`. Set `consumers_finished: true` only after all consumers of that resource have finished. Put resources specifically linked to the issue tree with missing or conflicting ownership in `inputs.parameters.unresolved`, with the source and reason. Preserve default/base branches and active resources. Keep receipts and primary `output_paths`/`shared_paths` targets outside disposable candidates.

For task branches, use the final delivered HEAD and PR identity for merged work. For accepted zero-diff work, supply the recorded full `no_change_base` SHA and `ownership_evidence` linking the issue to its accepted work receipt. Omit `pr` for this path. Omit `worktree` for a branch without a worktree. For a historical task branch, supply `ownership_evidence: { root_issue_id, issue, source }` with an in-scope issue and the matching PR or durable delivery receipt as its source.

```json
{
  "kind": "task_branch",
  "worktree": "/absolute/path/to/task-worktree",
  "created": true,
  "consumers_finished": true,
  "branch": "issue-12",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "baseBranch": "main",
  "delivery_target": "owner/repo",
  "base_remote": "origin",
  "push_remote": "origin",
  "pr": 12
}
```

For every detached verification worktree, including one created in the current run, omit `branch`, `created`, and `pr`. Verify that `root_issue_id` matches the cleanup root and that `issue` belongs to that tree. Use a successful preparation/dispatch record recording creation, or a corresponding acceptance receipt that establishes ownership, as `source`. For a reused worktree, trace its ownership to one of these sources. Check that the source ties the in-scope issue to this repository, absolute worktree path, and pinned full SHA. Set `verification_completed: true` only after checking successful verification for that worktree and SHA.

```json
{
  "kind": "detached",
  "worktree": "/absolute/path/to/verification-worktree",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "ownership_evidence": {
    "root_issue_id": 12,
    "issue": 12,
    "source": "/absolute/path/to/preparation-or-acceptance-receipt.md"
  },
  "consumers_finished": true,
  "verification_completed": true
}
```

After verifying ownership, completed consumers, and Git delivery, `cleanup` operates **zero-copy and fail-closed**: it never copies files out of a worktree into the primary checkout. In feature worktrees, configured `output_paths` (`processed`, `results`, `logs`, `research-state`, etc.) and `shared_paths` are already live symlinks targeting primary-checkout assets and are safely unlinked without touching their primary targets. In detached verification worktrees, runtime-environment `shared_paths` symlinks are unlinked and disposable `./scratch/` entries plus instance-scoped read-only projection directories and manifests are removed after verifying projection integrity. Recognized `cleanable_ignored` caches are deleted. Before removal, `cleanup` also enforces primary-only runtime environment hygiene (rejecting local `.venv`/`.conda`/`.pixi`/`renv` directories in worktrees and cross-worktree editable `.pth` / `__editable__*.py` leakage into primary environments). Any tracked modification, unexpected untracked or non-cleanable ignored file, `_ignore/` presence, tampered read-only projection, or environment hygiene violation retains the worktree and reports the exact blocker reason for user resolution. For remote run directories follow
[release run resources](references/remote-delivery.md#release-run-resources).

For an accepted zero-diff task, cleanup verifies an empty PR diff against the recorded base and confirms that base is reachable from the fetched delivery branch. If the cited receipt also establishes that this task pushed the branch, include its `owner/repo` in `ownership_evidence.pushed_repository`. Cleanup retains an existing remote branch until its repository and exact SHA match the evidenced push.

For PR deliveries, feature cleanup requires live PR state `MERGED`, matching head branch/SHA and base, plus the PR merge commit in the fetched delivery base. This supports squash merges. Both remote identities must match the PR base and head repositories, including fork delivery.

Delete the remote branch with an exact-SHA lease, remove the worktree without force, then compare-and-delete the local ref at its delivered SHA. Retain changed, active, unmerged, or conflicting resources and report why. Already absent resources permit retry after partial cleanup.

The compact result and durable cleanup receipt contain `removed_paths` (worktree paths removed or verified already absent), `retained_paths` (path and reason), `removed_branches` (branch, scope, and remote where applicable), and `retained_branches` (branch and reason). Partial progress remains visible in these lists. The result `outcome` is `cleaned` only when both retained lists are empty; otherwise it is `incomplete`. Successful execution with retained resources does not mean workflow completion. Retry outstanding resources after rechecking live state. Invalid cleanup inputs report `blocked`.
