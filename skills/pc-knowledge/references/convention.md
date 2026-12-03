# Domain Knowledge Convention

Standards for structuring, authoring, citing, and refactoring reusable research-domain knowledge in `~/knowledge`.

## 1. Domain Scope & Topic Granularity

- Name each domain directory at `~/knowledge/<domain>/` in lowercase `kebab-case`.
- Require `<domain>/README.md` with `## Scope`, `## Include`, and `## Exclude` sections so boundaries between domains stay explicit and non-overlapping. Maintain an optional `## Knowledge gaps` section for high-value open questions awaiting evidence.
- Give each coherent research question or tightly coupled method family one lowercase `kebab-case.md` topic file. Integrate mathematical generalizations or new application regimes of an existing method family in place into that family's topic file whenever they share the core statistical estimator or covariance/model structure—even if introduced under a distinct application label; split an oversized topic only when subtopics answer distinct questions or attract independent inbound links. Conversely, within a role module, separate methods with distinct generative architectures or estimator families into their own topic files linked via relative Markdown links rather than merging incompatible designs that merely target the same phenotype class.
- **Role-based module directories**: Keep a single-role domain flat until it spans two or more orthogonal methodological roles (e.g., `inference/`, `simulation/`, `benchmarking/`, `preprocessing/`, `experimental-design/`). Once multiple roles are present, organize topics under lowercase `kebab-case` role subdirectories (`<domain>/<role>/<topic>.md`) and atomically migrate existing root-level topics into their matching role directories so root and role-subdirectory topics never mix. Keep topics flat inside each role directory (avoiding deeper `<domain>/<role>/<method>/` subfolders unless a single method family already requires multiple standalone topic files). When a single source contributes to multiple orthogonal roles, partition its contributions into each corresponding role module rather than combining them in one file.
- Treat `<domain>/README.md` as the single progressive navigation map linking directly to every topic file (grouped under `### <Role>` subheadings when role subdirectories exist) with a one-line summary of what each covers. Omit per-subdirectory `README.md` files unless a single role grows too large to scan cleanly in the domain map. Create topic files only when populated with verified content; omit empty stub or placeholder files.

## 2. Single Canonical Home & Cross-Domain Linking

- Assign every shared mathematical, statistical, or algorithmic foundation one canonical topic file in its primary domain. Within any role module, decouple reusable general engines or generative models from task- or hypothesis-specific protocols and benchmarks into separate topic files linked via relative Markdown links (keeping them combined only when the general engine is trivial with no independent formulation).
- Reference shared foundations via relative Markdown links (such as `../<domain>/<topic>.md`, `../<role>/<topic>.md`, or `<topic>.md#section`) rather than duplicating derivations or background prose.
- Keep specialized topic files focused strictly on domain-specific encodings, parameter regimes, operational constraints, or failure modes that depend on the specialized domain; when a source pairs out-of-scope upstream or adjacent methods with target-domain methods, extract only the target-domain methods and the upstream assumptions or failure modes that govern target-domain validity, leaving standalone upstream machinery out of the target domain unless multi-domain ingestion is requested. Co-locate calibration limits, optimization failure modes, pre-filtering heuristics, baseline comparisons, and post-hoc diagnostics inside the method family's topic file until multiple independent methods share them.

## 3. Minimum Sufficient Representation & Epistemic Status

- Write self-contained English academic prose so each topic stands completely on its own without forcing readers into any external file, paper, or textbook.
- **Methods over applications and performance boasts**: Focus on transferable mathematical definitions, model assumptions, invariances, methodological comparisons, confounding mechanisms, and post-hoc diagnostic procedures. Omit empirical case-study findings (specific genes, species, or dataset-specific results), software tooling or repository promotion, uncontextualized performance boasts, and case-specific simulation or benchmark outcome metrics (such as single-study FPR reduction percentages, empirical power values, or AUC/recall scores tied to one run's configuration). Retain analytical/structural boundaries, theoretical baselines, and qualitative comparative behaviors or failure mechanisms across regimes (labeled `Supported` with their generative or benchmark design conditions).
- **Abstract generalizable parameterizations**: Distill prior specifications, tuning schedules, scaling rules, and simulation benchmark configurations into their general symbolic form, structural validity conditions (such as tree-height scaling assumptions), and sensitivity checks; optional benchmark parameter values may appear strictly as parenthetical concrete instantiations (`for example, ...`) without treating them as fixed constants or attaching their single-run outcome scores.
- Internalize every prerequisite definition, mathematical formula, variable definition, unit, asymptotic bound, negative finding, counterexample, simulator bias, and software-vs-model limit directly inside the knowledge base (either in the current topic or in another topic within `~/knowledge` linked via relative Markdown link).
- **Verified primary-text boundary**: Never defer details to external locations (`see Sec. 5.5c`, `Eq. 6.55`, `Box 4.2`, `Fig. 3`, `Table 1`, `Supporting Information`, or `(Author 2020)`). Treat assertions backed only by uninspected Supporting Information/appendices and algebraic derivations deferred to unread prior papers like unverified secondary citations: omit ungrounded boasts from the topic body, keep deferred formulations strictly at the abstraction level verified in the inspected text without extrapolating unprinted equations from memory, and record missing derivations or unverified calibration bounds under `## Knowledge gaps` when relevant.
- Label epistemic status explicitly whenever a claim is not universally settled:
  - **Established**: proven theorem or independently replicated finding under stated assumptions.
  - **Supported**: empirically or analytically supported under stated conditions (record dataset, simulator, or benchmark regime).
  - **Contested**: competing claims under comparable conditions; retain both sides together with their supporting conditions until resolved, without author-year attributions inside the topic body.
  - **Hypothesis**: literature-sourced conjecture or proposed mechanism awaiting independent verification.

## 4. Intra-Library Links Only & Metadata-Only Provenance

- Markdown files inside `~/knowledge/` MUST NOT contain any external references:
  - No external URLs (`http://`, `https://`, `mailto:`, `doi:`),
  - No canonical literature identifiers (`doi:`, `arxiv:`, `isbn:`, `pmid:`, `zotero:`) or `@paper-id` keys,
  - No author-year or `et al.` citations, and no external section, equation, box, table, figure, or uninspected supplement/appendix pointers.
- Only intra-library relative Markdown links (`topic.md`, `../<domain>/<topic>.md`, `#section`, `topic.md#section`) are permitted inside knowledge Markdown.
- Keep project-private paths (`research-state/`, `RESEARCH-STATE.local.md`, `_ignore/`) strictly out of `~/knowledge`. Insights from active research projects promote to global knowledge only after verification against indexed publications, preprints, or self-contained mathematical proofs.
- Record all source provenance (`source_key`, `paper_id`, `source_version`, `assessment`, `question`, `status`, `files`, `reason`, `processed_at`) exclusively in `<domain>/.meta/ingestion.jsonl` via `apply`, and query it read-only via `inspect --topic`.

## 5. In-Place Synthesis vs. Append-Only Notes

- Rewrite topics in place to reflect current best understanding rather than keeping append-only reading logs or paper-by-paper summaries.
- Replace superseded approximations only when new evidence addresses comparable conditions with stronger validity; retain superseded claims when their failure mode prevents repeating a non-obvious mistake.
- Separate semantic knowledge updates from structure-only refactors (splitting, merging, deduplicating, or moving topics). Refactors must preserve every valid mathematical condition, negative result, counterexample, and intra-library boundary while repairing all affected inbound links and `README.md` navigation entries atomically.
