import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium")


@app.cell(hide_code=True)
def _():
    from itertools import accumulate

    import marimo as mo
    import matplotlib.pyplot as plt

    # Example counts at each integer score from 0 through 10.
    counts = {
        "A": [0, 1, 1, 2, 3, 5, 7, 6, 4, 1, 0],
        "B": [1, 2, 4, 6, 7, 5, 3, 1, 1, 0, 0],
    }
    peak = max(max(row) for row in counts.values())
    # A reverse cumulative count includes all ties at the minimum score.
    qualifying = {
        name: list(accumulate(reversed(row)))[::-1] for name, row in counts.items()
    }
    mo.md(f"""
    # How many samples in each batch meet the cutoff?

    Example data · {len(counts)} batches · Scores from 0 to 10
    """)
    return counts, mo, peak, plt, qualifying


@app.cell(hide_code=True)
def _(counts, mo):
    batch = mo.ui.dropdown(list(counts), value="B", label="Batch detail")
    cutoff = mo.ui.slider(0, 10, value=6, show_value=True, label="Minimum score")
    mo.hstack([batch, cutoff], justify="start", align="center", wrap=True, gap=2)
    return batch, cutoff


@app.cell(hide_code=True)
def _(counts, cutoff, qualifying):
    minimum = cutoff.value
    summaries = {}
    for _name, _freq in counts.items():
        _selected = qualifying[_name][minimum]
        _points = sum(i * n for i, n in enumerate(_freq) if i >= minimum)
        _mean = _points / _selected if _selected else None
        summaries[_name] = (_selected, qualifying[_name][0], _mean)
    return minimum, summaries


@app.cell(hide_code=True)
def _(batch, counts, minimum, mo, peak, plt, qualifying, summaries):
    _dark = mo.app_meta().theme == "dark"
    _accent, _gray, _ink = (
        ("#67c2c8", "#6c737b", "#d2d5d9") if _dark else ("#176f79", "#c6cbd1", "#535961")
    )
    _fig, (*_panels, _ax) = plt.subplots(
        len(counts) + 1, figsize=(8, 2.7 + 1.1 * len(counts)),
        height_ratios=[1] * len(counts) + [2], sharex=True, layout="constrained",
    )
    _fig.patch.set_alpha(0)
    for _axis in [*_panels, _ax]:
        _axis.patch.set_alpha(0)
        _axis.spines[["left", "right", "top"]].set_visible(False)
        _axis.spines["bottom"].set_color(_gray)
        _axis.tick_params(colors=_ink, length=0, pad=6)

    _panels[0].set_title("Share meeting each cutoff", loc="left", color=_ink)
    _panels[0].set_title(f"◆ Score ≥ {minimum}", loc="right", color=_accent)
    for _panel, (_name, _tail) in zip(_panels, qualifying.items()):
        _total = _tail[0]
        # Leave room for full markers at 0% and 100%.
        _panel.spines["bottom"].set_visible(False)
        _panel.set(ylim=(-0.15, 1.15), yticks=[0, 0.5, 1], yticklabels=["0%", "50%", "100%"])
        _panel.set_ylabel(_name, rotation=0, labelpad=12, color=_ink, weight="bold")
        if _total:
            _shares = [_n / _total for _n in _tail]
            _panel.grid(axis="y", color=_gray, linewidth=0.6)
            _panel.vlines(minimum, 0, 1, color=_accent, linewidth=1)
            _panel.plot(_shares, "o", color=_ink, markersize=5)
            _panel.plot(minimum, _shares[minimum], "D", color=_accent, markersize=8)
        else:
            _panel.text(5, 0.5, "No samples", ha="center", color=_ink)

    _selected, _total, _mean = summaries[batch.value]
    # Reserve space for labels and gaps between dots in the tallest stack.
    _diameter = min(10, 100 / (peak + 1))
    for _score, _n in enumerate(counts[batch.value]):
        _ax.scatter(
            [_score] * _n, range(1, _n + 1), s=_diameter**2,
            facecolors=_accent if _score >= minimum else "none",
            edgecolors=_accent if _score >= minimum else _ink, linewidths=0.9,
        )
    _detail = f"{_selected} of {_total} samples scored ≥ {minimum}" if _total else "No samples"
    _ax.set_title(f"Batch {batch.value} · {_detail}", loc="left", color=_ink)
    _ax.set(xlim=(-0.6, 10.6), ylim=(0, peak + 1), xticks=range(11), yticks=[])
    _ax.get_xticklabels()[minimum].set(color=_accent, weight="bold")
    _ax.set_xlabel("Score · One dot per sample · Filled dots meet the cutoff", color=_ink, labelpad=9)
    _fig
    return


@app.cell(hide_code=True)
def _(batch, minimum, mo, summaries):
    _rows = [
        f"| Batch | Score ≥ {minimum} | Share | Mean of selected scores |",
        "| :--- | ---: | ---: | ---: |",
    ]
    for _name, (_selected, _total, _mean) in summaries.items():
        _label = f"**{_name} (detail)**" if _name == batch.value else _name
        _share = f"{_selected / _total:.1%}" if _total else "No samples"
        _value = f"{_mean:.2f}" if _mean is not None else "—"
        _rows.append(f"| {_label} | {_selected} of {_total} | {_share} | {_value} |")
    _text = "\n".join(_rows)
    if not mo.running_in_notebook():
        print(_text)
    mo.md(_text)
    return


@app.cell(hide_code=True)
def _(batch, counts, minimum, mo):
    _rows = ["| Score | Samples | Selected |", "| ---: | ---: | ---: |"]
    _rows.extend(
        f"| {i} | {n} | {n if i >= minimum else 0} |"
        for i, n in enumerate(counts[batch.value])
    )
    mo.accordion({"Sample counts by score": mo.md("\n".join(_rows))})
    return


if __name__ == "__main__":
    app.run()
