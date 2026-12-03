# Adoption

## Verify the decision

1. Resolve the authorization, the exact candidate that was evaluated, and the evidence for this analysis step. Record the scientific definition, implementation and environment versions, parameters, inputs, and evaluation scope. Match the intended official configuration to the evaluated method, including any scientific assumptions encoded in defaults. Changed scientific behavior needs evidence covering that change. Externally evaluated methods can qualify when the evidence and match to the project's setting are well identified. A first adoption needs no incumbent comparison.
2. For a replacement, check the current official baseline against the one used in the decision. Compare the scientific definition, parameters, data scope, and affected entry points. If drift invalidates the evidence or the recorded authorization, bring the evidence up to date or resolve the decision before proceeding. Where prior authorization is conditional, show the observed outcome against each condition. A discretionary recommendation requires the user's adoption decision.

## Stage and verify the complete release

1. Capture the active release identity and its authoritative inputs, including relevant code and configuration revisions and the canonical data or contract versions. Trace every affected consumer from the changed analysis step. Include workflow scripts, manual commands, intermediates, tables, figures, reports, manuscript source, and hand-entered results or claims. Record the affected targets and expected artifact inventory, including outputs to retire.
2. Prepare an independent candidate release with clean writable roots and metadata. Put the adopted implementation and declared parameters in their formal analysis-step locations. Resolve every input to official code, pinned inputs, or staged outputs. Formal execution and deliverables must be reproducible independently of `experiments/`. Reuse upstream only when its provenance establishes validity, through read-only access. Keep the active official release usable during staging. For Snakemake, use the [execution and root checks](../../pc-pipeline-snakemake/references/method-trials.md) for the staging launcher.
3. Run the official entry points for the full official data scope and all affected downstream consumers. Regenerate manual deliverables and reconcile reported numbers, labels, and conclusions with the staged evidence. Check completeness and expected scientific contracts, including actual coverage and missingness. Compare the staged inventory and references to the expected inventory and confirm obsolete artifacts and stale references are absent from the candidate release. A comparison run, smoke test, or successful workflow exit alone is insufficient. Preserve the verification evidence with the candidate release.

## Activate the verified release

1. Use the project's release mechanism when it can activate the verified code, configuration, and outputs as one consistent version. For a local versioned release and stable symlink, see [Local activation](#local-activation). Under the project lock or with a compare-and-swap, confirm the active release and relevant authoritative inputs still match the staging snapshot immediately before activation. A mismatch calls for reconciliation and refreshed validation. If the project cannot switch consistently, keep the candidate staged and the prior release available until the cutover can be made safely.
2. Read back the active release through its normal entry points and verify that code and affected artifacts resolve to the validated release. Retain a known usable prior release when one exists, with a rollback path through the same mechanism. On staging failure, keep the active release available. On failed readback, restore the prior release if the failed release is still current, without overwriting a concurrent activation. For a first adoption, restore the prior unpublished state when necessary.

Adoption is complete when the authorized method is active, the staged full-scope checks and live readback agree, and the scientific decision and evidence have been recorded. If activation cannot be completed, report the prior state, the staged evidence, and the specific blocker.

### Local activation

Use [`activate_release.py`](../scripts/activate_release.py) with Python 3.10+ when official consumers share one symlink on a local POSIX filesystem and all publishers use this helper or coordinate with its lock. Keep the persistent `.<pointer-name>.release.lock` file beside the pointer. Give each complete verified release a unique real directory. For example, use `publication/current` with direct paths to versions under `publication/releases/`. Paths to the shared parent can use symlink aliases. For a separate version store, pass physical version paths such as those from `pwd -P`. Keep released code, configuration, artifacts, and pinned source identities immutable. Consumers that read multiple files should resolve the symlink once and read from that version directory. If relevant authoritative inputs can change independently of the active version, coordinate their final check and publication with the project release mechanism.

```sh
python3 "$skill_dir/scripts/activate_release.py" --pointer "$current" --expect "$previous" --activate "$verified"
```

Use `--expect-unpublished` for the first release. For rollback, use `--expect "$verified" --activate "$previous"`, or use `--unpublish` in place of `--activate "$previous"` to restore the unpublished state. The helper refuses a mismatched pointer and reports the resulting target after readback. It leaves version directories available. Verify the activated contents through the project's usual entry points after the helper returns.
