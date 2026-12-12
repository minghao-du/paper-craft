# Paper Summary Note Specification

Reference specification for drafting `~/papers/notes/<id>.md`.

## Role & Language

- Write strictly in **English** to align with Zotero metadata and SQLite FTS5 `porter unicode61` indexing.
- Author a project-agnostic, standalone summary of what the paper actually did and what makes it innovative. Store project-specific interpretations in `research-state/` rather than global `~/papers/notes/`.

## Editorial Scope & Length

- Scale naturally with technical density (typically ~1,000–2,500 English words for standard research articles; expand when dense mathematical formulations, multi-part methods, or monographs require it).
- Condense the Introduction to the concrete problem gap motivating this paper, stripping generic textbook/field background and literature-review filler.
- Omit source section numbers and line-range pointers.
- Omit References, Acknowledgements, Author Contributions, Competing Interests, and Funding boilerplate completely.

## Required Structure

```markdown
# <Paper Title>

## Core Contribution
<2–4 sentences: exact problem gap addressed, what this work built/proved/discovered, and the headline takeaway.>

## Key Innovations
- <One bullet per distinct novelty in method, model, experimental design, dataset, or theory differentiating this work from prior approaches.>

## What Was Done
<Clear synthesis of the concrete technical route, core mechanism or mathematical formulation, experimental/analytical design, and primary datasets or systems.>

## Main Findings
- <Headline quantitative, empirical, or theoretical results and key comparisons substantiating the contributions.>

## Limitations & Assumptions
- <Material scope boundaries, critical assumptions, or unresolved failure modes; omit this section if none are substantive.>
```
