## Project paths

- `_ignore/` is user-private. Exclude it from general discovery, audits, execution and cleanup. Outside the exceptions below, access only a path the user explicitly names for the current task and only for that task.
- Within `_ignore/research-probes/`, permissions apply only while using the named skill. Check path components before access. Skip symlinks and paths that escape the permitted scope. Keep these files private and out of Git and artifact delivery.
  - `pc-research-probe` can create, read and write a separate `<idea>/` per idea being explored. Preserve files until the user requests cleanup.
  - `pc-research-opportunities` may read only `<idea>/NOTES.md` across ideas. Match that pattern directly without scanning other files.
  - `pc-research-ideas` may read only the probe materials the user explicitly identifies. Other skills have no default access.
- Workflow checks and method evaluations use `scratch/AGENTS.md`. Retained experiment evidence follows `experiments/AGENTS.md`. Formal runs and tests must work without scratch, experiments or private probe files.
- Use /pc-artifacts for optional offline lookup of retained project results. Keep its disposable search index local to the Git common directory. Leave authoritative outputs and provenance at their durable locations.
- Put local issue records and pipeline migration ledgers under `.paper-craft/`. Use the project-designated directory for group-meeting decks.
