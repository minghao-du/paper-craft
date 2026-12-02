---
name: pc-issue-plan
description: Plan scientific or engineering issues by verifiable execution stages, draft and file bounded sub-issues, and define acceptance gates and dependencies
allowed-tools: Bash, Read, Edit, Write, Glob, Grep
---

# /pc-issue-plan

Plan GitHub issues around verifiable execution stages, preserving the scientific objective and defining bounded child issues with concrete acceptance gates and dependencies.

This skill is invoked directly by a human or agent with a task prompt or issue reference.

## Working directory

Follow [the environment contract](../pc-workspace/references/environment.md) in the prepared
working directory supplied by the caller. For manual use, select an existing checkout or prepare
one with [pc-workspace](../pc-workspace/SKILL.md) before starting.

## Scientific Problem Context

In paper-craft, the root issue is typically a concrete scientific question or computational research problem (e.g., hypothesis validation, algorithmic implementation, baseline reproduction, scientific pipeline construction, or benchmark evaluation).

Preserve the scientific objective throughout decomposition.

- Every child must specify stage-appropriate artifacts or observable state evidence. Cleanup can establish removal of obsolete outputs and consistent configuration references, data preparation can produce validated splits, and experiments can produce checkpoints, metrics, and figures.
- Acceptance gates must be automated and falsifiable for that stage. Distinguish execution feasibility from scientific findings, and derive scientific thresholds from the parent requirements.

## Task Inputs

Before starting work, ensure the relevant inputs are available:
1. **Issue context:** Issue number, title, description, comments, and any existing sub-issues (`gh issue view <issue> --comments`).
2. **Goal & constraints:** Primary scientific objective, delivery budget, and explicit architectural or operational constraints.
3. **Repository context:** Current repository working tree, documentation (`CONSTITUTION.md`, `DESIGN.md`), related issues or pull requests.

## Scope Reassessment

When the brief asks to reassess an existing plan, inspect the original objective, unchanged
acceptance criteria, authorized scope, prior attempts, and current artifacts. Preserve existing
issue-tracker state for an assessment-only request. Return the assessment before the normal
issue-filing procedure. Keep the depth-1 boundary for any proposed children.

Report an evidence-backed professional conclusion with rationale and affected objectives.

- `revised_plan` — A concrete alternative within the current authorization can meet all required
  criteria. Include bounded tasks, dependencies, completion evidence, and gates invalidated by
  the change. Identify consistency or recovery work needed for partial modifications.
- `optional_improvement` — The outstanding work is optional under existing acceptance criteria.
  Cite evidence that required criteria remain satisfied and that the handoff state is consistent.
- `decision_required` — Progress requires a scope, acceptance, or prerequisite decision. State
  the specific decision, alternatives, and consequences.

Reassessment is complete when its conclusion is supported, partial-state risks are accounted
for, and the caller can identify the next action or decision from the report.

## Planning & Decomposition Procedure

### Step 1: Establish objective & depth check
Read the assigned issue, original scientific objective, constraints, existing child issues, and metadata.
Verify repository and issue identity from the provided brief or environment.

#### Depth-1 strict boundary check
Run `inspect` from the [Issue tree helper](references/issue-tree.md) before deciding whether the
issue is a root. Reconcile the report with planning context and any legacy parent candidate before
classifying depth. Ordinary related-issue links establish context only.
- **If already a sub-issue:** strictly bypass decomposition. Return:
  ```json
  {
    "outcome": "direct",
    "summary": "Atomic sub-issue execution",
    "reason": "Depth limit reached: Issue is already a sub-issue and must be executed as an atomic unit."
  }
  ```
  Halt planning and yield execution to direct delivery. Never nest sub-issues within sub-issues.

Root status establishes hierarchy depth. For a root, decide delivery granularity separately in Step 2.

### Step 2: Identify verifiable execution stages
For a root issue, produce a stage table before choosing an outcome. Cover every proposed phase and parent acceptance requirement, recording each candidate's deliverable or observable state, automated acceptance gate, and prerequisites. Record retained stages and reasons for merging or rejecting candidates. A clear objective, one module, or a single feasible PR can still contain multiple stages.

Consider cleanup and contract repair, data preparation, feasibility validation, remaining execution, and analysis or synthesis where the work requires them. Each candidate must have a meaningful completion checkpoint that enables downstream work or can be accepted separately. Keep routine commands and small implementation steps inside their owning stage.

For multiple configurations or batch runs, inspect existing evidence for the shared execution path under the current data and workflow. If feasibility remains unverified, separate a representative configuration and make the remaining runs depend on its passing feasibility gate. Group the remaining configurations that share the same procedure and acceptance contract. Existing applicable evidence can justify a combined execution stage.

An issue **must be decomposed** (`outcome: "decomposed"`) when at least two such stages exist. Module boundaries, delivery budgets, and experimental uncertainty can help locate checkpoints.

Return `direct` only when the table leaves one cohesive delivery stage. Explain why each other candidate lacks a meaningful separate acceptance checkpoint. Shared files, sequential execution, and a common final scientific gate alone do not justify merging independently verifiable stages. Include the table and rationale in the planning report for either outcome.

```json
{
  "outcome": "direct",
  "summary": "Atomic issue delivery",
  "reason": "<Why the work has one cohesive delivery stage and no further meaningful acceptance checkpoints>"
}
```

### Step 3: Plan children (Decomposition)
When decomposition is required, propose bounded child issues and actionable worker briefs:

#### Child count and coverage
A decomposed plan normally contains **2–4 direct sub-issues**, including existing children retained in the plan. Choose the smallest count that preserves bounded responsibilities and meaningful acceptance checkpoints. Reserve **5** for unusually complex tasks, explaining why grouping into four would make a child unbounded or obscure a critical dependency or feasibility gate. Five is a hard maximum.

Several execution stages can belong to one child when they share a coherent acceptance contract. Group repeated runs and adjacent preparation work where appropriate, retaining their individual checks and critical feasibility gates. Explain the grouping. Stage count alone does not justify an equal number of children.

Map every parent requirement to a child, including configuration, scripts, interfaces, and tests. Assign implementation work to the stage that needs it. Reuse existing children where they cover planned work, and resolve an over-limit plan before filing additional children. Apply these constraints to reassessment proposals as well.

#### Planning standards & rigor
Incorporate strategic review discipline before finalizing children:
- **Stage deliverables:** Explicitly list expected artifacts or state evidence and their paths where applicable.
- **Scope discipline:** Define each child's bounded responsibility.
- **Falsifiable gates:** Every child task must have an observable, automated acceptance gate (tests, CLI assertions, pipeline dry-run, or benchmark scripts). Assign local behavioral checks to implementation children and integrated scientific thresholds to the final evaluation child. Preserve every parent threshold in the coverage map.
- **Cost & complexity check:** Verify any algorithmic complexity or resource claims with back-of-the-envelope calculations. Flag scaling cliffs or unrealistic performance assumptions.
- **Dependency & collision graph:** Distinguish strict prerequisites (`blockedBy`) from resource/file collision constraints.

#### Sub-issue drafting and filing
1. For each planned child, draft a stage-specific issue following the [issue brief](../lib/issue-brief.md), with the stage's artifacts or state evidence and its own falsifiable success criteria.
   - Copy the parent's Decisions, Constraints & preferences, Implementer latitude, and Assumptions that bear on this stage into the child's own sections. The copy is a snapshot at filing time; repeating them across issues is intended.
   - Build the child's `## Reference` under the [local reference index rules](../lib/issue-brief.md#local-reference-index). Copy each parent reference needed to execute or accept this stage into the child itself. Preserve its name and GitHub URL for a PR or issue, or its name and absolute local path for other materials. Resolve stale or missing entries and index every additional source introduced by the child.
2. Write local drafts as `ISSUE-<slug>.md`. Check each child as a standalone brief before marking it ready or filing it. Verify its GitHub references and local files against the stage's inputs and acceptance evidence, and distinguish existing materials from outputs still to be created. If a required source is missing, report the specific gap and keep that child pending.
3. A request to execute or deliver the root issue authorizes creating the necessary children: complete filing and relationship verification before returning the execution plan. Explicit assessment-only or draft-only requests stop at the report and local drafts. Reconcile the plan with existing native children and tasklist entries before creating anything. Reuse matching issues. Submit new drafts via `/pc-issue-file` with explicit CREATE intent and target repository, distinguishing the parent reference from an issue to update.
4. Run `plan` from the [Issue tree helper](references/issue-tree.md) with the full set of authorized
   child identities. Supply only children from the accepted plan. On partial failure, report filed
   issue numbers, verified links, and pending synchronization. Retry from live state after resolving
   reported conflicts.
5. Return the assignment plan structure:
   ```json
   {
     "outcome": "decomposed",
     "summary": "Decomposed into bounded child issues",
     "plan": {
       "goal": "<parent goal>",
       "constraints": ["<constraint 1>", "..."],
       "tasks": [
         {
           "number": 101,
           "title": "<child title>",
           "brief": "<actionable worker instructions>",
           "blockedBy": [],
           "ready": true
         },
         {
           "number": 102,
           "title": "<child title 2>",
           "brief": "<actionable worker instructions>",
           "blockedBy": [101],
           "ready": false
         }
       ]
     }
   }
   ```

## Quality Requirements & Completion Criteria

A planning task is complete only when all criteria are met:
1. **Depth boundary strictly observed:** No sub-issues nested beneath existing sub-issues.
2. **Explicit falsifiable criteria:** Every planned child issue includes concrete, automated acceptance gates and stage-appropriate artifacts or state evidence.
3. **Accurate dependency tracking:** `blockedBy` arrays reflect actual technical prerequisites.
4. **Issue tracker synchronization:** For delivery or issue-filing tasks, every child has a real issue number, and read-back native parent/child relationships and the parent tasklist match the plan. Partial filing or synchronization failure is an incomplete plan; report resumable state rather than a dispatch-ready success.
5. **Bounded, complete plan:** The child-count and coverage constraints hold before returning or filing a plan.

## Task Outputs

- Direct execution: `{ outcome: "direct", summary: "...", reason: "..." }`
- Decomposed execution: `{ outcome: "decomposed", summary: "...", plan: { tasks: [...] } }`
- Root planning report with the stage table, candidate disposition reasons, and parent-requirement coverage.
- Scope reassessment: `{ outcome: "revised_plan" | "optional_improvement" | "decision_required", summary: "...", ... }` with the supporting assessment described above.
- Filed GitHub child issues, verified native parent/child relationships, and updated parent tasklist for delivery or issue-filing requests.
- Report the decision or plan directly to the calling agent or user.
