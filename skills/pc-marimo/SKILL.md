---
name: pc-marimo
description: Explore saved results interactively across groups, batches or thresholds, diagnose anomalies, create or revise marimo .py notebooks, reproduce analyses headlessly, export figures or HTML, maintain the notebook catalog, or open a local or remote marimo session.
---

# Explore research results with marimo

## Choose the question and inputs

Use a direct lookup or short script for a single value and [pc-plot](../pc-plot/SKILL.md) for ordinary static figures. Prefer a notebook for repeated comparisons, interactive diagnostics or reusable analyses. Reuse one notebook per coherent question across batches.

Accept a supplied file directly. To find previous project results, use [pc-artifacts](../pc-artifacts/SKILL.md) where available. Read local metadata, reports and source first. For reproduction, identify the exact input batch, source revision, environment and saved parameters. Report inaccessible evidence or mismatches before claiming reproduction. Keep large results at their durable location.

Follow project guidance and [project paths](../pc-config/templates/project-paths.md). Resolve managed compute policy before any checks. Use the approved launcher in the project's [optional exploration environment](../pc-config/references/quality-toolchains.md#optional-notebook-environment) or a compatible prepared environment for standalone work. For remote data or execution read [remote sessions](references/remote.md) before acting.

## Open a project notebook

For managed Pixi projects use the [notebook catalog](references/catalog.md) and launch from the primary project root on the workstation. If setup is missing, follow [pc-config notebook setup](../pc-config/references/notebooks.md) first.

```bash
pixi run run-notebook
pixi run edit-notebook
```

Default to the interactive app (`run`), using `edit` for explicit source editing. A single entry opens directly. With several, choose by number or search the titles and paths. For direct or noninteractive selection append a registered relative path, for example `pixi run run-notebook "analysis/batch A/report.py"`.

Each run opens a fresh preview. Multiple previews can coexist with one editor per notebook. Start a new preview to see changed source or inputs. For remote edits wait for synchronization first. The launcher signs in through the local browser on either compute route. Keep the owning terminal alive. Use Ctrl+C there to end the session. Closing a tab leaves it running.

## Build the analysis

Start new notebooks from [notebook.py](templates/notebook.py). Replace the demo data and analysis with project inputs and use the project's language. Preserve existing notebooks' layout when editing.

When creating, moving or retiring a retained notebook in a configured project, update its [catalog entry](references/catalog.md) in the same change.

Keep native marimo cells in one column. Lead with the question and data scope, then controls, a figure or table, and a short dynamic summary. Fold details below. Follow the native theme and reserve one accent for the selection.

See [exploration.py](examples/exploration.py) for CSV filtering and headless JSON or [figure.py](examples/figure.py) for explicit figure export. Keep retained source under version control (typically `notebooks/`). Keep datasets, embedded binary payloads, exports and `__marimo__/` outside Git. Preserve the project's marimo metadata and `app.run()` guard.

- Bind inputs and output destinations through project configuration or explicit parameters. Check input identity, schema, units and sample coverage. Display selections, counts and empty results. Keep the numerical summary accessible without a browser.
- Keep inexpensive exploration in cells. Extract reusable, complex or consequential methods into independently testable modules. Run heavy or repeated preparation upstream, including small summaries or partitioned tables for interactive queries. Formal pipelines must run independently of marimo.
- Budget for repeated execution, memory, I/O and library threads even on one CPU. Read only needed partitions and columns. Load data independently of controls. Separate filtering from presentation. Gate slow queries behind explicit submission and key caches by input version and analysis settings.
- Give each shared name one defining cell. Return shared names as a tuple, pass them as consuming cell arguments and prefix cell-local names with `_`. Keep dependencies acyclic. Read widget values in downstream cells. Display the result as the last expression before the generated return.
- Keep reactive updates free of writes. Share calculations across interactive, headless and export paths. For quantitative figures use one figure builder and apply [pc-plot's comparison and rendering criteria](../pc-plot/SKILL.md#design-and-review-the-comparison).
- Set category order, axis limits, bins and colors before filtering. Label adaptive scales or rankings. Show groups together and use the selector for detail. Keep the full distribution visible and distinguish selected observations by shape or fill as well as color.
- Distinguish controls that redefine the population from those that highlight a subset. Recompute denominators for population filters. For highlights, keep the denominator fixed and show the selected count against it.
- When exploring simulated outcomes, let one draw ID select a complete outcome across linked panels. Keep the ensemble summary visible. If cycling through a subset, check displayed event frequencies against the full ensemble.
- At a shared cutoff, report each group's selected count, total and fraction. For sensitivity analysis, align each group's qualifying fractions by cutoff. Mark the active value even at 0% and 100%. Label groups with no samples and omit their undefined fractions.

## Verify and hand off

Apply [verification](references/verification.md) for the changed behavior. Open a server only for live interaction. Return the source, input identity, settings, reproduction command, inspected outputs and any unchecked behavior. For live sessions report the launch command, ownership, expiry when known and exact stop procedure. Keep credentials and one-time sign-in URLs private. Close validation-only sessions.

For retained project analyses, follow pc-artifacts to prepare provenance before delivery and register only verified outputs. For research updates provide the caller with evidence, selection rationale, limitations and validation status for [pc-research-state](../pc-research-state/SKILL.md). Label post-hoc findings exploratory and identify needed robustness checks, multiple-comparison adjustments or independent confirmation.
