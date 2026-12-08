import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import {
  AssessStatusResult,
  AssessmentScope,
  AssessmentStatus,
  HeadingOutline,
  IngestionRecord,
  IntegrityIssue,
  IntegrityReport,
  KnowledgeError,
  TopicOverview,
} from './types.js';

const DOMAIN_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRIVATE_REF_RE = /(?:research-state\/|RESEARCH-STATE\.local\.md|_ignore\/)/;
const EXTERNAL_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const BARE_HTTP_URL_RE = /\bhttps?:\/\/[^\s)>\]]+/gi;
const EXTERNAL_PROVENANCE_ID_RE = /\b(?:doi|arxiv|zotero|isbn|pmid):[^\s);,\]]+/gi;
const LOCAL_PAPER_REF_RE = /(?:^|[^a-zA-Z0-9._+-])@([a-zA-Z0-9][a-zA-Z0-9._:-]*)/g;
const ET_AL_RE = /\bet\s+al\.(?![a-zA-Z0-9])/gi;
const MARKDOWN_LINK_RE = /(?<!!)\[[^\]]*\]\(([^)]+)\)/g;

export interface ScannedLine {
  lineNumber: number;
  raw: string;
  stripped: string;
  isCodeOrComment: boolean;
}

export interface ValidatedRelPath {
  relPath: string;
  domain: string | null;
  subPath: string;
}

export interface ParsedDomainReadme {
  domain: string;
  readmeDigest: string;
  scopeSummary: string;
  scopeSectionPresent: boolean;
  includeSectionPresent: boolean;
  excludeSectionPresent: boolean;
  knowledgeGaps: string[];
}

export function computeDigest(content: string): string {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;
}

export function isValidDomainSlug(value: unknown): value is string {
  return typeof value === 'string' && DOMAIN_SLUG_RE.test(value);
}

export function slugifyHeading(title: string): string {
  return title
    .toLowerCase()
    .replace(/[`*]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function splitLines(content: string): string[] {
  const normalized = content.replace(/\r\n/g, '\n');
  if (normalized.length === 0) return [];
  if (normalized.endsWith('\n')) {
    return normalized.slice(0, -1).split('\n');
  }
  return normalized.split('\n');
}

export function validateKnowledgeRelPath(relPath: string): ValidatedRelPath {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw new KnowledgeError('invalid_path', 'Knowledge path must be a non-empty relative path');
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[a-zA-Z]:/.test(relPath)) {
    throw new KnowledgeError('invalid_path', `Knowledge path must be relative: ${relPath}`);
  }
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/')) {
    throw new KnowledgeError('invalid_path', `Knowledge path must not start with '/': ${relPath}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..' || seg === '.git' || seg === '.meta') {
      throw new KnowledgeError('invalid_path', `Invalid path segment "${seg}" in knowledge path: ${relPath}`);
    }
  }
  if (!normalized.endsWith('.md')) {
    throw new KnowledgeError('invalid_path', `Knowledge path must end with .md: ${relPath}`);
  }

  if (segments.length === 1) {
    if (segments[0] !== 'README.md') {
      throw new KnowledgeError(
        'invalid_path',
        `Top-level knowledge file must be README.md or live inside a domain directory: ${relPath}`,
      );
    }
    return { relPath: 'README.md', domain: null, subPath: 'README.md' };
  }

  const domain = segments[0];
  if (!isValidDomainSlug(domain)) {
    throw new KnowledgeError('invalid_path', `Invalid domain slug "${domain}" in path: ${relPath}`);
  }

  const subSegments = segments.slice(1);
  for (let i = 0; i < subSegments.length - 1; i++) {
    if (!DOMAIN_SLUG_RE.test(subSegments[i])) {
      throw new KnowledgeError(
        'invalid_path',
        `Invalid directory segment "${subSegments[i]}" in path (must be lowercase kebab-case): ${relPath}`,
      );
    }
  }

  const filename = subSegments[subSegments.length - 1];
  if (filename !== 'README.md') {
    const stem = filename.slice(0, -3);
    if (!DOMAIN_SLUG_RE.test(stem)) {
      throw new KnowledgeError(
        'invalid_path',
        `Invalid topic filename "${filename}" in path (must be lowercase kebab-case .md or README.md): ${relPath}`,
      );
    }
  }

  return {
    relPath: normalized,
    domain,
    subPath: subSegments.join('/'),
  };
}

function stripHtmlCommentsOnLine(
  line: string,
  startInComment: boolean,
): { stripped: string; endInComment: boolean; isCommentOnly: boolean } {
  let idx = 0;
  let inComment = startInComment;
  let sawComment = startInComment;
  const parts: string[] = [];

  while (idx < line.length) {
    if (inComment) {
      const closeIdx = line.indexOf('-->', idx);
      if (closeIdx === -1) {
        break;
      }
      idx = closeIdx + 3;
      inComment = false;
    } else {
      const openIdx = line.indexOf('<!--', idx);
      if (openIdx === -1) {
        parts.push(line.slice(idx));
        break;
      }
      parts.push(line.slice(idx, openIdx));
      sawComment = true;
      idx = openIdx + 4;
      inComment = true;
    }
  }

  const stripped = parts.join('');
  return {
    stripped,
    endInComment: inComment,
    isCommentOnly: sawComment && stripped.trim().length === 0,
  };
}

export function scanMarkdownLines(content: string): ScannedLine[] {
  const rawLines = splitLines(content);
  const result: ScannedLine[] = [];
  let fence: { char: '`' | '~'; length: number } | null = null;
  let inHtmlComment = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const lineNumber = i + 1;

    if (fence !== null) {
      const closeMatch = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(raw);
      if (closeMatch) {
        const marker = closeMatch[1];
        if (marker[0] === fence.char && marker.length >= fence.length) {
          fence = null;
        }
      }
      result.push({ lineNumber, raw, stripped: '', isCodeOrComment: true });
      continue;
    }

    if (!inHtmlComment) {
      const openMatch = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
      if (openMatch) {
        const marker = openMatch[1];
        const info = openMatch[2];
        if (!(marker[0] === '`' && info.includes('`'))) {
          fence = { char: marker[0] as '`' | '~', length: marker.length };
          result.push({ lineNumber, raw, stripped: '', isCodeOrComment: true });
          continue;
        }
      }
    }

    const commentRes = stripHtmlCommentsOnLine(raw, inHtmlComment);
    inHtmlComment = commentRes.endInComment;
    result.push({
      lineNumber,
      raw,
      stripped: commentRes.stripped,
      isCodeOrComment: commentRes.isCommentOnly,
    });
  }

  return result;
}

function extractLinkTargetsFromLine(strippedLine: string): string[] {
  const targets: string[] = [];
  MARKDOWN_LINK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_LINK_RE.exec(strippedLine)) !== null) {
    const inside = match[1].trim();
    if (!inside) continue;
    let target: string;
    if (inside.startsWith('<')) {
      const closeAngle = inside.indexOf('>');
      target = closeAngle > 1 ? inside.slice(1, closeAngle).trim() : inside;
    } else {
      const wsIdx = inside.search(/\s/);
      target = wsIdx >= 0 ? inside.slice(0, wsIdx) : inside;
    }
    if (!target) continue;
    targets.push(target);
  }
  return targets;
}

function findExternalReferenceViolations(strippedLine: string): string[] {
  const messages: string[] = [];
  const lineWithoutLinkTargets = strippedLine.replace(MARKDOWN_LINK_RE, () => '[]()');

  for (const target of extractLinkTargetsFromLine(strippedLine)) {
    if (EXTERNAL_URI_SCHEME_RE.test(target)) {
      messages.push(`External link target "${target}" is forbidden in knowledge files`);
    }
  }

  for (const [pattern, label, stripTrailingDot] of [
    [BARE_HTTP_URL_RE, 'External URL', true],
    [EXTERNAL_PROVENANCE_ID_RE, 'External literature identifier', true],
    [ET_AL_RE, 'External citation phrase', false],
  ] as const) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(lineWithoutLinkTargets)) !== null) {
      const token = stripTrailingDot ? match[0].replace(/[.,;:]+$/, '') : match[0];
      if (token) {
        messages.push(`${label} "${token}" is forbidden in knowledge files`);
      }
    }
  }

  LOCAL_PAPER_REF_RE.lastIndex = 0;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = LOCAL_PAPER_REF_RE.exec(lineWithoutLinkTargets)) !== null) {
    const paperId = refMatch[1].replace(/[.,;:]+$/, '');
    if (paperId) {
      messages.push(`External paper citation "@${paperId}" is forbidden in knowledge files`);
    }
  }

  return messages;
}

function extractSummary(scanned: readonly ScannedLine[]): string {
  const paraParts: string[] = [];
  let inDisplayMath = false;

  for (const line of scanned) {
    if (line.isCodeOrComment) {
      if (paraParts.length > 0) break;
      continue;
    }
    const trimmed = line.stripped.trim();
    if (trimmed.startsWith('$$')) {
      if (trimmed === '$$' || !trimmed.slice(2).includes('$$')) {
        inDisplayMath = !inDisplayMath;
      }
      if (paraParts.length > 0) break;
      continue;
    }
    if (inDisplayMath) {
      if (paraParts.length > 0) break;
      continue;
    }
    if (trimmed.length === 0) {
      if (paraParts.length > 0) break;
      continue;
    }
    const isNonProse =
      /^\s{0,3}#{1,6}\s+/.test(line.stripped) ||
      /^\s*(?:[-*+]|\d+[.)])\s+/.test(line.stripped) ||
      /^\s*>/.test(line.stripped) ||
      /^\s*(?:[-*_]\s*){3,}$/.test(line.stripped) ||
      /^\s*\|.*\|\s*$/.test(line.stripped);
    if (isNonProse) {
      if (paraParts.length > 0) break;
      continue;
    }
    paraParts.push(trimmed);
  }

  const collapsed = paraParts.join(' ').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 400) return collapsed;
  return `${collapsed.slice(0, 397).trimEnd()}...`;
}

export function parseMarkdownTopic(
  domain: string,
  topicPath: string,
  content: string,
  scanned = scanMarkdownLines(content),
): TopicOverview {
  const totalLines = scanned.length;
  const headings: HeadingOutline[] = [];
  const linksSet = new Set<string>();

  for (const line of scanned) {
    if (line.isCodeOrComment) continue;
    const headingMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(line.stripped);
    if (headingMatch) {
      const depth = headingMatch[1].length;
      const title = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      if (title.length > 0) {
        headings.push({
          depth,
          title,
          slug: slugifyHeading(title),
          startLine: line.lineNumber,
          endLine: totalLines,
        });
      }
    }

    for (const target of extractLinkTargetsFromLine(line.stripped)) {
      if (!EXTERNAL_URI_SCHEME_RE.test(target)) {
        linksSet.add(target);
      }
    }
  }

  for (let i = 0; i < headings.length; i++) {
    for (let j = i + 1; j < headings.length; j++) {
      if (headings[j].depth <= headings[i].depth) {
        headings[i].endLine = headings[j].startLine - 1;
        break;
      }
    }
  }

  const h1 = headings.find((h) => h.depth === 1);
  const stem = posix.basename(topicPath, '.md');
  const title = h1 ? h1.title : stem;
  const fullRelPath = domain ? `${domain}/${topicPath}` : topicPath;

  return {
    domain,
    topicPath,
    fullRelPath,
    title,
    summary: extractSummary(scanned),
    headings,
    links: [...linksSet],
    baselineDigest: computeDigest(content),
    lines: totalLines,
  };
}

export function parseDomainReadme(domain: string, content: string): ParsedDomainReadme {
  const scanned = scanMarkdownLines(content);
  const overview = parseMarkdownTopic(domain, 'README.md', content);

  const scopeHeading = overview.headings.find(
    (h) => h.depth === 2 && h.title.toLowerCase() === 'scope',
  );
  const includeSectionPresent = overview.headings.some(
    (h) => h.depth === 2 && h.title.toLowerCase() === 'include',
  );
  const excludeSectionPresent = overview.headings.some(
    (h) => h.depth === 2 && h.title.toLowerCase() === 'exclude',
  );
  const gapsHeading = overview.headings.find(
    (h) => h.depth === 2 && h.title.toLowerCase() === 'knowledge gaps',
  );

  let scopeSummary = '';
  if (scopeHeading) {
    const scopeParts: string[] = [];
    for (let lineNo = scopeHeading.startLine + 1; lineNo <= scopeHeading.endLine; lineNo++) {
      const line = scanned[lineNo - 1];
      if (!line || line.isCodeOrComment) continue;
      const trimmed = line.stripped.trim();
      if (!trimmed || /^\s{0,3}#{1,6}\s+/.test(line.stripped)) continue;
      scopeParts.push(trimmed);
    }
    scopeSummary = scopeParts.join(' ').replace(/\s+/g, ' ').trim();
  }

  const knowledgeGaps: string[] = [];
  if (gapsHeading) {
    for (let lineNo = gapsHeading.startLine + 1; lineNo <= gapsHeading.endLine; lineNo++) {
      const line = scanned[lineNo - 1];
      if (!line || line.isCodeOrComment) continue;
      const bulletMatch = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line.stripped);
      if (bulletMatch) {
        const item = bulletMatch[1].trim();
        if (item) knowledgeGaps.push(item);
      }
    }
  }

  return {
    domain,
    readmeDigest: overview.baselineDigest,
    scopeSummary,
    scopeSectionPresent: Boolean(scopeHeading),
    includeSectionPresent,
    excludeSectionPresent,
    knowledgeGaps,
  };
}

export function sliceTopicSection(
  topic: TopicOverview,
  content: string,
  sectionQuery: string,
): { heading: HeadingOutline; content: string; startLine: number; endLine: number; totalLines: number } {
  const cleanedQuery = sectionQuery.trim().replace(/^#+\s*/, '').trim();
  if (!cleanedQuery) {
    throw new KnowledgeError('invalid_input', 'Section query must not be empty');
  }
  const lower = cleanedQuery.toLowerCase();
  const querySlug = slugifyHeading(cleanedQuery);

  const heading =
    topic.headings.find((h) => h.title.toLowerCase() === lower) ??
    topic.headings.find((h) => h.slug.toLowerCase() === lower) ??
    topic.headings.find((h) => querySlug.length > 0 && h.slug === querySlug);

  if (!heading) {
    const available = topic.headings.map((h) => h.title);
    const availableText = available.length > 0 ? available.join(', ') : '(none)';
    throw new KnowledgeError(
      'section_not_found',
      `Section "${sectionQuery}" not found in ${topic.fullRelPath}. Available sections: ${availableText}`,
      { fullRelPath: topic.fullRelPath, requestedSection: sectionQuery, availableSections: available },
    );
  }

  const lines = splitLines(content);
  const slicedContent = lines.slice(heading.startLine - 1, heading.endLine).join('\n');
  return {
    heading,
    content: slicedContent,
    startLine: heading.startLine,
    endLine: heading.endLine,
    totalLines: lines.length,
  };
}

function getPathDomain(relPath: string): string | null {
  const slashIdx = relPath.indexOf('/');
  if (slashIdx === -1) return null;
  return relPath.slice(0, slashIdx);
}

export function validateVirtualSnapshot(
  files: ReadonlyMap<string, string>,
  domainsToCheck: readonly string[],
): IntegrityReport {
  const domainsChecked = [...new Set(domainsToCheck)].sort();
  const checkedDomainSet = new Set(domainsChecked);
  const issues: IntegrityIssue[] = [];

  // Pre-parse all files so cross-domain inbound links can validate target heading slugs.
  const parsedFiles = new Map<string, { overview: TopicOverview; scanned: ScannedLine[] }>();
  for (const [relPath, content] of files.entries()) {
    const domain = getPathDomain(relPath) ?? '';
    const subPath = domain ? relPath.slice(domain.length + 1) : relPath;
    parsedFiles.set(relPath, {
      overview: parseMarkdownTopic(domain, subPath, content),
      scanned: scanMarkdownLines(content),
    });
  }

  // 1. Check domain README presence and required sections.
  for (const domain of domainsChecked) {
    const readmePath = `${domain}/README.md`;
    const readmeContent = files.get(readmePath);
    if (readmeContent === undefined) {
      issues.push({
        code: 'missing_domain_readme',
        domain,
        file: readmePath,
        message: `Missing required domain README: ${readmePath}`,
      });
      continue;
    }
    const parsedReadme = parseDomainReadme(domain, readmeContent);
    const missingSections: string[] = [];
    if (!parsedReadme.scopeSectionPresent) missingSections.push('## Scope');
    if (!parsedReadme.includeSectionPresent) missingSections.push('## Include');
    if (!parsedReadme.excludeSectionPresent) missingSections.push('## Exclude');
    if (missingSections.length > 0) {
      issues.push({
        code: 'missing_scope_section',
        domain,
        file: readmePath,
        message: `Domain README ${readmePath} is missing required section(s): ${missingSections.join(', ')}`,
      });
    }
  }

  let topicFilesChecked = 0;

  // 2. Check filenames, provenance, private refs, local paper refs, and links.
  for (const [relPath, parsed] of parsedFiles.entries()) {
    const pathDomain = getPathDomain(relPath);
    const isRootReadme = relPath === 'README.md';
    const isInCheckedDomain = pathDomain !== null && checkedDomainSet.has(pathDomain);
    const isCheckedFile = isRootReadme || isInCheckedDomain;

    if (isCheckedFile) {
      let validPath = true;
      try {
        validateKnowledgeRelPath(relPath);
      } catch (error) {
        validPath = false;
        issues.push({
          code: 'invalid_topic_filename',
          ...(pathDomain ? { domain: pathDomain } : {}),
          file: relPath,
          message: error instanceof Error ? error.message : String(error),
        });
      }

      if (validPath && isInCheckedDomain && relPath !== `${pathDomain}/README.md`) {
        topicFilesChecked++;
      }

      for (const line of parsed.scanned) {
        if (line.isCodeOrComment) continue;

        if (PRIVATE_REF_RE.test(line.stripped)) {
          issues.push({
            code: 'forbidden_private_reference',
            ...(pathDomain ? { domain: pathDomain } : {}),
            file: relPath,
            line: line.lineNumber,
            message: `Forbidden private workspace reference found in ${relPath}:${line.lineNumber}`,
          });
        }

        for (const msg of findExternalReferenceViolations(line.stripped)) {
          issues.push({
            code: 'forbidden_external_reference',
            ...(pathDomain ? { domain: pathDomain } : {}),
            file: relPath,
            line: line.lineNumber,
            message: `${msg} in ${relPath}:${line.lineNumber}`,
          });
        }
      }
    }

    // Link validation: validate all links in checked files, AND validate inbound links
    // from unchecked files when their target resolves into a checked domain.
    for (const line of parsed.scanned) {
      if (line.isCodeOrComment) continue;
      for (const rawTarget of extractLinkTargetsFromLine(line.stripped)) {
        if (EXTERNAL_URI_SCHEME_RE.test(rawTarget)) {
          continue;
        }
        const hashIdx = rawTarget.indexOf('#');
        const filePart = hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget;
        const fragment = hashIdx >= 0 ? rawTarget.slice(hashIdx + 1) : '';

        if (filePart === '') {
          if (!isCheckedFile) continue;
          const fragmentSlug = slugifyHeading(fragment);
          const hasSlug =
            fragment.length > 0 &&
            parsed.overview.headings.some(
              (h) => h.slug === fragment.toLowerCase() || (fragmentSlug.length > 0 && h.slug === fragmentSlug),
            );
          if (!hasSlug) {
            issues.push({
              code: 'broken_relative_link',
              ...(pathDomain ? { domain: pathDomain } : {}),
              file: relPath,
              line: line.lineNumber,
              message: `Broken intra-file heading link "${rawTarget}" in ${relPath}:${line.lineNumber}`,
            });
          }
          continue;
        }

        if (filePart.startsWith('/')) {
          if (isCheckedFile) {
            issues.push({
              code: 'link_outside_root',
              ...(pathDomain ? { domain: pathDomain } : {}),
              file: relPath,
              line: line.lineNumber,
              message: `Absolute link target "${rawTarget}" escapes knowledge root in ${relPath}:${line.lineNumber}`,
            });
          }
          continue;
        }

        const dir = posix.dirname(relPath);
        const resolved = posix.normalize(dir === '.' ? filePart : posix.join(dir, filePart));
        const segments = resolved.split('/');
        const escapesRoot =
          resolved === '..' ||
          resolved.startsWith('../') ||
          segments.includes('.meta') ||
          segments.includes('.git');

        if (escapesRoot) {
          if (isCheckedFile) {
            issues.push({
              code: 'link_outside_root',
              ...(pathDomain ? { domain: pathDomain } : {}),
              file: relPath,
              line: line.lineNumber,
              message: `Relative link "${rawTarget}" resolves outside allowed knowledge tree ("${resolved}") in ${relPath}:${line.lineNumber}`,
            });
          }
          continue;
        }

        const targetDomain = getPathDomain(resolved);
        const targetInCheckedDomain = targetDomain !== null && checkedDomainSet.has(targetDomain);
        if (!isCheckedFile && !targetInCheckedDomain) {
          continue;
        }

        const targetParsed = parsedFiles.get(resolved);
        if (!targetParsed) {
          issues.push({
            code: 'broken_relative_link',
            ...(pathDomain ? { domain: pathDomain } : {}),
            file: relPath,
            line: line.lineNumber,
            message: `Broken relative link "${rawTarget}" -> "${resolved}" (target not found) in ${relPath}:${line.lineNumber}`,
          });
          continue;
        }

        if (fragment.length > 0) {
          const fragmentSlug = slugifyHeading(fragment);
          const hasSlug = targetParsed.overview.headings.some(
            (h) => h.slug === fragment.toLowerCase() || (fragmentSlug.length > 0 && h.slug === fragmentSlug),
          );
          if (!hasSlug) {
            issues.push({
              code: 'broken_relative_link',
              ...(pathDomain ? { domain: pathDomain } : {}),
              file: relPath,
              line: line.lineNumber,
              message: `Broken heading fragment "#${fragment}" in link "${rawTarget}" -> "${resolved}" in ${relPath}:${line.lineNumber}`,
            });
          }
        }
      }
    }
  }

  return {
    valid: issues.length === 0,
    domainsChecked,
    topicFilesChecked,
    issues,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateDomainRelativeMdPath(relPath: unknown): string {
  if (typeof relPath !== 'string' || relPath.trim().length === 0) {
    throw new KnowledgeError('malformed_ingestion_record', 'Record files entry must be a non-empty string');
  }
  if (relPath.startsWith('/') || relPath.includes('\\')) {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      `Record files entry must be a domain-relative POSIX path: ${relPath}`,
    );
  }
  const segments = relPath.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..' || seg === '.git' || seg === '.meta') {
      throw new KnowledgeError(
        'malformed_ingestion_record',
        `Invalid path segment "${seg}" in record files entry: ${relPath}`,
      );
    }
  }
  if (!relPath.endsWith('.md')) {
    throw new KnowledgeError('malformed_ingestion_record', `Record files entry must end with .md: ${relPath}`);
  }
  return relPath;
}

export function validateIngestionRecord(raw: unknown): IngestionRecord {
  if (!isPlainObject(raw)) {
    throw new KnowledgeError('malformed_ingestion_record', 'Ingestion record must be a JSON object');
  }

  const { source_key, paper_id, source_version, assessment, question, status, files, reason, processed_at } = raw;

  if (typeof source_key !== 'string' || source_key.trim().length === 0) {
    throw new KnowledgeError('malformed_ingestion_record', 'Ingestion record source_key must be a non-empty string');
  }
  if (paper_id !== undefined && (typeof paper_id !== 'string' || paper_id.trim().length === 0)) {
    throw new KnowledgeError('malformed_ingestion_record', 'Ingestion record paper_id must be a non-empty string');
  }
  if (typeof source_version !== 'string' || source_version.trim().length === 0) {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      'Ingestion record source_version must be a non-empty string',
    );
  }
  if (assessment !== 'domain' && assessment !== 'targeted') {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      `Invalid assessment scope "${String(assessment)}" in ingestion record`,
    );
  }
  if (assessment === 'targeted') {
    if (typeof question !== 'string' || question.trim().length === 0) {
      throw new KnowledgeError(
        'malformed_ingestion_record',
        'Ingestion record question must be a non-empty string when assessment is "targeted"',
      );
    }
  } else if (question !== undefined && (typeof question !== 'string' || question.trim().length === 0)) {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      'Ingestion record question must be a non-empty string when provided',
    );
  }

  if (status !== 'updated' && status !== 'no_op' && status !== 'blocked') {
    throw new KnowledgeError('malformed_ingestion_record', `Invalid status "${String(status)}" in ingestion record`);
  }

  if (!Array.isArray(files)) {
    throw new KnowledgeError('malformed_ingestion_record', 'Ingestion record files must be an array');
  }
  const validatedFiles = files.map((entry) => validateDomainRelativeMdPath(entry));
  if (status !== 'updated' && validatedFiles.length > 0) {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      `Ingestion record files must be [] when status is "${status}"`,
    );
  }

  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new KnowledgeError('malformed_ingestion_record', 'Ingestion record reason must be a non-empty string');
  }

  if (
    typeof processed_at !== 'string' ||
    processed_at.trim().length === 0 ||
    !/^\d{4}-\d{2}-\d{2}T/.test(processed_at) ||
    Number.isNaN(Date.parse(processed_at))
  ) {
    throw new KnowledgeError(
      'malformed_ingestion_record',
      'Ingestion record processed_at must be a valid ISO-8601 timestamp',
    );
  }

  return {
    source_key,
    ...(paper_id !== undefined ? { paper_id } : {}),
    source_version,
    assessment,
    ...(question !== undefined ? { question } : {}),
    status: status as AssessmentStatus,
    files: validatedFiles,
    reason,
    processed_at,
  };
}

export function parseIngestionJsonl(content: string): {
  records: IngestionRecord[];
  errors: Array<{ line: number; message: string }>;
} {
  const lines = content.split(/\r?\n/);
  const records: IngestionRecord[] = [];
  const errors: Array<{ line: number; message: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const lineNumber = i + 1;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      records.push(validateIngestionRecord(parsed));
    } catch (error) {
      errors.push({
        line: lineNumber,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { records, errors };
}

function normalizeQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function evaluateAssessmentSkip(
  records: readonly IngestionRecord[],
  params: {
    domain: string;
    sourceKey: string;
    sourceVersion: string;
    scope: AssessmentScope;
    question?: string;
  },
): AssessStatusResult {
  if (!isValidDomainSlug(params.domain)) {
    throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${params.domain}`);
  }
  if (!params.sourceKey || params.sourceKey.trim().length === 0) {
    throw new KnowledgeError('invalid_input', 'sourceKey must be a non-empty string');
  }
  if (!params.sourceVersion || params.sourceVersion.trim().length === 0) {
    throw new KnowledgeError('invalid_input', 'sourceVersion must be a non-empty string');
  }
  if (params.scope !== 'domain' && params.scope !== 'targeted') {
    throw new KnowledgeError('invalid_input', `Invalid assessment scope: ${String(params.scope)}`);
  }
  if (params.scope === 'targeted' && (!params.question || params.question.trim().length === 0)) {
    throw new KnowledgeError('invalid_input', 'question is required when scope is "targeted"');
  }

  const matchingSourceRecords = records.filter((r) => r.source_key === params.sourceKey);
  const historyCount = matchingSourceRecords.length;
  const latestSourceRecord =
    matchingSourceRecords.length > 0 ? matchingSourceRecords[matchingSourceRecords.length - 1] : null;

  if (params.sourceVersion === 'unknown') {
    return {
      domain: params.domain,
      sourceKey: params.sourceKey,
      sourceVersion: params.sourceVersion,
      requestedScope: params.scope,
      shouldSkip: false,
      reason: 'unknown_source_version',
      latestMatchingRecord: latestSourceRecord,
      historyCount,
    };
  }

  const eligible = matchingSourceRecords.filter(
    (r) => r.status !== 'blocked' && r.source_version !== 'unknown' && r.source_version === params.sourceVersion,
  );

  const latestDomainPrior = [...eligible].reverse().find((r) => r.assessment === 'domain') ?? null;

  if (params.scope === 'domain') {
    if (latestDomainPrior) {
      return {
        domain: params.domain,
        sourceKey: params.sourceKey,
        sourceVersion: params.sourceVersion,
        requestedScope: params.scope,
        shouldSkip: true,
        reason: 'already_assessed_for_domain',
        latestMatchingRecord: latestDomainPrior,
        historyCount,
      };
    }

    const latestTargetedPrior = [...eligible].reverse().find((r) => r.assessment === 'targeted') ?? null;
    if (latestTargetedPrior) {
      return {
        domain: params.domain,
        sourceKey: params.sourceKey,
        sourceVersion: params.sourceVersion,
        requestedScope: params.scope,
        shouldSkip: false,
        reason: 'only_targeted_prior',
        latestMatchingRecord: latestTargetedPrior,
        historyCount,
      };
    }

    const reason =
      matchingSourceRecords.length === 0
        ? 'never_assessed'
        : matchingSourceRecords.some((r) => r.source_version === params.sourceVersion && r.status === 'blocked')
          ? 'prior_assessment_blocked'
          : 'source_version_changed';

    return {
      domain: params.domain,
      sourceKey: params.sourceKey,
      sourceVersion: params.sourceVersion,
      requestedScope: params.scope,
      shouldSkip: false,
      reason,
      latestMatchingRecord: latestSourceRecord,
      historyCount,
    };
  }

  // params.scope === 'targeted'
  if (latestDomainPrior) {
    return {
      domain: params.domain,
      sourceKey: params.sourceKey,
      sourceVersion: params.sourceVersion,
      requestedScope: params.scope,
      shouldSkip: true,
      reason: 'already_assessed_for_domain',
      latestMatchingRecord: latestDomainPrior,
      historyCount,
    };
  }

  const normalizedRequested = normalizeQuestion(params.question!);
  const matchingTargetedPrior =
    [...eligible]
      .reverse()
      .find(
        (r) =>
          r.assessment === 'targeted' &&
          r.question !== undefined &&
          normalizeQuestion(r.question) === normalizedRequested,
      ) ?? null;

  if (matchingTargetedPrior) {
    return {
      domain: params.domain,
      sourceKey: params.sourceKey,
      sourceVersion: params.sourceVersion,
      requestedScope: params.scope,
      shouldSkip: true,
      reason: 'already_assessed_for_question',
      latestMatchingRecord: matchingTargetedPrior,
      historyCount,
    };
  }

  const reason =
    eligible.length > 0
      ? 'question_not_yet_assessed'
      : matchingSourceRecords.length === 0
        ? 'never_assessed'
        : matchingSourceRecords.some((r) => r.source_version === params.sourceVersion && r.status === 'blocked')
          ? 'prior_assessment_blocked'
          : 'source_version_changed';

  return {
    domain: params.domain,
    sourceKey: params.sourceKey,
    sourceVersion: params.sourceVersion,
    requestedScope: params.scope,
    shouldSkip: false,
    reason,
    latestMatchingRecord: latestSourceRecord,
    historyCount,
  };
}

export function parseProjectKnowledgeConfig(raw: string): { domains: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new KnowledgeError(
      'invalid_project_config',
      `Invalid JSON in .paper-craft/knowledge.json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new KnowledgeError(
      'invalid_project_config',
      '.paper-craft/knowledge.json must be a JSON object with only a "domains" key',
    );
  }

  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== 'domains') {
    throw new KnowledgeError(
      'invalid_project_config',
      `.paper-craft/knowledge.json must contain only the "domains" key (found: ${keys.join(', ') || '(none)'})`,
    );
  }

  if (!Array.isArray(parsed.domains)) {
    throw new KnowledgeError(
      'invalid_project_config',
      '.paper-craft/knowledge.json "domains" must be an array of valid domain slugs',
    );
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of parsed.domains) {
    if (!isValidDomainSlug(item)) {
      throw new KnowledgeError(
        'invalid_project_config',
        `Invalid domain slug in .paper-craft/knowledge.json: ${JSON.stringify(item)}`,
      );
    }
    if (!seen.has(item)) {
      seen.add(item);
      deduped.push(item);
    }
  }

  return { domains: deduped };
}
