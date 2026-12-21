import { withLibraryLock } from '../../search-query/src/library-lock.js'
import { commitIndexed } from './catalog-index.js'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { canonicalPath, cleanDoi, containsPath, isId, validCitationKey, writeAtomicText } from './fs-utils.js'
import type { DocumentInput, PaperMetadata, Reference, SourceRef } from './types.js'

export const emptyMetadata: PaperMetadata = {
  citationKey: null,
  item_type: null,
  doi: null,
  isbn: null,
  issn: null,
  pmid: null,
  pmcid: null,
  arxiv_id: null,
  url: null,
  title: null,
  authors: null,
  published: null,
  venue: null,
  journal_abbreviation: null,
  publisher: null,
  place: null,
  volume: null,
  issue: null,
  pages: null,
  edition: null,
  series: null,
  language: null,
  abstract: null,
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function validateMetadata(fields: Partial<PaperMetadata>): void {
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(emptyMetadata, key)) throw new Error(`Unknown metadata field: ${key}`)
    if (value === null) continue
    if (key === 'authors') {
      if (
        Array.isArray(value) &&
        value.every(
          (a) =>
            typeof a.first === 'string' &&
            typeof a.last === 'string' &&
            (text(a.first) || text(a.last)) &&
            text(a.role),
        )
      )
        continue
    } else if (key === 'published') {
      const date = fields.published!
      if (
        Number.isInteger(date.year) &&
        date.year > 0 &&
        (date.month === undefined || (Number.isInteger(date.month) && date.month >= 1 && date.month <= 12)) &&
        (date.day === undefined || (date.month && Number.isInteger(date.day) && date.day >= 1 && date.day <= 31))
      )
        continue
    } else if (text(value)) continue
    throw new Error(`Invalid metadata field: ${key}`)
  }
}

export function sourceKey(source: SourceRef): string {
  if (!text(source.type) || !text(source.id) || (source.library !== undefined && !text(source.library))) {
    throw new Error('Invalid external source')
  }
  return JSON.stringify([source.type, source.library, source.id])
}

export function resolveId(refs: Reference[], id: string): Reference | undefined {
  return refs.find((ref) => ref.id === id || ref.aliases.includes(id))
}

function validateCatalog(root: string, refs: Reference[]): void {
  const seen = new Set<string>()
  function unique(key: string) {
    if (seen.has(key)) throw new Error(`Duplicate catalog identity: ${key}`)
    seen.add(key)
  }
  for (const ref of refs) {
    const { id, aliases, sources, attachments, md_path, pdf_path, external_pdf, external_pdfs, ...metadata } = ref
    if (
      !Array.isArray(aliases) ||
      !Array.isArray(sources) ||
      !Array.isArray(attachments) ||
      (external_pdf !== undefined && external_pdf !== null &&
        (typeof external_pdf !== 'object' || external_pdf.provider !== 'zotero')) ||
      (external_pdfs !== undefined && !Array.isArray(external_pdfs)) ||
      !Object.keys(emptyMetadata).every((key) => Object.hasOwn(metadata, key))
    ) {
      throw new Error('Invalid paper record in refs.jsonl')
    }
    validateMetadata(metadata)
    for (const key of [id, ...aliases]) {
      if (!isId(key)) throw new Error('Invalid paper ID')
      unique('id:' + key)
    }
    if (ref.citationKey) {
      if (!validCitationKey(ref.citationKey)) throw new Error('Invalid citation key')
      unique('citation:' + ref.citationKey)
    }
    if (ref.arxiv_id) unique('arxiv:' + ref.arxiv_id)
    if (ref.doi) unique('doi:' + cleanDoi(ref.doi).toLowerCase())
    for (const source of sources) unique('source:' + sourceKey(source))
    for (const path of [...attachments, md_path, pdf_path]) {
      if (path === null) continue
      if (
        !text(path) ||
        normalize(path) !== path ||
        ![id, ...aliases].some((owner) => path.startsWith('files/' + owner + '/')) ||
        canonicalPath(join(root, path)) !== join(root, path)
      ) {
        throw new Error('Unsafe paper document path')
      }
    }
  }
}

export function readCatalog(libraryDir: string): Reference[] {
  const root = canonicalPath(libraryDir)
  const path = join(root, 'refs.jsonl')
  if (!existsSync(path)) return []
  if (lstatSync(path).isSymbolicLink()) throw new Error('Unsafe refs.jsonl link')
  const refs = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Reference)
  validateCatalog(root, refs)
  return refs
}

export function digest(path: string): string {
  if (!lstatSync(path).isFile()) throw new Error(`Expected regular file: ${path}`)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(65536)
  const fd = openSync(path, 'r')
  try {
    for (;;) {
      const count = readSync(fd, buffer)
      if (!count) break
      hash.update(buffer.subarray(0, count))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

export type CopyDocument = (doc: DocumentInput, destination: string) => void

// New files are exclusively created before atomically publishing the catalog. Never
// overwrite files referenced by earlier snapshots, even during a merge.
export function mutate<T extends { id?: string }>(
  libraryDir: string,
  operation: (refs: Reference[], copy: CopyDocument) => T,
): T & { indexWarning?: string } {
  const root = canonicalPath(libraryDir)
  const path = join(root, 'refs.jsonl')
  return withLibraryLock(root, () => {
    const refs = readCatalog(root)
    const before = JSON.stringify(refs)
    const previous = refs.map((ref) => ref.id)
    const created: string[] = []
    function copyFile(src: string, dest: string) {
      if (!containsPath(root, dest) || canonicalPath(dest) !== dest || !lstatSync(src).isFile()) {
        throw new Error('Unsafe document copy')
      }
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(src, dest, constants.COPYFILE_EXCL)
      created.push(dest)
    }
    try {
      const result = operation(refs, (doc, destination) => {
        const dest = join(root, destination)
        copyFile(doc.path, dest)
        if (doc.kind !== 'markdown') return
        const base = canonicalPath(dirname(doc.path))
        const assets = new Set<string>()
        for (const match of readFileSync(dest, 'utf8').matchAll(
          /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))|<img\b[^>]*?\bsrc=["']([^"']+)["']/gi,
        )) {
          const url = match[1] ?? match[2] ?? match[3]
          if (/^(?:[a-z]+:|\/\/|#)/i.test(url)) continue
          const asset = decodeURIComponent(url.split(/[?#]/)[0])
          const src = resolve(base, asset)
          if (
            /^(?:notes\.md|paper\.pdf|attachments)(?:\/|$)/i.test(relative(base, src)) ||
            /(^|\/)(?:\.|_ignore(?:\/|$))/.test(relative(base, src)) ||
            isAbsolute(asset) ||
            !containsPath(base, src) ||
            canonicalPath(src) !== src
          )
            throw new Error('Unsafe Markdown asset')
          assets.add(src)
        }
        for (const src of assets) copyFile(src, join(dirname(dest), relative(base, src)))
      })
      if (JSON.stringify(refs) !== before) {
        validateCatalog(root, refs)
        const changed = refs.find((ref) => ref.id === result.id)!
        const removed = previous.filter((id) => changed.aliases.includes(id))
        return commitIndexed(root, changed, removed, previous.length === 0, () => {
          writeAtomicText(path, refs.map((ref) => JSON.stringify(ref)).join('\n') + '\n', 'refs')
          return result
        })
      }
      return result
    } catch (error) {
      for (const file of created.reverse()) rmSync(file, { force: true })
      throw error
    }
  })
}
