---
name: pc-plot
description: Draw or revise single- and multi-panel quantitative research figures from data in Python, or review an existing figure or plotting script for scientific accuracy and readability.
---

# Quantitative research figures

For a review request, return findings. For a request to draw, redraw, or fix a figure, produce a reproducible plot and inspect the exported result.

For interactive exploration, marimo requests, or an existing marimo notebook, use [pc-marimo](../pc-marimo/SKILL.md) for the notebook and session. Apply the figure criteria below to the same plotting code. Ordinary static requests need no notebook or running server.

## Draw from evidence

Identify the comparison the reader needs to make and trace each panel to its input data, units, filters, and observational unit. Reuse project definitions, colors, panel conventions, and existing Python plotting code. Use Matplotlib by default. Decouple plotting from expensive simulation or inference by reading saved summary or detail tables directly so layout iterations rerun without recomputing. Keep the plotting script and outputs in the locations used by the project or specified by the caller.

Choose the visual encoding and layout directly. Preserve pairing, nesting, and repeated measurements when they affect the comparison. Follow documented rules for aggregation and uncertainty. When comparing cost or efficiency across methods, normalize to equivalent effective output rather than raw runtime under unequal quality, and pair relative ratios or speedups with each arm's absolute quality or convergence diagnostics. If an unresolved choice would change the scientific reading, ask a focused question before computing the affected summary. For example, five seeds per specimen do not by themselves establish five independent specimens. Identify what each point and interval represents in the figure or caption.

## Export and verify

Honor the requested or journal-specified dimensions, formats, and resolution. For a finished figure, save PDF, SVG, and PNG from the same Matplotlib `Figure` with the same basename, physical dimensions, and panel layout. Arrange multi-condition or stratified details in a single-page grid or subfigure layout on one `Figure` unless the caller explicitly requests a paginated multi-page document. Use 300 dpi for PNG by default. For an exploratory draft, export PNG only by default.

Keep paths, markers, error bars, axes, annotations, and text vector in PDF and SVG. Export directly from the figure. For editable SVG labels, use `svg.fonttype = 'none'` with a font available to the recipient. Preserve native pixel layers such as micrographs and keep their scale bars and labels vector. Try full vector output even for dense point clouds. If opening or editing that export proves impractical, identify the expensive layer and obtain agreement before rasterizing it alone.

Rerun the saved script from the documented inputs. Check displayed values against the source, including panel assignments and any computed summaries. Open the exported PNG and inspect the finished PDF at its intended size. Inspect the SVG in a viewer when editability is requested and check any specifically requested format at its intended size. Correct clipping, illegible labels, overlapping or visually ambiguous legends (use an opaque frame, whitespace gap, or external placement when dense points compete with legend markers), non-integer ticks on discrete count axes, and panel misalignment, then regenerate the affected deliverables. Return the figure paths, script, input locations, and reproduction command.

## Review an existing figure

Start with the available evidence. A rendered figure supports observations about visible encodings and layout. A script reveals filters, transformations, grouping, and interval calculations. With matching source data, recompute the values relevant to a finding. When only code is available, identify which observations still require a render. When only a figure is available, name the missing evidence for any unresolved question.

Read each panel as a reader would. Check whether positions, lengths, areas, and color scales faithfully express the quantity. Look for misleading bar baselines, unexplained transformations, lines connecting unordered categories, and scale changes that distort cross-panel comparisons. Verify that cross-method efficiency comparisons normalize to equivalent effective output and that relative ratios are backed by per-arm quality diagnostics. Check units, interval definitions, color accessibility, and legibility at final size. Tie each finding to the comparison it affects.

Report issues affecting scientific interpretation first, followed by optional presentation improvements when warranted. Locate each item by panel or code location, describe what the evidence establishes, and give a concrete correction or a question that would resolve the uncertainty. If fixes were requested, apply them and repeat export verification.
