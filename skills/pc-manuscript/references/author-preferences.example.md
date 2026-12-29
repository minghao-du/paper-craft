# Optional author preferences

Apply only when I request this example. Use these preferences across templates where the venue, team and current task allow. Preserve scientific meaning and the paper's local conventions.

## English prose

- Introduce my contribution with “In this paper” after the prior work. End the introduction with the main results and roadmap.
- Lead paragraphs with the claim. Aim for at least three sentences per paragraph. When moving from problem to solution, I like a hint of the solution followed by a transition such as “Indeed, …” where justified.
- Prefer concrete subjects. Aim for at most one backward-pointing subject per paragraph. Avoid clefts and contractions. Keep noun clusters to three words or fewer where practical.
- Reconsider sentences over 40 words or with more than two independent clauses and one subordinate clause. If over a third of the passage stacks multiple claims per sentence, recast the passage within the authorized scope.
- Avoid em dashes in openings and before conclusions. Reserve paired dashes for a list or gloss that reads awkwardly with commas or parentheses. Avoid a colon used for dramatic effect.
- Prefer parenthetical figure references in the sentence stating the finding. For methods-development papers, favor the present tense throughout where accurate.

## Figure style

Prefer editable SVG for line art and diagrams. Where available, try these Matplotlib settings at the intended figure size, adjusting for legibility. Use the existing environment and available fonts. With Seaborn, I like `sns.despine(fig=fig, offset=10, trim=True)` after plotting when it preserves the scale.

```python
import matplotlib as mpl

mpl.rcParams.update({
    'font.size': 16, 'axes.titlesize': 17, 'axes.labelsize': 16,
    'xtick.labelsize': 13, 'ytick.labelsize': 13,
    'font.family': 'Lato', 'font.weight': 600,
    'axes.labelweight': 600, 'axes.titleweight': 600,
    'figure.autolayout': True})
```
