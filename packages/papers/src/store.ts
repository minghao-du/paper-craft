import { existsSync, lstatSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalPath, containsPath, isId, withFileLock } from './fs-utils.js'
import {
  cleanReference,
  formatBibtex,
  isRecord,
  parseReferenceLine,
  parseRefsContent,
  readLocalState,
  readRefsJsonl,
  readRefsText,
  resolveReferenceView,
  writeLocalStateAtomic,
  writeRefsJsonlAtomic,
} from './jsonl-repo.js'
import type { LocalState } from './jsonl-repo.js'
import {
  applyNoteRenames,
  checkReadableSource,
  checkSourceRoot,
  discoverMarkdownFiles,
  extractDocumentSignals,
  hasReadableNote,
  normalizeTitle,
  noteRelativePath,
  planNoteRenames,
  readMarkdownRange,
  slugifyStem,
  writeNoteDocument,
} from './markdown.js'
import type { DocumentSignals } from './markdown.js'
import { executeCatalogSearch, syncSearchIndex } from './search-index.js'
import type {
  AddResult,
  ExportOptions,
  IdChange,
  ListOptions,
  ListResult,
  MetadataSource,
  PaperContext,
  PaperHit,
  ProjectCheckOptions,
  ProjectCheckResult,
  ProjectCheckStatus,
  ProjectSyncWarning,
  ReadOptions,
  ReadResult,
  Reference,
  ReferenceAuthor,
  ReferenceView,
  RemoveResult,
  SearchRequest,
  SearchResult,
  SyncOptions,
  SyncResult,
  WriteNoteOptions,
  WriteNoteResult,
  ZoteroSourceItem,
} from './types.js'
import { cleanDoi, ZoteroSqliteSource } from './zotero.js'

const MAX_SYNC_CHANGES = 20
const MAX_SYNC_CHANGE_BYTES = 32_768

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function validateAbsolutePath(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || !isAbsolute(value) || value.includes('\0')) {
    throw new Error(`${name} must be an absolute path`)
  }
  return canonicalPath(resolve(value))
}

function positiveLimit(limit: number, maximum: number, operation: string): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum) {
    throw new Error(`${operation} limit must be an integer from 1 to ${maximum}`)
  }
}

function validateIdList(ids: string[], fieldName = 'ids'): string[] {
  if (!Array.isArray(ids)) {
    throw new Error(`${fieldName} must be an array of paper IDs`)
  }
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Paper IDs must be nonblank strings')
    }
    if (!seen.has(id)) {
      seen.add(id)
      unique.push(id)
    }
  }
  return unique
}

function compareRefsById(left: Reference, right: Reference): number {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function compareRefsByDateDesc(left: Reference, right: Reference): number {
  return (
    right.published.year - left.published.year ||
    (right.published.month ?? 0) - (left.published.month ?? 0) ||
    (right.published.day ?? 0) - (left.published.day ?? 0) ||
    compareRefsById(left, right)
  )
}

function normalizeIsbn(isbn: string): string {
  return isbn.replace(/[-\s]/g, '').toUpperCase()
}

function projectRootForRefsFile(projectRefsFile: string): string {
  const dir = dirname(projectRefsFile)
  return basename(dir) === '.paper-craft' ? dirname(dir) : dir
}

function projectRootExists(projectRefsFile: string): boolean {
  const root = projectRootForRefsFile(projectRefsFile)
  try {
    return existsSync(root) && statSync(root).isDirectory()
  } catch {
    return false
  }
}

function toReference(item: ZoteroSourceItem, mdPath: string): Reference {
  const pdfPath = item.pdfAttachments.find((att) => att.pdfPath !== undefined)?.pdfPath
  return cleanReference({
    id: item.citationKey!,
    zotero_key: item.itemKey,
    item_type: item.itemType,
    doi: cleanDoi(item.doi),
    ...(item.isbn ? { isbn: item.isbn } : {}),
    ...(item.issn ? { issn: item.issn } : {}),
    ...(item.pmid ? { pmid: item.pmid } : {}),
    ...(item.pmcid ? { pmcid: item.pmcid } : {}),
    ...(item.arxivId ? { arxiv_id: item.arxivId } : {}),
    ...(item.url ? { url: item.url } : {}),
    title: item.title,
    authors: item.authors,
    published: item.published,
    venue: item.venue,
    ...(item.journalAbbreviation ? { journal_abbreviation: item.journalAbbreviation } : {}),
    ...(item.publisher ? { publisher: item.publisher } : {}),
    ...(item.place ? { place: item.place } : {}),
    ...(item.volume ? { volume: item.volume } : {}),
    ...(item.issue ? { issue: item.issue } : {}),
    ...(item.pages ? { pages: item.pages } : {}),
    ...(item.edition ? { edition: item.edition } : {}),
    ...(item.series ? { series: item.series } : {}),
    ...(item.language ? { language: item.language } : {}),
    abstract: item.abstract,
    md_path: mdPath,
    ...(pdfPath ? { pdf_path: pdfPath } : {}),
  })
}

function reconcileAgainstGlobal(
  projectRefs: Reference[],
  globalRefs: Reference[],
  projectRefsFile: string,
): { refs: Reference[]; changed: boolean; warnings: ProjectSyncWarning[] } {
  const globalByKey = new Map(globalRefs.map((r) => [r.zotero_key, r]))
  const globalById = new Map(globalRefs.map((r) => [r.id, r]))
  const warnings: ProjectSyncWarning[] = []
  const seenKeys = new Set<string>()
  const seenIds = new Set<string>()
  const seenPaths = new Set<string>()
  const next: Reference[] = []
  let changed = false

  for (const entry of projectRefs) {
    const matched = globalByKey.get(entry.zotero_key) ?? globalById.get(entry.id)
    const candidate = matched ?? entry
    if (!matched) {
      warnings.push({
        projectRefsFile,
        code: 'missing_in_global',
        paperId: entry.id,
        message: `Paper ${entry.id} is missing from global refs.jsonl`,
      })
    } else if (JSON.stringify(entry) !== JSON.stringify(matched)) {
      changed = true
    }

    if (seenKeys.has(candidate.zotero_key) || seenIds.has(candidate.id) || seenPaths.has(candidate.md_path)) {
      changed = true
      continue
    }
    seenKeys.add(candidate.zotero_key)
    seenIds.add(candidate.id)
    seenPaths.add(candidate.md_path)
    next.push(candidate)
  }

  const sorted = [...next].sort(compareRefsById)
  if (!changed && sorted.some((ref, index) => ref.id !== projectRefs[index]?.id)) {
    changed = true
  }
  return { refs: sorted, changed, warnings }
}

function compareValidProjectWithGlobal(
  projectRefs: Reference[],
  globalRefs: Reference[],
): {
  refreshed: Reference[]
  staleCount: number
  missingInGlobal: Array<{ id: string; zoteroKey: string; title: string }>
} {
  const globalByKey = new Map(globalRefs.map((r) => [r.zotero_key, r]))
  const globalById = new Map(globalRefs.map((r) => [r.id, r]))
  const missingInGlobal: Array<{ id: string; zoteroKey: string; title: string }> = []
  const refreshed: Reference[] = []
  let staleCount = 0

  for (const ref of projectRefs) {
    const globalMatch = globalByKey.get(ref.zotero_key) ?? globalById.get(ref.id)
    if (!globalMatch) {
      missingInGlobal.push({ id: ref.id, zoteroKey: ref.zotero_key, title: ref.title })
      refreshed.push(ref)
      continue
    }
    if (JSON.stringify(ref) !== JSON.stringify(globalMatch)) {
      staleCount++
    }
    refreshed.push(globalMatch)
  }

  return { refreshed, staleCount, missingInGlobal }
}

function buildGlobalDoiLookup(globalRefs: Reference[]): Map<string, Reference[]> {
  const byDoi = new Map<string, Reference[]>()
  for (const ref of globalRefs) {
    const normDoi = cleanDoi(ref.doi).toLowerCase()
    if (!normDoi) continue
    const list = byDoi.get(normDoi)
    if (list) {
      list.push(ref)
    } else {
      byDoi.set(normDoi, [ref])
    }
  }
  return byDoi
}

function matchObjectAgainstGlobal(
  obj: Record<string, unknown>,
  globalByKey: Map<string, Reference>,
  globalById: Map<string, Reference>,
  globalByDoi: Map<string, Reference[]>,
): { match?: Reference; ambiguousReason?: string } {
  if (typeof obj.zotero_key === 'string' && obj.zotero_key) {
    const byKey = globalByKey.get(obj.zotero_key)
    if (byKey) return { match: byKey }
  }
  if (
    isRecord(obj.source) &&
    obj.source.type === 'zotero' &&
    typeof obj.source.id === 'string' &&
    obj.source.id
  ) {
    const bySourceId = globalByKey.get(obj.source.id)
    if (bySourceId) return { match: bySourceId }
  }
  if (typeof obj.id === 'string' && obj.id) {
    const byId = globalById.get(obj.id)
    if (byId) return { match: byId }
  }
  if (typeof obj.doi === 'string') {
    const normDoi = cleanDoi(obj.doi).toLowerCase()
    if (normDoi) {
      const doiMatches = globalByDoi.get(normDoi) ?? []
      if (doiMatches.length > 1) {
        return { ambiguousReason: `Ambiguous DOI "${normDoi}" matches multiple entries in global refs.jsonl` }
      }
      if (doiMatches.length === 1) {
        return { match: doiMatches[0] }
      }
    }
  }
  return {}
}

function inspectInvalidProjectContent(
  content: string,
  projectRefsFile: string,
  globalRefsPath: string,
  repair: boolean,
  dryRun: boolean,
): ProjectCheckResult {
  const globalIndexPresent = existsSync(globalRefsPath)
  const globalRefs = globalIndexPresent ? readRefsJsonl(globalRefsPath, { allowMissing: false }) : []
  const globalByKey = new Map(globalRefs.map((r) => [r.zotero_key, r]))
  const globalById = new Map(globalRefs.map((r) => [r.id, r]))
  const globalByDoi = buildGlobalDoiLookup(globalRefs)

  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  const seenPaths = new Set<string>()

  const parseErrors: Array<{ line: number; message: string }> = []
  const repairable: Array<{ line: number; matchedId: string; zoteroKey: string }> = []
  const unresolvable: Array<{ line: number; reason: string }> = []
  const resolvedRefs: Reference[] = []
  let nonEmptyLines = 0

  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    nonEmptyLines++
    const lineNumber = i + 1

    let lineError: string | undefined
    try {
      const parsedRef = parseReferenceLine(trimmed, lineNumber, projectRefsFile)
      if (seenIds.has(parsedRef.id)) {
        lineError = `Duplicate reference id "${parsedRef.id}" in ${projectRefsFile}`
      } else if (seenKeys.has(parsedRef.zotero_key)) {
        lineError = `Duplicate zotero_key "${parsedRef.zotero_key}" in ${projectRefsFile}`
      } else if (seenPaths.has(parsedRef.md_path)) {
        lineError = `Duplicate md_path "${parsedRef.md_path}" in ${projectRefsFile}`
      } else {
        seenIds.add(parsedRef.id)
        seenKeys.add(parsedRef.zotero_key)
        seenPaths.add(parsedRef.md_path)
      }
    } catch (error) {
      lineError = errorMessage(error)
    }

    if (lineError !== undefined) {
      parseErrors.push({ line: lineNumber, message: lineError })
    }

    let rawParsed: unknown
    try {
      rawParsed = JSON.parse(trimmed)
    } catch {
      unresolvable.push({ line: lineNumber, reason: lineError ?? `Malformed JSON in ${projectRefsFile}:${lineNumber}` })
      continue
    }
    if (!isRecord(rawParsed)) {
      unresolvable.push({
        line: lineNumber,
        reason: lineError ?? `Expected JSON object in ${projectRefsFile}:${lineNumber}`,
      })
      continue
    }

    if (!globalIndexPresent) {
      if (lineError !== undefined) {
        unresolvable.push({ line: lineNumber, reason: `${lineError}; global refs.jsonl is missing` })
      }
      continue
    }

    const { match, ambiguousReason } = matchObjectAgainstGlobal(rawParsed, globalByKey, globalById, globalByDoi)
    if (ambiguousReason) {
      unresolvable.push({ line: lineNumber, reason: ambiguousReason })
      continue
    }
    if (match) {
      if (lineError !== undefined) {
        repairable.push({ line: lineNumber, matchedId: match.id, zoteroKey: match.zotero_key })
      }
      resolvedRefs.push(match)
    } else {
      unresolvable.push({
        line: lineNumber,
        reason: lineError ? `${lineError}; no matching entry in global refs.jsonl` : 'No matching entry in global refs.jsonl',
      })
    }
  }

  if (repair) {
    if (!globalIndexPresent) {
      throw new Error(
        `Cannot repair project refs at ${projectRefsFile}: global refs.jsonl is missing at ${globalRefsPath}; run pc-papers sync first`,
      )
    }
    if (unresolvable.length > 0) {
      const details = unresolvable.map((u) => `line ${u.line}: ${u.reason}`).join('; ')
      throw new Error(
        `Cannot repair project refs at ${projectRefsFile}: ${unresolvable.length} unresolvable line(s) (${details})`,
      )
    }

    const deduped: Reference[] = []
    const dedupKeys = new Set<string>()
    const dedupIds = new Set<string>()
    for (const ref of resolvedRefs) {
      if (dedupKeys.has(ref.zotero_key) || dedupIds.has(ref.id)) continue
      dedupKeys.add(ref.zotero_key)
      dedupIds.add(ref.id)
      deduped.push(ref)
    }
    deduped.sort(compareRefsById)

    if (!dryRun) {
      withFileLock(`${projectRefsFile}.lock`, () => {
        writeRefsJsonlAtomic(projectRefsFile, deduped)
      })
    }

    return {
      exists: true,
      projectRefsFile,
      valid: true,
      status: dryRun ? 'invalid' : 'repaired',
      total: deduped.length,
      globalIndexPresent: true,
      staleCount: 0,
      missingInGlobal: [],
      parseErrors,
      repairable,
      unresolvable: [],
      repaired: !dryRun,
    }
  }

  return {
    exists: true,
    projectRefsFile,
    valid: false,
    status: 'invalid',
    total: nonEmptyLines,
    globalIndexPresent,
    staleCount: 0,
    missingInGlobal: [],
    parseErrors,
    repairable,
    unresolvable,
    repaired: false,
  }
}

function matchesAuthorFilter(authors: ReferenceAuthor[], filterToken: string): boolean {
  const trimmed = filterToken.trim()
  if (!trimmed) return false
  if (trimmed.includes(',')) {
    const [lastPart, firstPart] = trimmed.split(',', 2)
    const last = lastPart.trim().toLowerCase()
    const firstPrefix = firstPart.trim().toLowerCase()
    return authors.some(
      (author) =>
        author.last.toLowerCase() === last &&
        (firstPrefix.length === 0 || author.first.toLowerCase().startsWith(firstPrefix)),
    )
  }
  const parts = trimmed.split(/\s+/)
  if (parts.length === 1) {
    const last = parts[0].toLowerCase()
    return authors.some((author) => author.last.toLowerCase() === last)
  }
  const last = parts[parts.length - 1].toLowerCase()
  const firstPrefix = parts.slice(0, -1).join(' ').toLowerCase()
  return authors.some(
    (author) =>
      author.last.toLowerCase() === last && author.first.toLowerCase().startsWith(firstPrefix),
  )
}

function appendToIndex<K>(map: Map<K, ZoteroSourceItem[]>, key: K, item: ZoteroSourceItem): void {
  const existing = map.get(key)
  if (!existing) {
    map.set(key, [item])
  } else if (!existing.includes(item)) {
    existing.push(item)
  }
}

export class PaperStore {
  readonly context: Readonly<{
    libraryDir: string
    projectRefsFile?: string
    zoteroDir?: string
    metadataSource?: MetadataSource
  }>

  constructor(context: PaperContext) {
    const libraryDir = validateAbsolutePath(context.libraryDir, 'libraryDir')
    const projectRefsFile =
      context.projectRefsFile !== undefined
        ? validateAbsolutePath(context.projectRefsFile, 'projectRefsFile')
        : undefined
    const zoteroDir =
      context.zoteroDir !== undefined ? validateAbsolutePath(context.zoteroDir, 'zoteroDir') : undefined

    if (projectRefsFile !== undefined) {
      const internalDir = join(libraryDir, '.paper-craft')
      const globalRefs = join(libraryDir, 'refs.jsonl')
      if (containsPath(internalDir, projectRefsFile) || projectRefsFile === globalRefs) {
        throw new Error(`projectRefsFile conflicts with library storage: ${projectRefsFile}`)
      }
    }

    this.context = Object.freeze({
      libraryDir,
      ...(projectRefsFile !== undefined ? { projectRefsFile } : {}),
      ...(zoteroDir !== undefined ? { zoteroDir } : {}),
      ...(context.metadataSource !== undefined ? { metadataSource: context.metadataSource } : {}),
    })
  }

  private get globalRefsPath(): string {
    return join(this.context.libraryDir, 'refs.jsonl')
  }

  private get globalLockPath(): string {
    return join(this.context.libraryDir, '.paper-craft', 'refs.lock')
  }

  private get statePath(): string {
    return join(this.context.libraryDir, '.paper-craft', 'state.json')
  }

  private requireProjectRefsFile(): string {
    if (!this.context.projectRefsFile) {
      throw new Error('projectRefsFile is required for project operations')
    }
    return this.context.projectRefsFile
  }

  private loadGlobalSnapshot(): { refs: Reference[]; state: LocalState } {
    const refs = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
    const state = readLocalState(this.statePath)
    return { refs, state }
  }

  private toView(ref: Reference, state: LocalState, hasNote?: boolean): ReferenceView {
    return resolveReferenceView(
      this.context.libraryDir,
      ref,
      state,
      hasNote ?? hasReadableNote(this.context.libraryDir, ref.id),
    )
  }

  private reconcileProjectRefs(): { refs: Reference[]; globalRefs: Reference[]; state: LocalState } {
    const projectRefsFile = this.requireProjectRefsFile()
    const { refs: globalRefs, state } = this.loadGlobalSnapshot()

    let exists = false
    try {
      exists = lstatSync(projectRefsFile).isFile()
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) {
        throw new Error(`Cannot access project refs at ${projectRefsFile}: ${errorMessage(error)}`, { cause: error })
      }
    }
    if (!exists) {
      return { refs: [], globalRefs, state }
    }

    const current = readRefsJsonl(projectRefsFile, { allowMissing: true })
    const initial = reconcileAgainstGlobal(current, globalRefs, projectRefsFile)
    if (!initial.changed) {
      return { refs: initial.refs, globalRefs, state }
    }

    return withFileLock(`${projectRefsFile}.lock`, () => {
      const latestGlobal = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
      const latestProject = readRefsJsonl(projectRefsFile, { allowMissing: true })
      const reconciled = reconcileAgainstGlobal(latestProject, latestGlobal, projectRefsFile)
      if (reconciled.changed) {
        writeRefsJsonlAtomic(projectRefsFile, reconciled.refs)
      }
      return { refs: reconciled.refs, globalRefs: latestGlobal, state }
    })
  }

  sync(options: SyncOptions = {}): SyncResult {
    const dryRun = options.dryRun ?? false
    checkSourceRoot(this.context.libraryDir)

    const previousRefs = readRefsJsonl(this.globalRefsPath, { allowMissing: true })
    const previousState = readLocalState(this.statePath)
    const mdFiles = discoverMarkdownFiles(this.context.libraryDir)

    const source =
      this.context.metadataSource ??
      new ZoteroSqliteSource(this.context.zoteroDir ?? join(homedir(), 'Zotero'))
    const snapshot = source.load()

    const byZoteroKey = new Map<string, ZoteroSourceItem>()
    const byCitationKeyExact = new Map<string, ZoteroSourceItem[]>()
    const byCitationKeyLower = new Map<string, ZoteroSourceItem[]>()
    const byAttachmentSlug = new Map<string, ZoteroSourceItem[]>()
    const byDoiLower = new Map<string, ZoteroSourceItem[]>()
    const byIsbnNorm = new Map<string, ZoteroSourceItem[]>()
    const byNormalizedTitle = new Map<string, ZoteroSourceItem[]>()

    for (const item of snapshot.items) {
      byZoteroKey.set(item.itemKey, item)
      if (item.citationKey) {
        appendToIndex(byCitationKeyExact, item.citationKey, item)
        appendToIndex(byCitationKeyLower, item.citationKey.toLowerCase(), item)
      }
      for (const att of item.pdfAttachments) {
        const slug = slugifyStem(att.filename)
        if (slug) appendToIndex(byAttachmentSlug, slug, item)
      }
      const cleanedDoi = cleanDoi(item.doi).toLowerCase()
      if (cleanedDoi) appendToIndex(byDoiLower, cleanedDoi, item)
      if (item.isbn) {
        const normIsbn = normalizeIsbn(item.isbn)
        if (normIsbn) appendToIndex(byIsbnNorm, normIsbn, item)
      }
      const normTitle = normalizeTitle(item.title)
      if (normTitle) appendToIndex(byNormalizedTitle, normTitle, item)
    }

    const previousByMdPath = new Map(previousRefs.map((r) => [r.md_path, r]))
    const signalsCache = new Map<string, DocumentSignals>()
    const getSignals = (mdPath: string): DocumentSignals => {
      let cached = signalsCache.get(mdPath)
      if (!cached) {
        cached = extractDocumentSignals(this.context.libraryDir, mdPath)
        signalsCache.set(mdPath, cached)
      }
      return cached
    }

    const errors: string[] = []
    const matchedPairs: Array<{ mdPath: string; item: ZoteroSourceItem }> = []

    for (const mdPath of mdFiles) {
      let candidates: ZoteroSourceItem[] = []

      // Tier 1: previous md_path -> zotero_key still in snapshot
      const prev = previousByMdPath.get(mdPath)
      if (prev) {
        const existingItem = byZoteroKey.get(prev.zotero_key)
        if (existingItem) candidates = [existingItem]
      }

      // Tier 2: basename matches citationKey (exact first, else unique case-insensitive)
      const fileStem = posix.basename(mdPath, '.md')
      if (candidates.length === 0) {
        const exact = byCitationKeyExact.get(fileStem)
        if (exact && exact.length > 0) {
          candidates = exact
        } else {
          const lower = byCitationKeyLower.get(fileStem.toLowerCase())
          if (lower && lower.length === 1) {
            candidates = lower
          }
        }
      }

      // Tier 3: slugified stem matches PDF attachment filename slug
      if (candidates.length === 0) {
        const stemSlug = slugifyStem(fileStem)
        if (stemSlug) {
          candidates = byAttachmentSlug.get(stemSlug) ?? []
        }
      }

      // Tier 4: extracted DOIs / ISBNs
      if (candidates.length === 0) {
        const signals = getSignals(mdPath)
        const tier4Set = new Set<ZoteroSourceItem>()
        for (const doi of signals.dois) {
          for (const item of byDoiLower.get(doi.toLowerCase()) ?? []) {
            tier4Set.add(item)
          }
        }
        for (const isbn of signals.isbns) {
          for (const item of byIsbnNorm.get(isbn) ?? []) {
            tier4Set.add(item)
          }
        }
        candidates = [...tier4Set]
      }

      // Tier 5: normalized title (disambiguated by yearHint if multiple share the title)
      if (candidates.length === 0) {
        const signals = getSignals(mdPath)
        const normTitle = normalizeTitle(signals.title)
        if (normTitle) {
          const titleMatches = byNormalizedTitle.get(normTitle) ?? []
          if (titleMatches.length > 1 && signals.yearHint !== undefined) {
            const yearFiltered = titleMatches.filter((item) => item.published.year === signals.yearHint)
            candidates = yearFiltered.length > 0 ? yearFiltered : titleMatches
          } else {
            candidates = titleMatches
          }
        }
      }

      if (candidates.length === 0) {
        errors.push(`Unmatched markdown file (no Zotero item matched across all 5 tiers): ${mdPath}`)
        continue
      }
      if (candidates.length > 1) {
        errors.push(
          `Ambiguous Zotero match for ${mdPath}: matched ${candidates.length} items (${candidates.map((c) => c.itemKey).join(', ')})`,
        )
        continue
      }

      const item = candidates[0]
      if (!item.citationKey) {
        errors.push(`Matched Zotero item ${item.itemKey} for ${mdPath} is missing citationKey`)
        continue
      }
      if (!isId(item.citationKey)) {
        errors.push(`Matched Zotero item ${item.itemKey} for ${mdPath} has invalid citationKey "${item.citationKey}"`)
        continue
      }
      matchedPairs.push({ mdPath, item })
    }

    // Check cross-file collisions on zotero_key and citationKey id
    const pathsByZoteroKey = new Map<string, string[]>()
    const pathsById = new Map<string, string[]>()
    for (const { mdPath, item } of matchedPairs) {
      const zList = pathsByZoteroKey.get(item.itemKey) ?? []
      zList.push(mdPath)
      pathsByZoteroKey.set(item.itemKey, zList)

      const idList = pathsById.get(item.citationKey!) ?? []
      idList.push(mdPath)
      pathsById.set(item.citationKey!, idList)
    }

    for (const [zoteroKey, paths] of pathsByZoteroKey) {
      if (paths.length > 1) {
        errors.push(`Multiple markdown files matched Zotero item ${zoteroKey}: ${paths.join(', ')}`)
      }
    }
    for (const [id, paths] of pathsById) {
      if (paths.length > 1) {
        errors.push(`Duplicate citationKey "${id}" across matched files: ${paths.join(', ')}`)
      }
    }

    if (errors.length > 0) {
      throw new Error(`Paper sync failed with ${errors.length} error(s):\n${errors.join('\n')}`)
    }

    const nextRefs = matchedPairs
      .map(({ mdPath, item }) => toReference(item, mdPath))
      .sort(compareRefsById)

    const previousByKey = new Map(previousRefs.map((r) => [r.zotero_key, r]))
    const nextByKey = new Map(nextRefs.map((r) => [r.zotero_key, r]))
    const nextById = new Map(nextRefs.map((r) => [r.id, r]))

    let added = 0
    let updated = 0
    let removed = 0
    let unchanged = 0
    const idChanges: IdChange[] = []
    const changes: Reference[] = []
    let changesBytes = 0

    const pushChange = (ref: Reference): void => {
      if (changes.length >= MAX_SYNC_CHANGES) return
      const bytes = Buffer.byteLength(JSON.stringify(ref))
      if (changesBytes + bytes > MAX_SYNC_CHANGE_BYTES) return
      changes.push(ref)
      changesBytes += bytes
    }

    for (const ref of nextRefs) {
      const prev = previousByKey.get(ref.zotero_key)
      if (!prev) {
        added++
        pushChange(ref)
      } else {
        if (prev.id !== ref.id) {
          idChanges.push({ zoteroKey: ref.zotero_key, oldId: prev.id, newId: ref.id })
        }
        if (JSON.stringify(prev) !== JSON.stringify(ref)) {
          updated++
          pushChange(ref)
        } else {
          unchanged++
        }
      }
    }

    for (const prev of previousRefs) {
      if (!nextByKey.has(prev.zotero_key)) {
        removed++
        pushChange(prev)
      }
    }

    const survivingProjects = previousState.registeredProjects.filter(projectRootExists)
    const nextZoteroDir = snapshot.zoteroDir ?? this.context.zoteroDir
    const nextState: LocalState = {
      schemaVersion: 1,
      ...(snapshot.pdfBaseDir ? { pdfBaseDir: snapshot.pdfBaseDir } : {}),
      ...(nextZoteroDir ? { zoteroDir: nextZoteroDir } : {}),
      registeredProjects: survivingProjects,
    }

    const noteRenames = planNoteRenames(this.context.libraryDir, idChanges)

    const projectWarnings: ProjectSyncWarning[] = []
    let refreshedProjects = 0

    if (dryRun) {
      for (const projectFile of survivingProjects) {
        try {
          if (!existsSync(projectFile)) continue
          const projRefs = readRefsJsonl(projectFile, { allowMissing: true })
          for (const entry of projRefs) {
            if (!nextByKey.has(entry.zotero_key) && !nextById.has(entry.id)) {
              projectWarnings.push({
                projectRefsFile: projectFile,
                code: 'missing_in_global',
                paperId: entry.id,
                message: `Paper ${entry.id} is missing from global refs.jsonl`,
              })
            }
          }
        } catch (error) {
          projectWarnings.push({
            projectRefsFile: projectFile,
            code: 'sync_failed',
            message: errorMessage(error),
          })
        }
      }

      return {
        dryRun: true,
        total: nextRefs.length,
        added,
        updated,
        removed,
        unchanged,
        idChanges,
        refreshedProjects: 0,
        projectWarnings,
        changes,
        truncated: changes.length < added + updated + removed,
      }
    }

    withFileLock(this.globalLockPath, () => {
      applyNoteRenames(this.context.libraryDir, noteRenames)
      if (!existsSync(this.globalRefsPath) || added + updated + removed > 0) {
        writeRefsJsonlAtomic(this.globalRefsPath, nextRefs)
      }
      writeLocalStateAtomic(this.statePath, nextState)
      syncSearchIndex(this.context.libraryDir, nextRefs)
    })

    for (const projectFile of survivingProjects) {
      try {
        if (!existsSync(projectFile)) continue
        withFileLock(`${projectFile}.lock`, () => {
          const projRefs = readRefsJsonl(projectFile, { allowMissing: true })
          const reconciled = reconcileAgainstGlobal(projRefs, nextRefs, projectFile)
          projectWarnings.push(...reconciled.warnings)
          if (reconciled.changed) {
            writeRefsJsonlAtomic(projectFile, reconciled.refs)
          }
          refreshedProjects++
        })
      } catch (error) {
        projectWarnings.push({
          projectRefsFile: projectFile,
          code: 'sync_failed',
          message: errorMessage(error),
        })
      }
    }

    return {
      dryRun: false,
      total: nextRefs.length,
      added,
      updated,
      removed,
      unchanged,
      idChanges,
      refreshedProjects,
      projectWarnings,
      changes,
      truncated: changes.length < added + updated + removed,
    }
  }

  checkProject(options: ProjectCheckOptions = {}): ProjectCheckResult {
    const projectRefsFile = this.requireProjectRefsFile()
    const repair = options.repair ?? false
    const dryRun = options.dryRun ?? false

    const content = readRefsText(projectRefsFile)
    if (content === null) {
      return {
        exists: false,
        projectRefsFile,
        valid: true,
        status: 'absent',
        total: 0,
        globalIndexPresent: existsSync(this.globalRefsPath),
        staleCount: 0,
        missingInGlobal: [],
        parseErrors: [],
        repairable: [],
        unresolvable: [],
        repaired: false,
      }
    }

    let projectRefs: Reference[]
    try {
      projectRefs = parseRefsContent(content, projectRefsFile)
    } catch {
      return inspectInvalidProjectContent(content, projectRefsFile, this.globalRefsPath, repair, dryRun)
    }

    if (!existsSync(this.globalRefsPath)) {
      return {
        exists: true,
        projectRefsFile,
        valid: true,
        status: 'valid',
        total: projectRefs.length,
        globalIndexPresent: false,
        staleCount: 0,
        missingInGlobal: [],
        parseErrors: [],
        repairable: [],
        unresolvable: [],
        repaired: false,
      }
    }

    const globalRefs = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
    const comparison = compareValidProjectWithGlobal(projectRefs, globalRefs)

    if (comparison.staleCount > 0 && comparison.missingInGlobal.length === 0 && repair && !dryRun) {
      return withFileLock(`${projectRefsFile}.lock`, () => {
        const latestGlobal = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
        const latestProject = readRefsJsonl(projectRefsFile, { allowMissing: false })
        const latest = compareValidProjectWithGlobal(latestProject, latestGlobal)

        if (latest.missingInGlobal.length > 0) {
          return {
            exists: true,
            projectRefsFile,
            valid: true,
            status: 'missing_in_global',
            total: latestProject.length,
            globalIndexPresent: true,
            staleCount: latest.staleCount,
            missingInGlobal: latest.missingInGlobal,
            parseErrors: [],
            repairable: [],
            unresolvable: [],
            repaired: false,
          }
        }

        if (latest.staleCount > 0) {
          const sorted = [...latest.refreshed].sort(compareRefsById)
          writeRefsJsonlAtomic(projectRefsFile, sorted)
          return {
            exists: true,
            projectRefsFile,
            valid: true,
            status: 'repaired',
            total: sorted.length,
            globalIndexPresent: true,
            staleCount: latest.staleCount,
            missingInGlobal: [],
            parseErrors: [],
            repairable: [],
            unresolvable: [],
            repaired: true,
          }
        }

        return {
          exists: true,
          projectRefsFile,
          valid: true,
          status: 'valid',
          total: latestProject.length,
          globalIndexPresent: true,
          staleCount: 0,
          missingInGlobal: [],
          parseErrors: [],
          repairable: [],
          unresolvable: [],
          repaired: false,
        }
      })
    }

    const status: ProjectCheckStatus =
      comparison.missingInGlobal.length > 0
        ? 'missing_in_global'
        : comparison.staleCount > 0
          ? 'needs_refresh'
          : 'valid'

    return {
      exists: true,
      projectRefsFile,
      valid: true,
      status,
      total: projectRefs.length,
      globalIndexPresent: true,
      staleCount: comparison.staleCount,
      missingInGlobal: comparison.missingInGlobal,
      parseErrors: [],
      repairable: [],
      unresolvable: [],
      repaired: false,
    }
  }

  list(options: ListOptions = {}): ListResult {
    const scope = options.scope ?? 'all'
    const offset = options.offset ?? 0
    const limit = options.limit ?? 50
    if (scope !== 'all' && scope !== 'project') {
      throw new Error('Paper list scope must be all or project')
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('Paper list offset must be a nonnegative integer')
    }
    positiveLimit(limit, 100, 'Paper list')

    const { refs, state } =
      scope === 'project' ? this.reconcileProjectRefs() : this.loadGlobalSnapshot()

    const page = refs
      .slice(offset, offset + limit)
      .map((ref) => this.toView(ref, state))
    const next = offset + page.length
    return {
      papers: page,
      total: refs.length,
      nextOffset: next < refs.length ? next : null,
    }
  }

  get(target: string): ReferenceView {
    if (typeof target !== 'string' || target.trim().length === 0 || target.includes('\0')) {
      throw new Error('Paper ID, DOI, or markdown path must be a nonblank string')
    }
    const trimmed = target.trim()
    const { refs, state } = this.loadGlobalSnapshot()

    const exactId = refs.find((r) => r.id === trimmed)
    if (exactId) {
      return this.toView(exactId, state)
    }

    if (!/^file:\/\//i.test(trimmed) && !trimmed.startsWith('/')) {
      const normalizedDoi = cleanDoi(trimmed).toLowerCase()
      if (normalizedDoi) {
        const byDoi = refs.find((r) => r.doi && r.doi.toLowerCase() === normalizedDoi)
        if (byDoi) {
          return this.toView(byDoi, state)
        }
      }
    }

    const isPathSelector =
      !/^https?:\/\//i.test(trimmed) &&
      (/^file:\/\//i.test(trimmed) ||
        trimmed.startsWith('/') ||
        trimmed.startsWith('~/') ||
        trimmed.startsWith('~\\') ||
        /\.md(?:#.*)?$/i.test(trimmed))

    if (isPathSelector) {
      const withoutFragment = trimmed.replace(/#.*$/, '')
      const resolvedPath = /^file:\/\//i.test(withoutFragment)
        ? fileURLToPath(withoutFragment)
        : withoutFragment.startsWith('~/') || withoutFragment.startsWith('~\\')
          ? join(homedir(), withoutFragment.slice(2))
          : isAbsolute(withoutFragment)
            ? resolve(withoutFragment)
            : resolve(this.context.libraryDir, withoutFragment)

      checkSourceRoot(this.context.libraryDir)

      try {
        if (lstatSync(resolvedPath).isSymbolicLink()) {
          throw new Error(`Invalid paper markdown path ${resolvedPath}: symbolic links are not allowed`)
        }
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error
      }

      const canonTarget = canonicalPath(resolvedPath)
      if (!containsPath(this.context.libraryDir, canonTarget) || canonTarget === this.context.libraryDir) {
        throw new Error(`Paper markdown path ${canonTarget} is outside paper library ${this.context.libraryDir}`)
      }

      const relMdPath = relative(this.context.libraryDir, canonTarget).split(sep).join('/')
      if (relMdPath === 'notes' || relMdPath.startsWith('notes/')) {
        throw new Error(`Path "${relMdPath}" points to summary notes rather than a source paper markdown file`)
      }

      const byMdPath = refs.find((r) => r.md_path === relMdPath)
      if (byMdPath) {
        return this.toView(byMdPath, state)
      }

      if (existsSync(canonTarget) && statSync(canonTarget).isFile()) {
        throw new Error(
          `Paper markdown "${relMdPath}" exists in ${this.context.libraryDir} but is not synced in refs.jsonl; run sync first`,
        )
      }
      throw new Error(`Paper markdown "${relMdPath}" does not exist in ${this.context.libraryDir}`)
    }

    throw new Error(`Unknown paper ID or DOI: ${trimmed}`)
  }

  writeNote(id: string, content: string, options: WriteNoteOptions = {}): WriteNoteResult {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Paper ID must be a nonblank string')
    }
    if (!isId(id)) {
      throw new Error(`Invalid paper ID: ${id}`)
    }

    return withFileLock(this.globalLockPath, () => {
      const refs = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
      const ref = refs.find((r) => r.id === id)
      if (!ref) {
        throw new Error(`Unknown paper ID: ${id}`)
      }
      const result = writeNoteDocument(this.context.libraryDir, ref.id, content, options)
      syncSearchIndex(this.context.libraryDir, refs)
      return result
    })
  }

  read(id: string, options: ReadOptions = {}): ReadResult {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Paper ID must be a nonblank string')
    }
    const { refs } = this.loadGlobalSnapshot()
    const ref = refs.find((r) => r.id === id)
    if (!ref) {
      throw new Error(`Unknown paper ID: ${id}`)
    }
    checkSourceRoot(this.context.libraryDir)
    try {
      return readMarkdownRange(this.context.libraryDir, ref, options)
    } catch (error) {
      const sourcePath = options.notes ? noteRelativePath(ref.id) : ref.md_path
      throw new Error(`Cannot read paper ${id} (${sourcePath}): ${errorMessage(error)}`, { cause: error })
    }
  }

  search(request: SearchRequest): SearchResult {
    if (!request || !request.scope) {
      throw new Error('Paper search requires an explicit scope')
    }
    const { scope } = request
    if (scope.kind !== 'all' && scope.kind !== 'project' && scope.kind !== 'papers') {
      throw new Error('Paper search scope.kind must be all, project, or papers')
    }
    if (scope.kind === 'all' && 'ids' in scope) {
      throw new Error('Use papers scope when supplying paper IDs')
    }

    const limit = request.limit ?? 10
    positiveLimit(limit, 50, 'Paper search')

    const sort = request.sort ?? 'relevance'
    if (sort !== 'relevance' && sort !== 'date') {
      throw new Error('Paper search sort must be relevance or date')
    }

    if (request.query !== undefined && (typeof request.query !== 'string' || request.query.trim().length === 0)) {
      throw new Error('Paper search query must be nonblank when supplied')
    }
    const query = request.query?.trim()

    if (request.title !== undefined && (typeof request.title !== 'string' || request.title.trim().length === 0)) {
      throw new Error('Paper search title filter must be nonblank when supplied')
    }
    const title = request.title?.trim()

    let authors: string[] | undefined
    if (request.authors !== undefined) {
      if (!Array.isArray(request.authors) || request.authors.some((a) => typeof a !== 'string' || !a.trim())) {
        throw new Error('Paper search authors filter must be an array of nonblank strings')
      }
      if (request.authors.length > 0) authors = request.authors.map((a) => a.trim())
    }

    const { yearFrom, yearTo } = request
    if (yearFrom !== undefined && (!Number.isSafeInteger(yearFrom) || yearFrom < 0)) {
      throw new Error('Paper search yearFrom must be a nonnegative integer')
    }
    if (yearTo !== undefined && (!Number.isSafeInteger(yearTo) || yearTo < 0)) {
      throw new Error('Paper search yearTo must be a nonnegative integer')
    }
    if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
      throw new Error(`Paper search yearFrom (${yearFrom}) cannot exceed yearTo (${yearTo})`)
    }

    if (request.venue !== undefined && (typeof request.venue !== 'string' || !request.venue.trim())) {
      throw new Error('Paper search venue filter must be nonblank when supplied')
    }
    const venueFilter = request.venue?.trim().toLowerCase()

    if (request.doi !== undefined && (typeof request.doi !== 'string' || !cleanDoi(request.doi))) {
      throw new Error('Paper search doi filter must be nonblank when supplied')
    }
    const doiFilter = request.doi ? cleanDoi(request.doi).toLowerCase() : undefined

    const hasFilter =
      Boolean(authors?.length) ||
      yearFrom !== undefined ||
      yearTo !== undefined ||
      venueFilter !== undefined ||
      doiFilter !== undefined

    if (!query && !title && !hasFilter) {
      throw new Error('Paper search requires a nonblank query, title, or metadata filter')
    }

    let scopedRefs: Reference[]
    let globalRefs: Reference[]
    let state: LocalState
    if (scope.kind === 'project') {
      const reconciled = this.reconcileProjectRefs()
      scopedRefs = reconciled.refs
      globalRefs = reconciled.globalRefs
      state = reconciled.state
    } else if (scope.kind === 'all') {
      const snapshot = this.loadGlobalSnapshot()
      scopedRefs = snapshot.refs
      globalRefs = snapshot.refs
      state = snapshot.state
    } else {
      const ids = validateIdList(scope.ids, 'scope.ids')
      const snapshot = this.loadGlobalSnapshot()
      globalRefs = snapshot.refs
      state = snapshot.state
      const byId = new Map(snapshot.refs.map((r) => [r.id, r]))
      scopedRefs = ids.map((id) => {
        const ref = byId.get(id)
        if (!ref) throw new Error(`Unknown paper ID: ${id}`)
        return ref
      })
    }

    const candidates = scopedRefs.filter((ref) => {
      if (authors && !authors.every((filter) => matchesAuthorFilter(ref.authors, filter))) {
        return false
      }
      if (yearFrom !== undefined || yearTo !== undefined) {
        if (ref.published.year === 0) return false
        if (yearFrom !== undefined && ref.published.year < yearFrom) return false
        if (yearTo !== undefined && ref.published.year > yearTo) return false
      }
      if (venueFilter !== undefined && !ref.venue.toLowerCase().includes(venueFilter)) {
        return false
      }
      if (doiFilter !== undefined && cleanDoi(ref.doi).toLowerCase() !== doiFilter) {
        return false
      }
      return true
    })

    if (!query && !title) {
      if (candidates.length > 0) {
        checkSourceRoot(this.context.libraryDir)
      }
      const sorted = [...candidates].sort(compareRefsByDateDesc)
      const hits: PaperHit[] = sorted.slice(0, limit).map((ref) => ({
        paper: this.toView(ref, state),
        score: 0,
      }))
      return {
        hits,
        totalMatched: candidates.length,
        matchMode: 'filter_only',
        truncated: candidates.length > hits.length,
      }
    }

    if (globalRefs.length > 0) {
      checkSourceRoot(this.context.libraryDir)
    }

    const candidatesById = new Map(candidates.map((r) => [r.id, r]))
    const catalogResult = executeCatalogSearch({
      libraryDir: this.context.libraryDir,
      globalRefs,
      candidateIds: new Set(candidatesById.keys()),
      ...(query !== undefined ? { query } : {}),
      ...(title !== undefined ? { title } : {}),
    })

    const matched = catalogResult.hits.map((hit) => ({
      ref: candidatesById.get(hit.id)!,
      score: hit.score,
      ...(hit.snippet !== undefined ? { snippet: hit.snippet } : {}),
    }))

    matched.sort((left, right) =>
      sort === 'date'
        ? compareRefsByDateDesc(left.ref, right.ref)
        : right.score - left.score || compareRefsByDateDesc(left.ref, right.ref),
    )

    const hits: PaperHit[] = matched.slice(0, limit).map((item) => ({
      paper: this.toView(item.ref, state, catalogResult.notePresence.get(item.ref.id)),
      score: item.score,
      ...(item.snippet !== undefined ? { snippet: item.snippet } : {}),
    }))

    return {
      hits,
      totalMatched: matched.length,
      matchMode: catalogResult.matchMode,
      truncated: matched.length > hits.length,
    }
  }

  add(ids: string[]): AddResult {
    const projectRefsFile = this.requireProjectRefsFile()
    const uniqueIds = validateIdList(ids)

    const initial = this.reconcileProjectRefs()
    const globalById = new Map(initial.globalRefs.map((r) => [r.id, r]))
    const currentIds = new Set(initial.refs.map((r) => r.id))

    const toCheck: Reference[] = []
    for (const id of uniqueIds) {
      if (!currentIds.has(id)) {
        const ref = globalById.get(id)
        if (!ref) throw new Error(`Unknown paper ID: ${id}`)
        toCheck.push(ref)
      }
    }
    if (toCheck.length > 0) {
      checkSourceRoot(this.context.libraryDir)
      for (const ref of toCheck) {
        try {
          checkReadableSource(this.context.libraryDir, ref.md_path)
        } catch (error) {
          throw new Error(`Cannot validate paper ${ref.id}: ${errorMessage(error)}`, { cause: error })
        }
      }
    }

    const { addedIds, alreadyPresentIds } = withFileLock(`${projectRefsFile}.lock`, () => {
      const latestGlobal = readRefsJsonl(this.globalRefsPath, { allowMissing: false })
      const latestGlobalById = new Map(latestGlobal.map((r) => [r.id, r]))
      const currentProject = readRefsJsonl(projectRefsFile, { allowMissing: true })
      const reconciled = reconcileAgainstGlobal(currentProject, latestGlobal, projectRefsFile)

      const existingMap = new Map(reconciled.refs.map((r) => [r.id, r]))
      const added: string[] = []
      const alreadyPresent: string[] = []
      const merged = [...reconciled.refs]

      for (const id of uniqueIds) {
        if (existingMap.has(id)) {
          alreadyPresent.push(id)
          continue
        }
        const ref = latestGlobalById.get(id)
        if (!ref) throw new Error(`Unknown paper ID: ${id}`)
        checkSourceRoot(this.context.libraryDir)
        checkReadableSource(this.context.libraryDir, ref.md_path)
        existingMap.set(id, ref)
        merged.push(ref)
        added.push(id)
      }

      if (added.length > 0 || reconciled.changed || !existsSync(projectRefsFile)) {
        merged.sort(compareRefsById)
        writeRefsJsonlAtomic(projectRefsFile, merged)
      }
      return { addedIds: added, alreadyPresentIds: alreadyPresent }
    })

    // Register projectRefsFile in library state.json
    withFileLock(this.globalLockPath, () => {
      const state = readLocalState(this.statePath)
      if (!state.registeredProjects.includes(projectRefsFile)) {
        state.registeredProjects = [...state.registeredProjects, projectRefsFile]
        writeLocalStateAtomic(this.statePath, state)
      }
    })

    return {
      addedCount: addedIds.length,
      addedIds,
      alreadyPresentCount: alreadyPresentIds.length,
      alreadyPresentIds,
    }
  }

  remove(ids: string[]): RemoveResult {
    const projectRefsFile = this.requireProjectRefsFile()
    const uniqueIds = validateIdList(ids)

    let exists = false
    try {
      exists = lstatSync(projectRefsFile).isFile()
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) {
        throw new Error(`Cannot access project refs at ${projectRefsFile}: ${errorMessage(error)}`, { cause: error })
      }
    }
    if (!exists) {
      return {
        removedCount: 0,
        removedIds: [],
        alreadyAbsentCount: uniqueIds.length,
        alreadyAbsentIds: uniqueIds,
      }
    }

    return withFileLock(`${projectRefsFile}.lock`, () => {
      const current = readRefsJsonl(projectRefsFile, { allowMissing: true })
      const globalRefs = readRefsJsonl(this.globalRefsPath, { allowMissing: true })
      const reconciled =
        globalRefs.length > 0 || existsSync(this.globalRefsPath)
          ? reconcileAgainstGlobal(current, globalRefs, projectRefsFile)
          : { refs: current, changed: false }

      const currentIds = new Set(reconciled.refs.map((r) => r.id))
      const removedIds: string[] = []
      const alreadyAbsentIds: string[] = []
      const removeSet = new Set<string>()

      for (const id of uniqueIds) {
        if (currentIds.has(id)) {
          removedIds.push(id)
          removeSet.add(id)
        } else {
          alreadyAbsentIds.push(id)
        }
      }

      if (removedIds.length > 0 || reconciled.changed) {
        const remaining = reconciled.refs.filter((r) => !removeSet.has(r.id))
        writeRefsJsonlAtomic(projectRefsFile, remaining)
      }

      return {
        removedCount: removedIds.length,
        removedIds,
        alreadyAbsentCount: alreadyAbsentIds.length,
        alreadyAbsentIds,
      }
    })
  }

  exportBibtex(options: ExportOptions = {}): string {
    const scope = options.scope ?? 'all'
    if (scope !== 'all' && scope !== 'project') {
      throw new Error('Export scope must be all or project')
    }

    const baseRefs =
      scope === 'project' ? this.reconcileProjectRefs().refs : this.loadGlobalSnapshot().refs

    if (options.ids === undefined) {
      return formatBibtex(baseRefs)
    }

    const ids = validateIdList(options.ids)
    const byId = new Map(baseRefs.map((r) => [r.id, r]))
    const selected = ids.map((id) => {
      const ref = byId.get(id)
      if (!ref) throw new Error(`Unknown paper ID: ${id}`)
      return ref
    })
    return formatBibtex(selected)
  }
}
