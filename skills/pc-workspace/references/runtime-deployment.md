# Portable runtime for Git-free hosts

Use this procedure to deploy, verify or upgrade the managed Pixi helper. Use
[shared project runtimes](runtime.md) separately to maintain each project's
environments. Deploy only during an authorized setup task. Regular runs use the
configured helper directly and stop on failure.

## Build and publish

1. In the local Paper Craft checkout run `pnpm build:runtime`. Save the final
   JSON line's `directory` and `digest`. The digest is the SHA-256 of
   `SHA256SUMS`. The directory contains the compiled runtime and its dependencies.
   No package manager, Git checkout or TypeScript loader is needed on the host.
2. Resolve the backend with `compute resolve`. Apply its platform skill to
   connection, path verification, transfers and execution. Use a private,
   shared host directory outside projects and scratch, for example
   `$HOME/.local/share/paper-craft/runtime/<digest>`. Verify the configured
   Node.js (22+) and Pixi executables in the intended execution context.
3. For an existing release verify its contents and reuse it. For a new release
   transfer the exact contents of `directory` into a fresh private sibling
   directory. Check the verified transfer inventory for extra files, links
   or missing entries. On Linux, run the following inside the candidate
   directory with `DIGEST` from the trusted local build.

   ```bash
   printf '%s  SHA256SUMS\n' "$DIGEST" | sha256sum -c - &&
     sha256sum -c SHA256SUMS &&
     "$NODE" ./cli.mjs --help
   ```

4. Stop on any mismatch. Publish by same-filesystem directory rename without
   replacing an existing release. If another deployment won the race, verify
   and reuse its directory. Recheck the published contents before binding.
   Keep immutable versions available to all queued jobs and recovery operations.
5. Use `/pc-config` to bind absolute `environment_paths.node`, `pixi` and
   `pc_runtime` (the published `cli.mjs`). Save these resolved paths with
   private run controls. During the first upgrade from a helper without
   maintenance windows, stop all legacy admissions and drain all consumers
   before switching. Ensure all producers of operations on the same primary
   use compatible state formats. Block incompatible or unknown formats pending
   coordinated maintenance. Never mix legacy writers with a maintenance window.

## Run and diagnose

In each execution shell set `NODE`, `PIXI`, `PC_RUNTIME` from those resolved
labels. Define this function in place of the source-checkout function. Append
`--primary "$PRIMARY"` to each command as required by the Git-free procedure.

```bash
pc_project_runtime() {
  "$NODE" "$PC_RUNTIME" "$@" --pixi "$PIXI"
}
```

Bind the same Pixi executable for task launches. A successful operation emits
one JSON result. Preserve maintenance IDs and consumer tokens privately.
On failure, check missing paths, executable permissions and the deployment
digest through the platform procedure if the helper cannot start. CLI errors
include `code` and `message` on stderr.

- `PIXI_UNAVAILABLE` or argument errors require correcting the tool binding or invocation.
- `ENVIRONMENT_MISSING` and `RECEIPT_MISSING` require checking the primary and
  environment, then authorized managed installation if needed.
- `RUNTIME_CONFLICT` requires reconciling the requested revision with the owner.
- `RUNTIME_MAINTENANCE` and `RUNTIME_BUSY` require checking the maintenance owner,
  operation gate and outstanding consumers before retrying. Keep legitimate
  releases possible during draining.

Report other failures with their diagnostic. Never synthesize receipts, repair
a shared installation during normal use or bypass acquisition.
