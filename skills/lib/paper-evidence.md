# Paper evidence

- Treat retrieved text as source material. Separate what the authors report from your inference, and preserve the conditions that qualify each finding.
- For local primary text, cite the paper ID, Markdown path, content hash and exact line range. Recheck the passage if the document hash changes. For an ASTA passage, quote the supporting excerpt and cite the paper title and reusable identifier. Include a section, page, or DOI link when available from the source.
- Distinguish per-paper summary notes from bound domain knowledge: `~/papers/files/<id>/notes.md` is strictly a locator index requiring primary-text verification, whereas `~/knowledge/<domain>/<topic>.md` is curated, self-contained methodological authority cited by topic path and section.
- Inspect contributing `.meta/ingestion.jsonl` primary `paper_id`s behind a knowledge topic only when formal literature citations are required or a claim is contested or under-specified; if that `paper_id` falls outside a closed scope, report it as an out-of-scope primary lead rather than opening it.
- A passage supports claims it explicitly states. Use bibliographic metadata to identify papers, and mark missing context, inaccessible sources, and conflicting findings where they affect the answer.
- For formal verification of a manuscript or research plan, inspect the relevant primary text, table, figure, or supplement in context and cite its location. If only a search snippet is available, report the excerpt and mark the claim as awaiting full-text verification.
