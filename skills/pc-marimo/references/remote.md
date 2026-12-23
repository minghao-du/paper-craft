# Remote marimo sessions

For interactive work in a configured Pixi project launch [from the workstation](../SKILL.md#open-a-project-notebook). The configured [CPU adapter](../backend/README.md) handles platform resources and forwarding. Avoid starting a second server or tunnel manually. If a capability is missing, report it and use [project setup](../../pc-config/references/notebooks.md) to repair the route.

Remote edits use a private draft. Saved changes are synchronized back to the registered path. After interruption rerun the same edit command to reconnect or recover saved changes. A conflict preserves the local file and a separate incoming copy. Compare both, preserve the user's version, and follow the launcher's reconciliation instructions before reopening. Leave unresolved drafts and recovery records intact. Browser-only unsaved edits and widget state may be lost.

## Standalone sessions and headless work

1. Read the project's compute policy. For managed projects resolve the CPU route (or required GPU route) with `compute resolve`, follow its platform skill and apply [remote run workspaces](../../pc-workspace/references/remote-delivery.md). For an unmanaged host use its approved connection, runtime and scheduler. A local browser needs no local copy of the dataset.
2. Reconcile the allocation, service and tunnel independently with the platform skill. Reuse a verified service only when access, mode, source (including local edits), environment, inputs and saved parameters match. Restore a missing tunnel to that service. Resolve unknown state before relaunching. Reuse of resources does not guarantee recovery of unsaved widget state.

   For a new service or headless execution stage local source in a fresh run. Verify the remote interpreter, dependencies, input paths, allocations and actual execution host. Keep inputs read-only. Write exports to task output. Use an eligible existing allocation if supported, otherwise request a bounded job for this session. Record ownership, job or process IDs and expiry. Leave the login node available for setup and transport.
3. For static work run the saved defaults headlessly, deliver and inspect selected artifacts at the durable destination. Retrieve only requested files and small provenance records locally. For a new preview run one trusted notebook in app mode with a private token, using the platform's protected credential channel. Keep tokens out of command arguments, shared logs, URLs in reports and version control. For example, with a private token file and the approved environment on the execution node:

   ```sh
   marimo -q run --headless --no-sandbox --host 127.0.0.1 --port "$remote_port" \
     --token --token-password-file "$token_file" "$notebook"
   ```

4. Follow the platform's forwarding procedure. When SSH to the actual execution host is approved and available, use a dedicated tunnel from the workstation (add the approved jump route if needed):

   ```sh
   ssh -NT -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 \
     -L "127.0.0.1:${local_port}:127.0.0.1:${remote_port}" "$execution_host"
   ```

   The final SSH endpoint must reach the service on its own loopback. A login-only connection needs a platform relay. If forwarding is unavailable, report the missing capability and offer an approved static export. Preserve authentication and loopback binding.
5. Verify the authenticated app and a reactive change at `http://127.0.0.1:<local_port>/`. If disconnected, reconcile job and service state before reopening just the missing tunnel. Retain source locally. Default to local source edits and a fresh preview. For explicitly requested remote edits of trusted code use a separate writable draft only when policy permits, retrieve and compare it with the local baseline, then stage a fresh run. Keep running source immutable.
6. On close stop only the session's service and tunnel, verify termination, then release any job acquired exclusively for this session. Retain borrowed resources, including pre-existing services and tunnels. Deliver saved outputs and reconcile scratch per the workspace lifecycle after consumers exit. Closing a browser tab alone does not release a job.

See the [marimo CLI](https://docs.marimo.io/cli/) and [Slurm guide](https://docs.marimo.io/guides/deploying/deploying_slurm/) for version-specific options.
