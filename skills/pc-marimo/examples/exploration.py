import marimo

__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import csv
    import json
    import math
    import os
    import statistics

    import marimo as mo

    return csv, json, math, mo, os, statistics


@app.cell
def _(csv, math, os):
    # One score per observation in a small upstream summary.
    with open(os.environ["SCORES_CSV"], encoding="utf-8", newline="") as _file:
        _reader = csv.DictReader(_file)
        if _reader.fieldnames != ["batch", "score"]:
            raise ValueError("Expected batch,score columns")
        groups = {}
        for _row in _reader:
            _batch = _row["batch"].strip()
            _score = float(_row["score"])
            if not _batch or None in _row or not math.isfinite(_score):
                raise ValueError(f"Invalid record at line {_reader.line_num}")
            groups.setdefault(_batch, []).append(_score)
    if not groups:
        raise ValueError("No observations")
    return (groups,)


@app.cell
def _(groups, mo, os):
    _default = os.environ["BATCH"]
    if _default not in groups:
        raise ValueError("Requested batch is absent")
    batch = mo.ui.dropdown(sorted(groups), value=_default, label="Batch")
    cutoff = mo.ui.number(value=float(os.environ["MIN_SCORE"]), label="Minimum score")
    mo.hstack([batch, cutoff])
    return batch, cutoff


@app.cell
def _(batch, cutoff, groups, math, statistics):
    _limit = cutoff.value
    if _limit is None or not math.isfinite(_limit):
        raise ValueError("Enter a finite minimum score")
    _scores = groups[batch.value]
    _selected = [_x for _x in _scores if _x >= _limit]
    summary = {
        "batch": batch.value,
        "minimum": _limit,
        "total": len(_scores),
        "selected": len(_selected),
        "mean": statistics.fmean(_selected) if _selected else None,
    }
    return (summary,)


@app.cell
def _(json, mo, summary):
    if not mo.running_in_notebook():
        print(json.dumps(summary, allow_nan=False))
    _mean = summary["mean"]
    _result = "No observations match." if _mean is None else f"Mean score = {_mean:.4g}"
    _count = f"{summary['selected']} of {summary['total']} observations"
    mo.vstack([mo.md(f"**{_count}** · {_result}"), summary])
    return


if __name__ == "__main__":
    app.run()
