import { withLibraryLock } from '../../search-query/src/library-lock.js'
import { withCatalog, refreshCatalog, commitIndexed, indexedMarkdownCount } from './catalog-index.js'
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  canonicalPath,
  cleanDoi,
  containsPath,
  isId,
  validCitationKey,
  withFileLock,
  writeAtomicText,
} from './fs-utils.js'
import { citationKey, formatBibtex, validateCitations } from './jsonl-repo.js'
import { hasReadableNote, outlineMarkdown, readMarkdownRange, prepareNote } from './markdown.js'
import { resolveExternalPdf } from './zotero.js'
import { executeCatalogSearch, executeSectionSearch } from './search-index.js'
import { readCatalog, resolveId } from './storage.js'
import type {
  AddResult,
  ExportOptions,
  ListOptions,
  ListResult,
  PaperContext,
  PaperHit,
  ProjectCheckResult,
  ReadOptions,
  ReadRange,
  ReadResult,
  Reference,
  ReferenceAuthor,
  ReferenceView,
  RemoveResult,
  SearchRequest,
  SearchResult,
  SourceLocator,
  SectionSearchResult,
  IndexCoverage,
  WriteNoteOptions,
  WriteNoteResult,
} from './types.js'

function requireRef(refs: Reference[], id: string): Reference {
  const ref = resolveId(refs, id)
  if (!ref) throw new Error(`Unknown paper ID in this scope: ${id}`)
  return ref
}

function select(refs: Reference[], ids: string[]): Reference[] {
  return [...new Set(ids.map((id) => requireRef(refs, id)))]
}

function positiveLimit(limit: number, maximum: number, operation: string): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum) {
    throw new Error(`${operation} limit must be an integer from 1 to ${maximum}`)
  }
}

function compareRefsById(left: { id: string }, right: { id: string }): number {
  return left.id.localeCompare(right.id, 'en')
}

function compareRefsByDateDesc(left: Reference, right: Reference): number {
  return (
    (right.published?.year ?? 0) - (left.published?.year ?? 0) ||
    (right.published?.month ?? 0) - (left.published?.month ?? 0) ||
    (right.published?.day ?? 0) - (left.published?.day ?? 0) ||
    compareRefsById(left, right)
  )
}

function matchesAuthorFilter(authors: ReferenceAuthor[], filterToken: string): boolean {
  const trimmed = filterToken.trim()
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
    (author) => author.last.toLowerCase() === last && author.first.toLowerCase().startsWith(firstPrefix),
  )
}

export class ScopedQueries {
  protected readonly context: PaperContext
  constructor(context: PaperContext) {
    const libraryDir = canonicalPath(resolve(context.libraryDir))
    this.context = { libraryDir }
    if (context.projectRefsFile !== undefined) {
      this.assertScope('project')
      const path = resolve(context.projectRefsFile)
      if (
        containsPath(libraryDir, canonicalPath(path)) ||
        lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
      ) {
        throw new Error('Project refs must be a regular file outside library storage')
      }
      this.context.projectRefsFile = path
    }
  }

  protected refs(globalRefs = readCatalog(this.context.libraryDir)): Reference[] {
    return globalRefs
  }

  private assertScope(scope?: string) {
    if (scope === 'project' && !(this instanceof ProjectPapers))
      throw new Error('Use forProject to bind a project scope')
  }

  private toView(ref: Reference, hasNote = hasReadableNote(this.context.libraryDir, ref.id)): ReferenceView {
    const { libraryDir } = this.context
    return {
      ...ref,
      mdPath: ref.md_path && join(libraryDir, ref.md_path),
      pdfPath: ref.pdf_path
        ? join(libraryDir, ref.pdf_path)
        : ref.external_pdf
          ? resolveExternalPdf(ref.external_pdf) ?? null
          : null,
      hasNote,
    }
  }

  list(options: ListOptions = {}): ListResult {
    this.assertScope(options.scope)
    const { offset = 0, limit = 50 } = options
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Paper list offset must be a nonnegative integer')
    positiveLimit(limit, 100, 'Paper list')
    const refs = this.refs()
    const papers = refs.slice(offset, offset + limit).map((ref) => this.toView(ref))
    const next = offset + papers.length
    return { papers, total: refs.length, nextOffset: next < refs.length ? next : null }
  }

  get(target: string): ReferenceView {
    const refs = this.refs()
    const key = target.trim()
    const byId = resolveId(refs, key)
    if (byId) return this.toView(byId)
    const doi = cleanDoi(key).toLowerCase()
    const match = refs.filter((ref) => doi && ref.doi?.toLowerCase() === doi)
    if (match.length) return this.toView(match[0])
    const root = this.context.libraryDir
    const path = key.replace(/#.*$/, '')
    const absolute = resolve(
      root,
      /^file:\/\//i.test(path) ? fileURLToPath(path) : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path,
    )
    const byPath = refs.find((ref) =>
      [
        ref.md_path && join(root, ref.md_path),
        ref.pdf_path && join(root, ref.pdf_path),
        ref.external_pdf ? resolveExternalPdf(ref.external_pdf) : undefined,
      ].some(
        (p) => p === absolute,
      ),
    )
    if (byPath) return this.toView(byPath)
    throw new Error(`Unknown paper ID, DOI, or path in this scope: ${key}`)
  }

  outline(id: string) {
    return outlineMarkdown(this.context.libraryDir, requireRef(this.refs(), id))
  }

  read(id: string, options?: ReadOptions): ReadResult
  read(locator: SourceLocator, options?: ReadRange): ReadResult
  read(target: string | SourceLocator, options: ReadOptions = {}): ReadResult {
    const id = typeof target === 'string' ? target : target.id
    const ref = requireRef(this.refs(), id)
    return readMarkdownRange(this.context.libraryDir, ref, typeof target === 'string' ? options : {
      startLine: options.startLine,
      endLine: options.endLine,
      section: target.section.sectionId,
      documentVersion: target.documentVersion,
    })
  }

  exportBibtex(options: ExportOptions = {}): string {
    this.assertScope(options.scope)
    const refs = this.refs()
    return formatBibtex(options.ids ? select(refs, options.ids) : refs)
  }

  inspect(): IndexCoverage {
    return withCatalog(this.context.libraryDir, (db, indexed) => {
      const ids = this.refs(indexed).map((ref) => ref.id)
      return { papersInScope: ids.length, papersWithMarkdown: indexedMarkdownCount(db, ids) }
    })
  }

  search(request: SearchRequest & { unit: 'section' }): SectionSearchResult
  search(request: SearchRequest): SearchResult
  search(request: SearchRequest): SearchResult {
    this.assertScope(request.scope?.kind)
    const limit = request.limit ?? 10
    positiveLimit(limit, 50, 'Paper search')

    const sort = request.sort ?? 'relevance'

    if (request.query !== undefined && request.query.trim().length === 0) {
      throw new Error('Paper search query must be nonblank when supplied')
    }
    const query = request.query?.trim()
    if (request.unit === 'section' && !query) throw new Error('Section search requires a query')
    if (request.perPaper !== undefined) {
      if (request.unit !== 'section') throw new Error('perPaper requires section search')
      positiveLimit(request.perPaper, 50, 'Per-paper')
    }

    if (request.title !== undefined && request.title.trim().length === 0) {
      throw new Error('Paper search title filter must be nonblank when supplied')
    }
    const title = request.title?.trim()

    let authors: string[] | undefined
    if (request.authors !== undefined) {
      if (request.authors.some((a) => !a.trim())) {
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

    if (request.venue !== undefined && !request.venue.trim()) {
      throw new Error('Paper search venue filter must be nonblank when supplied')
    }
    const venueFilter = request.venue?.trim().toLowerCase()

    if (request.doi !== undefined && !cleanDoi(request.doi)) {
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

    return withCatalog<SearchResult>(this.context.libraryDir, (db, indexed, notes) => {
      const refs = this.refs(indexed)
      const scopedRefs = request.scope?.kind === 'papers' ? select(refs, request.scope.ids) : refs
      const candidates = scopedRefs.filter((ref) => {
        if (authors && !authors.every((filter) => matchesAuthorFilter(ref.authors ?? [], filter))) {
          return false
        }
        if (yearFrom !== undefined || yearTo !== undefined) {
          if (!ref.published?.year) return false
          if (yearFrom !== undefined && ref.published.year < yearFrom) return false
          if (yearTo !== undefined && ref.published.year > yearTo) return false
        }
        if (venueFilter !== undefined && !ref.venue?.toLowerCase().includes(venueFilter)) {
          return false
        }
        if (doiFilter !== undefined && cleanDoi(ref.doi).toLowerCase() !== doiFilter) {
          return false
        }
        return true
      })

      if (!query && !title) {
        const sorted = [...candidates].sort(compareRefsByDateDesc)
        const hits: PaperHit[] = sorted.slice(0, limit).map((ref) => ({
          paper: this.toView(ref, notes.get(ref.id)),
          score: 0,
        }))
        return {
          hits,
          totalMatched: candidates.length,
          truncated: candidates.length > hits.length,
        }
      }

      const candidatesById = new Map(candidates.map((r) => [r.id, r]))
      const searchOptions = {
        db,
        scope: scopedRefs.map((ref) => ref.id),
        candidateIds: new Set(candidatesById.keys()),
        ...(title !== undefined ? { title } : {}),
      }
      if (request.unit === 'section') {
        const result = executeSectionSearch({ ...searchOptions, query: query! })
        const counts = new Map<string, number>()
        const byDate = (a: string, b: string) => compareRefsByDateDesc(candidatesById.get(a)!, candidatesById.get(b)!)
        const ranked = result.sort((a, b) =>
          (sort === 'date' ? byDate(a.id, b.id) : 0) ||
          b.score - a.score || byDate(a.id, b.id) || a.locator.section.startLine - b.locator.section.startLine,
        )
        // Offer the best match from each paper first, then fill spare slots without losing recall.
        const rounds: Array<typeof ranked> = [[], [], []]
        for (const hit of ranked) {
          const n = (counts.get(hit.id) ?? 0) + 1
          counts.set(hit.id, n)
          if (request.perPaper !== undefined && n > request.perPaper) continue
          const round = sort === 'date' || n === 1 ? 0 : n <= 3 ? 1 : 2
          rounds[round].push(hit)
        }
        const hits = rounds.flat().slice(0, limit).map(({ id, passage, ...hit }) => ({
          ...hit,
          ...passage(),
          paper: this.toView(candidatesById.get(id)!, notes.get(id)),
          matchedSections: counts.get(id)!,
        }))
        return {
          hits,
          totalMatched: ranked.length,
          totalMatchedPapers: counts.size,
          coverage: {
            papersInScope: scopedRefs.length,
            papersWithMarkdown: indexedMarkdownCount(db, searchOptions.scope),
          },
          truncated: ranked.length > hits.length,
        } satisfies SectionSearchResult
      }
      const catalogResult = executeCatalogSearch({ ...searchOptions, query })

      const matched = catalogResult.map((hit) => ({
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
        paper: this.toView(item.ref, notes.get(item.ref.id)),
        score: item.score,
        ...(item.snippet !== undefined ? { snippet: item.snippet } : {}),
      }))

      return {
        hits,
        totalMatched: matched.length,
        truncated: matched.length > hits.length,
      }
    })
  }
}

export class PaperQueries extends ScopedQueries {
  forProject(projectRefsFile: string): ProjectPapers {
    return new ProjectPapers({ libraryDir: this.context.libraryDir, projectRefsFile })
  }

  writeNote(id: string, content: string, options: WriteNoteOptions = {}): WriteNoteResult {
    const { libraryDir } = this.context
    return withLibraryLock(libraryDir, () => {
      const ref = requireRef(this.refs(), id)
      const commit = prepareNote(libraryDir, ref.id, content, options)
      return commitIndexed(libraryDir, ref, [], false, commit)
    })
  }

  refreshIndex(options: { rebuild?: boolean } = {}) {
    const { libraryDir } = this.context
    return withLibraryLock(libraryDir, () => refreshCatalog(libraryDir, this.refs(), Boolean(options.rebuild)))
  }
}

type Membership = { id: string; citationKey?: string }

export class ProjectPapers extends ScopedQueries {
  private snapshot(globalRefs = super.refs()) {
    const projectRefsFile = this.context.projectRefsFile!
    const stat = lstatSync(projectRefsFile, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error('Project refs must be a regular file')
    const text = stat ? readFileSync(projectRefsFile, 'utf8') : ''
    const members = new Map<string, Membership>()
    const check: ProjectCheckResult = {
      exists: !!stat,
      projectRefsFile,
      valid: true,
      status: stat ? 'valid' : 'absent',
      total: 0,
      missingInGlobal: [],
      parseErrors: [],
    }
    const keys = new Set<string>()
    const seen = new Set<string>()
    for (const [index, line] of text.split('\n').entries()) {
      if (!line.trim()) continue
      try {
        const item = JSON.parse(line)
        if (!isId(item?.id) || Object.keys(item).some((k) => k !== 'id' && k !== 'citationKey'))
          throw new Error('Expected project membership with id and optional citationKey')
        if (seen.has(item.id)) throw new Error('Duplicate project ID')
        seen.add(item.id)
        const ref = resolveId(globalRefs, item.id)
        const id = ref?.id ?? item.id
        if (!ref) check.missingInGlobal.push({ id })
        const key = item.citationKey
        if (key != null) {
          if (typeof key !== 'string' || !validCitationKey(key) || keys.has(key))
            throw new Error('Invalid or duplicate project citation key')
          if (members.get(id)?.citationKey) throw new Error(`Merged paper ${id} has conflicting project citation keys`)
          keys.add(key)
          members.set(id, { id, citationKey: key })
        } else members.set(id, members.get(id) ?? { id })
      } catch (error) {
        check.parseErrors.push({ line: index + 1, message: String(error) })
      }
    }
    check.total = members.size
    if (check.missingInGlobal.length) check.status = 'missing_in_global'
    if (check.parseErrors.length) check.status = 'invalid'
    check.valid = check.status === 'valid' || check.status === 'absent'
    return { check, globalRefs, members, keys }
  }

  checkProject(): ProjectCheckResult {
    return this.snapshot().check
  }

  private validated(indexed?: Reference[]) {
    const snapshot = this.snapshot(indexed)
    if (snapshot.check.parseErrors.length)
      throw new Error(snapshot.check.parseErrors.map((e) => `Line ${e.line}: ${e.message}`).join('; '))
    return snapshot
  }

  protected override refs(indexed?: Reference[]) {
    const { members, globalRefs, keys } = this.validated(indexed)
    return [...members.values()].map((m) => {
      const ref = requireRef(globalRefs, m.id)
      const key = ref.citationKey && !keys.has(ref.citationKey) ? ref.citationKey : null
      return { ...ref, citationKey: m.citationKey ?? key }
    })
  }

  private edit<T>(fn: (snapshot: ReturnType<ProjectPapers['validated']>) => T): T {
    const file = this.context.projectRefsFile!
    return withFileLock(file + '.lock', () => {
      const snapshot = this.validated()
      const serialize = () =>
        [...snapshot.members.values()]
          .sort(compareRefsById)
          .map((m) => JSON.stringify(m) + '\n')
          .join('')
      const before = serialize()
      const result = fn(snapshot)
      const after = serialize()
      if (after !== before) writeAtomicText(file, after, 'project')
      return result
    })
  }

  add(ids: string[]): AddResult {
    return this.edit(({ globalRefs, members }) => {
      const addedIds: string[] = [],
        alreadyPresentIds: string[] = []
      for (const { id } of select(globalRefs, ids)) {
        if (members.has(id)) alreadyPresentIds.push(id)
        else {
          members.set(id, { id })
          addedIds.push(id)
        }
      }
      return { addedIds, alreadyPresentIds, addedCount: addedIds.length, alreadyPresentCount: alreadyPresentIds.length }
    })
  }

  remove(ids: string[]): RemoveResult {
    return this.edit(({ globalRefs, members }) => {
      const removedIds: string[] = [],
        alreadyAbsentIds: string[] = []
      for (const id of new Set(ids.map((key) => resolveId(globalRefs, key)?.id ?? key))) {
        if (members.delete(id)) removedIds.push(id)
        else alreadyAbsentIds.push(id)
      }
      return {
        removedIds,
        alreadyAbsentIds,
        removedCount: removedIds.length,
        alreadyAbsentCount: alreadyAbsentIds.length,
      }
    })
  }

  cite(id: string): string {
    return this.edit(({ globalRefs, members, keys }) => {
      const ref = requireRef(globalRefs, id)
      const member = members.get(ref.id)
      if (!member) throw new Error(`Paper ${id} is outside this project`)
      if (member.citationKey) return member.citationKey
      validateCitations([ref])
      member.citationKey = citationKey(ref, keys)
      return member.citationKey
    })
  }
}
