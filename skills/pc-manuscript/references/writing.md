# Writing for the reader

Follow the venue and the author's terminology. Use one sentence per TeX source line where compatible.

Give each paragraph one point. State it up front when the details illustrate it, or at the end when it follows from several observations. Read the points in sequence to catch gaps or repetition.

Repair abrupt transitions by opening with a familiar term and placing the new point near the end. Move long asides out from between subject and verb. Choose verbs that identify the measured relation. Where “as” is ambiguous, distinguish coincident changes from a supported causal link. When shortening prose, keep qualifiers beside what they limit and replace ambiguous pronouns with specific nouns.

## Results

Arrange comparisons in the order needed to answer the question, starting with the relevant baseline. State the effect, comparator, magnitude, units and available uncertainty before interpreting it. Match reported precision to the evidence. If rounding hides a difference, report the difference directly at a defensible precision. Cite the figure or table beside the finding. Avoid repeating every cell.

Before summarizing groups together, check whether the available breakdown shows a reversal or an exception that changes the interpretation. Report it alongside the overall result. Retain consequential null results. A nonsignificant difference alone cannot establish equivalence.

For example, when supported by the data, write “On the held-out split, mean accuracy rose from 80\% to 82\% across five seeds (Table~\ref{tab:accuracy}).” The comparison leaves performance on other splits open.

Give each float one purpose. Open the caption with the finding or, for a schematic, the process or relationship shown. Explain panels, groups, symbols, sample sizes and interval definitions as needed for independent reading. Label table columns with units and distinguish missing observations from zero. Put `\label` after `\caption` and reference labels by name throughout.

## Methods

Work backward from each reported comparison. Introduce each method by what it measures or tests. For an adapted method, cite the original and specify what changed and how that affects interpretation. Identify the data, sampling unit, selection and exclusions. Explain how the observations became the reported quantities, including preprocessing, baselines, assignment or splits, model choices, evaluation, replication and uncertainty where relevant. Give enough detail to reproduce those choices. State consequential design limits alongside the choices that impose them. Separate exploratory analyses from planned tests.

For mathematical work, state the target quantity, assumptions and symbol domains before the derivation. Check dimensions, indices, boundary cases and whether each conclusion follows under the stated hypotheses. Match formulas to the actual implementation, including normalization and approximations. Distinguish proved results from empirical checks.

## Introduction and related work

Open with the concrete problem and why it matters to the reader. Use the closest findings and their limits to narrow the problem to the question this design can address. State that question before describing the approach. Preserve the original scope of planned tests and label questions prompted by the results as exploratory. Claim only contributions supported by current findings. Group related work by the distinctions needed to interpret this paper.

## Discussion and conclusion

Show how the key findings together answer the opening question. Explain any unfamiliar or disputed assumption linking evidence to interpretation. Compare with prior findings under comparable conditions. Identify which alternatives the observations distinguish and which remain unresolved. Tie each important limitation to the inference it restricts.

Close with what readers can now infer about the opening problem. Before recommending action, check the evidence for feasibility, benefits and trade-offs against available alternatives. Where that evidence is missing, present the application as a possibility to evaluate. A separate conclusion should introduce no new result.

## Supplements and declarations

Keep evidence necessary to evaluate the main conclusion in the paper. Cross-reference supporting derivations, robustness checks and extended tables at the point they matter. Write required ethics, availability, authorship, conflict and funding statements from verified author or project information. Ask about missing required facts and respect anonymous review.

## Title and abstract

Name the contribution and its scope in the title. In the abstract, connect problem, gap, approach, principal quantitative or theoretical result and implication. Use the venue's structure and word limit. Read the abstract alone. Supply any missing comparator, condition or abbreviation definition needed to interpret the result. After revising the body, check every number and qualifier in the abstract against it.
