# Python and R project setup

## Audit the targets

Use the [project quality contract](../../lib/project-quality.md) to map intended uses to required checks. Inspect source and test paths, workflow scripts, manifests and existing runners. Include both languages in mixed projects. A Python tool used to launch a workflow alone does not establish Python analysis code. Preserve equivalent working gates and existing Conda, Snakemake or package environments. Fill only missing capabilities.

For each applicable check, trace the checklist command to its actual targets and [authorized environment](compute-policy.md). Verify installed versions and any existing probe evidence there. Mark missing executables, incompatible rules, uncovered sources and checks that silently succeed on violations as setup defects. Leave installations and write probes for the approved apply step.

In the project checklist record which uses and source roots each command covers, when to run it and which checks are required for delivery. Require a scope review when the project adopts a new language, source root or delivery use. Fill gaps before treating the existing runner as sufficient.

## Configure the approved targets

Use the [mixed-project justfile](../templates/justfile) when the project lacks a runner. Install Just in each execution environment (e.g. `uv tool install rust-just` or Conda Forge `just`). For a single language delete the other language's commands, removing the `typecheck` recipe and dependency for R alone. Replace the example roots with actual project paths including workflow scripts, shared modules and tests. Use explicit source roots to avoid walking private data, generated outputs and environments. Configure separate targets where scopes or routes differ.

Keep `just` as task help, `just format` as the opt-in writer and `just check-static` and `just test` as independent checks. Use `just check` only where both may run together. For hybrid projects expose only authorized static tasks locally and route tests via the platform skill. Remote-only projects provision and verify remotely. Keep the runner free of transport or scheduler logic.

### Python

For a new analysis project, initialize a minimal `pyproject.toml` with `uv init --bare` when absent. In the primary checkout run `uv add --dev --no-sync ruff mypy pytest` then `uv sync --locked --no-install-project`. Track `uv.lock`, ignore and share the primary `.venv`, and resolve project code from the current checkout. Merge the following settings into existing tables, adjusting import roots for the actual layout.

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

### R

For a new script project initialize renv with `renv::init(bare = TRUE)` from the project root, then install `renv::install(c("lintr", "testthat"))` in the activated project. Include development packages in the snapshot (for an isolated project library use `renv::snapshot(type = "all")`). Track `renv.lock` and renv bootstrap files, ignore installed libraries, restore with `renv::restore()` in the designated environment. Install Air separately (e.g. `uv tool install air-formatter` where uv is available). Record standalone runner and formatter versions in the existing environment instructions or manifest.

Install and restore only in the primary checkout on each authorized host. For linked worktrees point R at the primary project's resolved library (for example, set `R_LIBS` to the absolute library from the activated primary session and run `Rscript --vanilla` to skip local bootstrap). Verify `find.package("lintr")` and `find.package("testthat")` resolve there from the worktree, with project code loaded from that worktree. Recheck against the requested lock before reusing the library.

Use Air defaults and this `.lintr` setting to focus on defects. Preserve additional project rules compatible with Air.

```text
linters: lintr::linters_with_tags("correctness", exclude_tags = c("style", "deprecated"))
```

Keep lint violations fatal as in the template. Script tests load project code explicitly. For R packages use package-aware lint and test commands. R has no required static type gate. For both languages validate relevant columns, keys, types and dimensions at data boundaries and test failure cases. Add checkmate or Pandera for recurring complex contracts and covr for an explicit R coverage requirement.

## Verify

After setup or any relevant configuration change, run the actual runner against disposable valid and invalid examples in an isolated copy of the approved configuration. Exercise each gate independently. Confirm exit zero on valid input and nonzero for the intended diagnostic (format drift, unused Python import, R comparison with `NA`, incompatible Python annotation, failing assertion). Check that aggregate tasks propagate failure. Remove the probes and confirm that the real commands reach the intended project files in each environment.

Report tool readiness per route, then the actual project results with their scopes. A ready project may have historical violations or no tests yet. Record absent sources or tests as unexercised and retain real failures. Keep empty projects free of placeholder tests. If a route is unavailable, identify the pending check and recovery action.
