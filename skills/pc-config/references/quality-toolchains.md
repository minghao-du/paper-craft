# Python and R project setup

## Audit the targets

Use the [project quality contract](../../lib/project-quality.md) to map intended uses to required checks. Inspect source and test paths, workflow scripts, manifests and existing runners. Include both languages in mixed projects. A Python tool used to launch a workflow alone does not establish Python analysis code. Preserve equivalent working gates and existing Conda, Snakemake or package environments. Fill only missing capabilities.

For each applicable check, trace the checklist command to its actual targets and [authorized environment](compute-policy.md). Verify installed versions and any existing probe evidence there. Mark missing executables, incompatible rules, uncovered sources and checks that silently succeed on violations as setup defects. Leave installations and write probes for the approved apply step.

In the project checklist record which uses and source roots each command covers, when to run it and which checks are required for delivery. Require a scope review when the project adopts a new language, source root or delivery use. Fill gaps before treating the existing runner as sufficient.

## Configure the approved targets

### New research projects

Start with the [mixed-project Pixi manifest](../templates/pixi.toml). Set the project name, retain only applicable languages, tasks and dependencies, and include the expected analysis tools supported by the research plan or actual imports. Remove the typecheck task and its dependency for R alone. Replace the example roots with actual project paths including workflow scripts, shared modules and tests. Use explicit source roots to avoid walking private data, generated outputs and environments.

- Use one root `pixi.toml` and commit `pixi.lock`. Prefer conda-forge, adding bioconda for relevant tools and `[pypi-dependencies]` for Python gaps. Resolve unavailable packages explicitly with the project owner before adding another manager.
- Probe actual local host architecture (`uname -m`) and each configured remote host's architecture before choosing `pixi.toml` `platforms` (e.g., `osx-64` on Intel Macs rather than blindly copying `osx-arm64`, `linux-64`). Start with `default`. Add named environments for demonstrated conflicts, platform-specific workloads or optional notebook exploration. Restrict Linux-only requirements to Linux targets or feature platforms. Check the lock for every declared target and test each route where authorized.
- Apply [runtime management](../../pc-workspace/references/runtime.md). Ignore `/.pixi` and keep it out of both `shared_paths` and `cleanable_ignored` and delivery. Use the prepared primary manifest on each host without linking the environment directory. Keep only disposable caches in `cleanable_ignored`. During authorized maintenance only, generate the lock with `pixi lock` in the primary checkout. For later additions use `pixi add --no-install` there and review the lock diff. Follow the configured base branch policy for delivery. Prepare environments through the runtime owner before use. Never install project sources into shared environments.
- Use `pixi task list` for help. For synchronous named tasks on local or portable remote hosts, prefer `packages/workspace/src/cli.ts runtime run --repo-dir "$CODE" --task <task> [--environment <env>]` (atomic `acquire` → `same_manifest` fail-closed check → `--as-is` primary-manifest execution → guaranteed `release`). For queued or long-lived jobs, use `acquire` → `pixi run --as-is --manifest-path "$MANIFEST" <task>` → `release`. Require `same_manifest` and a verified `cd "$INIT_CWD" &&` prefix on each executable task so the assigned source tree is checked. Otherwise use the equivalent authorized executable with `pixi run --as-is --manifest-path "$MANIFEST" -x <executable>` from the assigned checkout or report a blocker. Keep `format` opt-in. Keep `check-static` and `test` independent and expose `check` only where both may run together. For hybrid projects authorize local static checks using one of two `compute.local_checks` models:
  - **Standalone host tools** (`{ command, scope, loads_workflow }`) when no local managed Pixi runtime is installed.
  - **Managed Pixi named tasks** (`{ runtime: "pixi", task, environment?, scope, loads_workflow }`) executed via `packages/workspace/src/config-cli.ts compute run-local --runtime pixi --task <task> [--environment <env>] --repo-dir "<checkout>"` (never raw `pixi run --manifest-path pixi.toml` in `command`).
  Route tests via the platform skill. Remote-only projects provision and verify remotely. Keep transport and scheduler logic outside quality tasks.

### Existing projects

Keep existing manifests, lockfiles, runners (including Just), package environments and rule deployment unless migration is requested. Extend existing tasks in place. For existing uv projects retain locked non-editable installs in the primary checkout. For existing renv projects restore from `renv.lock` there, point worktrees at that library and verify package resolution. If a legacy project needs a runner, adapt the [Just example](../templates/justfile) to its current tools.

For requested migrations, trace [runtime bindings](compute-policy.md) through tasks, workflow rules and nested commands. Replace obsolete runner calls and document why each exception remains. Verify the new gates and execution routes before retiring the old ones. Use execution evidence to confirm which interpreter the controller and representative workers actually use. Mark missing checks as pending for the next authorized run.

### Python

Keep tool settings in `pyproject.toml` when needed. Resolve project imports from the current checkout using the working directory or `PYTHONPATH`. Merge the following settings into existing tables, adjusting import roots for the actual layout.

```toml
[tool.ruff.lint]
select = ["E4", "E7", "E9", "F", "I", "B"]

[tool.mypy]
check_untyped_defs = true
disallow_untyped_defs = true

[tool.pytest.ini_options]
pythonpath = ["src"]
```

Ruff owns formatting and import checks. Require annotations on formal analysis code and adapt mypy scope for exploratory code. Use pytest-cov only for a project coverage requirement.

### Optional notebook environment

For projects using marimo, keep a project-managed exploration environment separate from ordinary development. Share scientific version constraints and preferably a lock with core analysis. Include only the analysis dependencies the notebooks use. Preserve compatible existing tooling and avoid a separate install per notebook. Reserve platform-wide environments for standalone exploration.

For the Pixi template, merge this optional example into the primary manifest. Add common scientific dependencies to the shared feature and adapt the notebook path. Acquire `explore` through the same [runtime owner](../../pc-workspace/references/runtime.md) as `default`, then use `pixi run --as-is --manifest-path "$MANIFEST" -e explore check-notebook` from the assigned checkout when task-compatible.

```toml
[feature.analysis.dependencies]
python = ">=3.11"

[feature.notebook.dependencies]
marimo = "*"

[feature.notebook.tasks]
check-notebook = 'cd "$INIT_CWD" && marimo check --strict notebooks/exploration.py'

[environments]
default = { features = ["analysis"], solve-group = "science" }
explore = { features = ["analysis", "notebook"], no-default-feature = true, solve-group = "science" }
```

For interactive project sessions merge the [workstation launcher](notebooks.md) alongside `explore`. Keep the two entry tasks out of the analysis environment to support remote-only analysis.

Keep notebook-specific tests outside ordinary collection and shared fixtures. Core modules must import independently. Audit hooks, typing, CI and aggregate tasks for indirect notebook dependencies. Verify ordinary development checks and core tests in a clean core environment with no marimo, cluster connection or real research data on an authorized route. Exercise [notebook checks](../../pc-marimo/references/verification.md) separately on relevant changes. An unavailable exploration environment blocks its own checks only. Ignore `__marimo__/` and generated outputs while tracking retained notebook source.

### R

For new projects use Pixi packages `r-base`, `air`, `r-lintr` and `r-testthat`. Verify `find.package("lintr")` and `find.package("testthat")` resolve in the selected environment, with project scripts loaded from the current checkout.

Use Air defaults and this `.lintr` setting to focus on defects. Preserve additional project rules compatible with Air.

```text
linters: lintr::linters_with_tags("correctness", exclude_tags = c("style", "deprecated"))
```

Keep lint violations fatal as in the template. Script tests load project code explicitly. For R packages use package-aware lint and test commands. R has no required static type gate. For both languages validate relevant columns, keys, types and dimensions at data boundaries and test failure cases. Add checkmate or Pandera for recurring complex contracts and covr for an explicit R coverage requirement.

## Verify

After setup or any relevant configuration change, run the actual runner against disposable valid and invalid examples in an isolated copy of the approved configuration. Exercise each gate independently. Confirm exit zero on valid input and nonzero for the intended diagnostic (format drift, unused Python import, R comparison with `NA`, incompatible Python annotation, failing assertion). Check that aggregate tasks propagate failure. Remove the probes and confirm that the real commands reach the intended project files in each environment.

Report tool readiness per route, then the actual project results with their scopes. A ready project may have historical violations or no tests yet. Record absent sources or tests as unexercised and retain real failures. Keep empty projects free of placeholder tests. If a route is unavailable, identify the pending check and recovery action.
