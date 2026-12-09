# Agent Guidelines

## Testing and Runtime Budget

Apply [`/pc-test-budget`](skills/pc-test-budget/SKILL.md) before adding or modifying tests in `packages/*/tests/`, `scripts/**/tests/`, or `tests/`.

- **Earn the test.** Identify a concrete failure mode, its consequence, and the gap left by existing tests and cheaper checks.
- **Exercise the real entry point.** For user-facing behavior, invoke the command or public interface the caller uses. Verify side effects by independently reading back the affected state.
- **Keep each test under 120 seconds.** Count setup, execution, and teardown.

## Development checks

The [pre-commit hook](.husky/pre-commit) checks staged TypeScript with ESLint, staged whitespace, and staged bilingual documentation. The [pre-push hook](.husky/pre-push) runs type checking. [GitHub Actions](.github/workflows/checks.yml) runs lint, type checking, bilingual documentation checks, and the test suite for pull requests targeting `main` or `dev` and pushes to those branches. Run `pnpm check` for the same suite locally.

## Architecture

Provide a skill entry point for every user-facing task. Users may also run CLI commands directly when those commands can complete the task. The orchestrator dispatches only skills to execute workflow stages and routes their results. Fixed TypeScript helpers maintain lifecycle state and enforce input and receipt contracts. Project-defined configuration and structured snapshots use JSON; append-only logs and keyed reference catalogs (`refs.jsonl`) may use JSONL. External tool formats follow their own contracts.

## Project paths

`_ignore/` is user-private. Skip it during discovery, audits, execution, and cleanup. Access only a path the user explicitly names for the current task. For managed project layout, use the [project path contract](skills/pc-config/templates/project-paths.md).

## Code layout

- `docs/design/DESIGN.md` and `DESIGN.zh.md`: paired architecture decisions; `DESIGN.i18n.json` records reviewed section hashes.
- `packages/orchestrator/src/`: thin CLI entry points (`cli.ts`, `envelope-cli.ts`), stateful lifecycle orchestration with automatic `EnvironmentIntent` preparation, inline `complete`+`resolve`, and checkpointed `finish` closure/cleanup in `run-operations/`, pure domain rules (`GateDisposition`, `EnvironmentIntent`, delivery sequences, budgets) in `workflow-policy/`, structural schemas in `protocol/`, and atomic persistence in `run-store/`. Tests live in `packages/orchestrator/tests/`.
- `packages/issues/src/`: GitHub issue publishing, tasklist sync, and issue-tree lifecycle helpers (`cli.ts`, `tree.ts`, `publish.ts`, `github.ts`, `tasklist.ts`). Tests in `packages/issues/tests/`.
- `packages/pr-evidence/src/`: PR capture, verification, remote readback, hygiene enforcement, and guarded squash landing (`cli.ts`, `evidence.ts`, `landing.ts`), orthogonally consuming `packages/workspace` helpers. Tests in `packages/pr-evidence/tests/`.
- `packages/papers/src/`: Zotero-backed `refs.jsonl` store, Markdown retrieval, BibTeX export, and read-only ASTA queries, accessible through `cli.ts`. Tests in `packages/papers/tests/`.
- `packages/knowledge/src/`: global `~/knowledge` domain indexing, search, section reads, ingestion ledger, and atomic mutation CLI (`cli.ts`). Tests in `packages/knowledge/tests/`.
- `packages/workspace/src/`: workspace creation, reuse, isolation, and task IO helpers (`cli.ts`). Tests in `packages/workspace/tests/`.
- `packages/workspace-config/src/`: configuration resolution, initialization, and validation for orchestrator helpers (`cli.ts`). Tests in `packages/workspace-config/tests/`.
- `skills/pc-config/`: unified project configuration, Git hygiene, compute policy, and `AGENTS.md` audit skill.
- `skills/pc-orchestrator/`: LLM dispatch guidance, `workflows/default.json`, and receipt templates.
- `skills/pc-papers/`: local literature management and mixed-source evidence answers. `skills/pc-asta/` handles remote literature discovery and passage retrieval. Both use `skills/lib/paper-evidence.md` for citation and verification rules.
- `skills/pc-knowledge/`: reusable research-domain knowledge querying, checking, learning, and curation over `packages/knowledge`.
- `skills/pc-workspace/`: workspace agent instructions and cognitive wrapper over `packages/workspace`.
- `scripts/docs/`: bilingual documentation tools using `docs-i18n.json` and sibling `*.i18n.json` records. Tests in `scripts/docs/tests/`.
- `tests/`: cross-package end-to-end flows (`tests/e2e/workspace-flow.test.ts`) and shared test utilities (`tests/support/`). Single-module unit and CLI tests reside in their respective package directories.
