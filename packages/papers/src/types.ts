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

export interface Reference {
  id: string
  zotero_key: string
  item_type: string
  doi: string
  isbn?: string
  issn?: string
  pmid?: string
  pmcid?: string
  arxiv_id?: string
  url?: string
  title: string
  authors: ReferenceAuthor[]
  published: PublicationDate
  venue: string
  journal_abbreviation?: string
  publisher?: string
  place?: string
  volume?: string
  issue?: string
  pages?: string
  edition?: string
  series?: string
  language?: string
  abstract: string
  md_path: string
  pdf_path?: string
}

export type ReferenceView = Reference & {
  mdPath: string
  pdfPath?: string
  hasNote: boolean
}

export interface ZoteroSourceItem {
  itemKey: string
  citationKey?: string
  itemType: string
  title: string
  authors: ReferenceAuthor[]
  published: PublicationDate
  venue: string
  journalAbbreviation?: string
  publisher?: string
  place?: string
  volume?: string
  issue?: string
  pages?: string
  edition?: string
  series?: string
  language?: string
  abstract: string
  doi: string
  isbn?: string
  issn?: string
  pmid?: string
  pmcid?: string
  arxivId?: string
  url?: string
  pdfAttachments: Array<{ filename: string; pdfPath?: string }>
}

export interface ZoteroSnapshot {
  items: ZoteroSourceItem[]
  pdfBaseDir?: string
  zoteroDir?: string
}

export interface MetadataSource {
  load(): ZoteroSnapshot
}

export interface PaperContext {
  libraryDir: string
  projectRefsFile?: string
  zoteroDir?: string
  metadataSource?: MetadataSource
}

export interface IdChange {
  zoteroKey: string
  oldId: string
  newId: string
}

export interface ProjectSyncWarning {
  projectRefsFile: string
  code: 'missing_in_global' | 'sync_failed'
  paperId?: string
  message: string
}

export interface SyncOptions {
  dryRun?: boolean
}

export interface SyncResult {
  dryRun: boolean
  total: number
  added: number
  updated: number
  removed: number
  unchanged: number
  idChanges: IdChange[]
  refreshedProjects: number
  projectWarnings: ProjectSyncWarning[]
  changes: Reference[]
  truncated: boolean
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
  source: 'paper' | 'notes'
  md_path: string
  mdPath: string
  title: string
  text: string
  startLine: number
  endLine: number
  nextLine: number | null
}

export type SearchScope =
  | { kind: 'all' }
  | { kind: 'project' }
  | { kind: 'papers'; ids: string[] }

export type SearchSort = 'relevance' | 'date'
export type SearchMatchMode = 'filter_only' | 'all_terms' | 'partial_fallback'

export interface SearchRequest {
  scope: SearchScope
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

export type ProjectCheckStatus =
  | 'absent'
  | 'valid'
  | 'needs_refresh'
  | 'missing_in_global'
  | 'invalid'
  | 'repaired'

export interface ProjectCheckOptions {
  repair?: boolean
  dryRun?: boolean
}

export interface ProjectCheckResult {
  exists: boolean
  projectRefsFile: string
  valid: boolean
  status: ProjectCheckStatus
  total: number
  globalIndexPresent: boolean
  staleCount: number
  missingInGlobal: Array<{ id: string; zoteroKey: string; title: string }>
  parseErrors: Array<{ line: number; message: string }>
  repairable: Array<{ line: number; matchedId: string; zoteroKey: string }>
  unresolvable: Array<{ line: number; reason: string }>
  repaired: boolean
}
