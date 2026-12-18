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

For a user-requested [informal probe](../pc-research-probe/SKILL.md) or [assessment of current work](../pc-research-opportunities/SKILL.md), pause formal design. Switch or resume only at the user’s request.

Under the [project path contract](../pc-config/templates/project-paths.md), read only explicitly user-selected probe materials, without following references to other private files. Use exploratory observations as motivation. Address selection, tuning and data reuse in the design and independent review. A selected result cannot serve as confirmation. Keep private files out of review handoffs and issue drafts. Require a design reproducible without them.

## Task Inputs

Before starting the dialogue, ensure the following inputs are available:
1. **Paper corpus:** Selected papers, reading lists, or repository documents.
2. **Research topic or proposed idea:** The hypothesis, question, or method under evaluation.
3. **Project research state:** The project's existing shared research entry, when available (`research-state/`).

## Dialogue & Ideation Procedure

### Step 1: Establish the paper corpus

Read [the research-state convention](../pc-research-state/references/convention.md), resolve the project’s designated entry from agent/startup guidance, and read it plus relevant detailed records.
If the entry is missing, identify the gap and continue from the selected sources.

Route paper corpus discovery, screening, passage retrieval, and reusable domain-knowledge checks (methods, assumptions, failure modes) through [/pc-retrieval](../pc-retrieval/SKILL.md) within the established evidence boundary:
- Use `explicit-targets` scope when the user selects specific files, papers, sections, DOIs, or domains; read user-selected non-catalog repository files directly only within that explicit boundary.
- Otherwise, use `project-bound` scope on the specified project directory (or the current project when unambiguous), restricting strictly to the target project's bound `.paper-craft/refs.jsonl` papers and `.paper-craft/knowledge.json` domains while keeping unbound domains, unbound global papers, and external sources closed unless the user explicitly approves widening the scope.

State which corpus files/papers and bound domains this discussion uses; ask for a choice when the project or selection is ambiguous. For a large corpus, issue initial corpus screening and topic-bearing passage retrieval as one unified `/pc-retrieval` request so bulk screening stays out of the dialogue context. Distinguish **screened** material from material **examined in detail**, report unreadable or missing sources and their effect on coverage, and carry those verified findings and exact locators forward so later steps do not re-screen the corpus.

**Ready when:** the corpus is explicit, reading gaps are visible, and there is enough source evidence to begin the user's research question. If no papers are readable, resolve access before making paper-grounded claims.

### Step 2: Frame a research question

- **Exploration:** connect concrete findings, tensions, or untested assumptions in the corpus to a small set of candidate questions. Explain why each matters and what evidence motivates it; let the user choose what to pursue.
  When a paper in the corpus offers a worked solution, consider whether the relationship that made the solution possible also holds in another setting. If that analogy motivates a candidate question, name the relationship and the condition most likely to break it.
  When measurement uncertainty leaves a scientific judgment unresolved, consider the quantity worth measuring more precisely. State which conclusions fit the current uncertainty and how precise the measurement would need to be to distinguish them.
- **Existing idea:** restate the proposed contribution as a question or falsifiable hypothesis. Identify what it changes relative to the closest work in the corpus.

When a question rests on an apparent anomaly, cite the theory, prior result, or measurement practice that grounds the expectation. State what was expected under which conditions and what was observed. If it is unclear whether the expectation applies under the observed conditions, frame that uncertainty as a research question.

When deciding whether to pursue an anomaly, explain what learning its cause or scope would change about a scientific judgment or practical decision. If its significance is still unclear, identify the smallest observation that would help decide whether it merits further study.

Ask about the user's goals, data, or resource constraints where these change the choice. Use known answers rather than restarting the interview.

**Ready when:** the user and agent are discussing the same research question, its intended contribution, and the constraints that affect its feasibility.

### Step 3: Work through the questions

Maintain unresolved questions alongside already-verified evidence (findings, qualifying conditions, and exact source locators) in the conversation. Reuse adequate evidence already established in the conversation before calling `/pc-retrieval`. Each round, advance the active frontier whose prerequisites are settled:
1. Batch all non-speculative evidence sub-questions needed for that round—provisional answer grounding, counterexample and method-comparability checks, standard-workflow identification, and [decision rationale](../lib/issue-brief.md#decision-rationale) parameter/method precedents—into one `/pc-retrieval` request within the authorized scope, passing relevant already-verified locators so they are not re-read. Leave speculative downstream questions that depend on an unresolved finding or pending user choice unretrieved until their prerequisites settle.
2. Own scientific reasoning and decisions in the main dialogue: reason directly from `/pc-retrieval`'s returned verbatim excerpts, formulas, numbers, qualifying conditions, and exact locators without routinely re-reading raw papers; inspect a narrow primary passage only when an excerpt is ambiguous or truncated, sources conflict, or a derived quantity requires checking. Give a provisional answer with evidence and test it against the strongest counterexample or alternative explanation by inspecting assumptions, comparability of methods, and what the reported results establish. This test concerns whether the question and its conclusions hold; it is not grounds for adding experimental steps.
3. Close questions answerable from the corpus first, then ask the user only the focused follow-up questions that require their judgment or unavailable inputs, explain your recommendation, and wait for their reply.
4. Revise the answer and carry newly exposed dependencies into the next round.

Cite paper-grounded claims with the file and page, section, figure, or table.
Distinguish demonstrated findings, authors' interpretations, and new hypotheses from this discussion. A gap in the selected corpus establishes only a local gap; global novelty remains unverified. Keep incidental `out_of_scope_lead`s noted without interrupting the round; propose widening the corpus—naming the specific lead and the minimal scope expansion needed (such as named local papers, `local-global`, or `open`)—only when it could change a scientific judgment, resolve conflicting evidence, or supply a missing methodological or parameter basis, and obtain the user's explicit agreement before widening.

Design the smallest experiment that answers the empirical question by following the field's standard workflow for the task. Take it from the closest paper in the corpus; if none applies, use the mainstream tool's official standard workflow. Cite the source for the workflow. When several standard workflows exist, use the most common and simplest one in full without combining parts of different workflows; ask the user only when the choice would change the conclusion. Specify the data, baseline, measurement, and resources. For a hypothesis test, identify outcomes that would support or undermine the hypothesis; for a characterization study, state the conditions to vary. Include only the controls and quality checks the standard workflow itself contains. Do not add sensitivity analyses, robustness checks, extra controls, extra preprocessing, or other defensive steps beyond it: such steps are rarely used, their soundness is unestablished, and they invite reviewer objections that the common workflow avoids. An experiment plan addresses how to find out; the scientific answer remains open until evidence exists.

As choices arise, apply the [decision rationale](../lib/issue-brief.md#decision-rationale) to each method and consequential numeric setting, including inherited defaults. Record the reason and its evidence in the discussion. Resolve unsupported choices that affect the design or acceptance before submitting the proposal for review.

Use established methods and call off-the-shelf packages, tools, or existing project code across preprocessing, analysis, baselines, controls, and measurements, naming each one; inspect interfaces only where assumptions, controls, measurements, or resource bounds depend on them. Reserve custom method implementation for the novel component when a new method or scientific software package is the intended contribution, or when checking the repository, local environment, and selected corpus shows no usable package, tool, or project code exists or exposes a required control or measurement (state the specific gap). Treat unverified niche packages or tools, or uncertain interface support, as missing inputs rather than grounds for custom method implementation. When a new method is the intended contribution, only that component departs from the standard workflow; evaluation, baselines, benchmarks, metrics, and preprocessing stay standard.

**Continue until:** every raised question has an evidence-supported answer, an explicit decision, or a concrete verification plan with its missing inputs named.
Keep pursuing questions answerable from the available material instead of ending with a generic list of open questions. If progress depends on unavailable evidence or a user decision, identify that dependency and wait; resume when it is supplied.

### Step 4: Submit the selected idea for independent scientific review

Launch a fresh, independent read-only reviewer subagent using [the in-session agent platform](../lib/agent-platform.md) (never reuse any retrieval worker and never fall back to main-agent self-review; if independent reviewer subagent capability or capacity is unavailable, report the platform blocker and wait rather than bypassing Step 4). Give the reviewer subagent the research question, intended contribution, proposed experiment, the standard workflow, each design choice with its rationale and source locations, available data, compute budget, and any earlier findings. Ask it to inspect the evidence independently and report to the main agent in chat. The review concerns the feasibility of answering the research question. Its outcome may still be scientifically uncertain.

Have the reviewer verify the basis for each method and numeric choice against the cited passage or derivation and flag unsupported choices for revision. Check that the design follows the cited standard workflow and that every step beyond it belongs to the novel component of an intended method contribution; treat any other added step (extra controls, sensitivity or robustness analyses, extra preprocessing) as a blocker to remove. Check data access, sample adequacy, and method assumptions against the project evidence, and verify that custom methods or method implementations appear only for the novel component of an intended method or package contribution or for a verified gap in off-the-shelf packages, tools, and project code. Estimate wall time and peak resource needs at the proposed scale, including repetitions, using relevant measurements or justified bounds and the available hardware. Identify the assumptions that could change the verdict.

Require one verdict on the exact proposal reviewed:
- **Revise** if a scientific or practical blocker remains, including insufficient evidence to establish feasibility. For each blocker, identify its basis, consequence, and what would resolve it. The main agent revises the idea in chat and submits the complete revision for independent review. Have the reviewer verify earlier blockers and inspect changes for new ones. If resolution requires unavailable evidence or a user decision, report the dependency and wait. Keep this branch free of issue drafts and research-state writes.
- **Feasible** when the evidence supports an interpretable experiment within the available resources and every prior blocker is resolved. Only this verdict opens Step 5.

If the user ends the discussion early, summarize progress and outstanding questions in chat.

### Step 5: Draft the reviewed experiment

Invoke [/pc-issue-next](../pc-issue-next/SKILL.md) with the approved proposal as the sole focus. Pass each reviewed choice with its rationale and evidence for inclusion in the issue body. Include the standard workflow and its source, selected implementations (off-the-shelf packages, tools, or project code, plus any reviewed custom-implementation scope and basis), the reviewed outcome criteria, and the evidence behind the resource estimate. Request a local draft only. Keep the project root as repository context and set the draft destination to its `.paper-craft/issues/drafts/ISSUE-<slug>.md`, creating the directory if needed.

**Complete when:** the checked draft exists at that path and matches the reviewed experiment. If drafting requires a substantive change to the scientific design or resource assumptions, return to Step 4 before incorporating it. Report the draft path and the basis for the feasibility verdict in chat.
