# Project notebook catalog

Maintain `.paper-craft/notebooks.json` with the retained source in Git. For example:

```json
{
  "version": 1,
  "notebooks": [
    {"id": "pca", "title": "Principal components", "path": "analysis/pca/report.py"},
    {"id": "expression", "title": "Expression by batch", "path": "figures/batch A/report.py"}
  ]
}
```

- Register one trusted marimo source per entry. A notebook can contain many figures. Keep experiments out of the catalog until retained.
- Assign a unique stable ID of ASCII letters, digits, hyphens or underscores. Keep the ID across title changes and moves. Give copies new IDs. Never recycle a retired ID.
- Use a descriptive title and a unique project-relative `.py` path. Keep sources tracked and outside private, ignored, generated and shared input paths. Use regular files without symlinks.
- Update the path on a move. Before deleting or retiring an entry, close its editor and recover any pending draft with its original ID. Preserve unresolved drafts.
- Edit the JSON directly or alongside the notebook. Validate the whole catalog from the primary root with `python3 "$HOME/.agents/skills/pc-marimo/scripts/notebook.py" check` using the installed skill location. Verify the catalog and sources are tracked together. An empty array is valid before registration. Launching requires a registered notebook, even when passing a path.

For missing launch tasks or initial registration follow [pc-config](../../pc-config/references/notebooks.md).
