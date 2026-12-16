import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { compileQuery, formatFtsPhrase, matchQuery } from '../../search-query/src/query.js';
import { assertSymlinkContainment, canonicalPath, containsPath, hasErrnoCode, writeAtomicText } from './fs-utils.js';
import { computeDigest, isValidDomainSlug } from './model.js';
import { countWeightedPhrase, prepareSearchTopic, shapeSearchHit, tokenizeQuery } from './search.js';
import { KnowledgeError, SearchKnowledgeResult } from './types.js';

const SCHEMA_VERSION = 3;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

interface SearchOptions {
  libraryRoot: string;
  domainsSearched?: string[];
  limit?: number;
}

function cachePath(libraryRoot: string, writing: boolean): string {
  const configured = process.env.XDG_CACHE_HOME;
  const userCache = configured && isAbsolute(configured)
    ? configured
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches')
      : join(homedir(), '.cache');
  const cacheRoot = canonicalPath(userCache);
  const dir = join(cacheRoot, 'paper-craft');
  if (containsPath(libraryRoot, dir)) throw new Error('Knowledge cache must be outside the library');
  if (writing) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe cache directory');

  const libraryKey = createHash('sha256').update(libraryRoot).digest('hex');
  const path = join(dir, `knowledge-v${SCHEMA_VERSION}-${libraryKey}.sqlite`);
  for (const suffix of ['', '-journal', '-shm', '-wal']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Unsafe cache file');
  }
  return path;
}

function initialize(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE snapshot (revision TEXT NOT NULL, domains TEXT NOT NULL);
    CREATE TABLE topics (
      id INTEGER PRIMARY KEY,
      domain TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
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
}

interface Manifest {
  domains: string[];
  digests: Record<string, string>;
}

// A cache location can change between invocations. Keep the confirmed digests
// with the library and only consult their small revision marker during searches.
function metadata(root: string, file = 'search-revision.json'): string | null {
  assertSymlinkContainment(root, root, ['.meta', file]);
  try {
    // Invalid UTF-8 in derived metadata must be replaceable by manual refresh.
    return readFileSync(join(root, '.meta', file), 'utf8');
  } catch (error) {
    if (hasErrnoCode(error, 'ENOENT')) return null;
    throw error;
  }
}

function publish(root: string, manifest: Manifest): string {
  const data = JSON.stringify({ domains: manifest.domains, digests: Object.fromEntries(
    Object.keys(manifest.digests).sort().map(path => [path, manifest.digests[path]]),
  ) });
  const revision = JSON.stringify(computeDigest(data));
  if (metadata(root) !== revision || metadata(root, 'search-digests.json') !== data) {
    writeAtomicText(join(root, '.meta', 'search-digests.json'), data, 'digests');
    writeAtomicText(join(root, '.meta', 'search-revision.json'), revision, 'revision');
  }
  return revision;
}

function topic(path: string): boolean {
  const slash = path.indexOf('/');
  return slash > 0 && isValidDomainSlug(path.slice(0, slash)) && path.slice(slash + 1) !== 'README.md';
}

function manifestFromFiles(files: Map<string, string>, domains: string[]): Manifest {
  const digests: Record<string, string> = {};
  for (const [path, content] of files) if (topic(path)) digests[path] = computeDigest(content);
  return { domains, digests };
}

function snapshot(db: DatabaseSync) {
  if (db.prepare('PRAGMA user_version').get()?.user_version !== SCHEMA_VERSION) throw new Error('Incompatible index');
  return db.prepare('SELECT revision, domains FROM snapshot').get() as { revision: string; domains: string };
}

function synchronize(
  db: DatabaseSync, revision: string, manifest: Manifest, files: Map<string, string>, changed?: string[],
) {
  const previous = new Map<string, string>();
  for (const row of db.prepare(changed
    ? 'SELECT path, digest FROM topics WHERE path IN (SELECT value FROM json_each(?))'
    : 'SELECT path, digest FROM topics').all(...(changed ? [JSON.stringify(changed)] : []))) {
    previous.set(String(row.path), String(row.digest));
  }
  const remove = db.prepare('DELETE FROM topics WHERE path = ? RETURNING id');
  const removeTerms = db.prepare('DELETE FROM topic_terms WHERE rowid = ?');
  const insert = db.prepare('INSERT INTO topics (domain, path, digest, token_count, topic) VALUES (?, ?, ?, ?, ?)');
  const insertTerms = db.prepare('INSERT INTO topic_terms(rowid, title, headings, summary, body, positions) VALUES (?, ?, ?, ?, ?, ?)');
  let updated = 0;
  let removed = 0;
  for (const path of changed ?? new Set([...previous.keys(), ...Object.keys(manifest.digests)])) {
    const digest = manifest.digests[path];
    if (previous.get(path) === digest) continue;
    if (previous.has(path)) removeTerms.run(remove.get(path)!.id);
    if (!digest) {
      removed++;
      continue;
    }
    const domain = path.slice(0, path.indexOf('/'));
    const prepared = prepareSearchTopic(domain, path.slice(domain.length + 1), files.get(path)!);
    const row = insert.run(domain, path, digest, prepared.tokenCount, prepared.topic);
    insertTerms.run(row.lastInsertRowid, ...prepared.fields, prepared.positionStream);
    updated++;
  }
  if (db.prepare('SELECT revision FROM snapshot').get()?.revision !== revision) {
    db.exec('DELETE FROM snapshot');
    db.prepare('INSERT INTO snapshot VALUES (?, ?)').run(revision, JSON.stringify(manifest.domains));
  }
  return { updated, removed, total: Object.keys(manifest.digests).length };
}

function updateCache(
  root: string, files: Map<string, string>, manifest: Manifest, rebuild: boolean,
  delta?: { previous: string; paths: string[] },
) {
  const revision = publish(root, manifest);
  const path = cachePath(root, true);
  if (!rebuild && lstatSync(path, { throwIfNoEntry: false })) {
    const db = new DatabaseSync(path);
    try {
      db.exec('BEGIN IMMEDIATE');
      const current = snapshot(db);
      if (delta && current.revision !== delta.previous) throw new Error('Outdated cache');
      if (!delta) db.exec("INSERT INTO topic_terms(topic_terms) VALUES ('integrity-check')");
      const result = synchronize(db, revision, manifest, files, delta?.paths);
      db.exec('COMMIT');
      return { rebuilt: false, ...result };
    } catch (error) {
      if (delta) throw error;
      // Manual refresh can replace corrupt or incompatible databases from source.
    } finally {
      db.close();
    }
  }
  if (delta) throw new Error('Missing cache');
  const temporary = path + '.' + randomUUID();
  try {
    const db = new DatabaseSync(temporary);
    let result;
    try {
      db.exec('BEGIN');
      initialize(db);
      result = synchronize(db, revision, manifest, files);
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    renameSync(temporary, path);
    return { rebuilt: true, ...result };
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function refreshKnowledgeIndex(root: string, files: Map<string, string>, domains: string[], rebuild: boolean) {
  return updateCache(root, files, manifestFromFiles(files, domains), rebuild);
}

// Called under the library lock after validation. Invalidate before touching
// Markdown so a crash cannot leave an old cache looking current.
export function beginKnowledgeWrite(
  root: string,
  loaded: { files: Map<string, string>; topLevelDirs: string[] },
  files: Map<string, string>,
  changes: Map<string, string | null>,
) {
  const previous = metadata(root);
  writeAtomicText(join(root, '.meta', 'search-revision.json'), 'null', 'revision');
  return (): string | undefined => {
    try {
      const touched = [...changes.keys()];
      const domains = new Set(touched.filter(path => path.includes('/')).map(path => path.split('/')[0]));
      if (!previous) {
        if ([...loaded.files.keys()].some(topic)) throw new Error('Missing knowledge index');
        for (const domain of loaded.topLevelDirs.filter(isValidDomainSlug)) domains.add(domain);
        refreshKnowledgeIndex(root, files, [...domains].sort(), true);
      } else {
        const data = metadata(root, 'search-digests.json');
        if (!data || JSON.stringify(computeDigest(data)) !== previous) throw new Error('Unconfirmed knowledge revision');
        const manifest: Manifest = JSON.parse(data);
        const paths = touched.filter(topic);
        for (const path of paths) {
          const digest = changes.get(path);
          if (digest) manifest.digests[path] = digest;
          else delete manifest.digests[path];
        }
        for (const domain of manifest.domains) domains.add(domain);
        manifest.domains = [...domains].sort();
        updateCache(root, files, manifest, false, { previous, paths });
      }
      return undefined;
    } catch (error) {
      return `Knowledge saved, index unavailable (${String(error)}). Run /pc-index knowledge`;
    }
  };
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

function rankTopics(db: DatabaseSync, domainsSearched: string[], clauses: string[][], limit = 20): SearchKnowledgeResult {
  const domains = JSON.stringify(domainsSearched);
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
    hits: selected.slice(0, limit).map(({ id, matchedClauses, score }) => {
      const row = fetchTopic.get(id) as { topic: string };
      return shapeSearchHit(row.topic, matchedClauses, score);
    }),
    totalMatched: selected.length,
    domainsSearched,
    matchMode,
  };
}

export function searchKnowledgeIndex(query: string, options: SearchOptions): SearchKnowledgeResult {
  const clauses = compileQuery(query, tokenizeQuery);
  try {
    const db = new DatabaseSync(cachePath(options.libraryRoot, false), { readOnly: true });
    try {
      db.exec('BEGIN');
      const current = snapshot(db);
      if (current.revision !== metadata(options.libraryRoot)) throw new Error('Outdated cache');
      const domainsSearched: string[] = options.domainsSearched ?? JSON.parse(current.domains);
      if (!clauses.length) return { hits: [], totalMatched: 0, domainsSearched, matchMode: 'all_terms' };
      return rankTopics(db, domainsSearched, clauses, options.limit);
    } finally {
      db.close();
    }
  } catch (error) {
    throw new KnowledgeError('index_unavailable', `Knowledge index unavailable (${String(error)}). Run /pc-index knowledge`);
  }
}
