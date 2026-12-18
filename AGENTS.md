# Agent Guidelines

## Testing and Runtime Budget

Apply [`/pc-test-budget`](skills/pc-test-budget/SKILL.md) before adding or modifying tests in `packages/*/tests/`, `scripts/**/tests/`, or `tests/`.

- **Test tiers:**
  - `pnpm test` (`vitest.config.ts`): fast package and script unit/integration suites (`packages/*/tests/**/*.test.ts`, `scripts/**/tests/**/*.test.ts`) using `pool: 'forks'`.
  - `pnpm test:coverage`: CI coverage gate enforcing per-file 100% statements, branches, functions, and lines on `packages/*/src/**/*.ts`, with clickable `path:line:col` diagnostics from [coverage-uncovered-locations.cjs](scripts/coverage-uncovered-locations.cjs). An uncovered line first signals dead code or a redundant same-process runtime check already guaranteed by TypeScript types — delete dead branches rather than padding coverage; live reachable contract and error paths require behavioral tests.
  - `pnpm test:e2e` (`vitest.e2e.config.ts`): builds `dist/` and runs cross-package integration tests plus plain-Node built-artifact CLI smokes (`tests/e2e/**/*.test.ts`).
- **Earn the test.** Identify a concrete failure mode, its consequence, and the gap left by existing tests and cheaper checks.
- **Exercise the real entry point.** For user-facing behavior, invoke the command or public interface the caller uses. Verify side effects by independently reading back the affected state.
- **Keep each test under 120 seconds.** Count setup, execution, and teardown.

## Development checks

Git hooks live in [lefthook.yml](lefthook.yml) and are installed per-worktree (via `extensions.worktreeConfig`) by [install-lefthook.mjs](scripts/install-lefthook.mjs) on `postinstall`:

- `pre-commit`: runs staged non-type-aware [Oxlint](.oxlintrc.staged.json) `--fix` (auto-staging fixes), staged whitespace checks excluding `_ignore/`, and staged bilingual documentation checks.
- `pre-merge-commit`: checks staged bilingual documentation pairing.
- `pre-push`: runs incremental `pnpm typecheck` (`node_modules/.cache/tsconfig.tsbuildinfo`).

Run focused checks locally that match the surface you changed — targeted `pnpm exec vitest run <test-file>`, focused coverage via `pnpm exec vitest run <test-file> --coverage --coverage.include='packages/<pkg>/src/<file>.ts'`, or `pnpm check:static` (`lint` + `typecheck` + `docs:check`). Avoid reflexively running the full suite before every commit or push; [GitHub Actions](.github/workflows/checks.yml) runs the full concurrent gate matrix (`PC_GATE_FAIL_FAST=1 pnpm check` via [run-gates.ts](scripts/run-gates.ts)) for pull requests targeting `main` or `dev` and pushes to those branches.

## Architecture

Provide a skill entry point for every user-facing task. Users may also run CLI commands directly when those commands can complete the task. The orchestrator dispatches only skills to execute workflow stages and routes their results. Fixed TypeScript helpers maintain lifecycle state and enforce input and receipt contracts. Project-defined configuration and structured snapshots use JSON; append-only logs and keyed reference catalogs (`refs.jsonl`) may use JSONL. External tool formats follow their own contracts.

## Project paths

`_ignore/` is user-private. Skip it during discovery, audits, execution, and cleanup. Access only a path the user explicitly names for the current task or the narrow research skill exceptions in the [project path contract](skills/pc-config/templates/project-paths.md).

## Code layout

- `docs/design/DESIGN.md` and `DESIGN.zh.md`: paired architecture decisions; `DESIGN.i18n.json` records reviewed section hashes.
- `packages/orchestrator/src/`: thin CLI entry points (`cli.ts`, `envelope-cli.ts`), stateful lifecycle orchestration with automatic `EnvironmentIntent` preparation, inline `complete`+`resolve`, and checkpointed `finish` closure/cleanup in `run-operations/`, pure domain rules (`GateDisposition`, `EnvironmentIntent`, delivery sequences, budgets) in `workflow-policy/`, structural schemas in `protocol/`, and atomic persistence in `run-store/`. Tests live in `packages/orchestrator/tests/`.
- `packages/issues/src/`: GitHub issue publishing, tasklist sync, and issue-tree lifecycle helpers (`cli.ts`, `tree.ts`, `publish.ts`, `github.ts`, `tasklist.ts`). Tests in `packages/issues/tests/`.
- `packages/pr-evidence/src/`: PR capture, verification, remote readback, hygiene enforcement, and guarded squash landing (`cli.ts`, `evidence.ts`, `landing.ts`), orthogonally consuming `packages/workspace` helpers. Tests in `packages/pr-evidence/tests/`.
- `packages/papers/src/`: source-independent `refs.jsonl` library, document imports (including optional Zotero input), Markdown retrieval, BibTeX export, and read-only ASTA queries, accessible through `cli.ts`. Tests in `packages/papers/tests/`.
- `packages/knowledge/src/`: global `~/knowledge` domain indexing, search, section reads, ingestion ledger, and atomic mutation CLI (`cli.ts`). Tests in `packages/knowledge/tests/`.
- `packages/workspace/src/`: unified workspace configuration, Git hygiene audit, artifact policy, primary-only environment hygiene, instance-scoped read-only verification views, and zero-copy fail-closed lifecycle deep module (`cli.ts`). Tests in `packages/workspace/tests/`.
- `skills/pc-config/`: unified project configuration, Git hygiene, compute policy, and `AGENTS.md` audit skill.
- `skills/pc-orchestrator/`: LLM dispatch guidance, `workflows/default.json`, and receipt templates.
- `skills/pc-retrieval/`: read-only research discovery, evidence-grounded answers, and claim verification across `packages/knowledge`, `packages/papers`, and `skills/pc-asta/`, sharing `skills/lib/paper-evidence.md`.
- `skills/pc-papers/`: local document and metadata imports, summary note authoring, and project collection management over `packages/papers`. `skills/pc-asta/` adapts external ASTA literature discovery, metadata lookup, and passage retrieval.
- `skills/pc-knowledge/`: reusable research-domain knowledge auditing, initialization, learning, and curation over `packages/knowledge`.
- `skills/pc-workspace/`: workspace agent instructions and cognitive wrapper over `packages/workspace`.
- `scripts/docs/`: bilingual documentation tools using `docs-i18n.json` and sibling `*.i18n.json` records. Tests in `scripts/docs/tests/`.
- `tests/`: cross-package end-to-end flows (`tests/e2e/workspace-flow.test.ts`) and shared test utilities (`tests/support/`). Single-module unit and CLI tests reside in their respective package directories.
