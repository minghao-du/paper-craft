import { createHash } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { isId, writeAtomicText } from './fs-utils.js'
import type { PaperSection, PaperOutline, ReadOptions, ReadResult, Reference, WriteNoteOptions, WriteNoteResult } from './types.js'

interface SourceLine {
  start: number
  end: number
}

interface Heading {
  startLine: number
  depth: number
  label: string
}

export interface Document {
  title: string
  text: string
  searchableText: string
  visibleRawLines: string[]
  lines: SourceLine[]
  headings: Heading[]
}

export const MAX_READ_LINES = 200
export const MAX_READ_CHARS = 12_000
export const MAX_NOTE_READ_CHARS = 64_000

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function checkSourceRoot(root: string): void {
  try {
    if (realpathSync(root) !== root || !lstatSync(root).isDirectory()) {
      throw new Error('Expected the bound paper library directory')
    }
    accessSync(root, constants.R_OK | constants.X_OK)
  } catch (error) {
    throw new Error(`Cannot access paper library directory ${root}: ${message(error)}`, { cause: error })
  }
}

function openSource(root: string, relativePath: string): number {
  const path = join(root, relativePath)
  try {
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) {
      throw new Error('Expected a regular paper file without symbolic links')
    }
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw new Error('Expected a regular paper file')
      return fd
    } catch (error) {
      closeSync(fd)
      throw error
    }
  } catch (error) {
    throw new Error(`Cannot open paper source ${path}: ${message(error)}`, { cause: error })
  }
}

export function readSource(root: string, relativePath: string): string {
  const fd = openSource(root, relativePath)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fd))
  } catch (error) {
    throw new Error(`Cannot read paper source ${join(root, relativePath)}: ${message(error)}`, { cause: error })
  } finally {
    closeSync(fd)
  }
}

function sourceLines(text: string): SourceLine[] {
  const lines: SourceLine[] = []
  let start = 0
  for (const match of text.matchAll(/\r\n|\n|\r/g)) {
    lines.push({ start, end: match.index })
    start = match.index + match[0].length
  }
  if (start < text.length) lines.push({ start, end: text.length })
  return lines
}

function maskLinkMetadata(line: string): string {
  if (/^ {0,3}\[(?!\^)(?:\\.|[^\]\\])+\]:[ \t]*\S/.test(line)) return ' '.repeat(line.length)

  let visible = ''
  let start = 0
  let brackets = 0
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '\\') {
      index++
    } else if (line[index] === '[') {
      brackets++
    } else if (line[index] === ']' && brackets > 0) {
      brackets--
      if (line[index + 1] !== '(') continue
      const end = linkEnd(line, index + 2)
      if (end === -1) continue
      visible += line.slice(start, index + 1) + ' '.repeat(end - index)
      start = end + 1
      index = end
    }
  }
  return visible + line.slice(start)
}

function linkEnd(line: string, start: number): number {
  let parentheses = 1
  let closingQuote = ''
  for (let index = start; index < line.length; index++) {
    const character = line[index]
    if (character === '\\') {
      index++
    } else if (closingQuote) {
      if (character === closingQuote) closingQuote = ''
    } else if (character === '<' && !line.slice(start, index).trim()) {
      closingQuote = '>'
    } else if ((character === '"' || character === "'") && /\s/.test(line[index - 1])) {
      closingQuote = character
    } else if (character === '(') {
      parentheses++
    } else if (character === ')' && --parentheses === 0) {
      return index
    }
  }
  return -1
}

function parseMarkdown(
  text: string,
  lines: SourceLine[],
  relativePath: string,
): Pick<Document, 'title' | 'headings' | 'searchableText' | 'visibleRawLines'> {
  let title: string | undefined
  let fence: string | undefined
  let inComment = false
  let blockStart = 0
  const headings: Heading[] = []
  const searchableLines: string[] = []
  const visibleRawLines: string[] = []

  for (const [index, line] of lines.entries()) {
    const number = index + 1
    const original = text.slice(line.start, line.end)
    const fenceMatch = inComment ? null : /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(original.replace(/^\uFEFF/, ''))
    let content = original
    if (!fence && !fenceMatch) {
      let position = 0
      let visible = ''
      while (position < original.length) {
        const start = inComment ? position : original.indexOf('<!--', position)
        if (start === -1) break
        const end = original.indexOf('-->', inComment ? start : start + 4)
        const stop = end === -1 ? original.length : end + 3
        visible += original.slice(position, start) + ' '.repeat(stop - start)
        position = stop
        inComment = end === -1
      }
      content = visible + original.slice(position)
    }
    const searchable = fence || fenceMatch ? original : maskLinkMetadata(content)
    searchableLines.push(searchable)
    if (!fence && !fenceMatch) {
      visibleRawLines.push(content)
    }
    content = searchable.replace(/^\uFEFF/, '')
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length &&
        !fenceMatch[2].trim()
      ) {
        fence = undefined
      }
      continue
    }
    if (fenceMatch) {
      blockStart = 0
      fence = fenceMatch[1]
      continue
    }
    if (!content.trim()) {
      blockStart = 0
      continue
    }

    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(content)
    if (heading) {
      const depth = heading[1].length
      const label = (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim()
      headings.push({ startLine: number, depth, label })
      if (depth === 1) title ??= label
      blockStart = 0
      continue
    }
    const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(content)
    if (underline && blockStart) {
      const depth = underline[1][0] === '=' ? 1 : 2
      const label = searchableLines.slice(blockStart - 1, index).join(' ').trim().replace(/\s+/g, ' ')
      headings.push({ startLine: blockStart, depth, label })
      if (depth === 1) title ??= label
      blockStart = 0
      continue
    }
    if (!blockStart) blockStart = number
  }

  const searchableText = searchableLines
    .map((line, index) => line + text.slice(lines[index].end, lines[index + 1]?.start ?? text.length))
    .join('')
  return {
    title: title || basename(relativePath).slice(0, -3),
    headings,
    searchableText,
    visibleRawLines,
  }
}

export function loadDocument(root: string, relativePath: string): Document {
  const text = readSource(root, relativePath)
  const lines = sourceLines(text)
  return { text, lines, ...parseMarkdown(text, lines, relativePath) }
}

// Bump when heading interpretation or section boundaries change.
export const PARSER_VERSION = 1

export class StaleIndexError extends Error {}

export function markdownContentHash(text: string): string {
  return 'sha256:' + createHash('sha256').update(text).digest('hex')
}

function versionFor(contentHash: string): string {
  return markdownContentHash(PARSER_VERSION + ':' + contentHash)
}

function sourceSections(doc: Document): PaperSection[] {
  const sections: PaperSection[] = []
  const stack: { depth: number; section: PaperSection }[] = []
  const count = doc.lines.length
  const preambleEnd = doc.headings.length ? doc.headings[0].startLine - 1 : count
  if (preambleEnd && doc.searchableText.slice(0, doc.lines[preambleEnd - 1].end).trim()) {
    sections.push({
      sectionId: 's0',
      parentId: null,
      sectionPath: [],
      startLine: 1,
      ownEndLine: preambleEnd,
      endLine: preambleEnd,
    })
  }

  for (const [index, heading] of doc.headings.entries()) {
    const { depth, label, startLine } = heading
    while (stack.length && stack[stack.length - 1].depth >= depth) {
      stack.pop()!.section.endLine = startLine - 1
    }
    const parent = stack.at(-1)?.section
    const section: PaperSection = {
      sectionId: 's' + (index + 1),
      parentId: parent?.sectionId ?? null,
      sectionPath: [...(parent?.sectionPath ?? []), label],
      startLine,
      ownEndLine: (doc.headings[index + 1]?.startLine ?? count + 1) - 1,
      endLine: count,
    }
    sections.push(section)
    stack.push({ depth, section })
  }
  return sections
}

export function describeDocument(doc: Document) {
  const contentHash = markdownContentHash(doc.text)
  return { contentHash, documentVersion: versionFor(contentHash), sections: sourceSections(doc) }
}

function primaryPath(ref: Reference): string {
  if (!ref.md_path) throw new Error(`Paper ${ref.id} has no Markdown. Import or parse the primary text first.`)
  return ref.md_path
}

export function outlineMarkdown(root: string, ref: Reference): PaperOutline {
  const path = primaryPath(ref)
  return { id: ref.id, md_path: path, ...describeDocument(loadDocument(root, path)) }
}

export function noteRelativePath(id: string): string {
  return `files/${id}/notes.md`
}

export function inspectNotesDir(libraryDir: string, id: string): boolean {
  const filesDir = join(libraryDir, 'files')
  if (lstatSync(filesDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Invalid files directory')
  const notesDir = join(libraryDir, 'files', id)
  let stat
  try {
    stat = lstatSync(notesDir)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false
    throw new Error(`Cannot inspect notes directory ${notesDir}: ${message(error)}`, { cause: error })
  }
  if (stat.isSymbolicLink() || !stat.isDirectory() || realpathSync(notesDir) !== notesDir) {
    throw new Error(`Invalid notes directory ${notesDir}: expected a regular directory without symbolic links`)
  }
  return true
}

export function inspectNoteFile(
  libraryDir: string,
  id: string,
): { exists: false } | { exists: true; mtimeMs: number; size: number } {
  if (!inspectNotesDir(libraryDir, id)) {
    return { exists: false }
  }
  const notePath = join(libraryDir, noteRelativePath(id))
  let stat
  try {
    stat = lstatSync(notePath)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return { exists: false }
    throw new Error(`Cannot inspect summary note ${notePath}: ${message(error)}`, { cause: error })
  }
  if (stat.isSymbolicLink() || !stat.isFile() || realpathSync(notePath) !== notePath) {
    throw new Error(`Invalid summary note ${notePath}: expected a regular file without symbolic links`)
  }
  return { exists: true, mtimeMs: stat.mtimeMs, size: stat.size }
}

export function hasReadableNote(libraryDir: string, id: string): boolean {
  try {
    lstatSync(libraryDir)
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false
    throw error
  }
  return inspectNoteFile(libraryDir, id).exists
}

export function loadCleanNoteText(libraryDir: string, id: string): string {
  const doc = loadDocument(libraryDir, noteRelativePath(id))
  return doc.searchableText.replace(/\s+/g, ' ').trim()
}

export function prepareNote(
  libraryDir: string,
  id: string,
  rawContent: string,
  options: WriteNoteOptions = {},
): () => WriteNoteResult {
  checkSourceRoot(libraryDir)
  if (!isId(id)) {
    throw new Error(`Invalid paper ID: ${id}`)
  }
  if (typeof rawContent !== 'string' || rawContent.includes('\0') || LONE_SURROGATE_RE.test(rawContent)) {
    throw new Error('Summary note content must be valid UTF-8 text without NUL bytes')
  }

  const normalized = rawContent.replace(/\r\n|\r/g, '\n')
  if (normalized.trim().length === 0) {
    throw new Error('Summary note content must not be empty')
  }
  const finalContent = normalized.endsWith('\n') ? normalized : `${normalized}\n`
  const lineSpans = sourceLines(finalContent)
  if (lineSpans.some((l) => l.end - l.start > MAX_NOTE_READ_CHARS)) {
    throw new Error(`Summary note ${id} has a single line exceeding the ${MAX_NOTE_READ_CHARS}-character limit`)
  }

  const existing = inspectNoteFile(libraryDir, id)
  if (existing.exists && !options.overwrite) {
    throw new Error(
      `Summary note already exists for paper ${id} (${noteRelativePath(id)}); pass overwrite to replace it`,
    )
  }

  const notesDir = join(libraryDir, 'files', id)
  if (!inspectNotesDir(libraryDir, id)) {
    mkdirSync(notesDir, { recursive: true })
    inspectNotesDir(libraryDir, id)
  }

  const notePath = join(notesDir, 'notes.md')
  return () => {
    writeAtomicText(notePath, finalContent, 'note')
    return {
      id,
      note_path: noteRelativePath(id),
      notePath,
      overwritten: existing.exists,
      lines: lineSpans.length,
      chars: finalContent.length,
    }
  }
}

export function readMarkdownRange(libraryDir: string, ref: Reference, options: ReadOptions = {}): ReadResult {
  const useNotes = Boolean(options.notes)
  const path = useNotes ? noteRelativePath(ref.id) : primaryPath(ref)
  if (useNotes) {
    if (options.section !== undefined || options.documentVersion !== undefined) {
      throw new Error('Section navigation requires primary Markdown')
    }
    if (!inspectNoteFile(libraryDir, ref.id).exists) {
      throw new Error(`Paper ${ref.id} does not have a summary note`)
    }
  }
  const doc = loadDocument(libraryDir, path)
  const contentHash = markdownContentHash(doc.text)
  if (options.expectedHash !== undefined && options.expectedHash !== contentHash) {
    throw new StaleIndexError('Source content changed. Recheck the original evidence.')
  }
  if (options.documentVersion !== undefined && options.documentVersion !== versionFor(contentHash)) {
    throw new StaleIndexError('Stale document version. Request a fresh outline before reading.')
  }
  let section: PaperSection | undefined
  if (options.section !== undefined) {
    if (options.documentVersion === undefined) throw new Error('Section reads require a document version')
    section = sourceSections(doc).find((candidate) => candidate.sectionId === options.section)
    if (!section) throw new Error(`Unknown section: ${options.section}`)
  }
  let startLine: number
  let endLine: number
  let maxChars: number
  let longLineLabel: string

  if (useNotes) {
    startLine = options.startLine ?? 1
    endLine = options.endLine ?? Math.max(1, doc.lines.length)
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
      throw new Error('Summary note read range must use positive, inclusive line numbers')
    }
    maxChars = MAX_NOTE_READ_CHARS
    longLineLabel = 'Summary note'
  } else {
    startLine = options.startLine ?? section?.startLine ?? 1
    endLine = options.endLine ?? Math.min(startLine + MAX_READ_LINES - 1, section?.endLine ?? Number.MAX_SAFE_INTEGER)
    if (section && (startLine < section.startLine || startLine > section.endLine || endLine > section.endLine)) {
      throw new Error('Requested lines are outside the section')
    }
    if (
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine ||
      endLine - startLine >= MAX_READ_LINES
    ) {
      throw new Error(`Paper read range must contain 1–${MAX_READ_LINES} lines using positive, inclusive line numbers`)
    }
    maxChars = MAX_READ_CHARS
    longLineLabel = 'Paper'
  }

  const { title, text, lines } = doc
  if (startLine > Math.max(1, lines.length)) {
    throw new Error(`Line ${startLine} is past the end of paper ${ref.id} (${lines.length} lines)`)
  }

  let returnedEnd = startLine - 1
  const start = lines[startLine - 1]?.start ?? 0
  while (returnedEnd < Math.min(endLine, lines.length)) {
    const line = lines[returnedEnd]
    if (line.end - line.start > maxChars) {
      throw new Error(
        `${longLineLabel} ${ref.id} line ${returnedEnd + 1} exceeds the ${maxChars}-character output limit`,
      )
    }
    if (line.end - start > maxChars) break
    returnedEnd++
  }

  return {
    id: ref.id,
    source: useNotes ? 'notes' : 'paper',
    md_path: path,
    mdPath: join(libraryDir, path),
    contentHash,
    title: ref.title || title,
    text: returnedEnd >= startLine ? text.slice(start, lines[returnedEnd - 1].end) : '',
    startLine,
    endLine: returnedEnd,
    nextLine: returnedEnd < (section?.endLine ?? lines.length) ? returnedEnd + 1 : null,
  }
}
