export type AssessmentScope = 'domain' | 'targeted';

export type AssessmentStatus = 'updated' | 'no_op' | 'blocked';

export interface IngestionRecord {
  source_key: string;
  paper_id?: string;
  source_version: string;
  assessment: AssessmentScope;
  question?: string;
  status: AssessmentStatus;
  files: string[];
  reason: string;
  processed_at: string;
}

export interface HeadingOutline {
  depth: number;
  title: string;
  slug: string;
  startLine: number;
  endLine: number;
}

export interface TopicOverview {
  domain: string;
  topicPath: string;
  fullRelPath: string;
  title: string;
  summary: string;
  headings: HeadingOutline[];
  links: string[];
  baselineDigest: string;
  lines: number;
}

export interface TopicInspectResult extends TopicOverview {
  sources: IngestionRecord[];
}

export interface DomainOverview {
  domain: string;
  readmeDigest: string;
  scopeSummary: string;
  includeSectionPresent: boolean;
  excludeSectionPresent: boolean;
  knowledgeGaps: string[];
  topicCount: number;
  topics: Array<{
    topicPath: string;
    title: string;
    summary: string;
    baselineDigest: string;
  }>;
}

export interface InspectLibraryResult {
  libraryDir: string;
  exists: boolean;
  rootReadmeDigest: string | null;
  domains: DomainOverview[];
}

export interface ReadTopicResult {
  domain: string;
  topicPath: string;
  fullRelPath: string;
  title: string;
  section?: string;
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  baselineDigest: string;
}

export interface SearchHit {
  domain: string;
  topicPath: string;
  fullRelPath: string;
  title: string;
  section?: string;
  score: number;
  snippet: string;
  baselineDigest: string;
}

export interface SearchKnowledgeResult {
  hits: SearchHit[];
  totalMatched: number;
  domainsSearched: string[];
  matchMode: 'all_terms' | 'partial_fallback';
}

export interface AssessStatusResult {
  domain: string;
  sourceKey: string;
  sourceVersion: string;
  requestedScope: AssessmentScope;
  shouldSkip: boolean;
  reason: string;
  latestMatchingRecord: IngestionRecord | null;
  historyCount: number;
}

export type FileMutation =
  | { op: 'upsert'; path: string; content: string }
  | { op: 'delete'; path: string }
  | { op: 'move'; from: string; to: string; content?: string };

export interface ExpectedBaseline {
  path: string;
  digest: string | null;
}

export interface AssessmentInput {
  source_key: string;
  paper_id?: string;
  source_version: string;
  assessment: AssessmentScope;
  question?: string;
  status: AssessmentStatus;
  reason: string;
  processed_at?: string;
}

export interface MutationBatch {
  domain: string;
  allowCrossDomainPaths?: boolean;
  expectedBaselines: ExpectedBaseline[];
  mutations: FileMutation[];
  assessment?: AssessmentInput;
}

export type IntegrityIssueCode =
  | 'missing_domain_readme'
  | 'missing_scope_section'
  | 'broken_relative_link'
  | 'link_outside_root'
  | 'forbidden_private_reference'
  | 'forbidden_external_reference'
  | 'invalid_topic_filename'
  | 'malformed_ingestion_record';

export interface IntegrityIssue {
  code: IntegrityIssueCode;
  domain?: string;
  file: string;
  line?: number;
  message: string;
}

export interface IntegrityReport {
  valid: boolean;
  domainsChecked: string[];
  topicFilesChecked: number;
  issues: IntegrityIssue[];
}

export interface ApplyResult {
  indexWarning?: string;
  domain: string;
  changedFiles: Array<{ path: string; digest: string | null }>;
  recordedAssessment: IngestionRecord | null;
  integrity: IntegrityReport;
}

export interface ProjectKnowledgeCheckResult {
  exists: boolean;
  configPath: string;
  valid: boolean;
  domains: string[];
  missingDomains: string[];
  errors: string[];
}

export interface PaperCatalogEntry {
  id: string;
  doi?: string;
}

export interface PaperCatalogSeam {
  hasPaper(idOrKey: string): boolean;
  resolvePaper?(idOrKey: string): PaperCatalogEntry | null;
}

export interface KnowledgeContext {
  libraryDir: string;
  projectDir?: string;
  paperCatalog?: PaperCatalogSeam;
}

export class KnowledgeError extends Error {
  readonly code: string;
  readonly details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'KnowledgeError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
