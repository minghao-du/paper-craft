# Compute Policy Reference

Disclosed reference for configuring structured `compute` settings in `.paper-craft/workspace-config.json` and authoring, auditing, and verifying `.paper-craft/compute.md` in remote or hybrid CPU/GPU projects. Setup is limited to local configuration and read-only inspection; resource allocation, remote environment installation, and workload execution belong to subsequent tasks.

## 1. Resolving & Storing Compute Settings

- Read the target project's agent guidance, existing `.paper-craft/` configuration (`workspace-config.json`, `compute.md`), workflow entry points, environment definitions, and remote profiles.
- Resolve the user's CPU/GPU choices to installed platform skills and read their instructions and relevant references. CPU and GPU may share a backend.
- Resolve each selected backend's `platform_skill` to its **absolute global filesystem path** to `SKILL.md` on the local machine (whether located in user-global directories or within the project). Reject relative paths such as `./skills/...` or `../`.
- Infer settings from the project and selected skills; ask only for missing decisions:
  - Which backend name to assign to `routes.cpu` and `routes.gpu` (or `null` when a route is unconfigured).
  - **`transport`** (`"ssh"` or `"platform"`), and **`connection`** (required non-empty string iff `transport` is `"ssh"`; omitted when `transport` is `"platform"`).
  - **`use_git`** (`true` or `false`): directly ask the user for each selected CPU/GPU HPC backend and record their answer for operations outside the remote run workspace lifecycle. Git availability on the host does not establish this choice. The lifecycle keeps HPC run code and its durable project root Git-free regardless of this backend preference.
  - **`remote_workspace`**: required nonempty remote project root for every selected backend (when `transport` is `"ssh"`, an absolute POSIX path without a trailing slash). Ask the user if unknown; a missing path leaves configuration incomplete.
  - Optional **`environment_paths`**: map project labels to nonempty backend paths for shared environments and preinstalled executables. Check each label consumed by project launchers against the selected backend. For a [portable managed Pixi runtime](../../pc-workspace/references/runtime-deployment.md) confirm absolute backend paths for `node`, `pixi` and `pc_runtime` (the versioned `cli.mjs`) in the resolved mapping. Report missing bindings separately from connectivity. Leave deployment and runtime acceptance to `pc-workspace` and the platform skill.
  - **`local_checks`**: array of authorized local static-check exceptions for lint, format, typecheck, or build commands permitted locally, using one of two shapes:
    - Standalone host command: `{ "command": "<exact string>", "scope": "<text>", "loads_workflow": <boolean> }`
    - Managed Pixi named task: `{ "runtime": "pixi", "task": "<name>", "environment": "<optional-env>", "scope": "<text>", "loads_workflow": <boolean> }`
    `compute set` rejects new legacy raw `pixi` commands in `command`, while existing configs remain readable for upgrade safety. Preserve the scope of existing authorizations and report any incompatible requirement that cannot be reconciled as incomplete configuration.
  - GPU model or resource default only when the platform requires it or the user specifies one (kept in scheduler profiles or platform skill references rather than the `compute` JSON schema).
- Write the validated `compute` object (`{ "routes", "backends", "local_checks" }`) into `.paper-craft/workspace-config.json` using:

  ```bash
  node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/workspace/src/config-cli.ts" compute set --file "<compute-json-path>" --repo-dir "<primary-checkout>"
  ```

- Record unresolved settings or unavailable skills as named pending items blocking the affected routes; skill installation is a separate user choice.

## 2. Authoring `.paper-craft/compute.md`

`.paper-craft/compute.md` holds **policy text only**—never store routes, backend definitions (`Platform skill:`, `Connection:`, `Remote workspace:`, `Use Git:`), or local-check exception tables in markdown. Read [templates/compute.md](../templates/compute.md) and adapt its prose (environment docs and project I/O conventions) while preserving these policy invariants in intent and routing logic:

- **Execution boundary & platform execution**: keep the template's four-step platform execution protocol, target verification requirement, and rule that missing/inaccessible routes stop execution (GPU requirements never silently fall back to CPU or a local accelerator). Keep operational procedures and platform rules in the selected platform skill rather than copying them into `.paper-craft/compute.md`; reference existing scheduler profiles, dependency files, and environment docs instead of duplicating them. Keep secrets in the platform's authentication mechanism. Direct agents to resolve routes, backends, and local-check authorizations via `packages/workspace/src/config-cli.ts compute resolve` and `compute local-check`.
- **Experiment policy.** Link [experiment execution](../../lib/experiment-execution.md) and the [remote run workspace lifecycle](../../pc-workspace/references/remote-delivery.md), including its artifact declaration, using installed paths that resolve from the target project. Check that project defaults respect these policies and distinguish explicit constraints from runtime estimates. A `use_git: true` setting applies only to operations outside that lifecycle.
- **1-hour mixed CPU/GPU rule & CPU-only mode switch**: route GPU stages to the configured GPU backend in GPU mode and CPU stages to the configured CPU backend by default. In a mixed CPU/GPU task, a continuous CPU stage with an estimated total wall time of at most one hour may run on the GPU backend only after switching its allocation/billing mode to **CPU-only** (merely running CPU code in GPU mode does not qualify). Sum consecutive CPU steps as one stage when applying this limit; any CPU stage exceeding one hour, or any GPU backend lacking a CPU-only mode, requires the configured CPU backend.
- **Runtime and input bindings**. Trace each launcher through nested commands and scheduled workers. Identify required scheduler clients, environment manager, deployment method, executable overrides and checks for the intended versions and source locations. Document how resolved labels reach each consumer, which inputs can bind to durable read-only paths, where producers write and how to verify prior results against current inputs. Flag missing mappings and conflicts with platform capabilities during audit. Leave runtime probes to the consuming task.
- **Outputs**: use the configured `remote_workspace` for complete durable results, and identify the key results requested locally. Apply [remote artifact delivery](../../pc-workspace/references/remote-delivery.md) for conflicts and scratch release.
- **Local relay**: when direct backend-to-backend transfers are unavailable between CPU and GPU stages, retrieve intermediate artifacts to the local machine and upload them to the destination backend using each platform skill's transfer procedure.

## 3. Aligning `AGENTS.md`, `shared_paths`, & `.gitignore`

- Add or update one canonical pointer in project-root `AGENTS.md`:

  `Before executing project commands in any phase (including check, review, and delegated work), read [.paper-craft/compute.md](.paper-craft/compute.md) and follow its execution boundary and selected platform skill's procedures.`

- Inspect root and applicable nested `AGENTS.md` files, checklists, and check, review, and gate entry points. Trace commands through wrappers and hooks for implicit local runtime assumptions (such as a workstation `.venv` or workflow runner).
- Update project-owned guidance to use the canonical policy for routing while preserving checks and platform references.
- Keep authorized local static-check exceptions (lint, format, typecheck, build) in `.paper-craft/workspace-config.json` under `compute.local_checks` rather than in `.paper-craft/compute.md`.
- If the project explicitly git-ignores `.paper-craft/compute.md`, preserve the ignore rule (without a trailing slash), require `.paper-craft/compute.md` in `workspace-config.json` `shared_paths` so linked worktrees retain access, and report that it will not travel with the project.
- For Pixi projects apply [runtime management](../../pc-workspace/references/runtime.md) on each authorized host. Transfer the manifest and lock with code. Never copy an installed environment between platforms. Keep the staged checkout as the source for commands, tasks and project imports.
- When a legacy local Python `.venv` is shared via `shared_paths`, require configuring it in `primary_checkout` only (`uv sync --no-install-project` + CWD/`PYTHONPATH` module resolution; never install editable worktree paths into the primary `.venv` or create local `.venv` directories inside linked worktrees).
- Ensure every `shared_paths` and `output_paths` entry (such as `processed`, `results`, `logs`, `research-state`) has a non-trailing-slash `.gitignore` entry and zero Git-tracked files.

## 4. Verification & Bounded Connectivity Checks

Verify locally with `packages/workspace/src/config-cli.ts`:

- `validate --repo-dir "<primary-checkout>"`: validates `workspace-config.json` and the `compute` schema (`routes`, `backends`, readable absolute `platform_skill` `SKILL.md` paths, `transport`/`connection`, `remote_workspace`, `use_git`, and `local_checks`).
- `compute resolve [--route cpu|gpu] --repo-dir "<primary-checkout>"`: verifies that configured `cpu` and `gpu` routes resolve to valid backend definitions (or explicitly reports unconfigured routes).
- `audit --repo-dir "<primary-checkout>"`: verifies `compute` is present with zero findings (flagging legacy raw `pixi` commands in `local_checks` and unready local managed Pixi runtimes), `.paper-craft/compute.md` is in `shared_paths` if git-ignored, and `shared_paths`/`output_paths` Git hygiene holds.
- `compute local-check` and live local verification: in addition to checking authorization (`compute local-check --command "<cmd>"` or `compute local-check --runtime pixi --task <name> [--environment <env>]`), live-verify authorized local static checks on the host (using `compute run-local --runtime pixi --task <name> [--environment <env>] --repo-dir "<checkout>"` for managed Pixi tasks) and confirm they succeed without creating `.pixi/` in the checkout or worktree.

Also confirm that:

- The `AGENTS.md` pointer resolves to `.paper-craft/compute.md` and covers every phase and subagent.
- `.paper-craft/compute.md` holds policy text only (no hardcoded routes, backend connection fields, or local-check tables), and all referenced project files exist.
- All policy routing cases (1-hour limit, consecutive CPU summation, CPU-only mode switch, local relay) and inspected gate/hook entry points align with the execution boundary and `compute.local_checks`.

For each configured or updated remote backend, run the selected platform skill's bounded, non-interactive, read-only connection and authentication checks when available:

- Stop immediately after inspection even if the platform skill's normal workflow continues into execution.
- For checks requiring resource allocation, interactive authentication, or remote changes, report the remaining user action instead of running them.
- Report configuration status separately from connectivity status (`verified`, `failed`, or `not checked` with reason). Connection success proves reachability only—not dependencies, data, or accelerator quota—and an offline project can have complete configuration with connectivity `not checked`.
