# Notebook CPU adapter

Use this contract when a remote CPU route needs notebook support. Local projects use the prepared primary Pixi `explore` environment. A missing CPU route in a remote project is an error.

Resolve the approved CPU route with `compute resolve`. Prefer a trusted `scripts/notebook_backend.py` beside its platform `SKILL.md`. Otherwise review or generate the same path under the project root during configuration. It executes as local Python with access to the session credentials. Review its origin before enabling either task. Do not make a network connection or reserve resources on import or construction.

Define `Adapter(root, route)` with the primary project Path and resolved backend dictionary. The launcher calls these methods:

- `start(entry, mode, token, state, save, plan) -> int` starts one trusted catalog entry in `run` or `edit` mode. Use the supplied SSH [remote plan](../../pc-workspace/references/remote-delivery.md) or implement equivalent staging for platform transport (`plan=None`). Hold the [runtime](../../pc-workspace/references/runtime.md) through execution. Require an exclusive editor per project and entry ID across clients. Keep writable drafts outside automatic cleanup. Return the workstation loopback port. Pass the token privately to quiet marimo via stdin. Never store the browser credential in backend state or expose it in command lines, logs or URLs.
- `alive(state) -> bool` checks local session health. `reconnect(state, save) -> int | None` reattaches to the same session, rebuilding access if needed. Return None only after confirming termination. Raise RuntimeError on ambiguous ownership or status.
- `stop(state)` ends owned services and access, then releases owned compute and runtime after termination. Preserve drafts and edit ownership. Support partial starts and repeated stops.
- `pull(state) -> bytes | None` returns verified saved notebook contents without replacing local files. Return None only before draft creation. Keep this available after stop.
- `finish(state)` releases edit ownership after reconciliation. Keep recoverable versions on failure.

Use the supplied private JSON dictionary for resource identities and recovery. Preserve the launcher's `binding` field. Call `save()` after each acquisition during start or reconnect. The launcher owns browser login, reconciliation with local edits and user interaction. Test with disposable inputs, including loss of access, saved changes, concurrent editing and cleanup. If a backend lacks a required capability, report the missing capability without switching routes.
