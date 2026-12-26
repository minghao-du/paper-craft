# Shared project runtimes

Use this procedure for managed Pixi projects, including direct work, verification and
remote runs. For existing projects with a different toolchain keep the project's
documented runner and environment policy. Reading source, preparing Git worktrees
and reviewing receipts alone require no project runtime.

## Responsibility and scope

- `/pc-config` owns the project's dependency declarations and tasks. The authorized
  maintainer updates them in the primary checkout on the configured base branch.
  Each execution host installs its own environments. Never copy a Mac installation to HPC.
- Workspace owns compatibility and active use. Obtain a runtime for the assigned code
  before execution. A prepared checkout, a matching Git branch or a working interpreter
  alone cannot establish compatibility.
- The platform supplies job IDs and status. The caller retains the runtime until every
  consumer ends, even across dispatches. Git cleanup never releases a runtime.
  Report blocked operations to the caller with the checkout, host, environment and
  reason. The orchestrator decides when to resume.

Set `PRIMARY` to the host's maintenance root, `CODE` to the assigned checkout
and `NAME` to the requested environment (normally `default`). Follow the host's
approved platform procedure. For Git-free execution use the
[portable runtime](runtime-deployment.md) and supply `--primary "$PRIMARY"`
once on **every** invocation, including maintenance and release. Stop if the
helper or authorized route is missing. Never bypass acquisition.

For a source installation set `PC_ROOT` to the local Paper Craft root with
its installed dependencies and use Node.js 22+ and the host's Pixi.

```bash
pc_project_runtime() {
  node --import "$PC_ROOT/node_modules/tsx/dist/loader.mjs" \
    "$PC_ROOT/packages/workspace/src/cli.ts" runtime "$@"
}
```

## Prepare or update

One maintenance window covers **all** environments sharing a primary root.
Before first use or migration stop submissions through older helpers and unmanaged
entry points. Reconcile queued jobs, active workers and users with their owners
and the platform, including work that predates consumer records. The helper
cannot intercept manual edits, unmanaged package commands or old launchers.
Keep the primary runtime state private to the operator account.

1. Run `begin` once. Save its returned `maintenance` UUID as `ID` in private
   durable controls. This closes ordinary admission and returns immediately.
   Existing consumers can still release. Wait outside the command for every
   consumer to finish. If ownership or status is unknown, keep admissions closed.

   ```bash
   pc_project_runtime begin --repo-dir "$PRIMARY"
   ```

2. Enter exclusive maintenance. If any environment has users, wait and retry
   `enter` with the same ID. Never force a release. Only after successful entry
   may the authorized maintainer change declarations or activation settings,
   including through a base update or remote synchronization. Automatic workspace
   sync skips changes to the manifest or lock during maintenance.

   ```bash
   pc_project_runtime enter --repo-dir "$PRIMARY" --maintenance "$ID"
   ```

3. Prepare `pixi.toml` and `pixi.lock` together under repository delivery rules
   (e.g. `pixi add --no-install`). Avoid editable installs of checkout code.
   Run the managed install for each required environment. Any outstanding
   acceptance consumer blocks all installations. On failure repair the cause
   and repeat the managed install within this window.

   ```bash
   pc_project_runtime install --repo-dir "$PRIMARY" --maintenance "$ID" --environment "$NAME"
   ```

4. For each installed environment acquire a registered acceptance consumer
   using the owner ID. Follow [use and release](#use-and-release) from step 2
   with the returned manifest and separate consumer token. Run the project's
   acceptance checks against the assigned code. Resolve modules from that
   directory, including `src` where needed. Release after all workers finish,
   even on failure. Keep admissions closed on failed or incomplete checks.

   ```bash
   pc_project_runtime acquire --repo-dir "$CODE" --maintenance "$ID" --environment "$NAME"
   ```

5. Run `end` only to attest that all acceptance checks passed. It requires
   acquisition after each managed install and zero remaining consumers.
   It does not infer probe success from release. Never put `end` in a cleanup trap.

   ```bash
   pc_project_runtime end --repo-dir "$PRIMARY" --maintenance "$ID"
   ```

Keep `/.pixi` ignored. Omit both `.pixi` and `.pixi/envs` from `shared_paths` and `cleanable_ignored`.
Pixi checks the installation prefix and can reject symlinked environments as relocated.
Use the authorized manifest path from acquisition to select the original prefix.

## Use and release

For **synchronous named tasks** on local or portable remote hosts, `runtime run` wraps `acquire` → `same_manifest` fail-closed check → `--as-is` primary-manifest execution → guaranteed `release` atomically (policy-agnostic, with zero dependency on `compute-config.ts` or `workspace-config.json`):

```bash
pc_project_runtime run --repo-dir "$CODE" --task <name> [--environment "$NAME"]
```

For workstation callers operating under `.paper-craft/workspace-config.json` compute boundaries, check authorization and execute via `packages/workspace/src/config-cli.ts`:

```bash
node --import "$PC_ROOT/node_modules/tsx/dist/loader.mjs" \
  "$PC_ROOT/packages/workspace/src/config-cli.ts" compute local-check --runtime pixi --task <name> [--environment "$NAME"] --repo-dir "$CODE"
node --import "$PC_ROOT/node_modules/tsx/dist/loader.mjs" \
  "$PC_ROOT/packages/workspace/src/config-cli.ts" compute run-local --runtime pixi --task <name> [--environment "$NAME"] [--pixi <abs-path>] --repo-dir "$CODE"
```

For **queued or long-lived jobs**, manage acquisition and release explicitly:

1. From the assigned code root, acquire each required environment before its first
   use or job submission. Keep the returned token in private, durable run controls
   outside the checkout. Associate it with the run and job IDs for recovery. Record
   the code revision, host, environment, platform and lock digest in the work log.

   ```bash
   pc_project_runtime acquire --repo-dir "$CODE" --environment "$NAME"
   ```

2. Only on success, set `MANIFEST` to the returned `manifest_path` on that host. Use
   this path solely to select the runtime. Launch from `"$CODE"` and keep the
   authorized task, arguments and scope. For example, if `check` is permitted:

   ```bash
   cd "$CODE" && pixi run --as-is --manifest-path "$MANIFEST" -e "$NAME" check
   ```

   Use named tasks only when `same_manifest` is true and executable tasks (including
   dependencies) start with `cd "$INIT_CWD" &&` to run against assigned code.
   Otherwise, if the exact executable is approved and preserves the assigned task's
   semantics, use `pixi run --as-is --manifest-path "$MANIFEST" -e "$NAME" -x <executable> ...`
   from `"$CODE"`. Block if task, activation or source bindings would change.
   Keep nested commands and rule launchers in the bound environment. Verify actual
   interpreter and module paths before scaling up. Never install in a consumer.
3. After **all** consumers end, including failed commands, release each acquired
   environment with its own returned token. Preserve the task's original outcome.

   ```bash
   pc_project_runtime release --repo-dir "$CODE" --environment "$NAME" --token "$TOKEN"
   ```

On conflict, never run against a different lock silently. A feature branch can resume
after authorized base synchronization and renewed checkout validation. Keep detached
acceptance pinned to its assigned SHA. Return a blocker when the required environment
is unavailable. Do not update its checkout, switch to a newer revision or install there.

## Remote execution and recovery

Follow [remote staging](remote-delivery.md#prepare-and-bind-the-run). For Git-free
execution set `PRIMARY` to the backend's durable project root and `CODE` to staged
`run_root/code`. Use the [deployed helper](runtime-deployment.md). Maintenance uses the approved base manifest and lock at the durable root.
Run against staged code with the returned backend manifest. Keep both paths
available to queued jobs. At acquisition record SHA-256 digests of the approved
owner manifest and its sibling lock in private controls. Recheck both at job start
(including retries) and verify the staged inputs still match the submission.
For a named task additionally compare the current owner manifest with the staged
manifest. Abort on any drift or missing evidence and report a runtime conflict.
Never modify the durable project from staged code.

Keep the token from before submission through queueing, running, retries and child
jobs. A launcher exit, interrupted agent or cancellation request alone does not prove
completion. On interruption, recover the token and reconcile all consumers with the
platform. If submission definitely failed before any job started, release immediately.
On uncertain status or ownership retain the token and controls and return a blocker.
After confirmed termination release before removing run controls. If the original
code directory is gone, recover from the same maintenance root, environment and host
using the original token.

The per-operation gate `.pixi/pc-runtime.busy` serializes individual commands.
No operation holds it while waiting for consumers to drain. If interrupted,
have the operator reconcile processes, jobs and
`.pixi/pc-runtime/<environment>/users/<token>` records before clearing a
confirmed stale gate. Never delete active records.

The version 1 window in `.pixi/pc-runtime-maintenance.json` survives shell
exit and gate removal. Reconcile the original maintainer and all users before
resuming with the same ID. Recover it privately from that record only after
confirming ownership. Resume draining or exclusive maintenance according to
`state`. Recheck `pending`, installation receipts and acceptance evidence,
including checks that had started but never finished. Repeat uncertain checks.
Stop on incompatible or damaged state. Do not remove the record to reopen
admissions. Existing installation and user records remain valid.
