import { randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { isId, writeAtomicText } from './fs-utils.js'
import type {
  IdChange,
  ReadOptions,
  ReadResult,
  Reference,
  WriteNoteOptions,
  WriteNoteResult,
} from './types.js'
import { cleanDoi } from './zotero.js'

interface SourceLine {
  start: number
  end: number
}

export interface SourceBlock {
  startLine: number
  endLine: number
}

export interface Document {
  title: string
  text: string
  searchableText: string
  visibleRawLines: string[]
  lines: SourceLine[]
  blocks: SourceBlock[]
}

export interface DocumentSignals {
  title: string
  dois: string[]
  isbns: string[]
  yearHint?: number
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

export function checkReadableSource(root: string, relativePath: string): void {
  closeSync(openSource(root, relativePath))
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

export function discoverMarkdownFiles(libraryDir: string): string[] {
  checkSourceRoot(libraryDir)
  const directories = ['']
  const mdFiles: string[] = []

  for (let index = 0; index < directories.length; index++) {
    const directory = directories[index]
    const absoluteDirectory = join(libraryDir, directory)
    try {
      if (!lstatSync(absoluteDirectory).isDirectory() || realpathSync(absoluteDirectory) !== absoluteDirectory) {
        throw new Error('Directory changed during discovery')
      }

      for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const relPath = directory ? `${directory}/${entry.name}` : entry.name
        if (entry.isSymbolicLink()) {
          throw new Error(`Symbolic link is not allowed in paper library: ${relPath}`)
        }
        if (directory === '' && entry.name.toLowerCase() === 'notes' && entry.isDirectory()) {
          continue
        }
        if (entry.isDirectory()) {
          directories.push(relPath)
        } else if (entry.isFile() && relPath.toLowerCase().endsWith('.md')) {
          mdFiles.push(relPath)
        }
      }
    } catch (error) {
      throw new Error(`Cannot discover markdown files in ${absoluteDirectory}: ${message(error)}`, { cause: error })
    }
  }

  for (const relPath of [...directories, ...mdFiles]) {
    const absolutePath = join(libraryDir, relPath)
    try {
      const stat = lstatSync(absolutePath)
      const expectedKind = mdFiles.includes(relPath) ? stat.isFile() : stat.isDirectory()
      if (!expectedKind || realpathSync(absolutePath) !== absolutePath) {
        throw new Error('Source path changed')
      }
    } catch (error) {
      throw new Error(`Cannot complete markdown discovery at ${absolutePath}: ${message(error)}`, { cause: error })
    }
  }

  return mdFiles.sort()
}

export function slugifyStem(name: string): string {
  return name
    .replace(/\.(?:md|pdf)$/i, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/[\s-]+/g, '-')
}

export function normalizeTitle(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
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
): Pick<Document, 'title' | 'blocks' | 'searchableText' | 'visibleRawLines'> {
  let title: string | undefined
  let fence: string | undefined
  let inComment = false
  let blockStart = 0
  const blocks: SourceBlock[] = []
  const searchableLines: string[] = []
  const visibleRawLines: string[] = []

  function finishBlock(endLine: number): void {
    if (blockStart) blocks.push({ startLine: blockStart, endLine })
    blockStart = 0
  }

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
        finishBlock(number)
      }
      continue
    }
    if (fenceMatch) {
      finishBlock(number - 1)
      fence = fenceMatch[1]
      blockStart = number
      continue
    }
    if (!content.trim()) {
      finishBlock(number - 1)
      continue
    }

    const heading = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/.exec(content)
    if (heading) {
      finishBlock(number - 1)
      blockStart = number
      finishBlock(number)
      if (title === undefined && heading[1] === '#') {
        title = (heading[2] ?? '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim()
      }
      continue
    }
    if (blockStart && /^ {0,3}=+[ \t]*$/.test(content)) {
      if (title === undefined) {
        title = searchableLines.slice(blockStart - 1, index).join(' ').trim().replace(/\s+/g, ' ')
      }
      finishBlock(number)
      continue
    }
    if (!blockStart) blockStart = number
  }

  finishBlock(lines.length)
  const searchableText = searchableLines
    .map((line, index) => line + text.slice(lines[index].end, lines[index + 1]?.start ?? text.length))
    .join('')
  return {
    title: title || basename(relativePath).slice(0, -3),
    blocks,
    searchableText,
    visibleRawLines,
  }
}

export function loadDocument(root: string, relativePath: string): Document {
  const text = readSource(root, relativePath)
  const lines = sourceLines(text)
  return { text, lines, ...parseMarkdown(text, lines, relativePath) }
}

export function extractDocumentSignals(libraryDir: string, mdPath: string): DocumentSignals {
  const doc = loadDocument(libraryDir, mdPath)
  const headLines = doc.visibleRawLines.slice(0, 120)
  const dois: string[] = []
  const seenDois = new Set<string>()
  const isbns: string[] = []
  const seenIsbns = new Set<string>()
  let yearHint: number | undefined

  for (const line of headLines) {
    for (const match of line.matchAll(/10\.\d{4,9}\/[^\s<>"'`\])},;]+/gi)) {
      const cleaned = cleanDoi(match[0].replace(/[.,;:]+$/, ''))
      const lower = cleaned.toLowerCase()
      if (cleaned && !seenDois.has(lower)) {
        seenDois.add(lower)
        dois.push(cleaned)
      }
    }
    for (const match of line.matchAll(/\bISBN(?:-1[03])?\s*:?\s*([0-9][0-9X-]{8,15}[0-9X])\b/gi)) {
      const normalized = match[1].replace(/[-\s]/g, '').toUpperCase()
      if ((normalized.length === 10 || normalized.length === 13) && !seenIsbns.has(normalized)) {
        seenIsbns.add(normalized)
        isbns.push(normalized)
      }
    }
    if (yearHint === undefined) {
      const yearMatch = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(line)
      if (yearMatch) {
        yearHint = Number(yearMatch[1])
      }
    }
  }

  return {
    title: doc.title,
    dois,
    isbns,
    ...(yearHint !== undefined ? { yearHint } : {}),
  }
}

export function noteRelativePath(id: string): string {
  return `notes/${id}.md`
}

export function inspectNotesDir(libraryDir: string): boolean {
  const notesDir = join(libraryDir, 'notes')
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
  if (!inspectNotesDir(libraryDir)) {
    return { exists: false }
  }
  const notePath = join(libraryDir, 'notes', `${id}.md`)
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

export function planNoteRenames(libraryDir: string, idChanges: IdChange[]): Array<{ oldId: string; newId: string }> {
  inspectNotesDir(libraryDir)
  const renames: Array<{ oldId: string; newId: string }> = []
  for (const change of idChanges) {
    if (inspectNoteFile(libraryDir, change.oldId).exists) {
      renames.push({ oldId: change.oldId, newId: change.newId })
    }
  }
  const movingOldIds = new Set(renames.map((r) => r.oldId))
  for (const { oldId, newId } of renames) {
    const dest = inspectNoteFile(libraryDir, newId)
    if (dest.exists && !movingOldIds.has(newId)) {
      throw new Error(
        `Paper sync failed: cannot rename note ${noteRelativePath(oldId)} to ${noteRelativePath(newId)} because destination note already exists`,
      )
    }
  }
  return renames
}

export function applyNoteRenames(libraryDir: string, renames: Array<{ oldId: string; newId: string }>): void {
  if (renames.length === 0) return
  const notesDir = join(libraryDir, 'notes')
  const staged: Array<{ oldPath: string; tempPath: string; newPath: string }> = []
  try {
    for (const { oldId, newId } of renames) {
      const oldPath = join(notesDir, `${oldId}.md`)
      const tempPath = join(notesDir, `.note-rename-${randomUUID()}.tmp`)
      const newPath = join(notesDir, `${newId}.md`)
      renameSync(oldPath, tempPath)
      staged.push({ oldPath, tempPath, newPath })
    }
    for (const item of staged) {
      renameSync(item.tempPath, item.newPath)
    }
  } catch (error) {
    for (const item of staged) {
      try {
        if (existsSync(item.tempPath) && !existsSync(item.oldPath)) {
          renameSync(item.tempPath, item.oldPath)
        }
      } catch {
        // Preserve primary rename error.
      }
    }
    throw error
  }
}

export function writeNoteDocument(
  libraryDir: string,
  id: string,
  rawContent: string,
  options: WriteNoteOptions = {},
): WriteNoteResult {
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

  const notesDir = join(libraryDir, 'notes')
  if (!inspectNotesDir(libraryDir)) {
    mkdirSync(notesDir, { recursive: true })
    inspectNotesDir(libraryDir)
  }

  const notePath = join(notesDir, `${id}.md`)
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

export function readMarkdownRange(libraryDir: string, ref: Reference, options: ReadOptions = {}): ReadResult {
  const useNotes = Boolean(options.notes)
  let doc: Document
  let startLine: number
  let endLine: number
  let maxChars: number
  let longLineLabel: string

  if (useNotes) {
    if (!inspectNoteFile(libraryDir, ref.id).exists) {
      throw new Error(`Paper ${ref.id} does not have a summary note`)
    }
    doc = loadDocument(libraryDir, noteRelativePath(ref.id))
    startLine = options.startLine ?? 1
    endLine = options.endLine ?? Math.max(1, doc.lines.length)
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) {
      throw new Error('Summary note read range must use positive, inclusive line numbers')
    }
    maxChars = MAX_NOTE_READ_CHARS
    longLineLabel = 'Summary note'
  } else {
    startLine = options.startLine ?? 1
    endLine = options.endLine ?? Math.min(startLine + MAX_READ_LINES - 1, Number.MAX_SAFE_INTEGER)
    if (
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      startLine < 1 ||
      endLine < startLine ||
      endLine - startLine >= MAX_READ_LINES
    ) {
      throw new Error(`Paper read range must contain 1–${MAX_READ_LINES} lines using positive, inclusive line numbers`)
    }
    doc = loadDocument(libraryDir, ref.md_path)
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
      throw new Error(`${longLineLabel} ${ref.id} line ${returnedEnd + 1} exceeds the ${maxChars}-character output limit`)
    }
    if (line.end - start > maxChars) break
    returnedEnd++
  }

  return {
    id: ref.id,
    source: useNotes ? 'notes' : 'paper',
    md_path: ref.md_path,
    mdPath: join(libraryDir, ...ref.md_path.split('/')),
    title: ref.title || title,
    text: returnedEnd >= startLine ? text.slice(start, lines[returnedEnd - 1].end) : '',
    startLine,
    endLine: returnedEnd,
    nextLine: returnedEnd < lines.length ? returnedEnd + 1 : null,
  }
}
