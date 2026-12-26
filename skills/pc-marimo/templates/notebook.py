import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium")


@app.cell(hide_code=True)
def _():
    import marimo as mo
    import matplotlib.pyplot as plt

    # Example counts at each integer score from 0 through 10.
    counts = {
        "A": [0, 1, 1, 2, 3, 5, 7, 6, 4, 1, 0],
        "B": [1, 2, 4, 6, 7, 5, 3, 1, 1, 0, 0],
    }
    mo.md("""
    # How many samples meet the cutoff?

    Example data · 2 batches · 30 samples per batch · Scores from 0 to 10
    """)
    return counts, mo, plt


@app.cell(hide_code=True)
def _(counts, mo):
    batch = mo.ui.dropdown(list(counts), value="B", label="Batch")
    cutoff = mo.ui.slider(0, 10, value=6, show_value=True, label="Minimum score")
    mo.hstack([batch, cutoff], justify="start", align="center", wrap=True, gap=2)
    return batch, cutoff


@app.cell(hide_code=True)
def _(batch, counts, cutoff):
    freq = counts[batch.value]
    minimum = cutoff.value
    selected = sum(freq[minimum:])
    mean = (
        sum(i * n for i, n in enumerate(freq) if i >= minimum) / selected
        if selected
        else None
    )
    return freq, mean, minimum, selected


@app.cell(hide_code=True)
def _(freq, minimum, mo, plt):
    _dark = mo.app_meta().theme == "dark"
    _accent, _gray, _ink = (
        ("#67c2c8", "#6c737b", "#d2d5d9") if _dark else ("#176f79", "#c6cbd1", "#535961")
    )
    _fig, _ax = plt.subplots(figsize=(8, 2.7), layout="constrained")
    _fig.patch.set_alpha(0)
    _ax.patch.set_alpha(0)
    for _score, _n in enumerate(freq):
        _ax.scatter(
            [_score] * _n, range(1, _n + 1), s=92,
            color=_accent if _score >= minimum else _gray, linewidths=0,
        )
    _ax.axvline(minimum - 0.5, color=_accent, linestyle="--", linewidth=1, ymax=0.9)
    _ax.text(minimum - 0.45, 8.2, f"≥ {minimum}", color=_accent)
    _ax.set(xlim=(-0.6, 10.6), ylim=(0, 9), xticks=range(11), yticks=[])
    _ax.spines[["left", "right", "top"]].set_visible(False)
    _ax.spines["bottom"].set_color(_gray)
    _ax.tick_params(colors=_ink, length=0, pad=6)
    _ax.set_xlabel("Score · One dot per sample", color=_ink, labelpad=9)
    _fig
    return


@app.cell(hide_code=True)
def _(batch, freq, mean, minimum, mo, selected):
    _text = (
        f"**{selected} of {sum(freq)} samples** in batch {batch.value} scored "
        f"{minimum} or higher. Their mean score was **{mean:.2f}**."
        if mean is not None
        else f"**No samples match.** All {sum(freq)} scores in batch {batch.value} are below {minimum}."
    )
    if not mo.running_in_notebook():
        print(_text)
    mo.md(_text)
    return


@app.cell(hide_code=True)
def _(freq, minimum, mo):
    _rows = ["| Score | Samples | Selected |", "| ---: | ---: | ---: |"]
    _rows.extend(
        f"| {i} | {n} | {n if i >= minimum else 0} |" for i, n in enumerate(freq)
    )
    mo.accordion({"Sample counts by score": mo.md("\n".join(_rows))})
    return


if __name__ == "__main__":
    app.run()
