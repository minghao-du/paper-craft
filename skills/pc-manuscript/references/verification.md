# LaTeX verification

## Revision checks

Inspect the diff, including deleted lines. Follow each changed claim or value through the draft, figures, captions, tables and supplements. Reconcile repeated numbers, conditions and qualifications with the verified sources. Flag any outstanding inconsistencies awaiting an author decision.

Build from the manuscript root with the project's documented engine and bibliography workflow. For the article starter, add each section as a separate `\input{sections/...}` in reading order. Activate the bibliography with the first citation. Add `\maketitle` and the abstract when drafting the front matter. Use this command from the directory containing `main.tex`.

```sh
latexmk -pdf -interaction=nonstopmode -halt-on-error -file-line-error main.tex
```

Check the exit status, final log, bibliography diagnostics and newly generated PDF. Inspect affected pages for clipped equations, illegible figures, misplaced captions, table width and broken references. Read the rendered text against the source. Resolve references within the current draft without relying on future sections. If the build is blocked, show the revised passages in chat with their TeX paths and the exact verification gap. Never present a stale PDF as the current preview.

## Whole-paper checks

1. Read the assembled paper in publication order. Match each promised contribution to a result, method and limitation. Compare repeated values, sample sizes, terminology and notation across the abstract, text, figures, tables and supplements. Recheck conclusions against the evidence and look for omitted qualifications after edits.
2. Follow all included files. Check that each citation supports its clause, each key resolves uniquely, each float is discussed and each cross-reference points to the intended object. Check introduced abbreviations, equation numbers, panel letters, supplement links and availability statements. Resolve draft placeholders and flag outstanding author comments without deleting them.
3. Check the venue's length, structure, anonymity and required declarations. Flag missing author input explicitly. Verify that all local inputs, styles, bibliography files and graphics travel with the sources.
4. Rebuild the final paper and any separately compiled supplements from the delivered sources in a fresh temporary directory. Check for missing files, undefined citations or references, duplicate labels, font substitutions and overfull boxes. Inspect every rendered page, including references and supplements. Fix mechanical defects, repeat affected checks and ensure the returned PDF matches the final sources.
