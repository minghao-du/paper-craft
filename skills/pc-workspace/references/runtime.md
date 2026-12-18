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

In the commands below, set `PC_ROOT` to the Paper Craft installation **on the execution
host**, `PRIMARY` to the maintenance root for installation, `CODE` to the assigned
checkout for execution and `NAME` to the required environment (normally `default`).
Use the host's approved platform procedure. The helper requires Node.js 22+ and the
installed Paper Craft dependencies. Stop if the helper or an authorized route is missing.

```bash
pc_project_runtime() {
  node --import "$PC_ROOT/node_modules/tsx/dist/loader.mjs" \
    "$PC_ROOT/packages/workspace/src/cli.ts" runtime "$@"
}
```

## Prepare or update

Serialize maintenance with job admission on each host. Pause submissions and
acquisitions, reconcile all active users across the environments in this manifest
with their owners and the platform, and wait for completion. If any status is
unknown, defer changes. This applies to changes to the manifest, lock or activation settings,
including changes through base-branch updates and remote synchronization. Resume admissions only after maintenance
has finished. The runtime gate protects managed installations. It cannot
intercept direct file edits, Git operations or unmanaged package commands.
During authorized maintenance prepare `pixi.toml` and `pixi.lock` together
(e.g. `pixi add --no-install` with the requested packages). Follow repository delivery
rules. Avoid editable installs of checkout code. Use the project's declared tasks
and resolve modules from the current code directory, including `src` where needed.
When the declarations are ready, install from the lock on each required host.

```bash
pc_project_runtime install --repo-dir "$PRIMARY" --environment "$NAME"
```

If an environment is busy, defer its update. Never force a release to make room for
an installation. If installation fails, resolve the cause and repeat the managed install.
Keep `/.pixi` ignored. Omit both `.pixi` and `.pixi/envs` from `shared_paths`.
Pixi checks the installation prefix and can reject symlinked environments as relocated.
Use the authorized manifest path from acquisition to select the original prefix.

## Use and release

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
`run_root/code`. Append `--primary "$PRIMARY"` to **each** runtime command on that
host. Maintenance uses the approved base manifest and lock at the durable root.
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
using the original token. On interrupted maintenance have the operator reconcile the
`.pixi/pc-runtime/<environment>/busy` gate and `users/<token>` records with actual
processes and jobs before clearing a confirmed stale gate. Never delete active records.
