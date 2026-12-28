# Assess a research delivery

## Resolve the policy

Read the project's `PRE-MERGE-CHECKLIST.md`, falling back to the pre-merge or pre-PR section in root `AGENTS.md` or `CLAUDE.md`. This is the project policy maintained by [pc-config](../pc-config/SKILL.md). Use its named commands, scopes and project-specific requirements. Respect applicable nested guidance and the issue's acceptance criteria. For an unconfigured project, use existing checks and the defaults below, identify missing capabilities, and route setup gaps to pc-config.

For managed Pixi projects use the [assigned runtime](../pc-workspace/references/runtime.md) for the full check. Record the execution platform, environment and lock identity with the source revision. Report an unavailable or incompatible environment separately from a failed project check. Preserve fixed verification revisions.

Identify the revision or working tree, affected behavior, delivery purpose, specific claims and supporting inputs. Include reused artifacts and their producing code even with an empty diff. Reassess when purpose changes. Infer purpose from actual use, using paths only as hints. Apply all relevant requirements to mixed deliveries.

| Use | Default engineering requirements |
| --- | --- |
| Temporary exploration (often `scratch/`) | Checks optional for throwaway work. |
| Reproducible experiment (often `experiments/`) | Record inputs, environment and reproduction command. Check formatting and lint. Add typing and tests where the contract or failure risk warrants them. |
| Formal analysis or results used in a paper | Require formatting, lint, applicable type checks, data contracts, reproducibility and the project's full required suite. |
| Shared infrastructure | Apply formal engineering checks, including compatibility with existing callers and data, and regression coverage for consequential failures. |

For example, adopting an experiment's existing output for a paper brings the producing analysis into formal scope. Reassess the exact claim against its evidence even if only prose changed.

## Check the engineering requirements

Determine the required checks before choosing where to run them. Trace changes to code, tests, interfaces, configuration, dependencies and workflows through affected callers. Focus development tests on affected behavior. At delivery, require passing results for that behavior and the entire prescribed suite, regardless of execution location. Explain why tests are inapplicable when skipping them for purely mechanical edits.

Reuse [applicable evidence](#reuse-evidence-and-report-gaps) and run every remaining check whose prerequisites are available. Defer a check only when a missing prerequisite prevents it, the plan explicitly assigns it to a downstream task, and neither the current issue nor a mandatory project gate requires it now. Record evidence of the missing prerequisite, the responsible task and which work must wait for the check to pass. If a check due now cannot run, including during a remote outage, report `blocked` with the recovery action. Request replanning if the dependency order prevents acceptance.

Use the project entry point locally for local-only projects. When `.paper-craft/compute.md` or configured `compute` settings exist, follow its execution boundaries and check `packages/workspace/src/config-cli.ts compute resolve` / `compute local-check` (supporting both `--command "<cmd>"` and `--runtime pixi --task <name> [--environment <env>]`), routing static checks and tests separately when required. For authorized managed Pixi named tasks on a workstation, run via `packages/workspace/src/config-cli.ts compute run-local --runtime pixi --task <name> [--environment <env>] --repo-dir "<checkout>"`; for policy-agnostic synchronous execution on local or portable remote hosts, use `packages/workspace/src/cli.ts runtime run --repo-dir "<checkout>" --task <name> [--environment <env>]`. Use check-only commands for assessment. A combined command is valid only where every component may run.

- Keep passing whole-project gates whole. With legacy failures, scope formatting and file-local lint to added and modified files, expanding for cross-file rules. Use a baseline only where incremental checking cannot reliably isolate regressions. Apply full standards to new formal code.
- Type-check the whole applicable project by default. Changes to rules, tool configuration or dependencies invalidate affected checks across their full scope.
- Apply [test budget](../pc-test-budget/SKILL.md) to changed tests and [Snakemake verification tiers](../pc-pipeline-snakemake/references/smoke.md#change-surface-verification-tiers-l1--l2--l3) to pipeline changes. Record the tier and rationale.

## Snakemake source layout

Apply this independent static gate at every verification tier, including L1. It covers changes to `workflow/`, `config/`, `tests/` and `resources/` in projects with `workflow/Snakefile` or `workflow/rules/`. Include moves, deletions and new files. Check standalone launchers separately against the selected platform procedure. Full migration audits still inspect all planes. A project runner counts only if it covers this gate.

Use the installed [layout analyzer](../pc-pipeline-snakemake/scripts/check_pipeline_layout.py) on an authorized route. Respect the project's exact command and scope for local checks. Use an approved runner when required. The analyzer reads source and Git objects without loading the workflow. For a Git-free execution route, use the [source transfer procedure](../pc-pipeline-snakemake/references/smoke.md#git-free-layout-verification). If no route is authorized, report `blocked` and route the gap to pc-config.

1. **Before expensive execution and after relevant repairs**, check the working sources, including untracked files intended for delivery. Use the merge base of the assigned target and feature HEAD as the baseline.

   ```bash
   python3 "<skills-root>/pc-pipeline-snakemake/scripts/check_pipeline_layout.py" --repo-dir "<checkout>" --source-only --baseline "<merge-base>" --json
   ```

   Repair new findings and historical findings affected by the change, including shared constraints such as multiple profiles for one executor. Keep unrelated historical findings visible for audit. If a repair exceeds the issue or migration authority, stop and report the required scope decision. Exit 1 means findings, so inspect the classification even when the command fails. Execution errors or incomplete output cannot establish compliance.

2. **For committed delivery**, use the workspace quality decision below with the verified feature SHA and fetched target. For PR review and landing supply the captured base SHA and add `--integration`. Supply an existing report with `--layout-report "<absolute path>"` when available.

   ```bash
   node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" "<paper-craft-root>/packages/workspace/src/cli.ts" layout-gate --repo-dir "<checkout>" --base "<target>" --commit "<head>"
   ```

   The gate selects the merge base and feature tree. For a relevant base advance, it selects the current base and predicted merged tree. Resolve conflicts before proceeding. Only `passed` or `not_applicable` allows delivery. On `missing`, generate the report for the returned trees, then repeat the decision with `--layout-report`. Preserve the complete JSON even on exit 1. A `rework` decision requires repair by the author. On `blocked`, report the unavailable comparison or execution route.

   ```bash
   python3 "<skills-root>/pc-pipeline-snakemake/scripts/check_pipeline_layout.py" --repo-dir "<checkout>" --baseline "<baseline_tree>" --tree "<candidate_tree>" --json > "<absolute report path>"
   ```

3. Save each report alongside its receipt outside the checkout. Preserve it through landing and retries. Record its absolute path, decision, and any unrelated findings in the receipt. For successful work or refactor execution with an applicable check, set compact `result.quality_gates` to `{"status":"passed","layout_report":"<absolute report path>"}`. A working tree check cannot satisfy committed delivery. Reassess after a revision or policy change.

## Assign independent judgments

Assess each dimension independently against the code, results and claims used in the final delivery. An empty Git diff grants no exemption. For a formal run with unchanged code, [reuse a passing independent engineering review](#reuse-evidence-and-report-gaps) if it covers the producing code and its current use. Obtain independent review for any gaps. New computational conclusions require independent scientific review even when the engineering review carries over.

- **Engineering** — Use one [pc-review-code](../pc-review-code/SKILL.md) review for executable code in any language, workflow rules, schemas or tests, including the code producing formal results and any repairs made during execution. Supply the requirements, relevant project conventions, scope and gate evidence. Reserve inline review for [pure text deliveries](#delivery-review-evidence).
- **Scientific credibility** — Independently apply [pc-skeptic](../pc-skeptic/SKILL.md) whenever a delivery produces or relies on a computational conclusion, including local, prose-only and reused results. Supply the precise claim, comparisons, artifacts and logs. Record why it is inapplicable otherwise.
- **Objective acceptance** — For integrated or zero-diff acceptance, [pc-issue-verify](../pc-issue-verify/SKILL.md) evaluates the combined evidence against the original objectives and falsifiable criteria. Record outstanding acceptance separately at earlier stages. A passing code review alone cannot establish a scientific objective.

Authors use [native subagents](agent-platform.md) for independent read-only code and scientific reviews, in parallel when both apply. Pass absolute skill paths resolved from this installation, the same absolute checkout, repository, branch, base and head SHAs, changed and newly relied-on files, and execution boundaries. Start each review when relevant evidence is available. Provide absolute local or host-qualified remote paths to accessible evidence. For pending artifacts, identify the destination, any accessible interim evidence, and who will complete each outstanding check. Before completing delivery, verify that the delivered artifacts match the reviewed evidence. Freeze the scope until reviews finish. An independent reviewer can apply the relevant skill directly.

Treat a confirmed blocking defect or `[SUSPECT]` claim as requiring correction. Resolve `[CHECK FIRST]` with evidence before relying on the claim. Record the disposition of advisory findings. Carry any unresolved requirement back to the caller using its existing failure outcomes.

## Reuse evidence and report gaps

For each requirement, trace reused evidence to the original passing result and its supporting logs or report. Verify coverage of the current scope and purpose, including the exact claim and data provenance where relevant. For files and prior results, apply the [validation rules](experiment-execution.md#validate-and-deliver) in place. Use one batch check for shared evidence and revisit only affected items. Check that no change to the tested code (including uncommitted content), inputs, dependencies, configuration, command or environment affects the result. Document why reuse remains valid. After repairs, repeat affected checks and obtain fresh independent review of changed logic, contracts or conclusions.

Record scope, purpose, checked revision, commands, environments, outcomes, review findings and reuse or skip reasons in the existing report or receipt. Distinguish confirmed defects requiring repair from missing evidence or unavailable execution requiring recovery. A required check with no applicable files or tests needs explicit scope justification. Tool availability, missing results and partial review cannot certify a pass. Report which requirements remain unmet and the next action for each.

## Delivery review evidence

For successful issue work (including zero-diff delivery) and refactor execution, report both dimensions in compact `result.self_review`. Bind them to the full verified `result.commit` after reconciling the frozen review scope with the delivered tree, claims and inputs. Use the same contract for direct invocation.

```json
{
  "engineering": { "mode": "independent", "reviewer_id": "<session-qualified worker ID>", "verdict": "pass" },
  "scientific": { "mode": "independent", "reviewer_id": "<different session-qualified worker ID>", "verdict": "pass" }
}
```

- Use actual native reviewer IDs, qualified by the originating session when scoped. Each independent reviewer must be distinct from the author and the other reviewer. Report `pass` only after resolving blocking defects and obtaining support for every retained claim. Keep original findings, per-claim conclusions, withdrawals, fixes, advisory dispositions and re-review evidence in the receipt.
- For valid [reuse](#reuse-evidence-and-report-gaps), retain the original reviewer ID and passing verdict. Add `reused_from` pointing directly to the original independent review and `reuse_reason` explaining why it covers this revision and purpose. Follow references back to that source before claiming reuse.
- Only for pure documentation, comments or static text with no producing code newly relied upon, engineering may instead be `{"mode":"inline","reason":"<scope rationale>"}`. Only when no computational conclusion is produced or relied on, scientific may be `{"mode":"not_applicable","reason":"<why>"}`. Each exception contains only `mode` and a nonempty `reason`.
- Missing capacity, inaccessible reviewers and incomplete required checks must be reported as `blocked` with a recovery action. Do not invent passing evidence. Requests to repair missing evidence require the actual review when it was omitted.
