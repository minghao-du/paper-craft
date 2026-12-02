---
name: pc-review-code-reuse
description: Audit a diff for missed reuse of existing constants, helpers, conventions, and patterns in the codebase
disable-model-invocation: true
---

# /pc-review-code-reuse

Review whether new code adheres to the patterns, conventions, and prior art that already exist in the codebase. `pc-review-clean-code` runs in parallel and covers naming, function size, single responsibility, and the like.

**Survey before judging.** Read every materially-changed file end-to-end *before* reading the diff in detail. Reading the diff first lets new code "make sense" on its own terms, hiding the existing function it should have called. Grep alone misses a sibling function 80 lines above — read each touched file in full.

## Methodology

1. **Enumerate the affected subsystems.** Run `git diff <base>...HEAD --stat` (or read it from the prompt). List the touched modules and their immediate neighbors.

2. **Identify materially-changed files:** any file with >40 lines changed, any new file, any file touching an interface/abstract class, and dependency manifests (`package.json`, `tsconfig.json`, …) if touched.

3. **Read each materially-changed file end-to-end.** Internally inspect its structure before judging the diff (do NOT emit these intermediate per-file inventories in your final output):
   - Module-level constants (`^[A-Z_][A-Z_0-9]* *=`)
   - Module-level functions and classes
   - Inline/dynamic `import(...)` or `require(...)` calls inside functions/methods
   - Hardcoded paths, URLs, or magic config tokens
   - Function-pair overlap (non-trivial functions operating on overlapping inputs through overlapping pipelines)
   - Interface / abstract class declarations

   When possible, read multiple files in parallel.

4. **Cross-reference internally.** Run each pass explicitly in your analysis, keeping only flagged items for the final report:

   **4a. Constants.** For each new constant or set literal in the diff, grep the codebase for the same values. Flag it if a module-level constant already encodes them, including a function-local `_SOME_SET = {...}` in a file that already has module-level frozensets of the same kind.

   **4b. Helpers.** For each new helper or result-building loop, grep for similarly-purposed functions by name keyword or by the verbs in its body (`melt`, `groupby`, `evaluate`, …), especially pipeline-shaped names (`run_*`, `evaluate_*`, `process_*`, `*_pipeline`, `*_safe`).

   **4c. Inline imports.** Classify every inline import against `package.json` as **core dep (`dependencies`) / dev-only (`devDependencies`) / optional (`optionalDependencies`) / not declared**. Flag dev-only imports in production-callable modules, undeclared imports, and unguarded core-dep inline imports lacking a startup-cost justification.

   **4d. Function-pair overlap.** For every pair of non-trivial functions with overlapping inputs/pipelines, decide whether it is a DRY violation (one could call the other or share an intermediate) or independent work. A test asserting that two functions agree on a derived value usually indicates a DRY violation.

   **4e. Interfaces / abstract classes.** For each interface or abstract class touched or added, grep (i) for every concrete implementation and check signature, optionality, and default value mismatches; and (ii) for other interfaces or abstract classes with the same name or method signatures in other modules, even when the diff shows only one.

   **4f. Magic strings and paths.** Check repeated magic strings or hardcoded paths across the diff: flag any literal appearing ≥3 times across the diff, or ≥2 times with at least one production and one test occurrence, that lacks a module-level constant or existing config schema/helper wiring.

5. **Audit the diff hunk by hunk.** Before judging a new file, read at least two of its siblings (same directory, same suffix pattern — `*Command.ts`, `*Handler.ts`, `*Service.ts`) end-to-end and compare error handling, argument parsing, logging, and entry/exit conventions. For each non-trivial addition, ask:
   - Is there an existing constant, enum, or type it should reference? Raw strings passed where a parameter is typed as an enum or `Literal` are stringly typed even if the runtime coerces them; so are raw dict-key lookups (`heads["FooHead"]`) where a canonical accessor exists (`require_head(HeadType.FOO_HEAD)`).
   - Is there an existing function it partly or wholly reimplements?
   - Does it break a project convention: path handling (`path.resolve` / `import.meta.dirname` vs absolute paths), config access (project helpers vs `process.env`), logging, error handling, retries, import style?
   - Does it follow the conventions documented in `AGENTS.md`, `CONSTITUTION.md`, `DESIGN.md`, or README files?

6. **Cite prior art for every finding** as `file:line` or `file:function`. A finding with no prior art belongs to `pc-review-clean-code`.

## Output Format

**Strictly forbid verbose empty output:** Do NOT emit full constant/function inventories, $O(N^2)$ non-overlapping `(funcA, funcB)` pair lists, unflagged literal tables, empty audit tables, or `Strengths` prose.

- **When clean (no reuse or consistency defects):** Output `<= 5` lines listing the reviewed files and `pass`:
  ```text
  Reviewed: <comma-separated file paths>
  Verdict: pass — aligned with codebase prior art
  ```
- **When defects exist:** Output only concrete findings (and any flagged inline imports / overlapping DRY pairs / repeated magic literals that directly support them):
  - **File:line** of the new code
  - **Prior art** it should have reused or followed (`file:line` or `file:function`)
  - **Why it matters**: what breaks or rots
  - **Suggested fix**: a concrete code edit

## Out of Scope

- Naming, function size, single responsibility, and general clean-code principles, unless they intersect a reuse or consistency issue.
- Missing error handling, missing tests, or correctness bugs, unless they follow from a pattern violation.
- New abstractions the codebase has never used. If one seems warranted, mention it briefly as a non-blocking observation only when defects or concrete opportunities exist.
