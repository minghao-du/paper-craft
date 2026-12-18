import { compileQuery } from '../../search-query/src/query.js';
import { parseMarkdownTopic, scanMarkdownLines } from './model.js';
import { HeadingOutline, KnowledgeError, SearchHit, TopicOverview } from './types.js';

const TERM_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const POSITION_RE = /[a-z0-9]+/gi;
const SNIPPET_LIMIT = 240;

function tokenizeQuery(segment: string, quoted: boolean): string[] {
  return quoted
    ? (segment.match(POSITION_RE) ?? []).map((term) => term.toLowerCase())
    : segment.toLowerCase().match(TERM_RE) ?? [];
}

export function compileKnowledgeQuery(query: string): string[][] {
  let clauses: string[][];
  try {
    clauses = compileQuery(query, tokenizeQuery, { supportsCharacter: (char) => /[a-zA-Z0-9]/.test(char) });
  } catch (error) {
    throw new KnowledgeError('invalid_input', (error as Error).message);
  }
  if (!clauses.length) throw new KnowledgeError('invalid_input', 'Search query must contain at least one searchable word');
  return clauses;
}

function* fieldTerms(text: string): Generator<{ term: string; offset: number }> {
  for (const match of text.toLowerCase().matchAll(TERM_RE)) {
    const [term] = match;
    yield { term, offset: match.index };
    if (!term.includes('-')) continue;
    let offset = match.index;
    for (const part of term.split('-')) {
      yield { term: part, offset };
      offset += part.length + 1;
    }
  }
}

function countTerms(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { term } of fieldTerms(text)) {
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return counts;
}

interface SearchableTopic {
  overview: TopicOverview;
  proseLines: string[];
}

interface PhraseRegion {
  text: string;
  weight: number;
  heading?: HeadingOutline;
}

function* phraseRegions({ overview, proseLines }: SearchableTopic): Generator<PhraseRegion> {
  yield { text: overview.title, weight: 4, heading: overview.headings.find(({ depth }) => depth === 1) };
  for (const heading of overview.headings) {
    yield { text: heading.title, weight: 2.5, heading };
  }

  let heading: HeadingOutline | undefined;
  let nextHeading = 0;
  let paragraph: string[] = [];
  for (const [index, rawLine] of proseLines.entries()) {
    const line = rawLine.trim();
    const outline = overview.headings[nextHeading];
    const isHeading = outline?.startLine === index + 1;
    const startsBlock = /^(?:[-*+]|\d+[.)])\s|^[>|]|^(?:[-*_]\s*){3,}$/.test(line);
    if (!line || isHeading || startsBlock) {
      if (paragraph.length > 0) {
        yield { text: paragraph.join(' '), weight: 1, heading };
        paragraph = [];
      }
    }
    if (isHeading) {
      heading = outline;
      nextHeading++;
    } else if (line) {
      paragraph.push(line);
    }
  }
  if (paragraph.length > 0) {
    yield { text: paragraph.join(' '), weight: 1, heading };
  }
}

interface PhraseMatch {
  start: number;
  end: number;
}

function* phraseMatches(text: string, phrase: readonly string[]): Generator<PhraseMatch, void> {
  const positions = [...text.matchAll(POSITION_RE)];
  for (let i = 0; i <= positions.length - phrase.length; i++) {
    if (phrase.every((term, j) => positions[i + j][0].toLowerCase() === term)) {
      const last = positions[i + phrase.length - 1];
      yield { start: positions[i].index, end: last.index + last[0].length };
    }
  }
}

export function countWeightedPhrase(serializedTopic: string, phrase: readonly string[]): number {
  const topic = JSON.parse(serializedTopic) as SearchableTopic;
  let count = 0;
  for (const region of phraseRegions(topic)) {
    count += [...phraseMatches(region.text, phrase)].length * region.weight;
  }
  return count;
}

export function prepareSearchTopic(domain: string, topicPath: string, content: string) {
  const scanned = scanMarkdownLines(content);
  const overview = parseMarkdownTopic(domain, topicPath, content, scanned);
  const proseLines = scanned.map((line) => line.isCodeOrComment ? '' : line.stripped);
  const fields = [
    overview.title,
    overview.headings.map((heading) => heading.title).join(' '),
    overview.summary,
    proseLines.join(' '),
  ].map((text) => [...fieldTerms(text)].map(({ term }) => term));
  const topic = { overview, proseLines };
  const positionStream = [...phraseRegions(topic)]
    .map(({ text }) => tokenizeQuery(text, true).join(' '))
    // The FTS tokenizer treats a standalone hyphen as a token that occupies a
    // position. The query tokenizer never emits one.
    .join(' - ');
  return {
    topic: JSON.stringify(topic),
    tokenCount: fields.reduce((total, field) => total + field.length, 0),
    fields: fields.map((field) => field.join(' ')),
    positionStream,
  };
}

function buildSectionText(proseLines: readonly string[], startLine: number, endLine: number): string {
  const parts: string[] = [];
  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    const trimmed = proseLines[lineNo - 1]?.trim();
    if (trimmed) parts.push(trimmed);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function findBestHeading(
  overview: TopicOverview,
  proseLines: readonly string[],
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

    const titleField = countTerms(heading.title);
    const bodyText = buildSectionText(proseLines, heading.startLine + 1, ownEndLine);
    const bodyField = countTerms(bodyText);

    let score = 0;
    for (const term of matchedTerms) {
      if ((titleField.get(term) ?? 0) > 0) {
        score += 3;
      }
      const bodyHits = bodyField.get(term) ?? 0;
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
  proseLines: readonly string[],
  bestHeading: HeadingOutline | undefined,
  matchedTerms: readonly string[],
): string {
  let text = '';
  if (bestHeading) {
    text = buildSectionText(proseLines, bestHeading.startLine + 1, bestHeading.endLine);
    if (!text) {
      text = buildSectionText(proseLines, bestHeading.startLine, bestHeading.endLine);
    }
  }
  if (!text) {
    text = overview.summary || buildSectionText(proseLines, 1, proseLines.length);
  }
  if (!text) return '';
  if (text.length <= SNIPPET_LIMIT) return text;

  const terms = new Set(matchedTerms);
  let firstMatchIdx = -1;
  for (const { term, offset } of fieldTerms(text)) {
    if (terms.has(term)) {
      firstMatchIdx = offset;
      break;
    }
  }

  return clipSnippet(text, firstMatchIdx);
}

function clipSnippet(text: string, firstMatchIdx: number, matchEnd = firstMatchIdx): string {
  if (text.length <= SNIPPET_LIMIT) return text;
  if (firstMatchIdx < 0) {
    return `${text.slice(0, SNIPPET_LIMIT - 3).trimEnd()}...`;
  }

  const matchLength = matchEnd - firstMatchIdx;
  const context = Math.max(0, Math.min(60, SNIPPET_LIMIT - matchLength - 6));
  let start = Math.max(0, firstMatchIdx - context);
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
    if (lastSpace > Math.floor(slice.length / 2) && start + lastSpace >= matchEnd) {
      slice = slice.slice(0, lastSpace);
    }
    return `${prefix}${slice.trimEnd()}...`;
  }

  return `${prefix}${slice.trim()}`;
}

function shapePhraseExcerpt(topic: SearchableTopic, clauses: readonly string[][]) {
  let best: { section?: string; snippet: string } = { snippet: '' };
  let bestScore = 0;
  for (const region of phraseRegions(topic)) {
    const text = region.text.replace(/\s+/g, ' ').trim();
    let first: PhraseMatch | undefined;
    let score = 0;
    for (const clause of clauses) {
      const { value: match } = phraseMatches(text, clause).next();
      if (!match) continue;
      score += region.weight;
      if (!first || match.start < first.start) first = match;
    }
    if (!first || score <= bestScore) continue;
    bestScore = score;
    best = { section: region.heading?.title, snippet: clipSnippet(text, first.start, first.end) };
  }
  return best;
}

function shapeTermExcerpt({ overview, proseLines }: SearchableTopic, terms: string[]) {
  const bestHeading = findBestHeading(overview, proseLines, terms);
  return { section: bestHeading?.title, snippet: buildSnippet(overview, proseLines, bestHeading, terms) };
}

export function shapeSearchHit(serializedTopic: string, matchedClauses: string[][], score: number): SearchHit {
  const topic = JSON.parse(serializedTopic) as SearchableTopic;
  const { overview } = topic;
  const phrases = matchedClauses.filter((clause) => clause.length > 1);
  const excerpt = phrases.length > 0
    ? shapePhraseExcerpt(topic, phrases)
    : shapeTermExcerpt(topic, matchedClauses.map(([term]) => term));
  return {
    domain: overview.domain,
    topicPath: overview.topicPath,
    fullRelPath: overview.fullRelPath,
    title: overview.title,
    ...(excerpt.section ? { section: excerpt.section } : {}),
    score: Number(score.toFixed(6)),
    snippet: excerpt.snippet,
    baselineDigest: overview.baselineDigest,
  };
}
