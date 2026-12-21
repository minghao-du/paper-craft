export interface ReferenceAuthor {
  first: string
  last: string
  role: string
}

export interface PublicationDate {
  year: number
  month?: number
  day?: number
}

export interface PaperMetadata {
  citationKey: string | null
  item_type: string | null
  doi: string | null
  isbn: string | null
  issn: string | null
  pmid: string | null
  pmcid: string | null
  arxiv_id: string | null
  url: string | null
  title: string | null
  authors: ReferenceAuthor[] | null
  published: PublicationDate | null
  venue: string | null
  journal_abbreviation: string | null
  publisher: string | null
  place: string | null
  volume: string | null
  issue: string | null
  pages: string | null
  edition: string | null
  series: string | null
  language: string | null
  abstract: string | null
}

export interface SourceRef {
  type: string
  library?: string
  id: string
}

export interface DocumentInput {
  kind: 'pdf' | 'markdown' | 'attachment'
  path: string
  /** External documents are referenced in place and never copied into the library. */
  external?: ExternalDocumentRef
}

export interface ExternalDocumentRef {
  provider: 'zotero'
  profile: string
  library: string
  itemKey: string
  attachmentKey: string
  location: 'storage' | 'base'
  relativePath: string
}

export interface PaperInput {
  metadata?: Partial<PaperMetadata>
  documents?: DocumentInput[]
  source?: SourceRef
}

export interface ImportResult {
  indexWarning?: string
  status: 'added' | 'updated' | 'unchanged' | 'failed'
  id?: string
  error?: string
  conflicts?: string[]
  possibleDuplicates?: string[]
}

export interface Reference extends PaperMetadata {
  id: string
  aliases: string[]
  sources: SourceRef[]
  md_path: string | null
  pdf_path: string | null
  attachments: string[]
  external_pdf: ExternalDocumentRef | null
  external_pdfs: ExternalDocumentRef[]
}

export interface PaperContext {
  libraryDir: string
  projectRefsFile?: string
}

export type ReferenceView = Reference & {
  mdPath: string | null
  pdfPath: string | null
  hasNote: boolean
}

export interface ListOptions {
  scope?: 'all' | 'project'
  offset?: number
  limit?: number
}

export interface ListResult {
  papers: ReferenceView[]
  total: number
  nextOffset: number | null
}

export interface ReadRange {
  startLine?: number
  endLine?: number
}

export interface ReadOptions extends ReadRange {
  notes?: boolean
  section?: string
  documentVersion?: string
  expectedHash?: string
}

export interface PaperSection {
  sectionId: string
  sectionPath: string[]
  parentId: string | null
  startLine: number
  /** Last line owned by this node, excluding subsections. */
  ownEndLine: number
  /** Last readable line, including subsections. */
  endLine: number
}

export interface SourceLocator {
  id: string
  md_path: string
  contentHash: string
  documentVersion: string
  section: PaperSection
}

export interface PaperOutline extends Omit<SourceLocator, 'section'> {
  sections: PaperSection[]
}

export interface WriteNoteOptions {
  overwrite?: boolean
}

export interface WriteNoteResult {
  indexWarning?: string
  id: string
  note_path: string
  notePath: string
  overwritten: boolean
  lines: number
  chars: number
}

export interface ReadResult {
  id: string
  contentHash: string
  source: 'paper' | 'notes'
  md_path: string
  mdPath: string
  title: string
  text: string
  startLine: number
  endLine: number
  nextLine: number | null
}

export type SearchScope = { kind: 'all' } | { kind: 'project' } | { kind: 'papers'; ids: string[] }

export type SearchSort = 'relevance' | 'date'

export interface SearchRequest {
  unit?: 'paper' | 'section'
  perPaper?: number
  scope?: SearchScope
  query?: string
  title?: string
  authors?: string[]
  yearFrom?: number
  yearTo?: number
  venue?: string
  doi?: string
  sort?: SearchSort
  limit?: number
}

export interface PaperHit {
  paper: ReferenceView
  score: number
  snippet?: string
}

export interface SearchResult {
  hits: PaperHit[]
  totalMatched: number
  truncated: boolean
}

export interface SectionHit extends PaperHit {
  snippet: string
  locator: SourceLocator
  rangesTruncated: boolean
  matchedRanges: Array<{ startLine: number; endLine: number }>
  matchedSections: number
}

export interface IndexCoverage {
  papersInScope: number
  papersWithMarkdown: number
}

export interface SectionSearchResult extends SearchResult {
  hits: SectionHit[]
  totalMatchedPapers: number
  coverage: IndexCoverage
}

export interface AddResult {
  addedCount: number
  addedIds: string[]
  alreadyPresentCount: number
  alreadyPresentIds: string[]
}

export interface RemoveResult {
  removedCount: number
  removedIds: string[]
  alreadyAbsentCount: number
  alreadyAbsentIds: string[]
}

export interface ExportOptions {
  scope?: 'all' | 'project'
  ids?: string[]
}

export interface ProjectCheckResult {
  exists: boolean
  projectRefsFile: string
  valid: boolean
  status: 'absent' | 'valid' | 'invalid' | 'missing_in_global'
  total: number
  missingInGlobal: Array<{ id: string }>
  parseErrors: Array<{ line: number; message: string }>
}
