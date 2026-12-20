# Writing the current section

Follow the venue and the author's terminology. Use one sentence per TeX source line where compatible. Read the opening sentences of consecutive paragraphs together. They should carry the argument in order. Put the observation or question first, then the evidence and its boundary. Choose verbs that identify the measured relation. Preserve qualifications when shortening prose.

## Results

Arrange comparisons in the order needed to answer the question. Start with the baseline that makes the next comparison interpretable. State the effect, comparator, magnitude, units and available uncertainty before interpreting it. Put the figure or table reference beside the finding. Report reversals or null results where they constrain that finding. Avoid repeating every cell of a table.

For example, when supported by the data, write “On the held-out split, mean accuracy rose from 80\% to 82\% across five seeds (Table~\ref{tab:accuracy}).” The comparison leaves performance on other splits open.

Give each float one purpose. Open the caption with the finding, then explain panels, groups, symbols, sample sizes and interval definitions so a reader can interpret it independently. Label table columns with units and distinguish missing observations from zero. Put `\label` after `\caption` and reference labels by name throughout.

## Methods

Work backward from each reported comparison. Identify the data, sampling unit, selection and exclusions. Explain how the observations became the reported quantities, including preprocessing, baselines, assignment or splits, model choices, evaluation, replication and uncertainty where relevant. Give enough detail to reproduce those choices. Separate exploratory analyses from planned tests.

For mathematical work, state the target quantity, assumptions and symbol domains before the derivation. Check dimensions, indices, boundary cases and whether each conclusion follows under the stated hypotheses. Match formulas to the actual implementation, including normalization and approximations. Distinguish proved results from empirical checks.

## Introduction and related work

Open with the concrete problem and why solving it matters to the reader. Explain what the closest approaches establish under their conditions. Identify the question those results leave open and how this study tests it. Close with the approach and the supported contribution. Check each promise against the approved Results. If related work has a separate section, group it by the scientific distinctions needed to interpret this paper.

## Discussion and conclusion

Answer the opening question at the strongest level the design permits. Compare with the nearest prior findings under comparable conditions. Explain plausible alternatives, identify which observations distinguish them, and say which remain unresolved. Tie each important limitation to the inference it restricts. Close with the concrete implication. A separate conclusion should introduce no new result.

## Supplements and declarations

Keep evidence necessary to evaluate the main conclusion in the paper. Cross-reference supporting derivations, robustness checks and extended tables at the point they matter. Write required ethics, availability, authorship, conflict and funding statements from verified author or project information. Ask about missing required facts and respect anonymous review.

## Title and abstract

Draft last. Name the contribution and its scope in the title. In the abstract, connect problem, gap, approach, principal quantitative or theoretical result and implication. Use the venue's structure and word limit. Check every number and qualifier against the approved body. Define any necessary abbreviation within the abstract.
