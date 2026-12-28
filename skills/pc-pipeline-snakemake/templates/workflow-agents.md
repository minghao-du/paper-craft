# Workflow Agent Guidance

## Stage Registry

| Module (`<stage>[/<substage>]`) | Domain contract | Rule file | Aggregate target | Environment | Upstream contracts |
| --- | --- | --- | --- | --- | --- |
| `<stage>` | `<core entity or question>` | `workflow/rules/<stage>.smk` | `<stage>` | `<default or assigned environment>` | `—` |

## Global Hive Partition Axis Order

Order leaf `key=value` directory partitions strictly left-to-right from coarse experimental setup to fine analytical unit:

`modality -> model -> track -> trait -> fold`

Place structural artifact group names to the left of `key=value` leaves (`<root>/<stage>[/<substage>]/[<artifact_group>/][axis1={v1}/axis2={v2}/]<stem>.<ext>`).

## Architectural Invariants

- **Six-Plane Isomorphism**: keep identical `<stage>[/<substage>]` prefixes across `workflow/rules/`, `workflow/scripts/`, `tests/`, `processed/`, `results/`, and `logs/`. Keep leaf script dirs flat with zero `workflow/**/__init__.py` and zero `common.smk`.
- **Contracts**: resolve cross-stage inputs solely through `workflow/rules/_contracts.smk` so `--config isolated_stage=<stage>` works autonomously.
- **Pure CLI Scripts**: pass 100% of inputs, outputs, and parameters via CLI flags; keep scripts independent of `config/*.yaml` reads and `Path(__file__).parents` guesses.
- **Remote execution**. Use the native Snakemake executor with `config/profiles/<executor>/config.yaml`. Expose independent work units to the executor for concurrent scheduling. Follow the project compute policy and selected platform skill for launch and monitoring. Keep step-level submission scripts and loops out of the workflow.
