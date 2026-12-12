# Compute Policy Reference

Disclosed reference for authoring, auditing, and verifying `.paper-craft/compute.md` in remote or hybrid CPU/GPU projects. Setup is limited to local configuration and read-only inspection; resource allocation, remote environment installation, and workload execution belong to subsequent tasks.

## 1. Resolving Backends & Settings

- Read the target project's agent guidance, existing `.paper-craft/` configuration, workflow entry points, environment definitions, and remote profiles.
- Resolve the user's CPU/GPU choices to installed platform skills and read their instructions and relevant references. CPU and GPU may share a backend.
- Resolve each selected `Platform skill` to its **absolute global filesystem path** to `SKILL.md` on the local machine (whether located in user-global directories or within the project). Reject relative paths such as `./skills/...` or `../`.
- Infer settings from the project and selected skills; ask only for missing decisions:
  - Which CPU and/or GPU backend to use.
  - **Use Git** (`yes` or `no`): directly ask the user for each selected CPU/GPU HPC backend and record their answer for operations outside the remote run workspace lifecycle. Git availability on the host does not establish this choice. The lifecycle keeps HPC run code and its durable project root Git-free regardless of this backend preference.
  - **Remote workspace**: required nonempty remote project root for every selected backend. Ask the user if unknown; a missing or pending path leaves configuration incomplete.
  - GPU model or resource default only when the platform requires it or the user specifies one.
- Record unresolved settings or unavailable skills as named pending items blocking the affected routes; skill installation is a separate user choice.

## 2. Authoring `.paper-craft/compute.md`

Read [templates/compute.md](../templates/compute.md) and adapt its fields to the selected platforms and project while removing template instructions and unused fields and replacing placeholders with established values or named pending items.

Preserve these invariants verbatim in intent and routing logic:

- **Execution boundary & platform execution**: keep the template's four-step platform execution protocol, target verification requirement, and rule that missing/inaccessible routes stop execution (GPU requirements never silently fall back to CPU or a local accelerator). Keep operational procedures and platform rules in the selected platform skill rather than copying them into `.paper-craft/compute.md`; reference existing scheduler profiles, dependency files, and environment docs instead of duplicating them. Keep secrets in the platform's authentication mechanism.
- **Run code**: point to the installed `pc-workspace` skill's [remote run workspace lifecycle](../../pc-workspace/references/remote-delivery.md) with a link that resolves from the target project. An existing `Use Git: yes` setting applies only to operations outside that lifecycle.
- **1-hour mixed CPU/GPU rule & CPU-only mode switch**: route GPU stages to the GPU backend in GPU mode and CPU stages to the CPU backend by default. In a mixed CPU/GPU task, a continuous CPU stage with an estimated total wall time of at most one hour may run on the GPU backend only after switching its allocation/billing mode to **CPU-only** (merely running CPU code in GPU mode does not qualify). Sum consecutive CPU steps as one stage when applying this limit; any CPU stage exceeding one hour, or any GPU backend lacking a CPU-only mode, requires the configured CPU backend.
- **Outputs**: use the configured remote project root for complete durable results, and identify the key results requested locally. Apply [remote artifact delivery](../../pc-workspace/references/remote-delivery.md) for conflicts and scratch release.
- **Local relay**: when direct backend-to-backend transfers are unavailable between CPU and GPU stages, retrieve intermediate artifacts to the local machine and upload them to the destination backend using each platform skill's transfer procedure.

## 3. Aligning `AGENTS.md` & Gate Exceptions

- Add or update one canonical pointer in project-root `AGENTS.md`:

  `Before executing project commands in any phase (including check, review, and delegated work), read [.paper-craft/compute.md](.paper-craft/compute.md) and follow its execution boundary and selected platform skill's procedures.`

- Inspect root and applicable nested `AGENTS.md` files, checklists, and check, review, and gate entry points. Trace commands through wrappers and hooks for implicit local runtime assumptions (such as a workstation `.venv` or workflow runner).
- Update project-owned guidance to use the canonical policy for routing while preserving checks and platform references.
- Record authorized local static-check exceptions (lint, format, typecheck, build) in `.paper-craft/compute.md` with exact command and scope. Preserve the scope of existing authorizations and report any incompatible requirement that cannot be reconciled as incomplete configuration.
- If the project explicitly git-ignores `.paper-craft/compute.md`, preserve the ignore rule (without a trailing slash), require `.paper-craft/compute.md` in `workspace-config.json` `shared_paths` so linked worktrees retain access, and report that it will not travel with the project.
- When a local Python `.venv` is shared via `shared_paths`, require configuring it in `primary_checkout` only (`uv sync --no-install-project` + CWD/`PYTHONPATH` module resolution; never install editable worktree paths into the primary `.venv` or create local `.venv` directories inside linked worktrees).
- Ensure every `shared_paths` and `output_paths` entry (such as `processed`, `results`, `logs`, `research-state`) has a non-trailing-slash `.gitignore` entry and zero Git-tracked files.

## 4. Verification & Bounded Connectivity Checks

Verify locally that:

- The `AGENTS.md` pointer resolves to `.paper-craft/compute.md` and covers every phase and subagent.
- Each route resolves to a backend definition or is explicitly `unconfigured`, every selected backend's `Platform skill` is an existing absolute path to `SKILL.md`, and all referenced project files exist.
- Required backend fields (`Remote workspace`, HPC `Use Git`, connection fields) are filled with zero placeholders or credentials, and pending items clearly identify affected routes.
- All template routing cases (1-hour limit, consecutive CPU summation, CPU-only mode switch, local relay) and inspected gate/hook entry points align with the execution boundary.

For each configured or updated remote backend, run the selected platform skill's bounded, non-interactive, read-only connection and authentication checks when available:

- Stop immediately after inspection even if the platform skill's normal workflow continues into execution.
- For checks requiring resource allocation, interactive authentication, or remote changes, report the remaining user action instead of running them.
- Report configuration status separately from connectivity status (`verified`, `failed`, or `not checked` with reason). Connection success proves reachability only—not dependencies, data, or accelerator quota—and an offline project can have complete configuration with connectivity `not checked`.
