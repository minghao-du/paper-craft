# Data Directory Agent Guidance

`data/` holds strictly **read-only**, uncomputable external raw inputs and external reference databases organized by `<source>/`.

- **Read-Only Contract**: Snakemake rules never write into `data/`.
- **Computed References Belong Elsewhere**: code-built reference indexes, pruned phylogenies, and background universes are generated reproducibly by rules into `processed/<stage>/`.
- **Smoke Fixtures**: small deterministic test inputs (`< 50 KB` per file, zero `.gz`/`.zip`/`.tar`/`.pkl`/`.npy`) live in `tests/data/smoke/{raw,contracts}/<stage>/`, not `data/`.

## Provenance Inventory

| Directory (`data/<source>/`) | Origin / URL | Acquisition date | Version / Checksum | Access / License notes |
| --- | --- | --- | --- | --- |
| `<source>/` | `<source URL or lab origin>` | `YYYY-MM-DD` | `<version or sha256>` | `<access terms>` |
