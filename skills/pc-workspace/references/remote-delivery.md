# Remote artifact delivery

This document is the canonical specification for remote scratch isolation, artifact handoff, and the
`ArtifactDeliveryReceipt` contract.

Use the compute policy's configured Remote workspace as the durable project root, including
on hosts without Git. Use the selected platform skill for transport, scheduling, and host access.
Keep each task's output scratch distinct from the project root and from other tasks' scratch.
Place the declaration, [deliver-artifacts.py](../scripts/deliver-artifacts.py), and job control
scripts (such as `*.slurm` or launcher wrappers) outside the output scratch—or, if any job control
script must reside inside scratch, declare it (for example, `"*.slurm"`) in `disposable`.

## Artifact declaration

Before execution, generate the repository-level baseline declaration on the local checkout from the
project's effective preservation and cleanable-cache policy:

```sh
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace-config/src/cli.ts artifact-policy --repo-dir "$checkout" > "$declaration"
```

This exports `{ "outputs": [...], "required": [], "disposable": [...] }`, where `outputs` comes
from `preserve_paths` and `disposable` combines the standard regenerable cache/ignore defaults
(`DEFAULT_CLEANABLE_IGNORED`, such as `__pycache__`, `*.pyc`, `.snakemake`) with
`cleanable_ignored`. Keep the user-private `_ignore/` outside artifact delivery. A job scratch directory containing it blocks delivery without traversing it.

Keep its `outputs` and `disposable`, add any task-specific output roots or disposable patterns
(for example, `"tmp"`, `"*.slurm"`), and set `required` from the task's acceptance criteria (for
example, `["results/table.tsv"]`). `outputs` and `required` must be safe relative paths;
`disposable` supports both relative paths and `ignored-policy` glob patterns (segment match when
no `/`, full-path prefix or glob match when `/` is present).

Start with an empty output scratch. If the task authorizes reuse, record why the earlier result
applies to this revision, inputs, and parameters, and declare its previously verified digest in
`"reuse": {"results/table.tsv": "<sha256>"}`. Take the digest from that accepted evidence.

## Physical delivery (`deliver-artifacts.py`)

After all writers exit, run on the execution host (passing either a file path or `-` to read the
declaration JSON from `stdin`):

```sh
python3 deliver-artifacts.py --scratch "$job_outputs" --project "$remote_project" --declaration "$declaration"
# or pipe without staging a declaration file:
python3 deliver-artifacts.py --scratch "$job_outputs" --project "$remote_project" --declaration - < "$declaration"
```

The helper inspects the entire scratch directory, skips entries matching `disposable`, checks
`required` outputs and `reuse` digests, and atomically publishes regular files at their original
relative paths. Equal existing files are accepted; rerunning the same handoff is idempotent. An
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

A delivery result establishes the destination copy. Release **only the named task-owned scratch**
after the final consumer finishes and a final inventory/verification succeeds against the original
disposition. Leave scratch in place on conflict, incomplete verification, unknown ownership, or
remote failure. The persistent project root and its contents are outside scratch cleanup authority.
