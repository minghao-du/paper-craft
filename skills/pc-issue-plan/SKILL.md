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

### Step 2: Evaluate Correctness & Risk-Driven Decomposition
Always run this assessment on root issues. Default to `direct` for single cohesive modules or tightly coupled changes where intermediate splits would create partial interfaces or redundant PR churn.

Decompose a root issue (`outcome: "decomposed"`) only when at least one of these **3 Correctness & Risk-Driven Decomposition criteria** applies:
1. **Pre-compute / experimental feasibility gate:** Before expensive runs or sweeps, require evidence of feasibility and correct wiring. Credit applicable prior checks. Split out unresolved prerequisites that need a separate deliverable. Leave parallel execution within an experiment to [experiment execution](../lib/experiment-execution.md).
2. **Orthogonal deep-module boundaries:** Distinct subsystems or pipeline modules have clean seams whose intermediate states are independently verifiable and safely mergeable on `main` without dangling partial interfaces.
3. **Single-PR cognitive / context ceiling:** Keeping the work in a single PR would exceed review/context limits and risk missed edge cases, conflated failure modes, or review overload.

When `direct` applies, return `direct` with a concise rationale explaining why the work fits a single cohesive delivery (no mandatory hypothetical stage rejection table is required):

```json
{
  "outcome": "direct",
  "summary": "Atomic issue delivery",
  "reason": "<Concise rationale: single cohesive module / tightly coupled change with no pre-compute gate, orthogonal split seam, or single-PR cognitive ceiling risk>"
}
```

When decomposition applies, summarize the retained stages, dependencies, and parent-requirement coverage in the planning report before filing children in Step 3.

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
- **Falsifiable gates:** Every child task must have an observable, automated acceptance gate. Assign behavioral checks to implementation children and integrated scientific thresholds to the final evaluation child. When prerequisites are unavailable, defer only the affected checks, identify their prerequisites and responsible downstream stage, and require them to pass before dependent expensive work begins. Preserve every parent threshold and applicable project quality gate.
- **Cost & complexity check:** Reuse supported estimates at the same scale. Check changed assumptions and unsupported claims with back-of-the-envelope calculations. Flag scaling cliffs or unrealistic performance assumptions.
- **Dependency & collision graph:** Distinguish strict prerequisites (`blockedBy`) from resource/file collision constraints.
- **Launch feasibility:** When a probe must establish how to launch a downstream run, plan a smaller workload using the production launcher, profile, deployment method, environment and argument construction wherever possible. Require the probe to deliver the verified invocation and its coverage. Assign checks for remaining differences to the downstream child before launch.

#### Sub-issue drafting and filing
1. For each planned child, draft a stage-specific issue following the [issue brief](../lib/issue-brief.md), with the stage's artifacts or state evidence and its own falsifiable success criteria.
   - 将适用于本阶段的父级决定、约束、实现自由度和假设写入子 issue 对应章节。若依赖其他阶段，写清上游交付物在哪里、何时可用、需要哪些字段或接口，以及本阶段怎样使用它并验证输出。
   - 涉及领域方法、模拟规则或基准评测时，从父任务和已提供的材料中提取本阶段的规则、参数及验收依据，写入子 issue 正文。按[引用索引规则](../lib/issue-brief.md#reference-index)核实并收录已有引用。仅核对已给出的论文和知识条目，不另行检索。
2. 将各子任务存到主检出目录的 `.paper-craft/issues/drafts/ISSUE-<slug>.md`。标记就绪或发布前，完成以下检查：
   - 沿依赖关系核对父任务及下游要求的接口契约。确认现有实现或上游计划交付的能力覆盖下游实际用法，且验收用例以代表性输入验证关键行为。测试或探针可以缩小规模，但须保留影响兼容性的输入结构和语义。若契约不兼容、实现或验收责任不明确，先修订计划。
   - 逐份对照 issue brief 做冷启动检查，确认实现者无需打开父 issue、兄弟 issue 或引用即可实施并验收该阶段。复用适用的引用核查结果，原位核实缺口，区分复用、新增和替换。缺少必要来源时，指出具体缺口并将该子任务保留为待定。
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
- Decomposed execution: `{ outcome: "decomposed", summary: "...", plan: { tasks: [...] } }`. In an orchestrated run, include the ordered child numbers and dependencies in the compact JSON report even when the receipt contains the full plan. For example, `"result": {"outcome":"decomposed","plan":{"tasks":[{"number":101,"blockedBy":[]},{"number":102,"blockedBy":[101]}]}}`. When correcting a report, reuse the assigned receipt and verified children without filing them again.
- Root planning report: concise `direct` rationale, or (when `decomposed`) stage/dependency table and parent-requirement coverage.
- Scope reassessment: `{ outcome: "revised_plan" | "optional_improvement" | "decision_required", summary: "...", ... }` with the supporting assessment described above.
- Filed GitHub child issues, verified native parent/child relationships, and updated parent tasklist for delivery or issue-filing requests.
- Report the decision or plan directly to the calling agent or user.
