---
name: pc-asta
description: Search the ASTA literature corpus, look up a paper by identifier, or answer a question from published passages. Use for explicit ASTA requests and when pc-papers needs evidence beyond the local library.
---

# ASTA literature search

Use the read-only papers CLI from this skill's real checkout (resolve installed symlinks). Set `ASTA_API_KEY` in the calling environment. A local library, project checkout, and Zotero sync are optional.

```sh
node --import "<installation-root>/node_modules/tsx/dist/loader.mjs" \
  "<installation-root>/packages/papers/src/cli.ts" asta <command> ...
```

Choose the shortest path that answers the request. Use command help for filters and the default JSON output for evidence handoffs.

| Request | Action | Deliverable |
|---|---|---|
| Find publications about a topic | Use `search "<query>"` with any requested year or venue constraints. Refine the terms when the first candidates miss the question. | Relevant titles, paper IDs, and the reason each fits. |
| Identify a paper or retrieve its metadata | Use `paper <id>` directly. For a title alone, search first and check authors and year to resolve the match. | Requested fields and a traceable paper identity, or the candidates still ambiguous. |
| Find evidence for a question | Use `snippet "<question>"`. For named papers, pass their identifiers as a comma-separated `--papers` value and check each cited passage belongs to the requested set. For a narrow claim, start with `--limit 5`. | Verbatim passages attached to their source papers, including conditions and gaps relevant to the question. |

For evidence answers and verification, apply the shared [paper evidence rules](../lib/paper-evidence.md). On a direct request, synthesize the answer and cite each supporting passage. When `pc-papers` needs evidence, return the passages, identifiers, and gaps so it can weigh them alongside local sources.

Distinguish a successful empty search from a failed request. On `output_limit`, request fewer hits or narrow the paper fields. On a persistent snippet failure, report the gap. A paper search can still supply candidates if useful. On an authentication error, identify the credential setting the user needs to fix.
