# Remote run workspaces and artifact delivery

I/O paths for a remote run come from two places. The `remote_workspace` configured in
`.paper-craft/workspace-config.json` (`compute.backends.<name>.remote_workspace`, resolved via
`packages/workspace/src/config-cli.ts compute resolve`) is the durable project root for inputs and
accepted results. Each dispatch that executes project code gets a fresh run directory with its own
code, controls, and output scratch on each execution backend. For standalone work, use the same
lifecycle for each execution attempt.

## Prepare and bind the run

1. **Plan the run:** From the assigned local checkout, run `remote-plan` for the target route
   (`cpu` or `gpu`):

   ```sh
   node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/config-cli.ts remote-plan --route <cpu|gpu> --checkout "$checkout" --repo-dir "$checkout"
   ```

   This returns a bound JSON plan containing `backend`, `run_root`, `allocate_script`,
   `staging_manifest_path`, `artifact_declaration`, `transfer_hint`, and `deliver_command`.
   (`remote-plan` targets `transport: "ssh"` backends; for `transport: "platform"` backends,
   delegate allocation, staging, and execution directly to the configured `platform_skill`.)
   Keep project Git operations local and stage Git-free files to HPC.
2. **Allocate on the execution host:** Execute the plan's `allocate_script` on the execution host
   via the platform skill. `allocate_script` verifies the durable `remote_workspace` directory exists
   and is free of `.git` metadata (reporting any legacy checkout conflict before proceeding), then
   exclusively creates the bound `run_root` with `code`, `output`, `control`, and `control/logs`
   subdirectories. If the platform requires another parent, use a permitted task-owned location
   outside the durable root and outside other runs, with the same exclusive allocation. Record the
   returned `run_root` path and its dispatch or standalone attempt in the existing work log or
   receipt. Keep the artifact declaration, delivery helper, and launchers in `control`, and keep
   `output` empty until execution. Bind explicit paths for inputs, environments, and output
   scratch using the project's existing entry points.
3. **Stage code and controls:** Transfer the complete code and configuration needed by the run from
   the assigned local checkout into the `code` directory under `run_root`, using the platform's
   verified transfer procedure according to `staging_manifest_path` (for example, following
   `transfer_hint` with `rsync --files-from`). The manifest selects tracked and non-ignored project
   files while excluding `.git`, `_ignore/`, `disposable` patterns, `shared_paths`, and `outputs`.
   Stage any required submodule content and materialize any code links pointing outside the run
   copy. Use explicit paths for durable inputs and compatible shared environments. Keep shared
   dependencies stable while the run uses them. For a run spanning backends, stage the required
   code on each backend from the same stable checkout contents before launching. Record source
   revision, any task-local changes included, and transfer verification in the existing log.
4. Keep launchers, status files and operational logs in the run's `control` directory.
   Follow the selected platform skill to launch the payload in staged `code`. Bind working
   directories and logs to this run for the entire lifetime of the launcher and its children.

   Bind shared environments explicitly in the staged working directory using the platform
   procedure. For managed Pixi, follow [runtime acquisition and recovery](runtime.md#remote-execution-and-recovery)
   on each backend before submission. Retain the runtime through queueing and all child jobs.
   For existing uv project commands using a prebuilt environment, set
   `UV_PROJECT_ENVIRONMENT` to its resolved absolute path and use `uv run --no-sync`
   after confirming the environment exists. Setting `PATH` or `VIRTUAL_ENV` alone does
   not select uv's project environment. Keep shared environments unchanged during execution.
   Check the actual interpreter and tool versions in the controller and a representative
   child job before scaling out, including commands nested inside workflow rules.

   Verify the actual command, launcher, working directory, code and configuration paths,
   log locations, and output scratch before submission. Check that project modules resolve
   within the staged `code` directory, including through editable installs, import paths, and shared
   environment launchers. Keep staged source and launch files unchanged until all jobs and
   consumers are done. Fixes that require changing code use a fresh allocation.
5. Record each backend job ID or process identifier as soon as the platform returns it.
   Add terminal state, payload exit status, and artifact evidence to the same log or receipt.
   Release acquired runtimes only after confirmed termination of all consumers. Keep recovery
   controls if job status or release is uncertain.
   If the platform only reports process liveness, have the launcher record the payload's
   final exit status in `control`. A stopped PID alone leaves success unverified.
   After an interrupted submission or lost response, recover the recorded allocation and
   reconcile job status with the platform before retrying. Unknown status can include a queued
   job, so retain that allocation and pause further work that depends on its result.

The workspace lifecycle owns these path and release rules. Use the selected platform skill
for host access, transfer, environment preparation, submission, monitoring, and confirmation
of job or process state. Within one experiment, follow [experiment execution](../../lib/experiment-execution.md).
Run independent jobs and transfers concurrently in disjoint allocations. Deliver each batch
once its writers exit and checks pass. Keep cross-Issue order and start dependent work after
its prerequisites are accepted and delivered. Cleanup may remain pending.

## Durable inputs and verification

When consuming an existing input snapshot, verify the selected files against the assigned
checkout or accepted digests before launch. Bind matching files at stable read-only paths
for execution and rechecks. Keep producer destinations in scratch even when consuming
previous outputs. Stop affected reuse on missing or mismatched inputs. Leave source
timestamps intact.

When checking delivered results, read the delivered copies from the declared durable root
while running code from the staged checkout. Resolve artifact references against the
intended destination and reject accidental reads from scratch or the current directory.
Compare the recorded input identities, parameters and relevant source and tool versions
with the intended run, then apply the project's content checks. Report missing evidence
separately from verified matches.

## Artifact declaration

Start from the baseline `artifact_declaration` emitted by `remote-plan` (or export it standalone on
the local checkout from the project's effective preservation and cleanable-cache policy):

```sh
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace/src/config-cli.ts artifact-policy --repo-dir "$checkout" > "$declaration"
```

This exports `{ "outputs": [...], "shared": [...], "required": [], "disposable": [...] }`.
Preserve `shared` from `shared_paths` unchanged. The `outputs` list comes
from `output_paths` and `disposable` combines the standard regenerable cache/ignore defaults
(`DEFAULT_CLEANABLE_IGNORED`, such as `__pycache__`, `*.pyc`, `.snakemake`) with
`cleanable_ignored`. Keep the user-private `_ignore/` outside artifact delivery. A job scratch directory containing it blocks delivery without traversing it.

Keep its `outputs` and `disposable`, add any task-specific output roots or disposable patterns
(for example, `"tmp"`, `"*.tmp"`), and set `required` from the task's acceptance criteria (for
example, `["results/table.tsv"]`). For large batches, list nonempty directories and key
evidence files. A directory requires at least one file below it. Verify expected coverage and
scientific validity separately before publication. At least one result is mandatory;
the exported `"required": []` is a template placeholder, and `deliver-artifacts.py` blocks an empty
`required`. `outputs` and `required` must be safe relative paths; `disposable` supports both
relative paths and `ignored-policy` glob patterns (segment match when no `/`, full-path prefix or
glob match when `/` is present).

Stage the declaration as `control/artifacts.json` alongside
[deliver-artifacts.py](../scripts/deliver-artifacts.py) from the same installation as the CLI
on the execution host. Start with empty scratch.

- **New outputs** use fresh destinations. Existing files must match on a retry.
- **Reuse** requires evidence for this revision, inputs and parameters. Supply a previously
  accepted digest as `"reuse": {"results/table.tsv": "<sha256>"}`.
- **Replacement** requires task authorization or an existing project rule covering one
  complete, exclusively owned output directory, including obsolete members. Record that
  basis and confirm sole access through cleanup. An output root alone grants no deletion
  rights. For unknown contents, active readers or writers, shared or partial results, use
  a fresh destination. Selective retrieval never replaces a batch.

For replacement, **before computation** append `--snapshot results/batch` to the bound
`deliver_command` with the baseline policy and this batch's `required` paths. Save the returned
`{"replace": {...}}` in control. This captures directory identity and time without walking the
tree. Only **after acceptance** merge that field into the declaration and run the original
command. Keep all outputs and required evidence for this handoff inside that directory.
Use separate declarations for reuse and other batches. Keep disposable entries outside the
replacement directory. A match inside it blocks replacement to avoid silently omitting results.

The helper stages and verifies new bytes beside the destination, checks the previous tree's
metadata once for changes and protected entries, then atomically exchanges directories
and removes the old tree. It never compares new bytes with the previous batch. This requires
space for both generations, compatible host and filesystem clocks, advisory directory locking
and atomic exchange (Linux or macOS). Staging can overlap. Final replacement checks, switch
and retirement wait for exclusive access among helpers on that project. Metadata cannot
prove ownership or exclude outside writers. On conflict, keep both results and reconcile
before retrying. After a lost response, check the durable result and any retained
`.pc-delivery-*` directory against the run record. Retry an already published batch without
`replace`. Report any cleanup warning on stderr separately from accepted delivery.

## Verification-only runs

Every `external_compute` job object requires a `delivered` receipt with non-empty
`checked_artifacts` (which equals `required`).

- Remote tasks that only run tests, audits, or checks (no result files) still allocate a run via
  `remote-plan` and `allocate_script`, execute from the staged `code` directory, and treat the
  durable `remote_workspace` (including audited files) as read-only input; do not run them directly
  in the durable root.
- Primary pattern: the launcher writes the test/audit log or report into scratch under a declared
  output root (adding a task-specific output root to `outputs` if `output_paths` has none) and
  lists it in `required`.
- `reuse` + `required` only applies when the task verifies files accepted earlier, with digests
  taken from that accepted evidence; never compute fresh digests of files this task produced or
  modified in place.
- Changes a task makes still go through scratch and delivery, never written directly to the durable
  root.

## Physical delivery (`deliver-artifacts.py`)

After all writers exit, stage any launcher logs selected for delivery into their declared paths
under scratch. Run the bound `deliver_command` returned by `remote-plan` on the execution host
where the payload ran, through the platform skill's execution route (passing `--declaration -` if
reading the declaration from standard input).

The helper inspects the entire scratch directory, skips entries matching `disposable`, checks
`required` outputs and `reuse` digests, and atomically publishes regular files at their original
relative paths. Ordinary delivery accepts identical existing files on retry. An
unclassified entry, unsupported file type, conflicting destination content/type, tracked Git
destination, missing required result, or failed reuse verification exits `1` with `blocked` and
leaves scratch intact. Report the affected host and path immediately for user resolution.

Run conservation of partial outputs on failure with their own declared inventory; the original task
retains its failed status.

## `ArtifactDeliveryReceipt` JSON contract

`deliver-artifacts.py` emits a single JSON object to `stdout`:

- **Delivered (`exit 0`):**
  ```json
  {
    "outcome": "delivered",
    "project_root": "/abs/path/to/remote_project",
    "verified_files": 2,
    "checked_artifacts": [
      "/abs/path/to/remote_project/results/table.tsv"
    ]
  }
  ```
- **Blocked (`exit 1`):**
  ```json
  {
    "outcome": "blocked",
    "reason": "<sanitized diagnostic message>"
  }
  ```

Use `checked_artifacts` and `project_root` from the `delivered` receipt together with the job ID
and scientific checks for the job receipt. For output sets, validate the members produced by this
run or covered by reuse evidence.

## Selective retrieval and scratch release

Retrieve only explicitly selected key outputs. Use the platform skill to stage those files in an
empty local directory, preserve relative paths, and verify transfer integrity against the accepted
remote files. Run `deliver-artifacts.py` against the local primary checkout with those files as
`required` outputs. Keep the full remote result, and exclude local and remote environments from
transfers between hosts.

## Release run resources

Use the original allocation record and the platform skill's live job facts to establish ownership
and confirm that every workload referencing the code, controls, or scratch has exited, including
queued and child jobs. Also confirm that validation and transfer consumers are finished. Before
release, inventory every candidate path, including staged code, control files, launcher logs and
PID files, and scratch. Verify the disposition of each against the original run record and any
delivery receipts. Preserve failed-run logs and partial outputs. Retain the affected paths on
conflict, incomplete verification, unknown ownership, unknown job status, or remote failure.

Release only verified, named run-owned paths with the platform's path and ownership guards.
Remove the run root only when each of its contents is eligible. Keep the durable project root and
shared paths outside release operations. Record released or retained paths and reasons in the
existing receipt or work log. Retry cleanup against current facts independently of acceptance.
