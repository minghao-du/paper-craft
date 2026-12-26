---
name: pc-research-check
description: Check whether current results support the paper's scientific goals, which serious flaws or missing experiments need attention, and what risks or reviewer questions to expect before submission.
allowed-tools: Read, Glob, Grep, Bash, Skill, Agent
---

# /pc-research-check

Review the current project or the result the user names, even before a manuscript exists. Answer in the user's language, read-only and in chat. Leave new analyses, experiments, edits and task creation to the user’s next decision.

## Establish what the paper needs to show

Follow the [project path rules](../pc-config/templates/project-paths.md). Start with the user's stated goal, then consult the [designated research entry](../pc-research-state/references/convention.md), plans, draft and results as available. Identify the question, the scope of inference and the claims essential to answering it. Ask only if competing interpretations would change what needs verification.

Trace each essential claim to the actual comparison, figure, table or run. Check whether the controls, measurement and uncertainty justify that inference. Use code and run records where needed. Look for contradictory results and concrete alternative explanations. For example, extra parameters could explain an accuracy gain attributed to attention. That matters for isolating the effect of attention, even if the comparison already establishes which complete model performed better.

When a judgment depends on prior work, use [pc-retrieval](../pc-retrieval/SKILL.md#scope-contract) with the project directory and any source limits. Default to `local-global`. Ask before widening. Cite the specific project evidence and relevant passages behind the judgment.

## Decide what is necessary

For each essential claim, decide whether the evidence supports it, a specific flaw or gap undermines it, or a missing source prevents judgment. Identify the exact missing material in the last case. Inaccessibility alone never justifies a rerun.

Report a scientific problem only when specific evidence or a missing comparison could materially change the answer or leave a stated goal unmet. Explain which inference fails and why. A well-supported negative result can fully answer the question. If the wording overreaches, suggest a correction that preserves the scientific goal. If narrowing would abandon the goal, make the unresolved question explicit.

Use existing evidence first. If a correction or reanalysis of existing data could settle the issue, recommend that first and defer any further work until its outcome is known. Count planned or ongoing checks once, with their status. Only completed results count as evidence.

For each necessary verification, explain what remains unresolved and why existing evidence falls short. Propose the smallest check that can settle it. State how different outcomes would change the conclusion and when to stop. Recommend a new experiment only when the goal requires evidence the existing data cannot supply. Omit additions that would merely increase confidence in an already supported answer.

## Give the verdict

Lead with the scientific goal, whether the evidence meets it and whether any new experiment is necessary. If the evidence suffices, say so directly and cite the decisive result. If judgment is pending, say what would resolve it. Group related findings by cause and omit empty sections.

- **Scientific findings.** Give all consequential problems and their minimal remedies. Distinguish confirmed flaws from unresolved gaps and access limits.
- **Submission risks.** Separately report all substantiated threats to review or acceptance. Cite the overlapping prior result or applicable venue requirement and explain its consequence. Qualify coverage when the venue or sources are unknown.
- **Reviewer questions.** Pick 0–3 ordinary questions specific to this work. Pair each with a response grounded in existing evidence, a clarification or a candid limitation. A possible reviewer request alone never makes an experiment necessary.

Stop there. Leave worthwhile extensions to [pc-research-opportunities](../pc-research-opportunities/SKILL.md) and hands-on computational audits to [pc-skeptic](../pc-skeptic/SKILL.md).
