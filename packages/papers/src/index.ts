export { canonicalPath, formatBibtex } from './jsonl-repo.js'
export { PaperStore } from './store.js'
export { cleanDoi, parseZoteroDate, ZoteroSqliteSource } from './zotero.js'

export type {
  AddResult,
  ExportOptions,
  IdChange,
  ListOptions,
  ListResult,
  MetadataSource,
  PaperContext,
  PaperExcerpt,
  PaperHit,
  ProjectCheckOptions,
  ProjectCheckResult,
  ProjectCheckStatus,
  ProjectSyncWarning,
  PublicationDate,
  ReadRange,
  ReadResult,
  Reference,
  ReferenceAuthor,
  ReferenceView,
  RemoveResult,
  SearchDiagnostic,
  SearchRequest,
  SearchResult,
  SearchScope,
  SyncOptions,
  SyncResult,
  ZoteroSnapshot,
  ZoteroSourceItem,
} from './types.js'
