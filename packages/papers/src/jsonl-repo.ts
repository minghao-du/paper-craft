import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { hasReadableNote } from './markdown.js'
import type { PublicationDate, Reference, ReferenceAuthor, ReferenceView } from './types.js'

export interface LocalState {
  schemaVersion: 1
  pdfBaseDir?: string
  zoteroDir?: string
  registeredProjects: string[]
}

const REFERENCE_KEYS = new Set([
  'id',
  'zotero_key',
  'item_type',
  'doi',
  'isbn',
  'issn',
  'pmid',
  'pmcid',
  'arxiv_id',
  'url',
  'title',
  'authors',
  'published',
  'venue',
  'journal_abbreviation',
  'publisher',
  'place',
  'volume',
  'issue',
  'pages',
  'edition',
  'series',
  'language',
  'abstract',
  'md_path',
  'pdf_path',
])

const OPTIONAL_STRING_FIELDS = [
  'isbn',
  'issn',
  'pmid',
  'pmcid',
  'arxiv_id',
  'url',
  'journal_abbreviation',
  'publisher',
  'place',
  'volume',
  'issue',
  'pages',
  'edition',
  'series',
  'language',
  'pdf_path',
] as const

const MONTH_BIB_NAMES = [
  '',
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    const parent = dirname(path)
    if (parent === path) throw error
    return join(canonicalPath(parent), relative(parent, path))
  }
}

export function containsPath(root: string, target: string): boolean {
  const fromRoot = relative(root, target)
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
}

export function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('..') &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value)
  )
}

export function isSafeMdPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('\0') &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !/^[a-zA-Z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
    value.toLowerCase().endsWith('.md')
  )
}

export function isSafePdfPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.includes('\0') ||
    value.includes('\\') ||
    value.startsWith('/') ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return false
  }
  if (value.startsWith('storage:')) {
    const rest = value.slice('storage:'.length)
    const parts = rest.split('/')
    return parts.length >= 2 && parts.every((part) => part !== '' && part !== '.' && part !== '..')
  }
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function cleanPublished(published: PublicationDate): PublicationDate {
  const result: PublicationDate = { year: published.year }
  if (
    published.month !== undefined &&
    Number.isSafeInteger(published.month) &&
    published.month >= 1 &&
    published.month <= 12
  ) {
    result.month = published.month
    if (
      published.day !== undefined &&
      Number.isSafeInteger(published.day) &&
      published.day >= 1 &&
      published.day <= 31
    ) {
      result.day = published.day
    }
  }
  return result
}

export function cleanReference(ref: Reference): Reference {
  const cleaned: Reference = {
    id: ref.id,
    zotero_key: ref.zotero_key,
    item_type: ref.item_type,
    doi: ref.doi,
    title: ref.title,
    authors: ref.authors.map((a) => ({ first: a.first, last: a.last, role: a.role })),
    published: cleanPublished(ref.published),
    venue: ref.venue,
    abstract: ref.abstract,
    md_path: ref.md_path,
  }
  for (const field of OPTIONAL_STRING_FIELDS) {
    const val = ref[field]
    if (typeof val === 'string' && val.length > 0) {
      cleaned[field] = val
    }
  }
  return cleaned
}

function validateAuthor(value: unknown, lineNumber: number, filePath: string): ReferenceAuthor {
  if (!isRecord(value)) {
    throw new Error(`Invalid author entry at ${filePath}:${lineNumber}`)
  }
  for (const key of Object.keys(value)) {
    if (key !== 'first' && key !== 'last' && key !== 'role') {
      throw new Error(`Unexpected author key "${key}" at ${filePath}:${lineNumber}`)
    }
  }
  if (typeof value.first !== 'string' || typeof value.last !== 'string' || typeof value.role !== 'string') {
    throw new Error(`Author fields first, last, role must be strings at ${filePath}:${lineNumber}`)
  }
  return { first: value.first, last: value.last, role: value.role }
}

function validatePublished(value: unknown, lineNumber: number, filePath: string): PublicationDate {
  if (!isRecord(value)) {
    throw new Error(`Invalid published object at ${filePath}:${lineNumber}`)
  }
  for (const key of Object.keys(value)) {
    if (key !== 'year' && key !== 'month' && key !== 'day') {
      throw new Error(`Unexpected published key "${key}" at ${filePath}:${lineNumber}`)
    }
  }
  if (typeof value.year !== 'number' || !Number.isSafeInteger(value.year) || value.year < 0) {
    throw new Error(`Invalid published.year at ${filePath}:${lineNumber}`)
  }
  const result: PublicationDate = { year: value.year }
  if (value.month !== undefined) {
    if (typeof value.month !== 'number' || !Number.isSafeInteger(value.month) || value.month < 1 || value.month > 12) {
      throw new Error(`Invalid published.month at ${filePath}:${lineNumber}`)
    }
    result.month = value.month
  }
  if (value.day !== undefined) {
    if (
      value.month === undefined ||
      typeof value.day !== 'number' ||
      !Number.isSafeInteger(value.day) ||
      value.day < 1 ||
      value.day > 31
    ) {
      throw new Error(`Invalid published.day at ${filePath}:${lineNumber}`)
    }
    result.day = value.day
  }
  return result
}

export function parseReferenceLine(line: string, lineNumber: number, filePath: string): Reference {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error(`Malformed JSON in ${filePath}:${lineNumber}`)
  }
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}:${lineNumber}`)
  }

  for (const key of Object.keys(parsed)) {
    if (!REFERENCE_KEYS.has(key)) {
      throw new Error(`Unknown field "${key}" in ${filePath}:${lineNumber}`)
    }
  }

  if (!isId(parsed.id)) {
    throw new Error(`Invalid id in ${filePath}:${lineNumber}`)
  }
  if (!isId(parsed.zotero_key)) {
    throw new Error(`Invalid zotero_key in ${filePath}:${lineNumber}`)
  }
  if (typeof parsed.item_type !== 'string' || parsed.item_type.trim().length === 0) {
    throw new Error(`Invalid item_type in ${filePath}:${lineNumber}`)
  }
  if (typeof parsed.doi !== 'string') {
    throw new Error(`Invalid doi in ${filePath}:${lineNumber}`)
  }
  if (typeof parsed.title !== 'string') {
    throw new Error(`Invalid title in ${filePath}:${lineNumber}`)
  }
  if (!Array.isArray(parsed.authors)) {
    throw new Error(`Invalid authors array in ${filePath}:${lineNumber}`)
  }
  const authors = parsed.authors.map((a) => validateAuthor(a, lineNumber, filePath))
  const published = validatePublished(parsed.published, lineNumber, filePath)
  if (typeof parsed.venue !== 'string') {
    throw new Error(`Invalid venue in ${filePath}:${lineNumber}`)
  }
  if (typeof parsed.abstract !== 'string') {
    throw new Error(`Invalid abstract in ${filePath}:${lineNumber}`)
  }
  if (!isSafeMdPath(parsed.md_path)) {
    throw new Error(`Invalid md_path in ${filePath}:${lineNumber}`)
  }
  if (parsed.pdf_path !== undefined && !isSafePdfPath(parsed.pdf_path)) {
    throw new Error(`Invalid pdf_path in ${filePath}:${lineNumber}`)
  }

  for (const field of OPTIONAL_STRING_FIELDS) {
    const val = parsed[field]
    if (val !== undefined && (typeof val !== 'string' || val.length === 0)) {
      throw new Error(`Optional field ${field} must be a non-empty string in ${filePath}:${lineNumber}`)
    }
  }

  return cleanReference({
    id: parsed.id,
    zotero_key: parsed.zotero_key,
    item_type: parsed.item_type,
    doi: parsed.doi,
    title: parsed.title,
    authors,
    published,
    venue: parsed.venue,
    abstract: parsed.abstract,
    md_path: parsed.md_path,
    ...(typeof parsed.isbn === 'string' ? { isbn: parsed.isbn } : {}),
    ...(typeof parsed.issn === 'string' ? { issn: parsed.issn } : {}),
    ...(typeof parsed.pmid === 'string' ? { pmid: parsed.pmid } : {}),
    ...(typeof parsed.pmcid === 'string' ? { pmcid: parsed.pmcid } : {}),
    ...(typeof parsed.arxiv_id === 'string' ? { arxiv_id: parsed.arxiv_id } : {}),
    ...(typeof parsed.url === 'string' ? { url: parsed.url } : {}),
    ...(typeof parsed.journal_abbreviation === 'string'
      ? { journal_abbreviation: parsed.journal_abbreviation }
      : {}),
    ...(typeof parsed.publisher === 'string' ? { publisher: parsed.publisher } : {}),
    ...(typeof parsed.place === 'string' ? { place: parsed.place } : {}),
    ...(typeof parsed.volume === 'string' ? { volume: parsed.volume } : {}),
    ...(typeof parsed.issue === 'string' ? { issue: parsed.issue } : {}),
    ...(typeof parsed.pages === 'string' ? { pages: parsed.pages } : {}),
    ...(typeof parsed.edition === 'string' ? { edition: parsed.edition } : {}),
    ...(typeof parsed.series === 'string' ? { series: parsed.series } : {}),
    ...(typeof parsed.language === 'string' ? { language: parsed.language } : {}),
    ...(typeof parsed.pdf_path === 'string' ? { pdf_path: parsed.pdf_path } : {}),
  })
}

export function validateReferences(refs: Reference[], filePath: string): Reference[] {
  const ids = new Set<string>()
  const zoteroKeys = new Set<string>()
  const mdPaths = new Set<string>()

  for (const ref of refs) {
    if (ids.has(ref.id)) {
      throw new Error(`Duplicate reference id "${ref.id}" in ${filePath}`)
    }
    if (zoteroKeys.has(ref.zotero_key)) {
      throw new Error(`Duplicate zotero_key "${ref.zotero_key}" in ${filePath}`)
    }
    if (mdPaths.has(ref.md_path)) {
      throw new Error(`Duplicate md_path "${ref.md_path}" in ${filePath}`)
    }
    ids.add(ref.id)
    zoteroKeys.add(ref.zotero_key)
    mdPaths.add(ref.md_path)
  }
  return refs
}

export function readRefsText(filePath: string): string | null {
  try {
    if (!lstatSync(filePath).isFile()) {
      throw new Error(`Expected a regular refs.jsonl file at ${filePath}`)
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(filePath))
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return null
    }
    throw new Error(`Cannot read references at ${filePath}: ${errorMessage(error)}`, { cause: error })
  }
}

export function parseRefsContent(content: string, filePath: string): Reference[] {
  const refs: Reference[] = []
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    refs.push(parseReferenceLine(trimmed, i + 1, filePath))
  }
  return validateReferences(refs, filePath)
}

export function readRefsJsonl(filePath: string, options: { allowMissing: boolean }): Reference[] {
  const content = readRefsText(filePath)
  if (content === null) {
    if (options.allowMissing) return []
    throw new Error(`References index is missing at ${filePath}; synchronize the library first`)
  }
  return parseRefsContent(content, filePath)
}

function writeAtomicText(filePath: string, content: string, tempPrefix: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tempPath = join(dir, `.${tempPrefix}-${randomUUID()}.tmp`)
  const fd = openSync(tempPath, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, content, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tempPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      // Preserve primary write error.
    }
    throw error
  }
}

export function writeRefsJsonlAtomic(filePath: string, refs: Reference[]): void {
  const validated = validateReferences(refs.map(cleanReference), filePath)
  const content = validated.length > 0 ? validated.map((r) => JSON.stringify(r)).join('\n') + '\n' : ''
  writeAtomicText(filePath, content, 'refs')
}

export function withFileLock<T>(lockPath: string, fn: () => T): T {
  mkdirSync(dirname(lockPath), { recursive: true })
  let fd: number
  try {
    fd = openSync(lockPath, 'wx', 0o600)
  } catch (error) {
    if (hasCode(error, 'EEXIST')) {
      throw new Error(`File is locked at ${lockPath}`, { cause: error })
    }
    throw error
  }
  closeSync(fd)
  try {
    return fn()
  } finally {
    try {
      unlinkSync(lockPath)
    } catch {
      // Ignore cleanup failure after operation has completed.
    }
  }
}

export function readLocalState(statePath: string): LocalState {
  let content: string
  try {
    if (!lstatSync(statePath).isFile()) {
      throw new Error(`Expected a regular state file at ${statePath}`)
    }
    content = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(statePath))
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return { schemaVersion: 1, registeredProjects: [] }
    }
    throw new Error(`Cannot read paper state at ${statePath}: ${errorMessage(error)}`, { cause: error })
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error(`Malformed JSON in paper state at ${statePath}`)
  }
  if (!isRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.registeredProjects)) {
    throw new Error(`Invalid paper state schema at ${statePath}`)
  }
  for (const key of Object.keys(parsed)) {
    if (key !== 'schemaVersion' && key !== 'pdfBaseDir' && key !== 'zoteroDir' && key !== 'registeredProjects') {
      throw new Error(`Unexpected key "${key}" in paper state at ${statePath}`)
    }
  }
  if (parsed.pdfBaseDir !== undefined && typeof parsed.pdfBaseDir !== 'string') {
    throw new Error(`Invalid pdfBaseDir in paper state at ${statePath}`)
  }
  if (parsed.zoteroDir !== undefined && typeof parsed.zoteroDir !== 'string') {
    throw new Error(`Invalid zoteroDir in paper state at ${statePath}`)
  }

  const registeredProjects: string[] = []
  for (const entry of parsed.registeredProjects) {
    if (typeof entry !== 'string' || !isAbsolute(entry) || entry.includes('\0')) {
      throw new Error(`Invalid registeredProjects entry in paper state at ${statePath}`)
    }
    registeredProjects.push(resolve(entry))
  }

  return {
    schemaVersion: 1,
    ...(parsed.pdfBaseDir !== undefined ? { pdfBaseDir: parsed.pdfBaseDir } : {}),
    ...(parsed.zoteroDir !== undefined ? { zoteroDir: parsed.zoteroDir } : {}),
    registeredProjects: [...new Set(registeredProjects)],
  }
}

export function writeLocalStateAtomic(statePath: string, state: LocalState): void {
  const payload: LocalState = {
    schemaVersion: 1,
    ...(state.pdfBaseDir ? { pdfBaseDir: state.pdfBaseDir } : {}),
    ...(state.zoteroDir ? { zoteroDir: state.zoteroDir } : {}),
    registeredProjects: [...new Set(state.registeredProjects)],
  }
  writeAtomicText(statePath, JSON.stringify(payload, null, 2) + '\n', 'state')
}

export function resolveReferenceView(
  libraryDir: string,
  ref: Reference,
  state: LocalState,
  hasNote?: boolean,
): ReferenceView {
  const mdPath = join(libraryDir, ...ref.md_path.split('/'))
  let pdfPath: string | undefined
  if (ref.pdf_path) {
    if (ref.pdf_path.startsWith('storage:')) {
      if (state.zoteroDir) {
        const rest = ref.pdf_path.slice('storage:'.length)
        pdfPath = join(state.zoteroDir, 'storage', ...rest.split('/'))
      }
    } else if (state.pdfBaseDir) {
      pdfPath = join(state.pdfBaseDir, ...ref.pdf_path.split('/'))
    }
  }
  return {
    ...ref,
    mdPath,
    ...(pdfPath !== undefined ? { pdfPath } : {}),
    hasNote: hasNote ?? hasReadableNote(libraryDir, ref.id),
  }
}

function escapeBibtexChars(text: string): string {
  return text.replace(/(?<!\\)([&%_])/g, '\\$1')
}

function protectTitleSegment(segment: string): string {
  const escaped = escapeBibtexChars(segment)
  // Brace tokens containing an uppercase letter after index 0 (e.g. ESL-PSC, mRNA, DNA)
  // so BibTeX title-casing preserves their capitalization.
  return escaped.replace(/(\{[^{}]*\})|([A-Za-z0-9\\_-]+)/g, (full, braced: string | undefined, token: string | undefined) => {
    if (braced) return braced
    if (!token) return full
    const plain = token.replace(/\\_/g, '_')
    if (/^[A-Za-z0-9].*[A-Z]/.test(plain)) {
      return `{${token}}`
    }
    return token
  })
}

function formatBibtexTitle(title: string): string {
  return title
    .split(/(\$[^$]+\$)/g)
    .map((part) => {
      if (part.startsWith('$') && part.endsWith('$') && part.length >= 2) {
        return `{${part}}`
      }
      return protectTitleSegment(part)
    })
    .join('')
}

function formatBibtexPerson(author: ReferenceAuthor): string {
  const last = escapeBibtexChars(author.last.trim())
  const first = escapeBibtexChars(author.first.trim())
  if (last && first) return `${last}, ${first}`
  return last || first
}

function bibtexEntryType(itemType: string): 'article' | 'book' | 'inproceedings' | 'misc' {
  switch (itemType) {
    case 'journalArticle':
      return 'article'
    case 'book':
      return 'book'
    case 'conferencePaper':
      return 'inproceedings'
    default:
      return 'misc'
  }
}

export function formatBibtex(refs: Reference[]): string {
  if (refs.length === 0) return ''

  const entries = refs.map((ref) => {
    const entryType = bibtexEntryType(ref.item_type)
    const fields: Array<[string, string]> = []

    const primaryAuthors = ref.authors.filter((a) => a.role === 'author')
    const editors = ref.authors.filter((a) => a.role === 'editor')
    const people = primaryAuthors.length > 0 ? primaryAuthors : editors.length > 0 ? [] : ref.authors
    if (people.length > 0) {
      fields.push(['author', people.map(formatBibtexPerson).filter(Boolean).join(' and ')])
    } else if (editors.length > 0) {
      fields.push(['editor', editors.map(formatBibtexPerson).filter(Boolean).join(' and ')])
    }

    if (ref.title) {
      fields.push(['title', formatBibtexTitle(ref.title)])
    }

    if (ref.venue) {
      if (entryType === 'article') {
        fields.push(['journal', escapeBibtexChars(ref.venue)])
      } else if (entryType === 'inproceedings') {
        fields.push(['booktitle', escapeBibtexChars(ref.venue)])
      } else {
        fields.push(['howpublished', escapeBibtexChars(ref.venue)])
      }
    }

    if (ref.published.year > 0) {
      fields.push(['year', String(ref.published.year)])
      if (ref.published.month !== undefined && ref.published.month >= 1 && ref.published.month <= 12) {
        fields.push(['month', MONTH_BIB_NAMES[ref.published.month]])
      }
    }

    if (ref.volume) fields.push(['volume', escapeBibtexChars(ref.volume)])
    if (ref.issue) fields.push(['number', escapeBibtexChars(ref.issue)])
    if (ref.pages) fields.push(['pages', escapeBibtexChars(ref.pages)])
    if (ref.publisher) fields.push(['publisher', escapeBibtexChars(ref.publisher)])
    if (ref.place) fields.push(['address', escapeBibtexChars(ref.place)])
    if (ref.edition) fields.push(['edition', escapeBibtexChars(ref.edition)])
    if (ref.series) fields.push(['series', escapeBibtexChars(ref.series)])
    if (ref.doi) fields.push(['doi', ref.doi])
    if (ref.isbn) fields.push(['isbn', ref.isbn])
    if (ref.issn) fields.push(['issn', ref.issn])
    if (ref.arxiv_id) fields.push(['eprint', ref.arxiv_id])
    if (ref.url) fields.push(['url', ref.url])

    const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')
    return `@${entryType}{${ref.id},\n${body}\n}`
  })

  return entries.join('\n\n') + '\n'
}
