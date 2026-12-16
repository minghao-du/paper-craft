import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, renameSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { writeAtomicText } from './fs-utils.js'
import {
  describeDocument,
  hasReadableNote,
  loadCleanNoteText,
  loadDocument,
  markdownContentHash,
  PARSER_VERSION,
} from './markdown.js'
import type { Reference } from './types.js'

const VERSION = 4
const RECOVERY = 'Run /pc-index papers or papers CLI index'
const pending = (root: string) => join(root, '.meta', 'paper-search.pending')

function location(root: string): string {
  const dir = join(root, '.paper-craft')
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new Error('Unsafe paper index directory')
  const path = join(dir, 'search.sqlite')
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Unsafe paper index file')
  }
  return path
}

function initialize(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE doc_meta (
      id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, reference_json TEXT NOT NULL,
      content_hash TEXT, document_version TEXT, has_note INTEGER NOT NULL, title INTEGER NOT NULL, authors_text INTEGER NOT NULL,
      notes INTEGER NOT NULL, abstract INTEGER NOT NULL, venue INTEGER NOT NULL, body INTEGER NOT NULL
    );
    CREATE VIRTUAL TABLE refs_fts USING fts5(
      id UNINDEXED, title, authors_text, notes, abstract, venue, body, tokenize = 'porter unicode61'
    );
    CREATE VIRTUAL TABLE refs_vocab USING fts5vocab(refs_fts, 'instance');
    CREATE TABLE section_meta (
      id TEXT NOT NULL, section_json TEXT NOT NULL, length INTEGER NOT NULL
    );
    CREATE INDEX section_paper ON section_meta(id);
    CREATE VIRTUAL TABLE section_fts USING fts5(body, tokenize = 'porter unicode61');
    CREATE VIRTUAL TABLE section_vocab USING fts5vocab(section_fts, 'instance');
    CREATE TABLE parser(version INTEGER NOT NULL);
    INSERT INTO parser VALUES (${PARSER_VERSION});
    PRAGMA user_version = ${VERSION};
  `)
}

function openIndex(path: string, readOnly: boolean): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly })
  try {
    db.exec('PRAGMA busy_timeout = 5000; BEGIN')
    if (db.prepare('PRAGMA user_version').get()?.user_version !== VERSION)
      throw new Error('Index format changed')
    if (db.prepare('SELECT version FROM parser').get()?.version !== PARSER_VERSION)
      throw new Error('Parser changed')
    db.prepare(
      'SELECT digest FROM doc_meta JOIN refs_fts USING(id), refs_vocab, section_meta, section_fts, section_vocab LIMIT 0',
    )
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function indexedMarkdownCount(db: DatabaseSync, ids: string[]): number {
  const row = db
    .prepare('SELECT count(content_hash) AS total FROM doc_meta WHERE id IN (SELECT value FROM json_each(?))')
    .get(JSON.stringify(ids))!
  return Number(row.total)
}

function update(db: DatabaseSync, root: string, refs: Reference[], removed: string[]) {
  const previous = db.prepare('SELECT digest, content_hash, document_version FROM doc_meta WHERE id = ?')
  const drop = db.prepare('DELETE FROM refs_fts WHERE rowid = (SELECT rowid FROM doc_meta WHERE id = ?)')
  const remove = db.prepare('DELETE FROM doc_meta WHERE id = ?')
  const insert = db.prepare(
    'INSERT INTO doc_meta VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING rowid',
  )
  const index = db.prepare(
    'INSERT INTO refs_fts(rowid,id,title,authors_text,notes,abstract,venue,body) VALUES(?,?,?,?,?,?,?,?)',
  )
  const dropBodies = db.prepare(
    'DELETE FROM section_fts WHERE rowid IN (SELECT rowid FROM section_meta WHERE id = ?)',
  )
  const dropSections = db.prepare('DELETE FROM section_meta WHERE id = ?')
  const addSection = db.prepare('INSERT INTO section_meta VALUES (?, ?, ?) RETURNING rowid')
  const addBody = db.prepare('INSERT INTO section_fts(rowid,body) VALUES(?,?)')
  const eraseSections = (id: string) => {
    dropBodies.run(id)
    dropSections.run(id)
  }
  const erase = (id: string) => {
    drop.run(id)
    remove.run(id)
  }
  for (const id of removed) {
    erase(id)
    eraseSections(id)
  }

  let updated = 0
  for (const ref of refs) {
    const hasNote = hasReadableNote(root, ref.id)
    const authors = (ref.authors ?? []).map((a) => (a.first ? `${a.first} ${a.last}` : a.last)).join(', ')
    const note = hasNote ? loadCleanNoteText(root, ref.id) : ''
    const doc =
      ref.md_path && lstatSync(join(root, ref.md_path), { throwIfNoEntry: false })
        ? loadDocument(root, ref.md_path)
        : undefined
    const contentHash = doc ? markdownContentHash(doc.text) : null
    const json = JSON.stringify(ref)
    const digest = createHash('sha256')
      .update(JSON.stringify([json, hasNote, note, contentHash]))
      .digest('hex')
    const old = previous.get(ref.id)
    if (old?.digest === digest) continue
    if (old) erase(ref.id)
    let documentVersion = old?.document_version ?? null
    if (old?.content_hash !== contentHash) {
      eraseSections(ref.id)
      documentVersion = null
      if (doc) {
        const outline = describeDocument(doc)
        documentVersion = outline.documentVersion
        for (const section of outline.sections) {
          const text = doc.searchableText.slice(
            doc.lines[section.startLine - 1].start,
            doc.lines[section.ownEndLine - 1].end,
          )
          const row = addSection.get(
            ref.id,
            JSON.stringify(section),
            text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0,
          )!
          addBody.run(row.rowid, text)
        }
      }
    }
    const body = doc?.searchableText ?? ''
    const fields = [ref.title ?? '', authors, note, ref.abstract ?? '', ref.venue ?? '', body]
    const lengths = fields.map((field) => field.match(/[\p{L}\p{N}]+/gu)?.length ?? 0)
    const row = insert.get(ref.id, digest, json, contentHash, documentVersion, Number(hasNote), ...lengths)!
    index.run(row.rowid, ref.id, ...fields)
    updated++
  }
  return updated
}

// A single persistent database per library. Its per-ID digests and postings advance together.
// Build replacements beside it, so a failed rebuild never exposes a partial database.
function rebuild(root: string, path: string, refs: Reference[]) {
  mkdirSync(join(root, '.paper-craft'), { recursive: true, mode: 0o700 })
  const temp = path + '.' + randomUUID()
  try {
    const db = new DatabaseSync(temp)
    try {
      db.exec('BEGIN')
      initialize(db)
      update(db, root, refs, [])
      db.exec(
        "INSERT INTO refs_fts(refs_fts) VALUES('integrity-check'); INSERT INTO section_fts(section_fts) VALUES('integrity-check'); COMMIT",
      )
    } finally {
      db.close()
    }
    // SQLite owns any live or hot sidecars. Never unlink another connection's journal.
    for (const suffix of ['-journal', '-shm', '-wal']) {
      if (lstatSync(path + suffix, { throwIfNoEntry: false }))
        throw new Error('Close other SQLite connections before replacing the paper index')
    }
    renameSync(temp, path)
    return { rebuilt: true, updated: refs.length, removed: 0, total: refs.length }
  } finally {
    rmSync(temp, { force: true })
  }
}

export function refreshCatalog(root: string, refs: Reference[], force: boolean) {
  const path = location(root)
  let db: DatabaseSync | undefined
  if (!force && lstatSync(path, { throwIfNoEntry: false })) {
    try {
      db = openIndex(path, false)
      if (
        db
          .prepare(
            "SELECT 1 FROM doc_meta WHERE NOT json_valid(reference_json) OR id IS NOT json_extract(reference_json, '$.id') LIMIT 1",
          )
          .get()
      )
        throw new Error('Invalid indexed paper metadata')
      db.exec(
        "INSERT INTO refs_fts(refs_fts) VALUES('integrity-check'); INSERT INTO section_fts(section_fts) VALUES('integrity-check')",
      )
    } catch {
      db?.close()
      db = undefined
    }
  }

  let result
  if (db) {
    try {
      const ids = new Set(refs.map((ref) => ref.id))
      const removed = db
        .prepare('SELECT id FROM doc_meta')
        .all()
        .map((row) => String(row.id))
        .filter((id) => !ids.has(id))
      const updated = update(db, root, refs, removed)
      db.exec('COMMIT')
      result = { rebuilt: false, updated, removed: removed.length, total: refs.length }
    } finally {
      db.close()
    }
  } else {
    result = rebuild(root, path, refs)
  }
  rmSync(pending(root), { force: true })
  return result
}

// Called under the library lock. Only failures before commit may roll back source files.
export function commitIndexed<T extends object>(
  root: string,
  ref: Reference,
  removed: string[],
  initial: boolean,
  commit: () => T,
): T & { indexWarning?: string } {
  const marker = pending(root)
  const behind = lstatSync(marker, { throwIfNoEntry: false })
  if (!behind) writeAtomicText(marker, ref.id, 'pending')
  const result = commit()
  try {
    if (behind) throw new Error('An earlier change is pending')
    const path = location(root)
    if (initial) {
      rebuild(root, path, [ref])
    } else {
      const db = openIndex(path, false)
      try {
        update(db, root, [ref], removed)
        db.exec('COMMIT')
      } finally {
        db.close()
      }
    }
    unlinkSync(marker)
    return result
  } catch (error) {
    return { ...result, indexWarning: `Saved, but paper index unavailable: ${String(error)}. ${RECOVERY}` }
  }
}

export function withCatalog<T>(
  root: string,
  query: (db: DatabaseSync, refs: Reference[], notes: Map<string, boolean>) => T,
): T {
  let db: DatabaseSync | undefined
  const notes = new Map<string, boolean>()
  let refs: Reference[]
  try {
    // Pin the read snapshot before checking the marker, so concurrent commits cannot mix versions.
    db = openIndex(location(root), true)
    if (lstatSync(pending(root), { throwIfNoEntry: false })) throw new Error('Pending changes')
    refs = db
      .prepare('SELECT reference_json, has_note FROM doc_meta')
      .all()
      .map((row) => {
        const ref = JSON.parse(String(row.reference_json)) as Reference
        notes.set(ref.id, Boolean(row.has_note))
        return ref
      })
  } catch (error) {
    db?.close()
    throw new Error(`Paper index unavailable: ${String(error)}. ${RECOVERY}`, { cause: error })
  }
  try {
    return query(db, refs, notes)
  } finally {
    db.close()
  }
}
