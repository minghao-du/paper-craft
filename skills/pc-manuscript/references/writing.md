# Writing for the reader

## Argument and revision

Choose the drafting order that helps with the requested passage. For a new argument, try writing a provisional answer and its strongest evidence first. Work back to the methods, background and question. Keep the distinction between the original question and what emerged from the analysis.

Revise from sections to paragraphs to sentences to words within scope. For each step, ask what the reader now knows and why the next step follows. Try explaining the paper to an unfamiliar reader. Could they name the main claim, the evidence for it and a condition under which it might fail? Cut material with no role in that explanation or in checking the work. Discuss major changes to structure or notation with collaborators where required.

## Results

Arrange comparisons in the order needed to answer the question, starting with the relevant baseline. State the effect, comparator, magnitude, units and available uncertainty before interpreting it. Match reported precision to the evidence. If rounding hides a difference, report the difference directly at a defensible precision. Cite the figure or table beside the finding. Avoid repeating every cell.

Before summarizing groups together, check whether the available breakdown shows a reversal or an exception that changes the interpretation. Report it alongside the overall result. Retain consequential null results. A nonsignificant difference alone cannot establish equivalence.

For example, when supported by the data, write “On the held-out split, mean accuracy rose from 80\% to 82\% across five seeds (Table~\ref{tab:accuracy}).” The comparison leaves performance on other splits open.

## Figures, tables and captions

Give each float one purpose. Open the caption with the finding or, for a schematic, the process or relationship shown. Explain panels, groups, symbols, sample sizes and interval definitions as needed for independent reading. Label table columns with units and distinguish missing observations from zero. Keep visual decoding instructions with the display. For a technical supplement, the caption can lead with the diagnostic and how to read it.

For example, “Mean accuracy rose by 2 percentage points on the held-out split (Figure 1)” gives the reader the result directly. A matching caption could begin “The revised model improved mean accuracy on the held-out split. Dots show individual seeds and bars show means across five seeds per model.” Use only details confirmed by the actual display and data.

Keep type legible and consistent at publication size. Choose colors that readers can distinguish with impaired color vision, for example from ColorBrewer's colorblind-safe options. Check redundant cues such as labels and shapes. See Claus O. Wilke's [Fundamentals of Data Visualization](http://serialmentor.com/dataviz/) for design examples.

## Methods

Work backward from each reported comparison. Introduce each method by what it measures or tests. For an adapted method, cite the original and specify what changed and how that affects interpretation. Identify the data, sampling unit, selection and exclusions. Explain how the observations became the reported quantities, including preprocessing, baselines, assignment or splits, model choices, evaluation, replication and uncertainty where relevant. Give enough detail to reproduce those choices. State consequential design limits alongside the choices that impose them. Separate exploratory analyses from planned tests.

For mathematical work, state the target quantity, assumptions and symbol domains before the derivation. Check dimensions, indices, boundary cases and whether each conclusion follows under the stated hypotheses. Match formulas to the actual implementation, including normalization and approximations. Distinguish proved results from empirical checks.

## Introduction and related work

Open with the concrete problem and why it matters to the reader. Use the closest findings and their limits to narrow the problem to the question this design can address. State that question before describing the approach. Preserve the original scope of planned tests and label questions prompted by the results as exploratory. Claim only contributions supported by current findings. Introduce each object before reviewing studies about it. Group related work by the distinctions needed to interpret this paper. Give earlier methods credit for what they achieve. Identify the specific difference this paper establishes without exaggerating novelty. Where useful, end the introduction with the main findings and a short roadmap.

## Discussion and conclusion

Show how the key findings together answer the opening question. Explain any unfamiliar or disputed assumption linking evidence to interpretation. Compare with prior findings under comparable conditions. Identify which alternatives the observations distinguish and which remain unresolved. Tie each important limitation to the inference it restricts.

Close with what readers can now infer about the opening problem. Before recommending action, check the evidence for feasibility, benefits and trade-offs against available alternatives. Where that evidence is missing, present the application as a possibility to evaluate. A separate conclusion should introduce no new result.

## Supplements and declarations

Keep evidence necessary to evaluate the main conclusion in the paper. Cross-reference supporting derivations, robustness checks and extended tables at the point they matter. Write required ethics, availability, authorship, conflict and funding statements from verified author or project information. Ask about missing required facts and respect anonymous review.

## Title and abstract

Name the contribution and its scope in the title. In the abstract, connect problem, gap, approach, principal quantitative or theoretical result and implication. Give each headline result its own sentence if combining them obscures the comparison. Use the venue's structure and word limit. Read the abstract alone. Supply any missing comparator, condition or abbreviation definition needed to interpret the result. After revising the body, check every number and qualifier in the abstract against it.

## LaTeX prose and references

Follow the manuscript's source conventions. One sentence per line can simplify diffs. In traditional TeX, pair two backticks with two apostrophes for double quotes. Use consistent label prefixes such as `eq:`, `lem:`, `fig:` and `tab:`. Put `\label` after `\caption` for floats and refer to labels by name. Check whether the journal permits numbered section references.

Keep markup portable. With amsmath, use [alignment environments](https://www.sharelatex.com/learn/Aligning_equations_with_amsmath#/Splitting_and_aligning_an_equation) in place of `eqnarray`. Write `\eqref{eq:loss}` for a parenthesized equation number, adding a descriptive noun only when needed.

## Further reading

- [Andrew Gelman's advice on writing research articles](http://andrewgelman.com/2014/01/14/advice-writing-research-articles/) on drafting order, limitations and testing the argument with a reader.
- [Writing procrastinators, this letter is to you](https://www.nature.com/articles/s41587-025-02584-1)
- [Novelist Cormac McCarthy's tips on how to write a great science paper](https://www.nature.com/articles/d41586-019-02918-5)
