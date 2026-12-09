# Tests Guidance

Facts and guardrails for root test suite in `tests/`:

- `tests/e2e/`: End-to-end integration across multiple packages (e.g. workspace-config + workspace CLI + orchestrator lifecycle) and plain-Node built-artifact CLI smokes (`built-cli-smoke.test.ts`), executed under `pnpm test:e2e` (`vitest.e2e.config.ts`).
- `tests/support/`: Shared test helpers, process execution utilities, in-process CLI harnesses, temporary directories, and contract interfaces.
- For package-level and script-level unit/CLI tests, place tests in `packages/*/tests/` or `scripts/**/tests/`, executed under `pnpm test` and `pnpm test:coverage` (`vitest.config.ts`).
- General test authoring and budget rules are defined in the repository root `AGENTS.md`.
