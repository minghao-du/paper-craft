# Assess a research delivery

## Resolve the policy

Read the project's `PRE-MERGE-CHECKLIST.md`, falling back to the pre-merge or pre-PR section in root `AGENTS.md` or `CLAUDE.md`. This is the project policy maintained by [pc-config](../pc-config/SKILL.md). Use its named commands, scopes and project-specific requirements. Respect applicable nested guidance and the issue's acceptance criteria. For an unconfigured project, use existing checks and the defaults below, identify missing capabilities, and route setup gaps to pc-config.

Identify the revision or working tree, affected behavior, delivery purpose, specific claims and supporting inputs. Include reused artifacts and their producing code even with an empty diff. Reassess when purpose changes. Infer purpose from actual use, using paths only as hints. Apply all relevant requirements to mixed deliveries.

| Use | Default engineering requirements |
| --- | --- |
| Temporary exploration (often `scratch/`) | Checks optional for throwaway work. |
| Reproducible experiment (often `experiments/`) | Record inputs, environment and reproduction command. Check formatting and lint. Add typing and tests where the contract or failure risk warrants them. |
| Formal analysis or results used in a paper | Require formatting, lint, applicable type checks, data contracts, reproducibility and the project's full required suite. |
| Shared infrastructure | Apply formal engineering checks, including compatibility with existing callers and data, and regression coverage for consequential failures. |

For example, adopting an experiment's existing output for a paper brings the producing analysis into formal scope. Reassess the exact claim against its evidence even if only prose changed.

## Check the engineering requirements

Use the project entry point locally for local-only projects. When `.paper-craft/compute.md` or configured `compute` settings exist, follow its execution boundaries and check `packages/workspace/src/config-cli.ts compute resolve` / `compute local-check`, routing static checks and tests separately when required. Use check-only commands for assessment. A combined command is valid only where every component may run.

- Keep passing whole-project gates whole. With legacy failures, scope formatting and file-local lint to added and modified files, expanding for cross-file rules. Use a baseline only where incremental checking cannot reliably isolate regressions. Apply full standards to new formal code.
- Type-check the whole applicable project by default. During development focus tests on affected behavior. At delivery require the entire prescribed suite. Changes to rules, tool configuration or dependencies invalidate affected checks across their full scope.
- Apply [test budget](../pc-test-budget/SKILL.md) to changed tests and [Snakemake verification tiers](../pc-pipeline-snakemake/references/smoke.md#change-surface-verification-tiers-l1--l2--l3) to pipeline changes. Record the tier and rationale.

## Assign independent judgments

- **Engineering** — Use one [pc-review-code](../pc-review-code/SKILL.md) review for executable code in any language, workflow rules, schemas or tests, including producing code newly relied on for formal results. Supply the requirements, relevant project conventions, scope and gate evidence. Review pure documentation, comments and static text inline.
- **Scientific credibility** — Independently apply [pc-skeptic](../pc-skeptic/SKILL.md) whenever a delivery produces or relies on a computational conclusion, including local, prose-only and reused results. Supply the precise claim, comparisons, artifacts and logs. Record why it is inapplicable otherwise.
- **Objective acceptance** — For integrated or zero-diff acceptance, [pc-issue-verify](../pc-issue-verify/SKILL.md) evaluates the combined evidence against the original objectives and falsifiable criteria. Record outstanding acceptance separately at earlier stages. A passing code review alone cannot establish a scientific objective.

Authors use [native subagents](agent-platform.md) for independent read-only code and scientific reviews, in parallel when both apply. Pass absolute skill paths resolved from this installation, the same absolute checkout, repository, branch, base and head SHAs, changed and newly relied-on files, and execution boundaries. Freeze the scope until reviews finish. An independent reviewer can apply the relevant skill directly.

Treat a confirmed blocking defect or `[SUSPECT]` claim as requiring correction. Resolve `[CHECK FIRST]` with evidence before relying on the claim. Record the disposition of advisory findings. Carry any unresolved requirement back to the caller using its existing failure outcomes.

## Reuse evidence and report gaps

For each requirement, reuse a passing result only if it covers the current scope and purpose and its relevant inputs, configuration, command and required environment still match. Include uncommitted content, data provenance and the exact claim where relevant. After repairs, repeat affected checks and obtain fresh independent review of changed logic, contracts or conclusions. Document why any mechanical edit leaves prior review valid.

Record scope, purpose, checked revision, commands, environments, outcomes, review findings and reuse or skip reasons in the existing report or receipt. Distinguish confirmed defects requiring repair from missing evidence or unavailable execution requiring recovery. A required check with no applicable files or tests needs explicit scope justification. Tool availability, missing results and partial review cannot certify a pass. Report which requirements remain unmet and the next action for each.
