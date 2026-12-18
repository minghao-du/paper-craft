---
name: pc-marimo
description: Create, revise or run marimo .py notebooks, explore research results with interactive Python plots, export reproducible figures from a notebook, or connect a local browser to a remote marimo session.
---

# Interactive research figures

## Choose the deliverable and runtime

Reuse the project's notebook and plotting functions. For quantitative figures apply [pc-plot](../pc-plot/SKILL.md) for scientific interpretation, rendering and review. A static export from an existing notebook needs no server. A request to write a notebook alone needs no live session. For interactive viewing use `marimo run`. Reserve `marimo edit` for trusted notebooks when the user wants to edit code.

Check project guidance and [project paths](../pc-config/templates/project-paths.md). Keep the formal pipeline independently runnable. Use the project environment and its existing launcher for every Python and marimo command. Resolve any managed compute policy before checks or execution. For remote data or execution read [remote sessions](references/remote.md) first. Keep computation near the approved inputs.

## Build a reactive notebook

Start from [figure.py](examples/figure.py) for the file structure, control, plot and explicit export. Replace its demonstration data and parameters. Preserve the project's marimo version and metadata. Keep the `app.run()` main guard.

- Load saved tables independently of controls. Keep expensive analysis upstream. Validate columns, units and input identity before drawing.
- Give each shared name one defining cell. Return downstream names as a tuple, list them as consuming cell arguments and prefix cell-local names with `_`. Keep dependencies acyclic.
- Create a widget in one cell and read its `.value` in another. Show units, current selection and sample size. Handle empty selections explicitly. Display the figure as the final expression before the generated return.
- Share one figure builder between preview and export. Keep reactive updates free of writes. Record chosen settings in saved defaults or explicit configuration before final export. A new Python process uses those settings, independent of the live browser.

## Verify the requested result

Check the notebook and execute it with approved inputs. For the example, run the relevant commands inside a prepared environment. Set `output` to a fresh directory, `port` to a free local port and `token_file` to a private file containing a random token.

```sh
marimo check --strict figure.py
MPLBACKEND=Agg FIGURE_DIR="$output" python figure.py
marimo -q run --headless --no-sandbox --host 127.0.0.1 --port "$port" \
  --token --token-password-file "$token_file" figure.py
```

Inspect the rendered files and compare values with the source per pc-plot. For interaction, open the app, change a meaningful control, verify the plotted result against the selected data and restore the default. Report any untested interaction. For an HTML snapshot use `marimo export html figure.py -o "$output/figure.html"` only when requested and safe to include its data. Keep generated HTML outside Git.

Return the source and input locations, saved settings, reproduction command and requested artifacts. For a running app include its local URL, private authentication instructions, verified state and exact stop procedure. Keep a requested live session available. Close validation-only sessions.
