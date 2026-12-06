# Agent Guidelines

## Testing and Runtime Budget

Applies to all tests across `packages/*/tests/`, `scripts/**/tests/`, and `tests/`:
- **Earn the test**: Every test must identify a concrete failure mode, meaningful consequence (user contract, business rule, data integrity), and a coverage gap not caught by cheaper checks. Do not add redundant or trivial tests.
- **Runtime budget ceiling**: Complete execution of a single test must strictly finish within 120 seconds. Use representative fixtures, bounded executions, and never evade the limit.
- Apply `/pc-test-budget` before adding or modifying tests.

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
