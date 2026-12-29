---
name: pc-plot
description: Draw or revise quantitative research figures, including manuscript figures, or review plots and plotting code for scientific accuracy and readability.
---

# Quantitative research figures

For a review, return findings. When drawing or revising a figure, produce reproducible source and inspect the rendered result.

For interactive exploration, marimo requests, or an existing marimo notebook, use [pc-marimo](../pc-marimo/SKILL.md) for the notebook and session. Apply the figure criteria below to the same plotting code. Ordinary static requests need no notebook or running server.

## Draw from evidence

Identify the reader's comparison and trace each panel to its inputs, units, filters and observational unit. Keep the project's plotting system, colors and panel conventions when they meet the delivery requirements. Default to Matplotlib for new work without an established system. Read saved data so layout changes need no new inference. Keep sources and outputs in the locations specified by the project or caller.

Choose the layout and encoding directly. Preserve pairing, nesting and repeated measures. Follow documented aggregation and uncertainty rules. Ask a focused question before computing a summary if an unresolved choice changes its interpretation. For example, five seeds per specimen do not by themselves establish five independent specimens.

## Metric comparability

Before presenting a comparison, trace each metric to its calculation across related figures and tables. Check the numerator and denominator, included quantities, units, timing boundaries, sample selection, diagnostic exclusions and aggregation order. A minimum over different parameter sets can differ even on identical draws.

Use a common definition where supported. State remaining differences at the first comparison. If they prevent a meaningful comparison, label and present the results separately and withhold the ratio or ranking.

## Design and review the comparison

Read each panel with its caption alone. Identify the units, what each mark and interval represents, and the reference for each comparison.

- **Magnitude.** Start bars and filled areas encoding absolute amounts at zero. Use dots for a zoomed range or a log scale. Scale bubble area in proportion to the value. Connect observations only along a meaningful sequence or within a pair. Label transformations.
- **Ratios.** Name the numerator and denominator. For positive fold changes or speedups, use a log axis with a reference at 1 so 0.5× and 2× sit equally far from parity. Account for zeros and undefined ratios explicitly.
- **Pairs.** Match by unit ID and account for incomplete pairs. Connect before and after values for a few units, or plot within-pair changes against zero. For agreement on the same quantity, use matching units and scales, one point per pair and a `y = x` reference. Use equal aspect and verify the identity line renders at 45°.
- **Proportions.** Name the denominator and show group sizes when normalizing groups to 100%. Distinguish zero events from an undefined share with no observations. To compare segments that start at different heights in a stack, use dots or bars on a common scale.
- **Overlap.** Show observations for sparse groups. In strip plots, jitter only along the categorical axis and keep offsets stable per observation. When overlap hides counts, stack repeated values or use a 2D histogram with a count scale.
- **Distributions.** Share bin edges. Compare group sizes with counts and shapes with within-group fractions or densities, showing each group's sample size. For unequal bin widths, divide counts or fractions by width so bar area represents frequency. Check peaks and gaps against the data and a second bin width or bandwidth. For impossible tails such as negative durations, use a bounded histogram or an empirical cumulative distribution.
- **Quantiles.** To locate distributional differences, plot matched quantiles in a Q–Q plot. Use the identity line for equality on a common scale. For a shape comparison, state how location and scale were fitted or standardized. Inspect both tails for departures and measurement bounds.
- **Boxes and violins.** Define whiskers and show observations beyond them exactly once. With a raw point overlay, suppress duplicate flier symbols. Explain how violin widths scale across groups and use individual marks when a group is too sparse for density estimation.
- **Thresholds.** Plot the qualifying fraction at each discrete cutoff. For steps at distinct observed scores, use left-continuous steps for `≥` (Matplotlib `where="pre"`) and right-continuous steps for `>` (`where="post"`). Mark the exact value at the active cutoff and verify it against tied observations. For an empirical CDF `F`, `1 − F(t)` excludes observations equal to `t`.
- **Trends.** Preserve elapsed time. For responses in different units, align panels on a shared time axis. If plotting one response against another along a trajectory, mark the start and direction. Check peaks and delays against the raw series. Label the smoother and span, including whether a moving average is centered or trailing.
- **Uncertainty.** Distinguish observation spread, uncertainty in an estimate and prediction for a new observation. Label interval methods and levels. For a difference or ratio, show its own interval when available. Separate error bars alone do not reliably establish whether the contrast is significant. For fitted curves, distinguish pointwise from simultaneous bands. To show plausible shapes, trace each curve from one joint draw or refit across all x values.
- **Efficiency.** Compare cost for equivalent effective output or effective output per unit cost. Distinguish total runtime from cost per step when budgets differ. Pair speedups with each method's absolute quality or convergence diagnostics.
- **Color.** Use distinct hues for categories, ordered lightness for magnitude and a diverging scale centered on a meaningful reference for deviations. Check for lightness reversals along sequential scales and each diverging arm. Mute context and label highlights directly. Label lines at their ends where space permits. Match legend order to plotted order.
- **Readability.** Use light guides at shared reference values across panels. Check color figures in grayscale at delivery size. When hue carries a comparison, simulate color vision deficiencies on the rendered figure, including small points and thin lines. Add direct labels, shapes or line styles where groups merge.
- **Ordering and panels.** Label facets by group values. Give distinct panels letter labels for cross-references in the text. Preserve natural order such as dose or time. For rankings, sort once by a stated metric. Keep order and visual identities across panels. Align shared axes and match limits, transforms and color ranges for magnitude comparisons. Flag independent scales prominently when comparing shapes.

## Export and verify

Honor the requested or journal-specified dimensions, formats and resolution. Keep related panels together on one page unless pagination is requested.

- **Figures compiled with the manuscript** (e.g. TikZ/pgfplots). Retain editable source and portable inputs. Use the manuscript's build procedure and inspect the figure with its caption at final size in the compiled document. Export separate files only when requested or required by the venue.
- **Standalone figures.** By default export a PNG for exploration and matching PDF, SVG and PNG files for publication. Use one source, basename, physical size and panel layout. For Matplotlib, export from the same `Figure`. Default to 300 dpi for PNG.

Keep paths, markers, error bars, axes, annotations, and text vector in PDF and SVG. Export directly from the figure. For editable Matplotlib SVG labels, use `svg.fonttype = 'none'` with a font available to the recipient. Preserve native pixel layers such as micrographs and keep their scale bars and labels vector. Try full vector output even for dense point clouds. If opening or editing that export proves impractical, identify the expensive layer and obtain agreement before rasterizing it alone.

Render from the saved source and documented inputs. Check panel assignments, values and summaries against the data. Inspect delivered PNGs, PDFs and requested formats at intended size. Check editable SVGs in a viewer. Fix clipping, illegible labels, ambiguous legends, fractional ticks on discrete count axes and panel misalignment, then regenerate and recheck affected outputs. Return figure and source paths, input locations and the reproduction command.

## Review an existing figure

Start with the available evidence. A rendered figure supports observations about visible encodings and layout. A script reveals filters, transformations, grouping, and interval calculations. With matching source data, recompute the values relevant to a finding. When only code is available, identify which observations still require a render. When only a figure is available, name the missing evidence for any unresolved question.

Check [metric comparability](#metric-comparability), [visual encoding](#design-and-review-the-comparison) and legibility at final size. Tie each finding to the comparison it affects.

Report issues affecting scientific interpretation first, followed by optional presentation improvements when warranted. Locate each item by panel or code location, describe what the evidence establishes, and give a concrete correction or a question that would resolve the uncertainty. If fixes were requested, apply them and repeat export verification.
