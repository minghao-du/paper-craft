import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inspectNoteFile, loadCleanNoteText } from './markdown.js'
import type { Reference } from './types.js'

const INDEX_SCHEMA_VERSION = '1'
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
const REQUIRED_TABLES = ['index_meta', 'doc_meta', 'refs_fts', 'refs_vocab_row'] as const

type FieldName = (typeof FIELD_NAMES)[number]

interface IndexedRefInput {
  ref: Reference
  authorsText: string
  refDigest: string
  noteInfo: { exists: false } | { exists: true; mtimeMs: number; size: number }
}

interface ExistingDocMeta {
  refDigest: string
  notePresent: number
  noteMtimeMs: number
  noteSize: number
  noteClean: string
}

interface MatchedFtsRow {
  id: string
  title: string
  authors_text: string
  notes: string
  abstract: string
  venue: string
  fts_score: number
  note_snip: string
  abs_snip: string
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
  notePresence: Map<string, boolean>
}

function isReadOnlyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; errcode?: unknown; errstr?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : ''
  if (code === 'EACCES' || code === 'EROFS' || code === 'EPERM') return true
  if (typeof record.errcode === 'number') {
    const baseErrcode = record.errcode & 0xff
    // SQLITE_PERM (3), SQLITE_READONLY (8), SQLITE_CANTOPEN (14)
    if (baseErrcode === 3 || baseErrcode === 8 || baseErrcode === 14) return true
  }
  const errstr = typeof record.errstr === 'string' ? record.errstr : ''
  const message = typeof record.message === 'string' ? record.message : ''
  return /READONLY|CANTOPEN|readonly|unable to open database file/i.test(`${code} ${errstr} ${message}`)
}

function formatAuthorsText(ref: Reference): string {
  return ref.authors.map((a) => (a.first ? `${a.first} ${a.last}` : a.last)).join(', ')
}

function computeRefDigest(ref: Reference, authorsText: string): string {
  return JSON.stringify([ref.title, authorsText, ref.abstract, ref.venue])
}

const TOKEN_RE = /[\p{L}\p{N}]+/gu

function countFieldTokens(text: string): number {
  let count = 0
  TOKEN_RE.lastIndex = 0
  while (TOKEN_RE.exec(text) !== null) {
    count++
  }
  return count
}

function clipped(value: string, limit: number): string {
  if (value.length <= limit) return value
  return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

function schemaIsCurrent(db: DatabaseSync): boolean {
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name IN ('index_meta', 'doc_meta', 'refs_fts', 'refs_vocab_row')",
      )
      .all()
    if (tables.length !== REQUIRED_TABLES.length) return false
    const meta = db.prepare("SELECT value FROM index_meta WHERE key = 'schema_version'").get() as
      | { value?: unknown }
      | undefined
    return meta?.value === INDEX_SCHEMA_VERSION
  } catch {
    return false
  }
}

function recreateSchema(db: DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE;')
  try {
    db.exec(`
      DROP TABLE IF EXISTS refs_vocab_row;
      DROP TABLE IF EXISTS refs_fts;
      DROP TABLE IF EXISTS doc_meta;
      DROP TABLE IF EXISTS index_meta;

      CREATE TABLE index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE doc_meta (
        id TEXT PRIMARY KEY,
        ref_digest TEXT NOT NULL,
        note_present INTEGER NOT NULL,
        note_mtime_ms REAL NOT NULL,
        note_size INTEGER NOT NULL,
        note_clean TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE refs_fts USING fts5(
        id UNINDEXED,
        title,
        authors_text,
        notes,
        abstract,
        venue,
        tokenize = 'porter unicode61'
      );

      CREATE VIRTUAL TABLE refs_vocab_row USING fts5vocab(refs_fts, 'row');
    `)
    db.prepare("INSERT INTO index_meta (key, value) VALUES ('schema_version', ?)").run(INDEX_SCHEMA_VERSION)
    db.exec('COMMIT;')
  } catch (error) {
    try {
      db.exec('ROLLBACK;')
    } catch {
      // Preserve primary failure.
    }
    throw error
  }
}

function prepareIndexedInputs(
  libraryDir: string,
  globalRefs: Reference[],
): { inputs: IndexedRefInput[]; notePresence: Map<string, boolean> } {
  const inputs: IndexedRefInput[] = []
  const notePresence = new Map<string, boolean>()

  for (const ref of globalRefs) {
    const authorsText = formatAuthorsText(ref)
    const refDigest = computeRefDigest(ref, authorsText)
    const noteInfo = inspectNoteFile(libraryDir, ref.id)
    notePresence.set(ref.id, noteInfo.exists)
    inputs.push({ ref, authorsText, refDigest, noteInfo })
  }

  return { inputs, notePresence }
}

function healIndex(db: DatabaseSync, libraryDir: string, inputs: IndexedRefInput[]): Map<string, string> {
  if (!schemaIsCurrent(db)) {
    recreateSchema(db)
  }

  const existingRows = db
    .prepare('SELECT id, ref_digest, note_present, note_mtime_ms, note_size, note_clean FROM doc_meta')
    .all() as Array<{
    id: string
    ref_digest: string
    note_present: number
    note_mtime_ms: number
    note_size: number
    note_clean: string
  }>

  const existingMap = new Map<string, ExistingDocMeta>()
  for (const row of existingRows) {
    existingMap.set(row.id, {
      refDigest: row.ref_digest,
      notePresent: row.note_present,
      noteMtimeMs: row.note_mtime_ms,
      noteSize: row.note_size,
      noteClean: row.note_clean,
    })
  }

  const inputIds = new Set(inputs.map((item) => item.ref.id))
  const toDelete: string[] = []
  for (const existingId of existingMap.keys()) {
    if (!inputIds.has(existingId)) {
      toDelete.push(existingId)
    }
  }

  const noteCleanById = new Map<string, string>()
  const toUpsert: IndexedRefInput[] = []

  for (const item of inputs) {
    const existing = existingMap.get(item.ref.id)
    const notePresent = item.noteInfo.exists ? 1 : 0
    const unchanged =
      existing !== undefined &&
      existing.refDigest === item.refDigest &&
      existing.notePresent === notePresent &&
      (!item.noteInfo.exists ||
        (existing.noteMtimeMs === item.noteInfo.mtimeMs && existing.noteSize === item.noteInfo.size))

    if (unchanged) {
      noteCleanById.set(item.ref.id, existing.noteClean)
    } else {
      toUpsert.push(item)
    }
  }

  if (toDelete.length === 0 && toUpsert.length === 0) {
    return noteCleanById
  }

  const preparedUpserts = toUpsert.map((item) => {
    const noteClean = item.noteInfo.exists ? loadCleanNoteText(libraryDir, item.ref.id) : ''
    noteCleanById.set(item.ref.id, noteClean)
    return { ...item, noteClean }
  })

  db.exec('BEGIN IMMEDIATE;')
  try {
    const deleteFtsStmt = db.prepare('DELETE FROM refs_fts WHERE id = ?')
    const deleteMetaStmt = db.prepare('DELETE FROM doc_meta WHERE id = ?')
    const insertFtsStmt = db.prepare(
      'INSERT INTO refs_fts (id, title, authors_text, notes, abstract, venue) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const upsertMetaStmt = db.prepare(
      'INSERT OR REPLACE INTO doc_meta (id, ref_digest, note_present, note_mtime_ms, note_size, note_clean) VALUES (?, ?, ?, ?, ?, ?)',
    )

    for (const id of toDelete) {
      deleteFtsStmt.run(id)
      deleteMetaStmt.run(id)
    }

    for (const item of preparedUpserts) {
      if (existingMap.has(item.ref.id)) {
        deleteFtsStmt.run(item.ref.id)
      }
      insertFtsStmt.run(
        item.ref.id,
        item.ref.title,
        item.authorsText,
        item.noteClean,
        item.ref.abstract,
        item.ref.venue,
      )
      upsertMetaStmt.run(
        item.ref.id,
        item.refDigest,
        item.noteInfo.exists ? 1 : 0,
        item.noteInfo.exists ? item.noteInfo.mtimeMs : 0,
        item.noteInfo.exists ? item.noteInfo.size : 0,
        item.noteClean,
      )
    }

    db.exec('COMMIT;')
  } catch (error) {
    try {
      db.exec('ROLLBACK;')
    } catch {
      // Preserve primary failure.
    }
    throw error
  }

  return noteCleanById
}

function withSyncedIndex<T>(
  libraryDir: string,
  globalRefs: Reference[],
  fn: (
    db: DatabaseSync,
    inputs: IndexedRefInput[],
    notePresence: Map<string, boolean>,
    noteCleanById: Map<string, string>,
  ) => T,
): T {
  const { inputs, notePresence } = prepareIndexedInputs(libraryDir, globalRefs)
  const internalDir = join(libraryDir, '.paper-craft')
  const dbPath = join(internalDir, 'search.sqlite')

  let diskDb: DatabaseSync | undefined
  try {
    mkdirSync(internalDir, { recursive: true })
    diskDb = new DatabaseSync(dbPath)
    diskDb.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
    const noteCleanById = healIndex(diskDb, libraryDir, inputs)
    return fn(diskDb, inputs, notePresence, noteCleanById)
  } catch (error) {
    if (!isReadOnlyError(error)) {
      throw error
    }
  } finally {
    try {
      diskDb?.close()
    } catch {
      // Ignore close error.
    }
  }

  const memDb = new DatabaseSync(':memory:')
  try {
    const noteCleanById = healIndex(memDb, libraryDir, inputs)
    return fn(memDb, inputs, notePresence, noteCleanById)
  } finally {
    try {
      memDb.close()
    } catch {
      // Ignore close error.
    }
  }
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

function splitRawSegments(input: string): string[] {
  const segments: string[] = []
  let index = 0
  const length = input.length

  while (index < length) {
    while (index < length && /\s/.test(input[index])) index++
    if (index >= length) break

    if (input[index] === '"') {
      const closeIndex = input.indexOf('"', index + 1)
      if (closeIndex !== -1) {
        const phrase = input.slice(index + 1, closeIndex).trim()
        if (phrase.length > 0) segments.push(phrase)
        index = closeIndex + 1
        continue
      }
      const remainder = input.slice(index + 1).trim()
      if (remainder.length > 0) {
        segments.push(...remainder.split(/\s+/))
      }
      break
    }

    const nextQuote = input.indexOf('"', index)
    const end = nextQuote === -1 ? length : nextQuote
    const chunk = input.slice(index, end).trim()
    if (chunk.length > 0) {
      segments.push(...chunk.split(/\s+/))
    }
    index = end
  }

  return segments
}

function compileSearchClauses(probe: TokenizerProbe, raw: string, kind: 'query' | 'title'): string[][] {
  const clauses: string[][] = []
  const seen = new Set<string>()

  for (const segment of splitRawSegments(raw)) {
    const terms = probe.tokenize(segment)
    if (terms.length === 0) continue
    const key = terms.join('\u0000')
    if (!seen.has(key)) {
      seen.add(key)
      clauses.push(terms)
    }
  }

  if (clauses.length === 0) {
    throw new Error(
      kind === 'query'
        ? 'Paper search query must contain at least one searchable word'
        : 'Paper search title filter must contain at least one searchable word',
    )
  }

  return clauses
}

function formatPhrase(terms: string[]): string {
  return `"${terms.map((t) => t.replaceAll('"', '""')).join(' ')}"`
}

function formatQueryClause(terms: string[]): string {
  return formatPhrase(terms)
}

function formatTitleClause(terms: string[]): string {
  return `title : ${formatPhrase(terms)}`
}

function buildMatchExpressions(
  queryClauses: string[][],
  titleClauses: string[][],
): { phase1: string; phase2?: string } {
  const titleAndExpr =
    titleClauses.length > 0 ? titleClauses.map(formatTitleClause).join(' AND ') : undefined
  const queryAndExpr =
    queryClauses.length > 0 ? queryClauses.map(formatQueryClause).join(' AND ') : undefined

  const phase1 =
    titleAndExpr && queryAndExpr
      ? `(${titleAndExpr}) AND (${queryAndExpr})`
      : (titleAndExpr ?? queryAndExpr ?? '')

  let phase2: string | undefined
  if (queryClauses.length >= 2) {
    const queryOrExpr = queryClauses.map(formatQueryClause).join(' OR ')
    phase2 = titleAndExpr ? `(${titleAndExpr}) AND (${queryOrExpr})` : queryOrExpr
  } else if (queryClauses.length === 0 && titleClauses.length >= 2) {
    phase2 = titleClauses.map(formatTitleClause).join(' OR ')
  }

  return { phase1, ...(phase2 !== undefined ? { phase2 } : {}) }
}

function runFtsQuery(db: DatabaseSync, matchExpr: string, candidateIds: Set<string>): MatchedFtsRow[] {
  const rows = db
    .prepare(
      `SELECT
         id,
         title,
         authors_text,
         notes,
         abstract,
         venue,
         -bm25(refs_fts, 0.0, 10.0, 4.0, 3.0, 2.0, 1.0) AS fts_score,
         snippet(refs_fts, 3, '\u0001', '\u0002', '…', 32) AS note_snip,
         snippet(refs_fts, 4, '\u0001', '\u0002', '…', 32) AS abs_snip
       FROM refs_fts
       WHERE refs_fts MATCH ?`,
    )
    .all(matchExpr) as unknown as MatchedFtsRow[]

  return rows.filter((row) => candidateIds.has(row.id))
}

function fetchTermIdfs(
  db: DatabaseSync,
  totalDocs: number,
  queryClauses: string[][],
  titleClauses: string[][],
): Map<string, number> {
  const uniqueTerms = new Set<string>()
  for (const clause of [...queryClauses, ...titleClauses]) {
    for (const term of clause) uniqueTerms.add(term)
  }

  const dfMap = new Map<string, number>()
  const termList = [...uniqueTerms]
  if (termList.length > 0) {
    const placeholders = termList.map(() => '?').join(', ')
    const rows = db
      .prepare(`SELECT term, doc FROM refs_vocab_row WHERE term IN (${placeholders})`)
      .all(...termList) as Array<{ term: string; doc: number }>
    for (const row of rows) {
      dfMap.set(row.term, row.doc)
    }
  }

  const idfMap = new Map<string, number>()
  for (const term of termList) {
    const df = dfMap.get(term) ?? 0
    idfMap.set(term, Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5)))
  }
  return idfMap
}

function computeAvgFieldLengths(
  inputs: IndexedRefInput[],
  noteCleanById: Map<string, string>,
): Record<FieldName, number> {
  const totals: Record<FieldName, number> = {
    title: 0,
    authors_text: 0,
    notes: 0,
    abstract: 0,
    venue: 0,
  }

  for (const item of inputs) {
    totals.title += countFieldTokens(item.ref.title)
    totals.authors_text += countFieldTokens(item.authorsText)
    totals.notes += countFieldTokens(noteCleanById.get(item.ref.id) ?? '')
    totals.abstract += countFieldTokens(item.ref.abstract)
    totals.venue += countFieldTokens(item.ref.venue)
  }

  const count = Math.max(1, inputs.length)
  return {
    title: Math.max(1, totals.title / count),
    authors_text: Math.max(1, totals.authors_text / count),
    notes: Math.max(1, totals.notes / count),
    abstract: Math.max(1, totals.abstract / count),
    venue: Math.max(1, totals.venue / count),
  }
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
  idfMap: Map<string, number>,
  avgdl: Record<FieldName, number>,
): number {
  let score = 0

  for (const field of FIELD_NAMES) {
    const fieldText = row[field]
    if (!fieldText) continue
    const clausesForField =
      field === 'title' ? [...queryClauses, ...titleClauses] : queryClauses
    if (clausesForField.length === 0) continue

    const tokens = probe.tokenize(fieldText)
    if (tokens.length === 0) continue
    const dl = Math.max(1, countFieldTokens(fieldText))

    if (queryClauses.length > 0) {
      score += scoreFieldClauses(
        tokens,
        dl,
        avgdl[field],
        FIELD_WEIGHTS[field],
        queryClauses,
        idfMap,
      )
    }
    if (field === 'title' && titleClauses.length > 0) {
      score += scoreFieldClauses(
        tokens,
        dl,
        avgdl.title,
        FIELD_WEIGHTS.title,
        titleClauses,
        idfMap,
      )
    }
  }

  score += 0.001 * row.fts_score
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

export function syncSearchIndex(libraryDir: string, globalRefs: Reference[]): void {
  withSyncedIndex(libraryDir, globalRefs, () => undefined)
}

export function executeCatalogSearch(options: {
  libraryDir: string
  globalRefs: Reference[]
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

    return withSyncedIndex(options.libraryDir, options.globalRefs, (db, inputs, notePresence, noteCleanById) => {
      if (inputs.length === 0 || options.candidateIds.size === 0) {
        return { hits: [], matchMode: 'all_terms', notePresence }
      }

      const { phase1, phase2 } = buildMatchExpressions(queryClauses, titleClauses)
      let matchMode: 'all_terms' | 'partial_fallback' = 'all_terms'
      let matchedRows = runFtsQuery(db, phase1, options.candidateIds)

      if (matchedRows.length === 0 && phase2 !== undefined) {
        matchMode = 'partial_fallback'
        matchedRows = runFtsQuery(db, phase2, options.candidateIds)
      }

      if (matchedRows.length === 0) {
        return { hits: [], matchMode, notePresence }
      }

      const idfMap = fetchTermIdfs(db, inputs.length, queryClauses, titleClauses)
      const avgdl = computeAvgFieldLengths(inputs, noteCleanById)

      const hits: CatalogHit[] = matchedRows.map((row) => {
        const score = scoreMatchedRow(row, probe, queryClauses, titleClauses, idfMap, avgdl)
        const snippet = extractSnippet(row.note_snip, row.abs_snip)
        return {
          id: row.id,
          score,
          ...(snippet !== undefined ? { snippet } : {}),
        }
      })

      return { hits, matchMode, notePresence }
    })
  } finally {
    probe.close()
  }
}
