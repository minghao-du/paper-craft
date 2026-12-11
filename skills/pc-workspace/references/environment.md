# Assigned execution environment

Before repository operations, resolve one absolute `working_directory` from the task or supplied
environment file. `worktree` names the same directory in existing environment outputs.
For direct invocation, an explicitly selected current checkout is an assignment too.
Before running any project command or modifying files, read `AGENTS.md` (or `CLAUDE.md` if absent)
in the assigned checkout together with any project or compute policy documents it references,
and strictly follow their execution boundaries and environment rules.
Before executing project code remotely, prepare and bind a
[remote run workspace](remote-delivery.md#prepare-and-bind-the-run).

**When to run `packages/workspace/src/cli.ts verify`:**
- **Orchestrated Task Input Envelope:** When launched from a kernel-prepared Task Input Envelope, `dispatch` has already resolved `EnvironmentIntent` and prepared/validated `environment.working_directory`; skip redundant `verify` calls and bind directly to the envelope's `environment`.
- **Manual / direct invocation (or recovery without an envelope):** Run the workspace helper's read-only verification before work. Use `clean` when the task requires a clean checkout and `allow-dirty` when its scope includes uncommitted or new files.

```bash
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/cli.ts verify --repo-dir "<absolute-checkout-root>" --cleanliness clean
```

Add `--repository <owner/repo>`, `--base-remote <remote>`, `--branch <name>` or `--detached`,
and `--commit <full-sha>` when assigned (or pass `--input-envelope "<envelope-path>"` during manual envelope recovery). The helper checks the checkout root, base remote identity,
branch or detached HEAD, and any expected full SHA. It uses the assigned or configured base remote
when available, then prefers `upstream` in fork checkouts, `origin`, or the sole configured remote.
Record the returned checkout, repository, branch, and commit. On failure, return the expected and
observed values to the caller for preparation or reconciliation.

Bind the agent's launch directory when the platform supports it. Use an explicit working directory for
each command or an explicit `cd "<absolute-path>" && ...` in that command, and resolve file operations
against the assigned root. A directory change in one command or another agent does not set subsequent
execution context. Use `git -C` and explicit GitHub repository selection where appropriate.

Any nested agent receives the same directory, repository, branch, relevant revision, and task-specific
working-tree scope. Apply this contract recursively. Return requests for a different environment to the
caller before dispatching work there. Record the actual environment and refreshed HEAD on completion.

Resolve one fixed research entry shared across checkouts from project guidance. Pass required artifact
locations as absolute local paths or host-qualified remote paths. When `.paper-craft/workspace-config.json`
configures `shared_paths`, `pc-workspace` links those git-ignored paths from the primary checkout into
new or reused worktrees; use `environment.primary_checkout` (when supplied) to locate unlinked read-only
assets in the primary checkout. Preserve the unique research home and retained artifacts independently of
disposable code worktrees. If preparation reports `skipped_absent` for an environment this task needs,
resolve it in the primary checkout on the authorized compute host and re-run preparation before use.
Confirm a recovered shared environment is usable on its host before launching work that depends on it.
Assigned external result files authorize writes at their exact paths.

## Artifact handoff

Resolve prior outputs from supplied delivery receipts' `artifact_locations`. Use explicit paths to read
inputs at their source when supported. For fixed worktree input paths, use configured `shared_paths`
via `pc-workspace` and route missing mappings through `/pc-config` for review and approval.

### Worker delivery

Before launch, identify the task's required files or output sets and the subset requested locally.
Use an empty, task-owned output directory on the execution host, keeping inputs, environments, and
control scripts outside it.

- **HPC / remote work:** Follow [remote run workspaces and artifact delivery](remote-delivery.md)
  to stage run-owned code, bind output scratch, publish artifacts, and release run resources.
- **Local work:** Verify each required output against the producing task before delivery, and
  publish to the same relative path in the primary checkout using the same physical verification
  rules; workspace cleanup also preserves remaining configured worktree files.

Record absolute local or host-qualified remote destinations in `artifact_locations`, together with
the job/revision, checks, and any approved reuse evidence. A missing result, conflict, or failed
transfer keeps delivery incomplete.

### Independent verification

Use the declared artifact locations, or the caller's explicit paths for manual verification without
receipts. Inspect the durable outputs in place in the named environment. Run engineering checks and
reproduction from the assigned integrated HEAD. For remote checks, prepare a new run through the
[same lifecycle](remote-delivery.md#prepare-and-bind-the-run). Direct new outputs and logs to
independent run-owned scratch and treat delivered evidence as read-only.

### Workspace check

Inspect task outputs on the execution host after both successful and failed jobs. Preserve logs
and partial results. Before releasing any resource, establish ownership, finished writers and
consumers, and the disposition of all material. Retain and report unknown entries, conflicting
destinations and unverified transfers to the user. Report workspace disposition separately from
scientific acceptance. For local worktrees, use the [cleanup protocol](../SKILL.md#5-cleanup-protocol).
