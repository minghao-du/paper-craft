# Remote artifact delivery

Use the compute policy's configured Remote workspace as the durable project root, including
on hosts without Git. Use the selected platform skill for transport, scheduling and host access.
Keep the task’s output scratch distinct from the project root. Place the declaration and the
[delivery helper](../scripts/deliver-artifacts.py) outside that scratch.

Before execution, generate the declaration on the local checkout from the project's effective
preservation policy, including custom `preserve_paths`:

```sh
node --import <paper-craft-root>/node_modules/tsx/dist/loader.mjs <paper-craft-root>/packages/workspace-config/src/cli.ts artifact-policy --repo-dir "$checkout" > "$declaration"
```

Keep its `outputs` and add any task-specific output roots. Set `required` from the task's
acceptance criteria (for example, `["results/table.tsv"]`). Set optional `disposable` from explicit
task dispositions (for example, `["tmp"]`). Transfer the completed JSON to the execution host.

`outputs` identifies files or directory trees to preserve. `required` identifies specific required
files or nonempty output sets. Include project-specific outputs such as reports when applicable.
Use `disposable` only for paths the project or task explicitly designates as temporary.
Start with empty output scratch. If the task authorizes reuse, record why the earlier result
applies to this revision, inputs and parameters, and declare its previously verified digest in
`"reuse": {"results/table.tsv": "<sha256>"}`. Take the digest from that accepted evidence.

After writers exit, run on the execution host:

```sh
python3 deliver-artifacts.py --scratch "$job_outputs" --project "$remote_project" --declaration "$declaration"
```

The helper inspects the entire scratch directory, checks required outputs, and publishes regular
files at their original relative paths. Equal existing files are accepted. An unknown entry,
unsupported file type, different destination content/type, missing required result or failed
verification reports `blocked` and leaves scratch intact. Report the affected host and path
immediately for user resolution. Rerunning the same handoff accepts already published files.
A successful result gives the verified file count, project root and absolute required paths in
`checked_artifacts`. Use these paths for the job receipt. For output sets validate the members
produced by this run or covered by reuse evidence. Record the job ID and scientific checks. Run conservation of partial outputs on
failure with their own declared inventory; the original task retains its failed status.

Retrieve only explicitly selected key outputs. Use the platform skill to stage those files in an
empty local directory, preserve relative paths and verify transfer integrity against the accepted
remote files. Run the same helper against the local primary checkout with those files as required
outputs. Keep the full remote result. Exclude local and remote environments from transfers between hosts.

A delivery result establishes the destination copy. Release **only the named task-owned scratch**
after the final consumer finishes and a final inventory/verification succeeds against the original
disposition. Leave scratch in place on conflict, incomplete verification, unknown ownership or remote
failure. The persistent project root and its contents are outside scratch cleanup authority.
