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
}

export interface PaperInput {
  metadata?: Partial<PaperMetadata>
  documents?: DocumentInput[]
  source?: SourceRef
}

export interface ImportResult {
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
}

export interface WriteNoteOptions {
  overwrite?: boolean
}

export interface WriteNoteResult {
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
export type SearchMatchMode = 'filter_only' | 'all_terms' | 'partial_fallback'

export interface SearchRequest {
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
  matchMode: SearchMatchMode
  truncated: boolean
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
