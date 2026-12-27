---
name: pc-plot
description: Draw or revise single- and multi-panel quantitative research figures from data in Python, or review an existing figure or plotting script for scientific accuracy and readability.
---

# Quantitative research figures

For a review request, return findings. For a request to draw, redraw, or fix a figure, produce a reproducible plot and inspect the exported result.

For interactive exploration, marimo requests, or an existing marimo notebook, use [pc-marimo](../pc-marimo/SKILL.md) for the notebook and session. Apply the figure criteria below to the same plotting code. Ordinary static requests need no notebook or running server.

## Draw from evidence

Identify the comparison the reader needs to make and trace each panel to its input data, units, filters, and observational unit. Reuse project definitions, colors, panel conventions, and existing Python plotting code. Use Matplotlib by default. Decouple plotting from expensive simulation or inference by reading saved summary or detail tables directly so layout iterations rerun without recomputing. Keep the plotting script and outputs in the locations used by the project or specified by the caller.

Choose the layout and encoding directly. Preserve pairing, nesting and repeated measures. Follow documented aggregation and uncertainty rules. Ask a focused question before computing a summary if an unresolved choice changes its interpretation. For example, five seeds per specimen do not by themselves establish five independent specimens.

## Design and review the comparison

Read each panel with its caption alone. Identify the units, what each mark and interval represents, and the reference for each comparison.

- **Magnitude.** Start bars and filled areas encoding absolute amounts at zero. Use dots for a zoomed range or a log scale. Scale bubble area in proportion to the value. Connect observations only along a meaningful sequence or within a pair. Label transformations.
- **Ratios.** Name the numerator and denominator. For positive fold changes or speedups, use a log axis with a reference at 1 so 0.5× and 2× sit equally far from parity. Account for zeros and undefined ratios explicitly.
- **Pairs.** Match by unit ID and account for incomplete pairs. Connect before and after values for a few units, or plot within-pair changes against zero. For agreement on the same quantity, use matching units and scales, one point per pair and a `y = x` reference. Set `ax.set_aspect("equal")` and verify the identity line renders at 45°.
- **Proportions.** Name the denominator and show group sizes when normalizing groups to 100%. Distinguish zero events from an undefined share with no observations. To compare segments that start at different heights in a stack, use dots or bars on a common scale.
- **Overlap.** Show observations for sparse groups. In strip plots, jitter only along the categorical axis and keep offsets stable per observation. When overlap hides counts, stack repeated values or use a 2D histogram with a count scale.
- **Distributions.** Share bin edges. Compare group sizes with counts and shapes with within-group fractions or densities, showing each group's sample size. For unequal bin widths, divide counts or fractions by width so bar area represents frequency. Check peaks and gaps against the data and a second bin width or bandwidth. For impossible tails such as negative durations, use a bounded histogram or an empirical cumulative distribution.
- **Quantiles.** To locate distributional differences, plot matched quantiles in a Q–Q plot. Use the identity line for equality on a common scale. For a shape comparison, state how location and scale were fitted or standardized. Inspect both tails for departures and measurement bounds.
- **Boxes and violins.** Define whiskers and show observations beyond them exactly once. With a raw point overlay, suppress duplicate flier symbols. Explain how violin widths scale across groups and use individual marks when a group is too sparse for density estimation.
- **Thresholds.** Plot the qualifying fraction at each discrete cutoff. For steps at distinct observed scores, use left-continuous steps for `≥` (Matplotlib `where="pre"`) and right-continuous steps for `>` (`where="post"`). Mark the exact value at the active cutoff and verify it against tied observations. For an empirical CDF `F`, `1 − F(t)` excludes observations equal to `t`.
- **Trends.** Preserve elapsed time. For responses in different units, align panels on a shared time axis. If plotting one response against another along a trajectory, mark the start and direction. Check peaks and delays against the raw series. Label the smoother and span, including whether a moving average is centered or trailing.
- **Uncertainty.** Distinguish observation spread, uncertainty in an estimate and prediction for a new observation. Label interval methods and levels. For a difference or ratio, show its own interval when available. Separate error bars alone do not reliably establish whether the contrast is significant. For fitted curves, distinguish pointwise from simultaneous bands. To show plausible shapes, trace each curve from one joint draw or refit across all x values.
- **Efficiency.** Compare costs at equivalent effective output. Pair ratios or speedups with each method's absolute quality or convergence diagnostics.
- **Color.** Use distinct hues for categories, ordered lightness for magnitude and a diverging scale centered on a meaningful reference for deviations. Check for lightness reversals along sequential scales and each diverging arm. Mute context and label highlights directly. Label lines at their ends where space permits. Match legend order to plotted order.
- **Readability.** Use light guides at shared reference values across panels. Check color figures in grayscale at delivery size. When hue carries a comparison, simulate color vision deficiencies on the rendered figure, including small points and thin lines. Add direct labels, shapes or line styles where groups merge.
- **Ordering and panels.** Label facets by group values. Give distinct panels letter labels for cross-references in the text. Preserve natural order such as dose or time. For rankings, sort once by a stated metric. Keep order and visual identities across panels. Align shared axes and match limits, transforms and color ranges for magnitude comparisons. Flag independent scales prominently when comparing shapes.

## Export and verify

Honor the requested or journal-specified dimensions, formats, and resolution. For a finished figure, save PDF, SVG, and PNG from the same Matplotlib `Figure` with the same basename, physical dimensions, and panel layout. Arrange multi-condition or stratified details in a single-page grid or subfigure layout on one `Figure` unless the caller explicitly requests a paginated multi-page document. Use 300 dpi for PNG by default. For an exploratory draft, export PNG only by default.

Keep paths, markers, error bars, axes, annotations, and text vector in PDF and SVG. Export directly from the figure. For editable SVG labels, use `svg.fonttype = 'none'` with a font available to the recipient. Preserve native pixel layers such as micrographs and keep their scale bars and labels vector. Try full vector output even for dense point clouds. If opening or editing that export proves impractical, identify the expensive layer and obtain agreement before rasterizing it alone.

Rerun the saved script from the documented inputs. Check displayed values against the source, including panel assignments and any computed summaries. Open the exported PNG and inspect the finished PDF at its intended size. Inspect the SVG in a viewer when editability is requested and check any specifically requested format at its intended size. Correct clipping, illegible labels, overlapping or visually ambiguous legends (use an opaque frame, whitespace gap, or external placement when dense points compete with legend markers), non-integer ticks on discrete count axes, and panel misalignment, then regenerate the affected deliverables. Return the figure paths, script, input locations, and reproduction command.

## Review an existing figure

Start with the available evidence. A rendered figure supports observations about visible encodings and layout. A script reveals filters, transformations, grouping, and interval calculations. With matching source data, recompute the values relevant to a finding. When only code is available, identify which observations still require a render. When only a figure is available, name the missing evidence for any unresolved question.

Apply the [comparison checks](#design-and-review-the-comparison) and assess legibility at final size. Tie each finding to the comparison it affects.

Report issues affecting scientific interpretation first, followed by optional presentation improvements when warranted. Locate each item by panel or code location, describe what the evidence establishes, and give a concrete correction or a question that would resolve the uncertainty. If fixes were requested, apply them and repeat export verification.
