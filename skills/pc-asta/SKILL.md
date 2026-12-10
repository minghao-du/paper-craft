---
name: pc-asta
description: Search the ASTA external literature corpus, look up external paper metadata by identifier, or fetch verbatim published passages. Use for direct external ASTA discovery/lookup requests or when pc-retrieval delegates external retrieval.
---

# ASTA external literature adapter

Use the read-only papers CLI from this skill's real checkout (resolve installed symlinks). Set `ASTA_API_KEY` in the calling environment. Local libraries, project checkouts, and Zotero sync remain optional.

```sh
node --import "<installation-root>/node_modules/tsx/dist/loader.mjs" \
  "<installation-root>/packages/papers/src/cli.ts" asta <command> ...
```

Choose the shortest path that answers the request. Use `<command> --help` for filters and default JSON output for structured handoffs.

| Request | Action | Deliverable |
|---|---|---|
| Find external publications | Use `search "<query>"` with optional `--year`, `--venue`, or `--limit`. Refine terms when early hits miss the topic. | Attributed titles, reusable identifiers, metadata, and relevance notes. |
| Look up external paper metadata | Use `paper <id>` directly (or `search` first to confirm authors and year from a title). | Requested `--fields` and traceable paper identity, or remaining ambiguous candidates. |
| Fetch published passages | Use `snippet "<question>"`; pass comma-separated IDs to `--papers` and confirm returned passages belong to the requested set. Start narrow claims with `--limit 5`. | Verbatim excerpts with paper title, reusable identifier, qualifying conditions, and coverage gaps. |

Apply the shared [paper evidence rules](../lib/paper-evidence.md) for passage attribution. Deliver attributed external candidates, reusable identifiers, metadata, verbatim excerpts, and access or coverage gaps; hand off multi-source synthesis or local-plus-external verification to [pc-retrieval](../pc-retrieval/SKILL.md).

Distinguish a successful empty search from a failed request. On `output_limit`, request fewer hits or narrow `--fields`. On a persistent snippet failure, report the gap (using `search` for candidate discovery if useful). On an authentication error, identify the `ASTA_API_KEY` credential setting the user needs to fix.

**Done when:** requested external candidates, metadata, or verbatim attributed passages are returned with reusable identifiers and explicit access or coverage gaps.
