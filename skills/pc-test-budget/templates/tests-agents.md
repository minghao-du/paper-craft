# Test Agent Guidance

Facts and guardrails for authoring and maintaining tests in `tests/`.

## Authoring and Runtime Budget

When adding or modifying tests:
- **Earn the test**: Every test must identify a concrete failure mode, meaningful consequence (user contract, business rule, data integrity), and a coverage gap not caught by cheaper checks. Do not add redundant or trivial tests.
- **Runtime budget ceiling**: Complete execution of a single test must strictly finish within 120 seconds. Use representative fixtures, bounded executions, and never evade the limit.
- Apply `/pc-test-budget` before adding or modifying tests.

## Snakemake Test & Smoke Layout

When testing a Snakemake pipeline:
- Mirror unit test directories as `tests/<stage>[/<substage>]/` matching `workflow/rules/` and `workflow/scripts/`.
- Store smoke raw inputs and upstream contract snapshots under `tests/data/smoke/raw/<stage>/` and `tests/data/smoke/contracts/<stage>/`.
- Keep every committed fixture file strictly `< 50 KB`, using uncompressed text/tabular/JSON formats rather than `.gz`, `.zip`, `.tar`, `.pkl`, or `.npy` archives.
