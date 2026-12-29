# LaTeX verification

## Revision checks

Inspect the diff, including deleted lines. For polishing or migration, compare against the original for changes in meaning, citation placement, missing material and lost comments. Report unrelated issues without rewriting them.

For scientific revisions, follow each changed claim or value through the draft, figures, captions, tables and supplements. Reconcile repeated numbers, conditions and qualifications with the verified sources. Use the terms in the prose to find the corresponding groups, rows or components in each affected display. Resolve mismatched labels and ambiguous references. Flag outstanding inconsistencies awaiting an author decision.

Build from the manuscript root with the manuscript's documented recipe and bibliography workflow. If a continuous build is watching this manuscript, wait for it to finish the revision and check its outputs. Avoid a concurrent build or cleanup in that directory.

For new or migrated papers, verify that the build uses no files from the original template directory.

For the built-in article starter only, add each section as a separate `\input{sections/...}` in reading order. Activate the bibliography with the first citation. Add `\maketitle` and the abstract when drafting the front matter. Run this command from the directory containing `main.tex`.

```sh
latexmk -pdf -interaction=nonstopmode -halt-on-error -file-line-error main.tex
```

Check the exit status, final log, bibliography diagnostics and newly generated PDF. Inspect affected pages for clipped equations, misplaced captions, oversized tables and broken references. At publication size, read each affected display with its caption alone. Can the reader distinguish the compared groups, decode the symbols and judge scale where size matters? Keep floats near their first mention where the venue permits.

Read the rendered text against the source. Resolve references within the current draft without relying on future sections. If the build is blocked, show the revised passages in chat with their TeX paths and the exact verification gap. Never present a stale PDF as the current preview.

## Whole-paper checks

### Argument coverage

Start from the research brief, closest prior work and principal retained results to catch omissions. For each question in scope from the brief or the paper, locate an answer or explicit remaining uncertainty. Trace the argument through the main text and supplements.

- Where does the paper distinguish its contribution from adopted methods and cite their original sources?
- Where can a reader find the details needed to reproduce choices that materially affect the result?
- Which passage, figure or table lets a reader judge each major claim? Check whether the text draws attention to comparisons, exceptions and limits that could change the answer.

When authorized to make scientific revisions, [revise the affected passages](../SKILL.md#2-revise-the-affected-passages-together). Explain evidence buried in a display, fill omissions from verified sources and narrow or remove unsupported claims. Repeat the affected checks. Report each remaining gap with its location and the judgment it prevents.

### Final delivery

1. Read the introduction and conclusion together, then the assembled paper in publication order. Match each promised contribution to a result, method and limitation. Compare repeated values, sample sizes, terminology and notation across the abstract, text, figures, tables and supplements. Recheck conclusions against the evidence and restore qualifications lost in revision.
2. Follow all included files. Check that each citation supports its clause, each key resolves uniquely, each float is discussed and each cross-reference points to the intended object. Check introduced abbreviations, equation numbers, panel letters, supplement links and availability statements. Resolve draft placeholders and flag outstanding author comments without deleting them.
3. Spellcheck the paper and accompanying documents. Read the final prose aloud where possible. Check the venue's length, structure, anonymity and required declarations. For submission, remove visible debugging labels and check line numbering against venue requirements. Flag missing author input explicitly. Verify that all local inputs, styles, bibliography files and graphics travel with the sources.
4. Rebuild the final paper and any separately compiled supplements from the delivered sources in a fresh temporary directory. Check for missing files, undefined citations or references, duplicate labels, font substitutions and overfull boxes. Inspect every rendered page, including references and supplements. Fix mechanical defects, repeat affected checks and ensure the returned PDF matches the final sources.

### Submission review

- Check first mentions of figures and tables against the required order. Confirm the target system accepts the packages and graphics used, especially older subfigure packages or embedded TikZ. Flag needed conversions outside scope.
- Check for published versions of cited preprints. Confirm that the version supports the same claim and follow the venue's citation policy before updating references.
- Confirm acknowledgments for contributions and discussions, grant identifiers and author contributions with the authors. Keep identifying details out of anonymous review copies.
