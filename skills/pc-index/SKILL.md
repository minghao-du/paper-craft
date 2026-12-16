---
name: pc-index
description: Refresh local paper and knowledge search indexes after external edits or Git sync, initialize missing indexes, or rebuild them on request.
---

# Refresh search indexes

1. Select both libraries for `/pc-index`. For `/pc-index papers` or `/pc-index knowledge`, select only that library. Maintenance covers the entire selected library, independent of project membership. Keep requests restricted to a project or individual document within that scope and explain the library-wide requirement.
2. Resolve `<installation-root>` from this skill's real path, following symlinks. Run the command below once per selected library, replacing `<store>` with `papers` or `knowledge`. Preserve `PC_PAPERS_DIR` and `PC_KNOWLEDGE_DIR`, or pass the corresponding `--library <dir>` for an explicit library path. Append `--rebuild` only for a requested full rebuild (e.g. `/pc-index papers --rebuild`). Default refresh reconciles changes and repairs missing or incompatible indexes. A single papers refresh updates both paper and section search. Re-run stale searches afterward and discard their old section locators.

```sh
node --import "<installation-root>/node_modules/tsx/dist/loader.mjs" \
  "<installation-root>/packages/<store>/src/cli.ts" index
```

3. Check the exit status and JSON result for each library, continuing independently after a failure. Report `rebuilt`, `updated`, `removed` and `total` per successful library. For each failure, give the diagnostic and its recovery action. Leave source documents, catalogs and project bindings untouched. A committed write with an indexing error needs index repair only.
