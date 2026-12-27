# Verify the requested behavior

Use the approved exploration launcher for all commands. Run trusted notebooks only. Use fresh output paths. A missing runtime or input leaves the affected check pending.

- On creation or edit run `marimo check --strict "$notebook"`. For analysis changes, execute headlessly and compare counts and key values with independently selected source records. For consequential results repeat on the target data.
- For a control change or live request, open the authenticated app and check the updated result against the selected data. Change one control at a time. Verify which totals stay fixed and which change, including with unequal group sizes. Check that an empty selection clears the previous result. Restore the default.
- For comparative plots, check the extremes of the control range. A fixed value should keep its position or color on each shared scale unless rescaling is labeled. Inspect the outermost markers and interval caps for clipping.
- For a configured Pixi project use the [workstation commands](../SKILL.md#open-a-project-notebook). For standalone local viewing use a free port and a private file containing a random token. Reserve `marimo edit` for explicit code editing.

  ```sh
  marimo -q run --headless --no-sandbox --host 127.0.0.1 --port "$port" \
    --token --token-password-file "$token_file" "$notebook"
  ```

- For a milestone or substantial analysis backing a research report, default to a static HTML snapshot when data disclosure, size and project policy permit. For temporary work or a single figure, export HTML only on request. Review embedded data and code before sharing.
- Persist the selected settings first. HTML export executes the notebook afresh. Re-run headlessly with those settings, export with the same inputs, check exit status and inspect the actual HTML for errors, selections and matching values. Record the settings alongside the input and source versions and environment. A static snapshot cannot rerun Python.

## Exercise the template and examples

Work in a disposable directory with copies of the sources. The [template](../templates/notebook.py) uses marimo and Matplotlib. Run `marimo check --strict notebook.py` and `MPLBACKEND=Agg python notebook.py`. Check the same values in the app.

- At 6, A selects 18 of 30 (60.0%) and B selects 5 of 30 (16.7%) with mean 6.60. At 7, B drops to 2 of 30 as all three scores of 6 leave together.
- At 0 both diamonds sit at 100% and all 30 dots for B are filled. At 10 both diamonds sit at 0%, both means are absent and all 30 dots are hollow. Check that the diamonds align with the bold score tick and remain fully visible. Restore 6.
- In a copy, increase B's count at score 4 from 7 to 12. Check B shows 5 of 35 (14.3%) and all 12 dots fit. Switching to A must preserve both rows' values and the axis limits.
- Set B's counts to `[0] * 11` in the copy. Its panel and table should say “No samples” with no diamond or percentage. A should still show 60.0%.

For an editor preview open the copy with `marimo edit notebook.py` to see native cell borders and folded code.

The exploration example uses marimo alone. Its input is a small UTF-8 CSV with one unitless score per observation.

```sh
set -e
printf 'batch,score\nA,1\nA,2\nA,6\nB,10\n' > scores.csv
export SCORES_CSV="$PWD/scores.csv" BATCH=A MIN_SCORE=2
marimo check --strict exploration.py
python exploration.py
MIN_SCORE=7 python exploration.py
marimo export html exploration.py -o report.html
```

Expect 2 of 3 observations with mean 4, then 0 of 3 with a null mean. The snapshot should show the first selection. Switching to B at threshold 2 should give 1 of 1 with mean 10.

For the Matplotlib example run `marimo check --strict figure.py` and `MPLBACKEND=Agg FIGURE_DIR="$output" python figure.py`. Inspect the PNG, SVG and PDF per [pc-plot](../../pc-plot/SKILL.md). Check the endpoint at (2, 4) by default and (2, 12) at slope 6. Both endpoint circles, including the origin, should remain whole on unchanged axes.
