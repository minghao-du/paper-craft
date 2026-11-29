import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import type { PaperExcerpt, ReadRange, ReadResult, Reference } from './types.js'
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

export interface ScoredBlocks {
  excerpts: PaperExcerpt[]
  score: number
  titleScore: number
  omittedMatches: boolean
}

export const MAX_READ_LINES = 200
export const MAX_READ_CHARS = 12_000
export const MAX_EXCERPTS = 3
export const MAX_EXCERPT_CHARS = 1000
export const MAX_SEARCH_CHARS = 12_000
export const MAX_DIAGNOSTICS = 10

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

export function readMarkdownRange(libraryDir: string, ref: Reference, range: ReadRange): ReadResult {
  const startLine = range.startLine ?? 1
  const endLine = range.endLine ?? Math.min(startLine + MAX_READ_LINES - 1, Number.MAX_SAFE_INTEGER)
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine - startLine >= MAX_READ_LINES
  ) {
    throw new Error(`Paper read range must contain 1–${MAX_READ_LINES} lines using positive, inclusive line numbers`)
  }

  const { title, text, lines } = loadDocument(libraryDir, ref.md_path)
  if (startLine > Math.max(1, lines.length)) {
    throw new Error(`Line ${startLine} is past the end of paper ${ref.id} (${lines.length} lines)`)
  }

  let returnedEnd = startLine - 1
  const start = lines[startLine - 1]?.start ?? 0
  while (returnedEnd < Math.min(endLine, lines.length)) {
    const line = lines[returnedEnd]
    if (line.end - line.start > MAX_READ_CHARS) {
      throw new Error(`Paper ${ref.id} line ${returnedEnd + 1} exceeds the ${MAX_READ_CHARS}-character output limit`)
    }
    if (line.end - start > MAX_READ_CHARS) break
    returnedEnd++
  }

  return {
    id: ref.id,
    md_path: ref.md_path,
    mdPath: join(libraryDir, ref.md_path),
    title: ref.title || title,
    text: returnedEnd >= startLine ? text.slice(start, lines[returnedEnd - 1].end) : '',
    startLine,
    endLine: returnedEnd,
    nextLine: returnedEnd < lines.length ? returnedEnd + 1 : null,
  }
}

interface BlockMatch {
  block: SourceBlock
  score: number
  matchOffset: number
}

function sourceOffset(text: string, foldedOffset: number): number {
  if (text.length === text.toLowerCase().length) return foldedOffset
  // Case conversion can expand characters such as İ. Map the folded offset back to the source.
  let consumed = 0
  let offset = 0
  for (const character of text) {
    consumed += character.toLowerCase().length
    if (consumed > foldedOffset) return offset
    offset += character.length
  }
  return offset
}

function lineAt(document: Document, offset: number, block: SourceBlock): number {
  let first = block.startLine
  let last = block.endLine
  while (first < last) {
    const middle = Math.ceil((first + last) / 2)
    if (document.lines[middle - 1].start <= offset) first = middle
    else last = middle - 1
  }
  return first
}

function buildExcerpt(document: Document, match: BlockMatch): PaperExcerpt {
  const { block, matchOffset } = match
  const blockStart = document.lines[block.startLine - 1].start
  const blockEnd = document.lines[block.endLine - 1].end
  const truncated = blockEnd - blockStart > MAX_EXCERPT_CHARS
  let start = blockStart
  let end = blockEnd
  if (truncated) {
    start = Math.min(
      blockEnd - MAX_EXCERPT_CHARS,
      Math.max(blockStart, blockStart + matchOffset - Math.floor(MAX_EXCERPT_CHARS / 3)),
    )
    end = start + MAX_EXCERPT_CHARS
    // Keep complete Unicode characters at both excerpt boundaries.
    if (/[\uDC00-\uDFFF]/.test(document.text[start])) start++
    if (/[\uD800-\uDBFF]/.test(document.text[end - 1])) end--
  }
  return {
    text: document.text.slice(start, end),
    startLine: lineAt(document, start, block),
    endLine: lineAt(document, end - 1, block),
    truncated,
  }
}

export function scoreDocumentBlocks(document: Document, terms: string[]): ScoredBlocks | undefined {
  const matches: BlockMatch[] = []
  for (const block of document.blocks) {
    const start = document.lines[block.startLine - 1].start
    const end = document.lines[block.endLine - 1].end
    const text = document.searchableText.slice(start, end)
    const folded = text.toLowerCase()
    let score = 0
    let firstMatch = Infinity
    for (const term of terms) {
      const position = folded.indexOf(term)
      if (position !== -1) {
        score++
        firstMatch = Math.min(firstMatch, position)
      }
    }
    if (score) matches.push({ block, score, matchOffset: sourceOffset(text, firstMatch) })
  }
  if (!matches.length) return undefined

  matches.sort((left, right) => right.score - left.score || left.block.startLine - right.block.startLine)
  const title = document.title.toLowerCase()
  return {
    excerpts: matches.slice(0, MAX_EXCERPTS).map((match) => buildExcerpt(document, match)),
    score: matches[0].score,
    titleScore: terms.filter((term) => title.includes(term)).length,
    omittedMatches: matches.length > MAX_EXCERPTS,
  }
}
