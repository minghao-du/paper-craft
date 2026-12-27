import marimo

__generated_with = "0.26.1"
app = marimo.App()


@app.cell
def _():
    import marimo as mo
    import matplotlib as mpl
    import matplotlib.pyplot as plt
    import os
    from pathlib import Path
    return Path, mo, mpl, os, plt


@app.cell
def _(mo):
    slope = mo.ui.slider(1, 6, value=2, label="Slope", show_value=True)
    slope
    return (slope,)


@app.cell
def _(plt, slope):
    fig, _ax = plt.subplots(figsize=(4, 3), layout="constrained")
    _ax.plot([0, 1, 2], [0, slope.value, 2 * slope.value], marker="o")
    # Keep both endpoint markers inside the axes at every slope.
    _ax.set(xlabel="x", ylabel="y", ylim=(-0.6, 12.6), title=f"Slope = {slope.value}")
    fig
    return (fig,)


@app.cell
def _(mo, slope):
    mo.md(f"Endpoint: {2 * slope.value}")
    return


@app.cell
def _(Path, fig, mo, mpl, os):
    _directory = os.getenv("FIGURE_DIR")
    if _directory and not mo.running_in_notebook():
        _root = Path(_directory)
        _root.mkdir(exist_ok=True)
        with mpl.rc_context({"svg.hashsalt": "demo", "svg.fonttype": "none"}):
            for _extension in ("png", "svg", "pdf"):
                fig.savefig(_root / f"line.{_extension}", dpi=300)
    return


if __name__ == "__main__":
    app.run()
