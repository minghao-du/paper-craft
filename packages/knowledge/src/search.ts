import { ScannedLine, scanMarkdownLines } from './model.js';
import { HeadingOutline, SearchHit, SearchKnowledgeResult, TopicOverview } from './types.js';

export interface SearchDocument {
  overview: TopicOverview;
  content: string;
}

interface SearchBackend {
  search(
    documents: readonly SearchDocument[],
    query: string,
    options: { domainsSearched: string[]; limit?: number },
  ): SearchKnowledgeResult;
}

interface IndexedDocument {
  overview: TopicOverview;
  scanned: ScannedLine[];
  titleCounts: Map<string, number>;
  titleLen: number;
  headingCounts: Map<string, number>;
  headingLen: number;
  summaryCounts: Map<string, number>;
  summaryLen: number;
  bodyCounts: Map<string, number>;
  bodyLen: number;
  allTerms: Set<string>;
}

const TERM_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const SNIPPET_LIMIT = 240;

function tokenizeQuery(query: string): string[] {
  const raw = query.toLowerCase().match(TERM_RE) ?? [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of raw) {
    if (!seen.has(token)) {
      seen.add(token);
      terms.push(token);
    }
  }
  return terms;
}

function tokenizeField(text: string): { counts: Map<string, number>; len: number } {
  const counts = new Map<string, number>();
  const raw = text.toLowerCase().match(TERM_RE) ?? [];
  let len = 0;
  for (const token of raw) {
    counts.set(token, (counts.get(token) ?? 0) + 1);
    len++;
    if (token.includes('-')) {
      for (const part of token.split('-')) {
        if (part.length > 0) {
          counts.set(part, (counts.get(part) ?? 0) + 1);
          len++;
        }
      }
    }
  }
  return { counts, len };
}

function isMetaPath(relPath: string): boolean {
  return relPath.split('/').includes('.meta');
}

function buildSectionText(scanned: readonly ScannedLine[], startLine: number, endLine: number): string {
  const parts: string[] = [];
  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    const line = scanned[lineNo - 1];
    if (!line || line.isCodeOrComment) continue;
    const trimmed = line.stripped.trim();
    if (trimmed.length > 0) parts.push(trimmed);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function findBestHeading(
  overview: TopicOverview,
  scanned: readonly ScannedLine[],
  matchedTerms: readonly string[],
): HeadingOutline | undefined {
  let best: HeadingOutline | undefined;
  let bestScore = 0;

  for (let i = 0; i < overview.headings.length; i++) {
    const heading = overview.headings[i];
    const nextHeading = overview.headings[i + 1];
    const ownEndLine = nextHeading
      ? Math.min(heading.endLine, nextHeading.startLine - 1)
      : heading.endLine;

    const titleField = tokenizeField(heading.title);
    const bodyText = buildSectionText(scanned, heading.startLine + 1, ownEndLine);
    const bodyField = tokenizeField(bodyText);

    let score = 0;
    for (const term of matchedTerms) {
      if ((titleField.counts.get(term) ?? 0) > 0) {
        score += 3;
      }
      const bodyHits = bodyField.counts.get(term) ?? 0;
      if (bodyHits > 0) {
        score += 1 + Math.min(bodyHits, 3) * 0.25;
      }
    }

    if (score === 0) continue;
    if (
      score > bestScore ||
      (score === bestScore && best !== undefined && heading.depth > best.depth)
    ) {
      bestScore = score;
      best = heading;
    }
  }

  return best;
}

function buildSnippet(
  overview: TopicOverview,
  scanned: readonly ScannedLine[],
  bestHeading: HeadingOutline | undefined,
  matchedTerms: readonly string[],
): string {
  let text = '';
  if (bestHeading) {
    text = buildSectionText(scanned, bestHeading.startLine + 1, bestHeading.endLine);
    if (!text) {
      text = buildSectionText(scanned, bestHeading.startLine, bestHeading.endLine);
    }
  }
  if (!text) {
    text = overview.summary || buildSectionText(scanned, 1, scanned.length);
  }
  if (!text) return '';
  if (text.length <= SNIPPET_LIMIT) return text;

  const lower = text.toLowerCase();
  let firstMatchIdx = -1;
  for (const term of matchedTerms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (firstMatchIdx === -1 || idx < firstMatchIdx)) {
      firstMatchIdx = idx;
    }
  }

  if (firstMatchIdx === -1) {
    return `${text.slice(0, SNIPPET_LIMIT - 3).trimEnd()}...`;
  }

  let start = Math.max(0, firstMatchIdx - 60);
  if (start > 0) {
    const nextSpace = text.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < firstMatchIdx) {
      start = nextSpace + 1;
    }
  }

  const prefix = start > 0 ? '...' : '';
  const maxBody = SNIPPET_LIMIT - prefix.length;
  let slice = text.slice(start, start + maxBody);
  const clippedEnd = start + maxBody < text.length;

  if (clippedEnd) {
    slice = text.slice(start, start + maxBody - 3);
    const lastSpace = slice.lastIndexOf(' ');
    if (lastSpace > Math.floor(slice.length / 2)) {
      slice = slice.slice(0, lastSpace);
    }
    return `${prefix}${slice.trimEnd()}...`;
  }

  return `${prefix}${slice.trim()}`;
}

class InMemorySearchBackend implements SearchBackend {
  search(
    documents: readonly SearchDocument[],
    query: string,
    options: { domainsSearched: string[]; limit?: number },
  ): SearchKnowledgeResult {
    const queryTerms = tokenizeQuery(query);
    if (queryTerms.length === 0) {
      return {
        hits: [],
        totalMatched: 0,
        domainsSearched: options.domainsSearched,
        matchMode: 'all_terms',
      };
    }

    const indexed: IndexedDocument[] = [];
    for (const doc of documents) {
      if (isMetaPath(doc.overview.fullRelPath)) continue;
      const scanned = scanMarkdownLines(doc.content);
      const titleField = tokenizeField(doc.overview.title);
      const headingField = tokenizeField(doc.overview.headings.map((h) => h.title).join(' '));
      const summaryField = tokenizeField(doc.overview.summary);
      const proseText = scanned
        .filter((l) => !l.isCodeOrComment)
        .map((l) => l.stripped)
        .join(' ');
      const bodyField = tokenizeField(proseText);

      const allTerms = new Set<string>([
        ...titleField.counts.keys(),
        ...headingField.counts.keys(),
        ...summaryField.counts.keys(),
        ...bodyField.counts.keys(),
      ]);

      indexed.push({
        overview: doc.overview,
        scanned,
        titleCounts: titleField.counts,
        titleLen: titleField.len,
        headingCounts: headingField.counts,
        headingLen: headingField.len,
        summaryCounts: summaryField.counts,
        summaryLen: summaryField.len,
        bodyCounts: bodyField.counts,
        bodyLen: bodyField.len,
        allTerms,
      });
    }

    const docCount = indexed.length;
    const idfByTerm = new Map<string, number>();
    for (const term of queryTerms) {
      let df = 0;
      for (const doc of indexed) {
        if (doc.allTerms.has(term)) df++;
      }
      idfByTerm.set(term, Math.log(1 + docCount / (1 + df)));
    }

    interface Candidate {
      doc: IndexedDocument;
      matchedTerms: string[];
      score: number;
    }

    const candidates: Candidate[] = [];
    for (const doc of indexed) {
      const matchedTerms: string[] = [];
      let score = 0;

      for (const term of queryTerms) {
        if (!doc.allTerms.has(term)) continue;
        matchedTerms.push(term);
        const idf = idfByTerm.get(term) ?? 1;
        const tfTitle = (doc.titleCounts.get(term) ?? 0) / Math.max(1, doc.titleLen);
        const tfHeading = (doc.headingCounts.get(term) ?? 0) / Math.max(1, doc.headingLen);
        const tfSummary = (doc.summaryCounts.get(term) ?? 0) / Math.max(1, doc.summaryLen);
        const tfBody = (doc.bodyCounts.get(term) ?? 0) / Math.max(1, doc.bodyLen);
        score += idf * (4 * tfTitle + 2.5 * tfHeading + 2 * tfSummary + tfBody);
      }

      if (matchedTerms.length > 0) {
        candidates.push({ doc, matchedTerms, score });
      }
    }

    const allTermsMatches = candidates.filter((c) => c.matchedTerms.length === queryTerms.length);
    const matchMode: 'all_terms' | 'partial_fallback' =
      allTermsMatches.length > 0 || candidates.length === 0 ? 'all_terms' : 'partial_fallback';
    const selected = (allTermsMatches.length > 0 ? allTermsMatches : candidates).sort((a, b) => {
      if (b.matchedTerms.length !== a.matchedTerms.length) {
        return b.matchedTerms.length - a.matchedTerms.length;
      }
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.doc.overview.fullRelPath.localeCompare(b.doc.overview.fullRelPath);
    });

    const limit = options.limit ?? 20;
    const hits: SearchHit[] = selected.slice(0, limit).map(({ doc, matchedTerms, score }) => {
      const bestHeading = findBestHeading(doc.overview, doc.scanned, matchedTerms);
      const snippet = buildSnippet(doc.overview, doc.scanned, bestHeading, matchedTerms);
      return {
        domain: doc.overview.domain,
        topicPath: doc.overview.topicPath,
        fullRelPath: doc.overview.fullRelPath,
        title: doc.overview.title,
        ...(bestHeading ? { section: bestHeading.title } : {}),
        score: Number(score.toFixed(6)),
        snippet,
        baselineDigest: doc.overview.baselineDigest,
      };
    });

    return {
      hits,
      totalMatched: selected.length,
      domainsSearched: options.domainsSearched,
      matchMode,
    };
  }
}

const defaultSearchBackend: SearchBackend = new InMemorySearchBackend();

export function searchKnowledgeDocuments(
  documents: readonly SearchDocument[],
  query: string,
  options: { domainsSearched: string[]; limit?: number },
): SearchKnowledgeResult {
  return defaultSearchBackend.search(documents, query, options);
}
