# From evidence to claims

## Project results

For each principal comparison, trace the statement back to the specific output and the analysis that produced it. In the author's review, give a compact source locator such as the run, file, row and column, or figure panel. Keep private paths and working notes out of the paper.

- Match data version, exclusions, baseline, evaluation split, experimental unit and aggregation. Check code and execution settings for the actual method. A default parameter or a proposed analysis may differ from the run.
- Recompute reported differences from existing values before rounding. Check denominators, units, signs, interval definitions and whether repeated measurements are independent. For example, a rise from 80% to 82% is 2 percentage points or 2.5% relative. Five seeds on a single split measure variation across seeds on that split.
- For claims such as “usually” or “across datasets,” check which cases the evidence covers and how they were selected. Give counts and denominators when available. A single counterexample can refute an absolute claim without establishing how often it fails.
- Compare tables with plotted values and captions. Check exceptions, negative outcomes and sensitivity analyses that limit the conclusion. If sources disagree, isolate the differing conditions. Withhold the disputed statement until resolved. Ask for the exact missing result if it matters to the argument. Do not run new experiments or infer precise values from pixels.

Could a reader accept the observation and still reasonably reject the conclusion? Check the assumption linking them. If it lacks support, narrow the claim. For example, a faster parallel kernel may incur extra communication costs. A kernel benchmark alone leaves the effect on total runtime open.

## Figures and tables

Use prose for a simple comparison, a table for looking up precise values and a graph for seeing patterns. Before reusing a graph, check whether truncated bars or mismatched panel scales distort differences, or connecting lines imply continuity between unrelated categories. Request a simpler schematic if unexplained detail obscures the relationship described in the text.

For new or refreshed displays, specify the comparison, saved inputs and conditions, required panels or table values, manuscript language and target size. Request publication-ready figures or checked table data without a report update.

Check returned values, units and uncertainty against the sources and prose. Place figure exports in the manuscript's figure directory with portable relative paths. Typeset tables in the venue's style. Write captions and cite each display where it advances the argument. If a display cannot be verified, omit it and any unsupported claim, and tell the author what is missing.

## Literature

Use [pc-retrieval](../../pc-retrieval/SKILL.md) to find the closest comparable work, original methods and contrary evidence. Request `open` scope for unrestricted literature gaps, respecting narrower author or project limits. Send only public search terms or identifiers externally. Follow the [paper evidence rules](../../lib/paper-evidence.md) for primary verification and locators.

Read each cited passage or table in context. Check the population, task, assumptions and strength of the claim. Distinguish observations from interpretations and verify whose view the passage presents. Authors may be summarizing or challenging a position they never endorsed. Keep citation keys beside the clauses they support.

If verification fails, omit or qualify the assertion and tell the author what remains unknown. Search coverage alone cannot establish priority.

## Citations

- Respect the template's bibliography engine. Match existing entries by identifier and version, check metadata against the original, and reuse the matching key.
- For project-managed references, identify the project that manages this paper's citation keys. An evidence source alone does not authorize catalog edits. If ownership is unclear, ask before writing. Use [pc-papers](../../pc-papers/SKILL.md) to pin each new citation with `cite <id> --project <dir>` and use the returned key. This pins a shared project key. Leave other manuscripts and their bibliographies unchanged. If membership is missing or keys conflict, leave the affected entries unchanged and report the gap. Export project BibTeX separately and merge only needed entries, preserving manual fields.
- For a standalone bibliography, add verified metadata under unique keys in the manuscript's `.bib`. Keep library imports separate from manuscript edits. Check that every new key resolves to the intended work.
