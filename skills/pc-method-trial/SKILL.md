---
name: pc-method-trial
description: Run a quick scientific feasibility check, compare candidate methods for an analysis step, or adopt an evaluated method into the official analysis.
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, Task
---

# /pc-method-trial

1. **Locate the analysis step.** Resolve the scientific question, project instructions, current official method and release if any, input and downstream contracts, and the execution host. Identify which evidence or decision the user wants.
2. **Select the mode.** A direct request to try a method or run a small check authorizes the trial within the stated scope. Use the project compute policy. Use [Trial](references/trial.md) to try, compare, or recommend a method. Use [Adoption](references/adoption.md) when the user instructs you to integrate a specific evaluated method. A trial ends with evidence and a judgment, which can remain open, and leaves the official analysis intact. If the user authorized adoption in advance on objectively checkable conditions, proceed from trial to adoption only when the evidence satisfies those conditions.
3. **Record the outcome.** Use [pc-research-state](../pc-research-state/SKILL.md) for the consequential decision or open question, with attributable evidence and its limits. Preserve the smallest reproducible evidence bundle needed to support the record. For adoption, record the release actually activated, the affected downstream work verified, and any limitations. Report the observed outcome and evidence locations. When retiring an experiment, verify that the decision record and irreplaceable evidence remain accessible, and that the official workflow runs without the topic directory. Archive or remove trial material according to project retention policy and user authorization. Leave scratch runs in place until the user asks for cleanup.
