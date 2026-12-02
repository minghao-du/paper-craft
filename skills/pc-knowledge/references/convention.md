# Domain Knowledge Convention

Standards for structuring, authoring, citing, and refactoring reusable research-domain knowledge in `~/knowledge`.

## 1. Domain Scope & Topic Granularity

- Name each domain directory at `~/knowledge/<domain>/` in lowercase `kebab-case`.
- Require `<domain>/README.md` with `## Scope`, `## Include`, and `## Exclude` sections so boundaries between domains stay explicit and non-overlapping. Maintain an optional `## Knowledge gaps` section for high-value open questions awaiting evidence.
- Give each coherent research question or tightly coupled method family one lowercase `kebab-case.md` topic file. Split an oversized topic only when subtopics answer distinct questions or attract independent inbound links.
- Treat `README.md` as a progressive navigation map linking directly to every topic file with a one-line summary of what each covers. Create topic files only when populated with verified content; omit empty stub or placeholder files.

## 2. Single Canonical Home & Cross-Domain Linking

- Assign every shared mathematical, statistical, or algorithmic foundation one canonical topic file in its primary domain.
- Reference shared foundations from specialized domains via relative Markdown links (such as `../<domain>/<topic>.md` or `../<domain>/<topic>.md#section`) rather than duplicating derivations or background prose.
- Keep specialized topic files focused strictly on domain-specific encodings, parameter regimes, operational constraints, or failure modes that depend on the specialized domain.

## 3. Minimum Sufficient Representation & Epistemic Status

- Write self-contained English academic prose by default so each topic stands on its own without forcing readers into external files for basic interpretation.
- Retain every condition governing validity: exact assumptions, variable definitions, units, asymptotic bounds, negative findings, counterexamples, simulator biases, and software-vs-model limits.
- Label epistemic status explicitly whenever a claim is not universally settled:
  - **Established**: proven theorem or independently replicated finding under stated assumptions.
  - **Supported**: empirically or analytically supported under stated conditions (record dataset, simulator, or benchmark regime).
  - **Contested**: competing claims under comparable conditions; retain both sides together with their supporting conditions and provenance until resolved.
  - **Hypothesis**: literature-sourced conjecture or proposed mechanism awaiting independent verification.

## 4. Self-Contained Semantic Provenance

- Cite canonical reusable identifiers (`doi:`, `arxiv:`, `isbn:`, `pmid:`, `zotero:`) or `@paper-id` paired with a canonical ID, together with stable structural locators (`Sec. 2`, `Eq. 4`, `Theorem 1`, `Table 1`, `Fig. 3`).
- Rely on structural locators instead of fragile source line numbers or local filesystem paths.
- Keep project-private paths (`research-state/`, `RESEARCH-STATE.local.md`, `_ignore/`) strictly out of `~/knowledge`. Insights from active research projects promote to global knowledge only through indexed publications or preprints, or through self-contained mathematical or versioned-public proofs.

## 5. In-Place Synthesis vs. Append-Only Notes

- Rewrite topics in place to reflect current best understanding rather than keeping append-only reading logs or paper-by-paper summaries.
- Replace superseded approximations only when new evidence addresses comparable conditions with stronger validity; retain superseded claims when their failure mode prevents repeating a non-obvious mistake.
- Separate semantic knowledge updates from structure-only refactors (splitting, merging, deduplicating, or moving topics). Refactors must preserve every valid mathematical condition, negative result, counterexample, and provenance anchor while repairing all affected inbound links and `README.md` navigation entries atomically.
