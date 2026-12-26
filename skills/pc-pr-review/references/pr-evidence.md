# Pull request evidence commands

Run all commands in the assigned checkout. Invoke the helper from the installed paper-craft root:

```bash
node --import "<paper-craft-root>/node_modules/tsx/dist/loader.mjs" \
  "<paper-craft-root>/packages/pr-evidence/src/cli.ts" <capture|verify|readback|hygiene|land> \
  --worktree "<absolute checkout root>" --repository "<[HOST/]OWNER/REPO>" --pr "<number>"
```

The workspace configuration selects the base remote by default. Use `--base-remote` to specify
its name explicitly. Pass `--base`, `--branch`, `--head-repository` and `--commit` for any assigned values.
For forks, `--repository` identifies the destination repository and `--head-repository` identifies
the fork. GitHub.com accepts the short `OWNER/REPO` form. Pass an explicit host for other servers.

- **`capture`** validates the clean local checkout and reads the open PR and current base revision
  from GitHub. Keep its JSON output in the review or landing result. Fetch the recorded base branch separately
  and compare its fetched SHA with `baseCommit` before reviewing the exact diff. If the branch moved,
  capture again and inspect the refreshed revision.
- **`verify --review "<absolute capture JSON path>"`** rechecks the reviewed PR identity and head
  revision against the current clean checkout and GitHub, then verifies the live required checks.
  A successful result reports `passed` or `none_configured` and includes the explicit PR number,
  repository and head SHA for the guarded merge. No local workflow files are needed to check
  GitHub's branch rules. Pending, failed, missing or unverifiable required checks block landing.
- **`readback --review "<absolute capture JSON path>"`** verifies the remote PR identity and reads
  its current merge state. When reconciling an already-merged PR without a capture file, supply
  all of `--base`, `--branch`, `--head-repository` and `--commit`. Only `merged: true` with a
  verified `mergedCommit` establishes the remote merge result.
- **`hygiene --files-only --review "<absolute capture JSON path>"`** checks changed blobs at the captured head against the captured base. Only `--worktree` and the capture are needed. The primary checkout’s local, Git-ignored `.paper-craft/workspace-config.json` can set a positive integer byte limit per exact repository-relative path in `pr_hygiene.max_blob_bytes_by_path`. Other paths retain the 102400-byte limit. `--max-blob-bytes` can only tighten these limits. Size exceptions never waive forbidden paths or extensions. Review and landing report each allowed blob above 102400 bytes in `appliedBlobExceptions` with `path`, `size` and effective `maxBytes`. A file defect yields `ok: false` and `defects`. Invalid configuration, a policy loaded from a Git-tracked file or through a symlink or unavailable Git evidence blocks verification.
- **`hygiene`** with repository and PR runs deterministic pre-merge PR hygiene
  checks against the clean checkout and PR metadata: descriptive non-WIP title (`<= 72` chars),
  squashed PR body (`## Summary`, `## Test plan`, no unsquashed commit-log/review-round noise),
  and the same file checks.
- **`land --review "<absolute capture JSON path>" --review-evidence "<absolute evidence JSON path>" [--issue <number>] [--enforce-hygiene] [--layout-report <absolute path>]`** is the
  writing operation for the landing skill. A capture alone cannot authorize a merge. Supply one of:
  - The assigned envelope’s `inputs.parameters.review_evidence` object (`commit` and structured `self_review`) saved verbatim. This path always enforces hygiene.
  - A passing PR review saved as `{"verdict":"pass","prEvidence":<original capture object>}` matching the repository, PR number, head and base identities. Use the original capture as `--review`.

  If the base moves after capture, reassess the comparison and refresh evidence before retrying. Supply the [integration layout report](../../lib/project-quality.md#snakemake-source-layout) for applicable changes. Every merge attempt verifies the reviewed revision, live checks and current file policy. Work evidence or `--enforce-hygiene` also triggers PR metadata checks.
  Readback resolves the outcome, including an already merged PR or an interrupted merge command.
  The JSON outcome is `landed`, `rework_needed`, or `blocked`. Only a confirmed merge exits zero.
  If remote readback fails after an attempt, the result carries `mergeState: "unknown"` and the diagnostic.

An unsuccessful evidence command emits a diagnostic and exits nonzero. Preserve the diagnostic in the
review or landing result. Repeat with refreshed evidence when a revision moved. Resolve access
and GitHub evidence failures before proceeding to a merge.
