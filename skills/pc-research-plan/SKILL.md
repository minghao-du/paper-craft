---
name: pc-research-plan
description: Create or update the research route in a Project's shared local research state
disable-model-invocation: true
allowed-tools: Bash, Read, Edit, Write, Glob, Grep
---

# /pc-research-plan

Develop or update the research route for the project's designated research entry.
This skill produces a scientific research overview, independent of code implementation; its scope is the plan and its discovery pointer, not research execution.
This skill can be invoked directly by a human or agent with a research query or topic. Use the user's language for the plan and discussion.

## Task Inputs

Before executing, verify the following inputs:
1. **Target project & research entry:** Designate or resolve the project's research home from agent/startup guidance (`research-state/`).
2. **Research question or intent:** The user's research topic, hypothesis, empirical gap, or investigation goals.
3. **Context & supporting documents:** Pre-existing discussions, literature notes, or experimental data.

## Planning Procedure

### Step 1: Establish the research intent

Resolve the target project from the user's request or the current project when unambiguous; ask when the target is unclear.
Resolve its fixed entry from agent/startup guidance and read the entry, relevant linked records, and materials supplied by the user.
If absent, report available sources and information gaps, then use [/pc-research-state](../pc-research-state/SKILL.md) to establish one designated home and pointer under [the research-state convention](../pc-research-state/references/convention.md); label reconstructed or unverified content explicitly.
Use existing discussions and documents rather than restarting settled decisions. Papers, a manuscript, and implementation code are not prerequisites.

Establish the research question, motivation, intended contribution, scope, and constraints that affect the research route.
Resolve facts available in the materials yourself and cite the source for substantive scientific claims.
Distinguish established findings from proposed hypotheses.
When reusable domain background, literature evidence, or documented gaps apply, consult [/pc-retrieval](../pc-retrieval/SKILL.md#scope-contract) with the project directory and any user restrictions. Default to `local-global`. Use `open` only when the user asks to explore external directions.

When intent or key research choices are missing, ask focused questions with recommendations and wait for the user's answers.
Ask about choices that change which research question to pursue. Empirical questions can remain open.

**Done:** The research objective and scope are shared with the user, and unresolved scientific questions are explicit enough to describe a proposed route.

### Step 2: Shape the overview

Lead with the main scientific question and group supporting questions beneath it. For example, put method validation under the inference it enables unless validation is itself the contribution. Adapt headings to the project.

- **Question and motivation.** What remains unknown, and what does that prevent us from explaining or deciding? Use available evidence to show how the specific gap limits that broader judgment.
- **Contribution and scope.** Explain what the proposed directions together could establish and what would remain open. If a prediction proves wrong, which inferences depend on it and what could we still learn? For an application, name the decision the findings could inform and any further evidence needed to act on them.
- **Existing findings.** Summarize observations with the actual method and evidence needed to interpret them. On updates, identify which part of the original question each result answers, what remains open and which questions arose from the result.
- **Proposed work.** Give each untested idea one or two sentences naming the comparison or question and what it could clarify, including follow-ups embedded among findings. Omit procedures, parameter settings, deliverables and conditions for moving to another stage.
- **Open questions and constraints.** Place each consequential constraint beside the inference it limits. If the proposed work can answer only a narrower question, state it and leave the broader gap explicit.
- **Sources.** Link the supporting materials.

For example, suppose the plan asks whether inferred divergence dates depend on a mass-extinction assumption. After the comparison, an update might read “Omitting the event shifted the estimated date from 72 to 73 million years ago. Both estimates could share a bias. Independent age constraints could test whether either date is plausible.”

**Done:** A reader can trace each finding to evidence, each proposed direction to a specific uncertainty in the main question and each intended contribution to work that could support it.

### Step 3: Update the shared research state

Give the agreed route and sources to [/pc-research-state](../pc-research-state/SKILL.md) for writing into the same entry, with detail linked only when complexity warrants it.
Preserve relevant findings, interpretations, and useful unfinished discussion; keep each full analysis in one place.
Stop maintaining a parallel `RESEARCH-PLAN.md`; existing materials are inputs, not a second authority.
Keep task progress in the original task system.
Add or update the discovery sentence from the convention in related repository/startup guidance, resolving to the same absolute entry from every checkout and preserving unrelated instructions.
A recorded plan does not authorize research execution.

**Done:** The shared state expresses the agreed route and related guidance resolves to its unique entry.

### Step 4: Verify and report

Read the updated state against the agreed question, motivation, contribution, scope and open questions. Move completed comparisons out of proposed work. For any planned replication, state what uncertainty it addresses. Apply Step 2 to follow-ups embedded among results and remove implementation detail from proposals.
Check that local source links and the discovery pointer resolve, and that unrelated agent guidance is preserved.
Report missing source access or broken references as gaps rather than implying they were verified.

**Done:** Report links to the research entry and discovery pointer, summarize whether this was a creation or update, and identify any remaining research decisions or evidence gaps.

## Quality Requirements & Completion Criteria

1. **Epistemic honesty:** Hypotheses are clearly distinguished from established evidence.
2. **Pointer resolution:** Discovery pointer in repository guidance resolves to the canonical research entry.

## Task Outputs

1. **Research plan entry:** Written or updated plan in the designated research state via `/pc-research-state`.
2. **Summary:** Research direction, open questions, and discovery pointer.
