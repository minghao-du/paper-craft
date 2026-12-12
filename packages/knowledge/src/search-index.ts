import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compileQuery, formatFtsPhrase, matchQuery } from '../../search-query/src/query.js';
import { canonicalPath, containsPath } from './fs-utils.js';
import { computeDigest } from './model.js';
import { countWeightedPhrase, prepareSearchTopic, shapeSearchHit, tokenizeQuery } from './search.js';
import { SearchKnowledgeResult } from './types.js';

const SCHEMA_VERSION = 2;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

export interface SearchTopicFile {
  domain: string;
  topicPath: string;
  fingerprint: string;
  read(): string | null;
}

interface SearchOptions {
  libraryRoot: string;
  domainsSearched: string[];
  listTopics(): Iterable<SearchTopicFile>;
  limit?: number;
}

interface StoredTopic {
  id: number;
  path: string;
  fingerprint: string;
  digest: string;
}

function cachePath(libraryRoot: string): string | null {
  const configured = process.env.XDG_CACHE_HOME;
  const userCache = configured && isAbsolute(configured)
    ? configured
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches')
      : join(homedir(), '.cache');
  const cacheRoot = canonicalPath(userCache);
  if (containsPath(libraryRoot, cacheRoot)) return null;
  const dir = join(cacheRoot, 'paper-craft');
  if (containsPath(libraryRoot, dir)) return null;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) return null;

  const libraryKey = createHash('sha256').update(libraryRoot).digest('hex');
  const path = join(dir, `knowledge-v${SCHEMA_VERSION}-${libraryKey}.sqlite`);
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) return null;
  }
  return path;
}

function cacheUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number };
  if (code && ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST', 'ENOSPC', 'ELOOP'].includes(code)) return true;
  // SQLITE_PERM, BUSY, LOCKED, READONLY, IOERR, CORRUPT, FULL, CANTOPEN, NOTADB.
  return errcode !== undefined && [3, 5, 6, 8, 10, 11, 13, 14, 26].includes(errcode & 0xff);
}

function ensureSchema(db: DatabaseSync): boolean {
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (version === SCHEMA_VERSION) return true;
  if (version !== 0) return false;
  db.exec(`
    CREATE TABLE topics (
      id INTEGER PRIMARY KEY,
      domain TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      fingerprint TEXT NOT NULL,
      digest TEXT NOT NULL,
      token_count INTEGER NOT NULL,
      topic TEXT NOT NULL
    );
    CREATE INDEX topics_domain ON topics(domain);

    CREATE VIRTUAL TABLE topic_terms USING fts5(
      title, headings, summary, body, positions, tokenize = "ascii tokenchars '-'"
    );
    CREATE VIRTUAL TABLE term_instances USING fts5vocab(topic_terms, instance);
    PRAGMA user_version = ${SCHEMA_VERSION};
  `);
  return true;
}

function synchronizeTopics(db: DatabaseSync, domains: string, files: Iterable<SearchTopicFile>): void {
  const stored = db.prepare(`
    SELECT id, path, fingerprint, digest FROM topics
    WHERE domain IN (SELECT value FROM json_each(?))
  `).all(domains) as unknown as StoredTopic[];
  const previous = new Map(stored.map((topic) => [topic.path, topic]));
  const deleteTerms = db.prepare('DELETE FROM topic_terms WHERE rowid = ?');
  const deleteTopic = db.prepare('DELETE FROM topics WHERE id = ?');
  const updateFingerprint = db.prepare('UPDATE topics SET fingerprint = ? WHERE id = ?');
  const saveTopic = db.prepare(`
    INSERT INTO topics (domain, path, fingerprint, digest, token_count, topic)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (path) DO UPDATE SET fingerprint = excluded.fingerprint, digest = excluded.digest,
      token_count = excluded.token_count, topic = excluded.topic
    RETURNING id
  `);
  const insertTerms = db.prepare(`
    INSERT INTO topic_terms(rowid, title, headings, summary, body, positions)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  for (const file of files) {
    const path = `${file.domain}/${file.topicPath}`;
    const existing = previous.get(path);
    if (existing?.fingerprint === file.fingerprint) {
      previous.delete(path);
      continue;
    }

    const content = file.read();
    if (content === null) continue;
    previous.delete(path);
    const digest = computeDigest(content);
    if (existing?.digest === digest) {
      updateFingerprint.run(file.fingerprint, existing.id);
      continue;
    }

    const prepared = prepareSearchTopic(file.domain, file.topicPath, content);
    const updated = saveTopic.get(file.domain, path, file.fingerprint, digest, prepared.tokenCount, prepared.topic);
    if (existing) deleteTerms.run(existing.id);
    insertTerms.run(Number(updated?.id), ...prepared.fields, prepared.positionStream);
  }

  for (const { id } of previous.values()) {
    deleteTerms.run(id);
    deleteTopic.run(id);
  }
}

interface TermPosting {
  id: number;
  path: string;
  token_count: number;
  weighted_count: number;
}

interface Candidate {
  id: number;
  path: string;
  matchedClauses: string[][];
  score: number;
}

function rankTopics(db: DatabaseSync, domains: string, clauses: string[][], options: SearchOptions): SearchKnowledgeResult {
  const stats = db.prepare(`
    SELECT count(*) AS docs, avg(token_count) AS average_length
    FROM topics WHERE domain IN (SELECT value FROM json_each(?))
  `).get(domains);
  const totalDocs = Number(stats?.docs);
  const averageLength = Number(stats?.average_length) || 1;
  const termPostings = db.prepare(`
    SELECT topics.id, topics.path, topics.token_count,
      sum(CASE term_instances.col
        WHEN 'title' THEN 4.0
        WHEN 'headings' THEN 2.5
        WHEN 'summary' THEN 2.0
        ELSE 1.0
      END) AS weighted_count
    FROM term_instances
    JOIN topics ON topics.id = term_instances.doc
    WHERE term_instances.term = ? AND term_instances.col != 'positions'
      AND topics.domain IN (SELECT value FROM json_each(?))
    GROUP BY topics.id
  `);
  const phraseTopics = db.prepare(`
    SELECT topics.id, topics.path, topics.token_count, topics.topic
    FROM topic_terms
    JOIN topics ON topics.id = topic_terms.rowid
    WHERE topic_terms MATCH ? AND topics.domain IN (SELECT value FROM json_each(?))
  `);

  // FTS5 supplies candidates for each intact clause. Compute BM25 over the selected corpus because
  // SQLite's built-in bm25() uses the entire FTS table for corpus statistics.
  const candidates = new Map<number, Candidate>();
  for (const clause of clauses) {
    const rows = clause.length === 1
      ? termPostings.all(clause[0], domains) as unknown as TermPosting[]
      : (phraseTopics.all(`positions : ${formatFtsPhrase(clause)}`, domains) as unknown as
        Array<Omit<TermPosting, 'weighted_count'> & { topic: string }>
      ).map(({ topic, ...row }) => ({
        ...row,
        weighted_count: countWeightedPhrase(topic, clause),
      })).filter((row) => row.weighted_count > 0);
    const idf = Math.log1p((totalDocs - rows.length + 0.5) / (rows.length + 0.5));
    for (const row of rows) {
      let candidate = candidates.get(row.id);
      if (!candidate) {
        candidate = { id: row.id, path: row.path, matchedClauses: [], score: 0 };
        candidates.set(row.id, candidate);
      }
      const norm = BM25_K1 * (1 - BM25_B + BM25_B * row.token_count / averageLength);
      candidate.score += idf * (row.weighted_count * (BM25_K1 + 1)) / (row.weighted_count + norm);
      candidate.matchedClauses.push(clause);
    }
  }

  const { matches: selected, matchMode } = matchQuery(clauses.length, (join) =>
    [...candidates.values()].filter(({ matchedClauses }) => join === 'OR' || matchedClauses.length === clauses.length),
  );
  selected.sort((a, b) =>
    b.matchedClauses.length - a.matchedClauses.length ||
    b.score - a.score ||
    a.path.localeCompare(b.path) ||
    (a.path < b.path ? -1 : Number(a.path > b.path)),
  );

  const fetchTopic = db.prepare('SELECT topic FROM topics WHERE id = ?');
  return {
    hits: selected.slice(0, options.limit ?? 20).map(({ id, matchedClauses, score }) => {
      const row = fetchTopic.get(id) as { topic: string };
      return shapeSearchHit(row.topic, matchedClauses, score);
    }),
    totalMatched: selected.length,
    domainsSearched: options.domainsSearched,
    matchMode,
  };
}

function searchIndex(path: string, options: SearchOptions, clauses: string[][]): SearchKnowledgeResult | null {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE;');
    if (!ensureSchema(db)) {
      db.exec('ROLLBACK;');
      return null;
    }

    // Discover the source after acquiring the transaction so a waiting search
    // cannot overwrite a newer snapshot with a file list it took earlier.
    const domains = JSON.stringify(options.domainsSearched);
    synchronizeTopics(db, domains, options.listTopics());
    const result = rankTopics(db, domains, clauses, options);
    db.exec('COMMIT;');
    return result;
  } finally {
    db.close();
  }
}

export function searchKnowledgeIndex(query: string, options: SearchOptions): SearchKnowledgeResult {
  const clauses = compileQuery(query, tokenizeQuery);
  if (clauses.length === 0) {
    return { hits: [], totalMatched: 0, domainsSearched: options.domainsSearched, matchMode: 'all_terms' };
  }

  try {
    const path = cachePath(options.libraryRoot);
    const result = path && searchIndex(path, options, clauses);
    if (result) return result;
  } catch (error) {
    if (!cacheUnavailable(error)) throw error;
  }
  const transientResult = searchIndex(':memory:', options, clauses);
  if (!transientResult) throw new Error('Cannot initialize the transient knowledge search index');
  return transientResult;
}
