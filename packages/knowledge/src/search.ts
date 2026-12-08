import { parseMarkdownTopic, scanMarkdownLines } from './model.js';
import { HeadingOutline, SearchHit, TopicOverview } from './types.js';

const TERM_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const SNIPPET_LIMIT = 240;

export function queryTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().match(TERM_RE) ?? [])];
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
  return {
    topic: JSON.stringify({ overview, proseLines } satisfies SearchableTopic),
    tokenCount: fields.reduce((total, field) => total + field.length, 0),
    fields: fields.map((field) => field.join(' ')),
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

export function shapeSearchHit(serializedTopic: string, matchedTerms: string[], score: number): SearchHit {
  const { overview, proseLines } = JSON.parse(serializedTopic) as SearchableTopic;
  const bestHeading = findBestHeading(overview, proseLines, matchedTerms);
  return {
    domain: overview.domain,
    topicPath: overview.topicPath,
    fullRelPath: overview.fullRelPath,
    title: overview.title,
    ...(bestHeading ? { section: bestHeading.title } : {}),
    score: Number(score.toFixed(6)),
    snippet: buildSnippet(overview, proseLines, bestHeading, matchedTerms),
    baselineDigest: overview.baselineDigest,
  };
}
