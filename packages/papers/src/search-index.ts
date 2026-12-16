import { randomUUID } from 'node:crypto'
import type { PaperSection, SourceLocator } from './types.js'
import { DatabaseSync } from 'node:sqlite'
import { compileQuery, formatFtsPhrase, matchQuery } from '../../search-query/src/query.js'
const FIELD_WEIGHTS = {
  title: 10.0,
  authors_text: 4.0,
  notes: 3.0,
  abstract: 2.0,
  venue: 1.0,
} as const
const FIELD_NAMES = ['title', 'authors_text', 'notes', 'abstract', 'venue'] as const
const BM25_K1 = 1.2
const BM25_B = 0.75
const MAX_SNIPPET_CHARS = 300
type FieldName = (typeof FIELD_NAMES)[number]

interface MatchedFtsRow {
  id: string
  title: string
  authors_text: string
  notes: string
  abstract: string
  venue: string
  note_snip: string
  abs_snip: string
  body_snip: string
  body_length: number
}

interface TokenizerProbe {
  tokenize(text: string): string[]
  close(): void
}

export interface CatalogHit {
  id: string
  score: number
  snippet?: string
}

export interface CatalogSearchResult {
  hits: CatalogHit[]
  matchMode: 'all_terms' | 'partial_fallback'
}

function clipped(value: string, limit: number): string {
  if (value.length <= limit) return value
  return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

function createTokenizerProbe(): TokenizerProbe {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec("CREATE VIRTUAL TABLE tok_probe USING fts5(x, tokenize = 'porter unicode61');")
    db.exec("CREATE VIRTUAL TABLE tok_probe_vocab USING fts5vocab(tok_probe, 'instance');")
    const clearStmt = db.prepare('DELETE FROM tok_probe')
    const insertStmt = db.prepare('INSERT INTO tok_probe (x) VALUES (?)')
    const selectStmt = db.prepare('SELECT term FROM tok_probe_vocab ORDER BY offset ASC')

    return {
      tokenize(text: string): string[] {
        if (!text.trim()) return []
        clearStmt.run()
        insertStmt.run(text)
        const rows = selectStmt.all() as Array<{ term: string }>
        return rows.map((row) => row.term)
      },
      close(): void {
        db.close()
      },
    }
  } catch (error) {
    try {
      db.close()
    } catch {
      // Preserve primary failure.
    }
    throw error
  }
}

function compileSearchClauses(probe: TokenizerProbe, raw: string, kind: 'query' | 'title'): string[][] {
  const clauses = compileQuery(raw, probe.tokenize, { unquoted: 'phrase' })
  if (clauses.length === 0) {
    throw new Error(
      kind === 'query'
        ? 'Paper search query must contain at least one searchable word'
        : 'Paper search title filter must contain at least one searchable word',
    )
  }

  return clauses
}

function runFtsQuery(db: DatabaseSync, matchExpr: string, candidateIds: Set<string>): MatchedFtsRow[] {
  return db
    .prepare(
      `SELECT id,title,authors_text,notes,abstract,venue,
         snippet(refs_fts, 3, '\u0001', '\u0002', '…', 32) AS note_snip,
         snippet(refs_fts, 4, '\u0001', '\u0002', '…', 32) AS abs_snip,
         (SELECT body FROM doc_meta WHERE rowid=refs_fts.rowid) AS body_length,
         snippet(refs_fts, 6, '\u0001', '\u0002', '…', 32) AS body_snip
       FROM refs_fts
       WHERE refs_fts MATCH ? AND rowid IN (
         SELECT rowid FROM doc_meta WHERE id IN (SELECT value FROM json_each(?))
       )`,
    )
    .all(matchExpr, JSON.stringify([...candidateIds])) as unknown as MatchedFtsRow[]
}

// SQLite's built-in bm25() includes out-of-scope papers. Restrict both document
// frequencies and length statistics to the selected corpus, before metadata filters.
function rankingStats(db: DatabaseSync, ids: string[], clauses: string[][]) {
  const scope = JSON.stringify(ids)
  const terms = JSON.stringify([...new Set(clauses.flat())])
  const counts = db
    .prepare(
      `
    SELECT v.term, m.id, sum(v.col = 'body') AS body_hits
    FROM refs_vocab v JOIN doc_meta m ON m.rowid = v.doc
    WHERE v.term IN (SELECT value FROM json_each(?)) AND m.id IN (SELECT value FROM json_each(?))
    GROUP BY v.term, m.id
  `,
    )
    .all(terms, scope)
  const idf = new Map<string, number>()
  const body = new Map<string, Map<string, number>>()
  for (const row of counts) {
    const term = String(row.term)
    idf.set(term, (idf.get(term) ?? 0) + 1)
    if (row.body_hits) {
      const id = String(row.id)
      const hits = body.get(id) ?? new Map<string, number>()
      hits.set(term, Number(row.body_hits))
      body.set(id, hits)
    }
  }
  for (const [term, df] of idf) idf.set(term, Math.log1p((ids.length - df + 0.5) / (df + 0.5)))
  const lengths = db
    .prepare(
      `
    SELECT max(1,avg(title)) title, max(1,avg(authors_text)) authors_text, max(1,avg(notes)) notes,
           max(1,avg(abstract)) abstract, max(1,avg(venue)) venue, max(1,avg(body)) body
    FROM doc_meta WHERE id IN (SELECT value FROM json_each(?))
  `,
    )
    .get(scope) as Record<FieldName | 'body', number>
  return { idf, body, lengths }
}

function countClauseOccurrences(tokens: string[], clause: string[]): number {
  if (clause.length === 1) {
    const target = clause[0]
    let count = 0
    for (const token of tokens) {
      if (token === target) count++
    }
    return count
  }

  let count = 0
  const maxStart = tokens.length - clause.length
  for (let i = 0; i <= maxStart; i++) {
    let matched = true
    for (let j = 0; j < clause.length; j++) {
      if (tokens[i + j] !== clause[j]) {
        matched = false
        break
      }
    }
    if (matched) count++
  }
  return count
}

function scoreFieldClauses(
  tokens: string[],
  dl: number,
  avgdl: number,
  weight: number,
  clauses: string[][],
  idfMap: Map<string, number>,
): number {
  let score = 0
  const norm = BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgdl))
  for (const clause of clauses) {
    const tf = countClauseOccurrences(tokens, clause)
    if (tf <= 0) continue
    let clauseIdf = 0
    for (const term of clause) {
      clauseIdf += idfMap.get(term) ?? 0
    }
    score += weight * clauseIdf * ((tf * (BM25_K1 + 1)) / (tf + norm))
  }
  return score
}

function scoreMatchedRow(
  row: MatchedFtsRow,
  probe: TokenizerProbe,
  queryClauses: string[][],
  titleClauses: string[][],
  { idf: idfMap, body, lengths: avgdl }: ReturnType<typeof rankingStats>,
): number {
  let score = 0

  for (const field of FIELD_NAMES) {
    const fieldText = row[field]
    if (!fieldText) continue
    const clausesForField = field === 'title' ? [...queryClauses, ...titleClauses] : queryClauses
    if (clausesForField.length === 0) continue

    const tokens = probe.tokenize(fieldText)
    if (tokens.length === 0) continue
    const dl = Math.max(1, tokens.length)

    if (queryClauses.length > 0) {
      score += scoreFieldClauses(tokens, dl, avgdl[field], FIELD_WEIGHTS[field], queryClauses, idfMap)
    }
    if (field === 'title' && titleClauses.length > 0) {
      score += scoreFieldClauses(tokens, dl, avgdl.title, FIELD_WEIGHTS.title, titleClauses, idfMap)
    }
  }

  const norm = BM25_K1 * (1 - BM25_B + (BM25_B * row.body_length) / avgdl.body)
  for (const [term, tf] of body.get(row.id) ?? []) {
    score += 0.0005 * idfMap.get(term)! * ((tf * (BM25_K1 + 1)) / (tf + norm))
  }
  const rounded = Math.round(score * 10_000) / 10_000
  return rounded > 0 ? rounded : 0.0001
}

function extractSnippet(noteSnip: string, absSnip: string): string | undefined {
  const raw = noteSnip.includes('\u0001') ? noteSnip : absSnip.includes('\u0001') ? absSnip : undefined
  if (raw === undefined) return undefined
  const cleaned = raw.replaceAll('\u0001', '').replaceAll('\u0002', '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return undefined
  return clipped(cleaned, MAX_SNIPPET_CHARS)
}

export function executeCatalogSearch(options: {
  db: DatabaseSync
  scope: string[]
  candidateIds: Set<string>
  query?: string
  title?: string
}): CatalogSearchResult {
  const probe = createTokenizerProbe()
  try {
    const queryClauses =
      options.query !== undefined ? compileSearchClauses(probe, options.query, 'query') : []
    const titleClauses =
      options.title !== undefined ? compileSearchClauses(probe, options.title, 'title') : []

    const { db, scope } = options
    if (!options.candidateIds.size) return { hits: [], matchMode: 'all_terms' }

    const titleConditions = titleClauses.map((clause) => `title : ${formatFtsPhrase(clause)}`)
    const conditions = queryClauses.length > 0 ? queryClauses.map(formatFtsPhrase) : titleConditions
    const requiredTitle = queryClauses.length > 0 ? titleConditions.join(' AND ') : ''
    const { matches: matchedRows, matchMode } = matchQuery(
      conditions.length,
      (join) => {
        const expression = conditions.join(` ${join} `)
        const match = requiredTitle ? `(${requiredTitle}) AND (${expression})` : expression
        return runFtsQuery(db, match, options.candidateIds)
      },
      { reportEmptyFallback: true },
    )

    if (matchedRows.length === 0) {
      return { hits: [], matchMode }
    }

    const stats = rankingStats(db, scope, [...queryClauses, ...titleClauses])
    const hits: CatalogHit[] = matchedRows.map((row) => {
      const score = scoreMatchedRow(row, probe, queryClauses, titleClauses, stats)
      const snippet = extractSnippet(row.note_snip, row.abs_snip) ?? extractSnippet(row.body_snip, '')
      return {
        id: row.id,
        score,
        ...(snippet !== undefined ? { snippet } : {}),
      }
    })

    return { hits, matchMode }
  } finally {
    probe.close()
  }
}

interface SectionRow {
  id: string
  md_path: string
  content_hash: string
  document_version: string
  title: string
  section_json: string
  rowid: number
  length: number
}

// FTS5 supplies actual phrase/stem boundaries. The masked snapshot preserves all
// line breaks, so even matches spanning multiple lines map back to the source.
function matchedLines(marked: string, marker: string, first: number) {
  const ranges: Array<{ startLine: number; endLine: number }> = []
  let line = first
  let offset = 0
  const seen = new Set<string>()
  const distinct = new Set<(typeof ranges)[number]>()
  for (;;) {
    const open = marked.indexOf(marker, offset)
    if (open < 0) break
    const startLine = line + marked.slice(offset, open).split(/\r\n?|\n/).length - 1
    const close = marked.indexOf(marker, open + marker.length)
    line = startLine + marked.slice(open, close).split(/\r\n?|\n/).length - 1
    const last = ranges.at(-1)
    if (last && last.endLine === startLine) last.endLine = line
    else ranges.push({ startLine, endLine: line })
    // Keep a later distinctive hit even if one common word fills the first page.
    const word = marked.slice(open + marker.length, close).toLowerCase()
    if (!seen.has(word)) distinct.add(ranges.at(-1)!)
    seen.add(word)
    offset = close + marker.length
  }
  const matchedRanges = [...new Set([...distinct, ...ranges])]
    .slice(0, 8)
    .sort((a, b) => a.startLine - b.startLine)
  return { matchedRanges, rangesTruncated: ranges.length > matchedRanges.length }
}

// As for the paper index, compute corpus statistics before applying metadata
// filters. A term in a title or ancestor can boost a local match, never create one.
function sectionStats(db: DatabaseSync, scope: string[], clauses: string[][]) {
  const ids = JSON.stringify(scope)
  const terms = [...new Set(clauses.flat())]
  const corpus = db
    .prepare(
      `
    SELECT count(*) AS total, max(1, avg(length)) AS average FROM section_meta
    WHERE id IN (SELECT value FROM json_each(?))
  `,
    )
    .get(ids)!
  // Preserve adjacency for phrase frequency using just query-term postings.
  // A gap can never match a tokenizer term.
  const postings = db
    .prepare(
      `
    SELECT term, doc, offset FROM section_vocab
    JOIN section_meta ON section_meta.rowid = doc
    WHERE term IN (SELECT value FROM json_each(?)) AND id IN (SELECT value FROM json_each(?))
    ORDER BY doc, offset
  `,
    )
    .iterate(JSON.stringify(terms), ids)
  const idf = new Map(terms.map((term) => [term, 0]))
  const tokens = new Map<number, string[]>()
  let previous = -1
  for (const row of postings) {
    const doc = Number(row.doc)
    const position = Number(row.offset)
    const text = tokens.get(doc) ?? []
    if (text.length && position !== previous + 1) text.push('')
    text.push(String(row.term))
    tokens.set(doc, text)
    previous = position
  }
  for (const text of tokens.values()) {
    for (const term of new Set(text)) {
      if (term) idf.set(term, idf.get(term)! + 1)
    }
  }
  for (const [term, df] of idf) {
    idf.set(term, Math.log1p((Number(corpus.total) - df + 0.5) / (df + 0.5)))
  }
  return { tokens, idf, average: Number(corpus.average) }
}

export function executeSectionSearch(options: {
  db: DatabaseSync
  scope: string[]
  candidateIds: Set<string>
  query: string
  title?: string
}) {
  const { db, scope, candidateIds, query, title } = options
  const probe = createTokenizerProbe()
  try {
    const clauses = compileSearchClauses(probe, query, 'query')
    const conditions = clauses.map(formatFtsPhrase)
    const titleFilter =
      title === undefined
        ? ''
        : compileSearchClauses(probe, title, 'title')
            .map((clause) => `title : ${formatFtsPhrase(clause)}`)
            .join(' AND ')
    const marker = randomUUID()
    const statement = db.prepare(`
      SELECT s.id, json_extract(d.reference_json, '$.md_path') AS md_path, d.content_hash,
        d.document_version, coalesce(json_extract(d.reference_json, '$.title'), '') AS title, s.section_json, s.rowid, s.length
      FROM section_fts
      JOIN section_meta s ON s.rowid = section_fts.rowid
      JOIN doc_meta d ON d.id = s.id
      WHERE section_fts MATCH ? AND s.id IN (SELECT value FROM json_each(?))
        ${titleFilter ? 'AND d.rowid IN (SELECT rowid FROM refs_fts WHERE refs_fts MATCH ?)' : ''}
    `)
    const ids = JSON.stringify([...candidateIds])
    const { matches, matchMode } = matchQuery(
      conditions.length,
      (join) =>
        statement.all(
          conditions.join(` ${join} `),
          ids,
          ...(titleFilter ? [titleFilter] : []),
        ) as unknown as SectionRow[],
      { reportEmptyFallback: true },
    )
    const { tokens, idf, average } = sectionStats(db, scope, clauses)
    // Only render the selected page. Both passes run inside withCatalog's pinned snapshot.
    const render = db.prepare(`
      SELECT highlight(section_fts, 0, ?, ?) AS marked,
        snippet(section_fts, 0, '', '', '…', 32) AS snippet
      FROM section_fts WHERE rowid = ? AND section_fts MATCH ?
    `)
    const expression = conditions.join(matchMode === 'all_terms' ? ' AND ' : ' OR ')
    const bonuses = new Map<string, number>()
    const bonus = (text: string) => {
      if (!bonuses.has(text))
        bonuses.set(text, scoreFieldClauses(probe.tokenize(text), 1, 1, 1, clauses, idf))
      return bonuses.get(text)!
    }
    const hits = matches.map((row) => {
      const section = JSON.parse(row.section_json) as PaperSection
      const locator: SourceLocator = {
        id: row.id,
        md_path: row.md_path,
        contentHash: row.content_hash,
        documentVersion: row.document_version,
        section,
      }
      const score =
        scoreFieldClauses(tokens.get(row.rowid)!, row.length, average, 1, clauses, idf) +
        2 * bonus(section.sectionPath.at(-1) ?? '') +
        0.5 * bonus(section.sectionPath.slice(0, -1).join(' ')) +
        0.25 * bonus(row.title)
      const passage = () => {
        const { marked, snippet } = render.get(marker, marker, row.rowid, expression)!
        return {
          ...matchedLines(String(marked), marker, section.startLine),
          snippet: clipped(String(snippet).replace(/\s+/g, ' ').trim(), MAX_SNIPPET_CHARS),
        }
      }
      return { id: row.id, score, locator, passage }
    })
    return { hits, matchMode }
  } finally {
    probe.close()
  }
}
