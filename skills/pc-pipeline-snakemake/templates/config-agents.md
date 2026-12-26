# Configuration Agent Guidance

Rules for authoring and modifying files under `config/`:

- **Config Purity**: declare only top-level roots (`raw_data_dir`, `processed_dir`, `results_dir`, `logs_dir`), read-only `data/` anchors, and scientific parameters. Keep `processed/` and `results/` path literals out of `config/config.yaml`.
- **List-Driven Active Sets**: define active sets as YAML lists (`samples`, `traits`, `active_models`, `modalities`) rather than iterating dictionary `.keys()`, preventing Snakemake's dictionary deep-merge from retaining production keys during `--configfile config/test.yaml` runs.
- **Parameter Variants**: model hyperparameter comparisons as list-driven `key=value` axes instead of creating duplicate `*_config2.json` files.
- **Single Smoke & Single Executor Profile**: maintain one `config/test.yaml` (routing to `processed/smoke`, `results/smoke`, `logs/smoke`) and one profile per executor (`config/profiles/<executor>/config.yaml`, expressing per-rule adjustments via `set-resources:` / `set-threads:`).
- **Schema Parity**: update `config/schema.json` in lockstep with every key added to or changed in `config/config.yaml` and `config/test.yaml`.
