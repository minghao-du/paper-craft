---
name: pc-issue-verify
description: Scientific and integrated acceptance verification specialist — evaluate combined delivery evidence, scientific artifacts, and integrated Git HEAD against parent research objectives and falsifiable acceptance criteria
allowed-tools: Bash, Read, Glob, Grep
---

# /pc-issue-verify

Authoritative read-only instructions for evaluating the integrated delivery of an issue: verifying combined delivery evidence, scientific research artifacts, and the integrated Git HEAD against the original parent objectives and falsifiable acceptance criteria.

This skill is invoked directly by a human or agent with an issue reference or explicit verification parameters.

> [!IMPORTANT]
> **Crucial Boundary**: Verification is 100% read-only. The verifier evaluates and reports findings; it does NOT close or reopen issues, modify repository code, schedule repairs, or dispatch rework tasks itself. Issue-tree closure is handled separately by the orchestrator kernel on `finish` or manually via `packages/issues/src/cli.ts`. All findings return directly to the caller.

## Working directory

Follow [the environment contract](../pc-workspace/references/environment.md) in the prepared
working directory supplied by the caller. For manual use, select an existing checkout or prepare
one with [pc-workspace](../pc-workspace/SKILL.md) before starting.

In an orchestrated `detached_commit` verification worktree, `output_paths` and non-env `shared_paths` are materialized as instance-scoped read-only projections (`primary_checkout` is unexposed). Do not mutate projected paths; direct all active reproduction/verification temporary outputs and logs to `./scratch/` (or `$TMPDIR`).

## Scientific Problem Context

In paper-craft, the root issue represents a concrete scientific question or computational research problem. Consequently, verification is the ultimate gatekeeper: **did the delivery actually solve the scientific problem?**

Superficial software hygiene (e.g., passing unit tests or linter checks) is necessary but insufficient. Verification must confirm that:
1. Scientific pipelines ran on real data and generated real, authentic outputs.
2. The evidence answers the stated question and meets every required threshold. A negative finding can settle the question.
3. Results are reproducible from the integrated Git HEAD.

## Task Inputs & Invocability Modes

Before starting verification, ensure the necessary inputs are available via one of two modes:

### Mode 1: Issue-Driven Invocation
The caller provides a GitHub issue number or URL (e.g., `#123` or `https://github.com/.../issues/123`):
1. Fetch issue details and comments via `gh issue view <issue> --comments`.
2. Extract the original scientific objective, falsifiable acceptance criteria, and linked child issues/PRs.
3. Identify accepted deliveries for the issue and its children. For each PR, gather the merge SHA and URL. For each zero-diff delivery, gather the accepted work receipt, work and base SHAs, acceptance rationale, and any durable artifact locations.

### Mode 2: Explicit Context Invocation
The caller directly provides structured verification inputs in the prompt:
1. **Original objective:** Parent issue objective and problem statement.
2. **Acceptance criteria:** Explicit list of required scientific and engineering criteria.
3. **Delivery evidence:** The accepted delivery records described above for the issue and its children.
4. **Target commit/tree:** The integrated Git HEAD to evaluate.

## Three-Tier Integrated Verification Protocol

Execute verification against the integrated Git HEAD across three sequential tiers. A failure at any tier halts subsequent tiers and triggers `rework_needed`.

Before running checks, follow the [artifact handoff](../pc-workspace/references/environment.md#artifact-handoff)
for [independent verification](../pc-workspace/references/environment.md#independent-verification) and
prepare for the [workspace check](../pc-workspace/references/environment.md#workspace-check).

### Tier 1: Engineering Sanity & Quality Gates
Validate the assigned integrated checkout against the expected commit before checks. Record that
fixed SHA as `evaluatedHead` throughout verification. For project execution, acquire a [compatible runtime](../pc-workspace/references/runtime.md)
for this revision. Return environment conflicts to the caller without updating the checkout or shared environment.
Verify repository integrity and automated checks on the integrated commit:
- Inspect Git HEAD commit SHA (`git rev-parse HEAD`).
- Apply the [project quality assessment](../lib/project-quality.md) to the integrated scope and current use, including promotion of existing results with no code changes. Reconcile engineering and scientific reviews with the delivered inputs. Fill gaps read-only where permitted and report unresolved gaps. This verification owns objective acceptance in Tier 3.
- Check that PR deliveries are integrated. For zero-diff deliveries, trace the accepted work evidence to its recorded revision and check that it still applies to the assigned integrated HEAD. Report stale or missing evidence as a verification gap.

### Tier 2: Scientific Artifact Authenticity & Non-Triviality
Verify that the declared research artifacts exist in the named environment and represent legitimate computational work:
- Reconcile every required result with its producing job, revision and durable location, or with explicitly permitted reuse and prior acceptance evidence. Report missing outputs even when a previous run left the same pathname.
- Apply the [validation rules](../lib/experiment-execution.md#validate-and-deliver) in place. Use batch evidence of coverage, failures and key summaries to establish that results are substantive and valid. Investigate gaps or suspected placeholders directly.
- Verify that pipeline outputs align structurally with modular standards (e.g., 1:1 mirroring between analytical scripts and result subdirectories).

### Tier 3: Scientific Goal & Reproducibility Check
Independently assess the parent criteria against the integrated Git HEAD:
- Run a read-only check against actual outputs or supporting execution records. A single query may cover multiple criteria. Credit [applicable checks](../lib/project-quality.md#reuse-evidence-and-report-gaps) and run the designated evaluation or reproduction for unresolved criteria or when a fresh run is explicitly required. Keep any authorized reproduction isolated from delivered results.
- Compare observed metrics with the parent thresholds. For central claims or publication, trace decisive values through affected analyses, tables and figures.
- **Test Discovery Rule**: If the issue does not specify an explicit command, inspect workflow targets, benchmark scripts, or test suites. If no automated or falsifiable verification command can be established, reject verification with `rework_needed` citing missing falsifiable gates. Never issue `verified` without verifiable execution evidence.

## Task Outputs

Complete the [workspace check](../pc-workspace/references/environment.md#workspace-check) on both
outcomes and record cleanup findings in `evidence`. Return an evidence-backed JSON report directly
to the caller.

### Verified Outcome
When all engineering checks pass, artifacts are authentic, and scientific goals are satisfied:
```json
{
  "outcome": "verified",
  "summary": "All parent scientific objectives and engineering criteria satisfied by the integrated delivery",
  "evaluatedHead": "<commit SHA evaluated>",
  "evidence": "<Concrete verification commands executed, verified metric values, artifact paths, and test suite logs>"
}
```

### Rework Needed Outcome
When any tier reveals failures, regressions, missing artifacts, or unmet scientific metrics:
```json
{
  "outcome": "rework_needed",
  "summary": "Integrated verification revealed unmet criteria, missing scientific artifacts, or regressions",
  "evaluatedHead": "<commit SHA evaluated>",
  "evidence": "<Console error logs, failed assertion messages, or observed vs. expected metric discrepancies>",
  "gaps": [
    "Engineering gap: <Specific engineering failure, e.g. build failure or broken dependency>",
    "Scientific gap: <Specific research failure, e.g. metric threshold unmet, output artifact empty, or baseline reproduction mismatch>"
  ],
  "reworkGuidance": "<Actionable diagnostic suggestions for addressing the reported gaps>"
}
```

## Quality Requirements & Completion Criteria

Verification is complete only when:
1. **Active verification executed:** Concrete commands were executed against the integrated Git HEAD; no conclusions drawn purely from text claims or closed issue status.
2. **Scientific goals evaluated:** Both engineering tests and scientific artifacts/metrics were evaluated against the parent problem.
3. **Structured diagnosis reported:** Gaps are explicitly categorized into engineering vs. scientific discrepancies with actionable rework guidance.
4. **Boundary strictly observed:** Findings returned to caller without modifying code or dispatching tasks.
