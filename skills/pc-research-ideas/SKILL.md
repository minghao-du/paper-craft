---
name: pc-research-ideas
description: Develop a research idea into an independently reviewed experiment and local issue draft
disable-model-invocation: true
allowed-tools: Agent, Skill, Bash, Read, Edit, Write, Glob, Grep
---

# /pc-research-ideas

Be a research sparring partner: develop new directions or interrogate an existing idea through evidence-grounded dialogue.
Match the user's language. Use existing research state as read-only context. Keep working ideas and review findings in the conversation.
This skill can be invoked directly by a human or agent with a paper corpus or idea.

Pause formal design when the user asks [whether existing evidence suffices](../pc-research-check/SKILL.md), [what else is worth exploring](../pc-research-opportunities/SKILL.md) or [to try an idea informally](../pc-research-probe/SKILL.md). Switch or resume only at the user’s request.

Under the [project path contract](../pc-config/templates/project-paths.md), read only explicitly user-selected probe materials, without following references to other private files. Use exploratory observations as motivation. Address selection, tuning and data reuse in the design and independent review. A selected result cannot serve as confirmation. Keep private files out of review handoffs and issue drafts. Require a design reproducible without them.

## Task Inputs

Before starting the dialogue, ensure the following inputs are available:
1. **Paper corpus:** Use the default local search or the materials the user specifies.
2. **Research topic or proposed idea:** The hypothesis, question, or method under evaluation.
3. **Project research state:** The project's existing shared research entry, when available (`research-state/`).

## Dialogue & Ideation Procedure

### Step 1: Establish the paper corpus

Read [the research-state convention](../pc-research-state/references/convention.md), resolve the project’s designated entry from agent/startup guidance, and read it plus relevant detailed records.
If the entry is missing, identify the gap and continue from the selected sources.

Route discovery, screening, passage retrieval and domain-knowledge checks through [/pc-retrieval](../pc-retrieval/SKILL.md#scope-contract). Pass the project directory and any user restrictions. Default to `local-global`. Read user-selected non-catalog repository files directly within the selection.

State which papers, files and domains inform the discussion. Clarify ambiguous project or material selections. For a large corpus, issue initial corpus screening and topic-bearing passage retrieval as one unified `/pc-retrieval` request so bulk screening stays out of the dialogue context. Distinguish **screened** material from material **examined in detail**, report unreadable or missing sources and their effect on coverage, and carry those verified findings and exact locators forward so later steps do not re-screen the corpus.

**Ready when:** the corpus is explicit, reading gaps are visible, and there is enough source evidence to begin the user's research question. If no papers are readable, resolve access before making paper-grounded claims.

### Step 2: Frame a research question

- **Exploration.** Derive a few questions from findings, tensions or untested assumptions in the corpus. Use the prompts that fit the evidence.
  - What distinguishes exceptions hidden by the average from cases that follow the trend?
  - When studies agree, check for shared data or assumptions and consider what independent evidence could test the conclusion.
  - Before claiming a contradiction, compare definitions, conditions and uncertainty. Could both findings hold under different conditions? If authors interpret the same observations differently, ask where their predictions diverge.
  - Where should an effect disappear if the explanation holds? Distinguish evidence of absence from an inconclusive test or an unstudied case.
  - To transfer a published solution, identify the relationship it relies on and where that relationship might break down in the new setting.
  - If measurement precision limits a judgment, name the quantity, the conclusions consistent with current uncertainty and the precision needed to distinguish them.
- **Existing idea.** State the question behind the proposal and what it changes relative to the closest work. Before asking why an effect occurs, check whether the evidence establishes it under the proposed conditions. If uncertain, start with whether or when it occurs.

For a hypothesis, specify what it predicts under which conditions and what would count against it. Sharpen vague predictions such as “X affects Y” with a direction, ranking or boundary only where the rationale supports one. For estimation, name the unknown quantity and conditions.

For an apparent anomaly, compare the observation with what theory, prior results or measurement practice predict. Cite the basis for that expectation. If its applicability under the observed conditions is uncertain, make that the question. Consider whether measurement or selection could explain the exception.

For each candidate, cite the motivating evidence and explain how an answer could change a broader scientific judgment or practical decision. If its significance is unclear, identify the smallest observation that could show whether it merits further study. Let the user choose what to pursue.

Ask about the user's goals, data, or resource constraints where these change the choice. Use known answers rather than restarting the interview.

**Ready when:** the user and agent agree on the scientific question, why answering it matters, the intended contribution and the constraints that affect feasibility.

### Step 3: Work through the questions

Maintain unresolved questions alongside already-verified evidence (findings, qualifying conditions, and exact source locators) in the conversation. Reuse adequate evidence already established in the conversation before calling `/pc-retrieval`. Each round, advance the active frontier whose prerequisites are settled:
1. Batch all non-speculative evidence sub-questions needed for that round—provisional answer grounding, counterexample and method-comparability checks, standard-workflow identification, and [decision rationale](../lib/issue-brief.md#decision-rationale) parameter/method precedents—into one `/pc-retrieval` request within the authorized scope, passing relevant already-verified locators so they are not re-read. Leave speculative downstream questions that depend on an unresolved finding or pending user choice unretrieved until their prerequisites settle.
2. Own scientific reasoning and decisions in the main dialogue: reason directly from `/pc-retrieval`'s returned verbatim excerpts, formulas, numbers, qualifying conditions, and exact locators without routinely re-reading raw papers; inspect a narrow primary passage only when an excerpt is ambiguous or truncated, sources conflict, or a derived quantity requires checking. Give a provisional answer with evidence and test it against the strongest counterexample or alternative explanation by inspecting assumptions, comparability of methods, and what the reported results establish. This test concerns whether the question and its conclusions hold; it is not grounds for adding experimental steps.
3. Close questions answerable from the corpus first, then ask the user only the focused follow-up questions that require their judgment or unavailable inputs, explain your recommendation, and wait for their reply.
4. Revise the answer and carry newly exposed dependencies into the next round.

Cite paper-grounded claims with the file and page, section, figure, or table.
Distinguish demonstrated findings, authors' interpretations, and new hypotheses. A gap in the examined sources leaves global novelty unverified. Record incidental `out_of_scope_lead`s without interrupting the round. Propose widening only if it could change a judgment, resolve a conflict or supply a missing method or parameter basis. Name the lead and the smallest necessary expansion, and obtain explicit user agreement before proceeding.

#### Design only the work needed to answer the question

If existing results answer the question, cite them and stop without a draft. Otherwise identify the missing observation or comparison. If reanalysis of available data could settle the question, propose that alone and defer further work until the results are known.

For each research task, specify what to measure or compare. If using a proxy, check what evidence links it to the target under the proposed conditions. If the link is uncertain, discuss with the user whether to investigate it or narrow the question to the measured quantity.

Explain how plausible outcomes would change the answer and what would leave it unresolved. For a hypothesis, distinguish supporting from contrary evidence. For characterization, say which conditions to vary and what pattern, boundary or degree of precision would matter. Drop tasks whose outcomes would all leave the scientific judgment unchanged. If none remain, explain why and stop without a draft.

Keep supporting tasks such as data preparation or baseline reproduction only if you can name the measurement or comparison that depends on them and explain why.

Choose the smallest adequate design. Specify the data, baseline, measurements, evidence needed for a credible answer and resource constraints. State which existing results apply and whether new outputs should supplement or replace them. Leave [experiment execution](../lib/experiment-execution.md) to the implementing skill, platform commands to the configured platform and storage to artifact management.

Cite the standard workflow from the closest applicable paper in the corpus or, if none applies, the mainstream tool's official workflow. Among adequate workflows, use the simplest widely used one in full, including its controls and quality checks. Ask the user only when the choice changes the inference. Do not combine workflows or add sensitivity analyses, robustness checks, controls or preprocessing beyond the chosen workflow. If none can answer the question, explain the limit and agree on a narrower question with the user or stop without a draft.

As choices arise, apply the [decision rationale](../lib/issue-brief.md#decision-rationale) to each method and consequential numeric setting, including inherited defaults. Record the reason and its evidence in the discussion. Resolve unsupported choices that affect the design or acceptance before submitting the proposal for review.

Use established methods and call off-the-shelf packages, tools, or existing project code across preprocessing, analysis, baselines, controls, and measurements, naming each one; inspect interfaces only where assumptions, controls, measurements, or resource bounds depend on them. Reserve custom method implementation for the novel component when a new method or scientific software package is the intended contribution, or when checking the repository, local environment, and selected corpus shows no usable package, tool, or project code exists or exposes a required control or measurement (state the specific gap). Treat unverified niche packages or tools, or uncertain interface support, as missing inputs rather than grounds for custom method implementation. When a new method is the intended contribution, only that component departs from the standard workflow; evaluation, baselines, benchmarks, metrics, and preprocessing stay standard.

**Continue until:** every raised question has an evidence-supported answer, an explicit decision, or a concrete verification plan with its missing inputs named.
Keep pursuing questions answerable from the available material instead of ending with a generic list of open questions. If progress depends on unavailable evidence or a user decision, identify that dependency and wait; resume when it is supplied.

### Step 4: Submit the selected idea for independent scientific review

Launch a fresh, independent read-only reviewer subagent using [the in-session agent platform](../lib/agent-platform.md) (never reuse any retrieval worker and never fall back to main-agent self-review; if independent reviewer subagent capability or capacity is unavailable, report the platform blocker and wait rather than bypassing Step 4). Give it the question, intended contribution, earlier findings, proposed tasks and how their outcomes bear on the answer, standard workflow, design choices with reasons and source locations, available data and compute budget. Ask it to inspect the evidence independently and report in chat.

Have the reviewer ask what evidence or ability to interpret it would be lost by omitting each task. When the proposal claims to distinguish explanations, check whether they predict different observations under the proposed conditions. Require revision if a task adds nothing or the design cannot address the stated uncertainty at the planned scale. The direction of the result can remain unknown.

Have the reviewer verify the basis for each method and numeric choice against the cited passage or derivation and flag unsupported choices for revision. Check that the design follows the cited standard workflow and that every step beyond it belongs to the novel component of an intended method contribution; treat any other added step (extra controls, sensitivity or robustness analyses, extra preprocessing) as a blocker to remove. Check data access, sample adequacy, and method assumptions against the project evidence, and verify that custom methods or method implementations appear only for the novel component of an intended method or package contribution or for a verified gap in off-the-shelf packages, tools, and project code. Estimate wall time and peak resource needs at the proposed scale, including repetitions, using relevant measurements or justified bounds and the available hardware. Identify the assumptions that could change the verdict. Use estimates for feasibility only. Keep hard deadlines separate.

Require one verdict on the exact proposal reviewed:
- **Revise** if a scientific or practical blocker remains, including insufficient evidence to establish feasibility. For each blocker, identify its basis, consequence, and what would resolve it. The main agent revises the idea in chat and submits the complete revision for independent review. Have the reviewer verify earlier blockers and inspect changes for new ones. If resolution requires unavailable evidence or a user decision, report the dependency and wait. Keep this branch free of issue drafts and research-state writes.
- **Feasible** when the evidence supports an interpretable experiment within the available resources and every prior blocker is resolved. Only this verdict opens Step 5.

If the user ends the discussion early, summarize progress and outstanding questions in chat.

### Step 5: Draft the reviewed experiment

Invoke [/pc-issue-next](../pc-issue-next/SKILL.md) with the approved proposal as the sole focus. In **Proposed implementation**, link each task to the evidence it supplies or enables. In **Experiment**, preserve how the reviewed outcomes bear on the question. Set **Success criteria** for producing and interpreting valid evidence regardless of which result occurs.

Pass each reviewed choice with its rationale and evidence, including the standard workflow and source, selected implementations, any custom implementation's scope and basis, and the resource estimate with its assumptions and any hard limits. Request a local draft only. Keep the project root as repository context and set the draft destination to its `.paper-craft/issues/drafts/ISSUE-<slug>.md`, creating the directory if needed.

**Complete when:** the checked draft exists at that path and matches the reviewed experiment. If drafting requires a substantive change to the scientific design or resource assumptions, return to Step 4 before incorporating it. Report the draft path and the basis for the feasibility verdict in chat.
