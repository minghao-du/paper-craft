import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  assertSymlinkContainment,
  canonicalPath,
  containsPath,
  decodeUtf8Strict,
  hasErrnoCode,
  readFileUtf8Contained,
  withFileLock,
  writeAtomicText,
} from './fs-utils.js';
import {
  computeDigest,
  evaluateAssessmentSkip,
  isValidDomainSlug,
  parseDomainReadme,
  parseIngestionJsonl,
  parseMarkdownTopic,
  parseProjectKnowledgeConfig,
  sliceTopicSection,
  validateIngestionRecord,
  validateKnowledgeRelPath,
  validateVirtualSnapshot,
} from './model.js';
import { SearchTopicFile, searchKnowledgeIndex } from './search-index.js';
import {
  ApplyResult,
  AssessStatusResult,
  AssessmentScope,
  DomainOverview,
  FileMutation,
  IngestionRecord,
  InspectLibraryResult,
  IntegrityIssue,
  IntegrityReport,
  KnowledgeContext,
  KnowledgeError,
  MutationBatch,
  PaperCatalogSeam,
  ProjectKnowledgeCheckResult,
  ReadTopicResult,
  SearchKnowledgeResult,
  TopicInspectResult,
} from './types.js';

export class KnowledgeStore {
  readonly libraryDir: string;
  readonly projectDir?: string;
  readonly paperCatalog?: PaperCatalogSeam;

  constructor(context: KnowledgeContext) {
    if (!context || typeof context.libraryDir !== 'string' || context.libraryDir.trim().length === 0) {
      throw new KnowledgeError('invalid_input', 'libraryDir must be a non-empty path');
    }
    this.libraryDir = resolve(context.libraryDir);
    if (context.projectDir !== undefined) {
      this.projectDir = resolve(context.projectDir);
    }
    if (context.paperCatalog !== undefined) {
      this.paperCatalog = context.paperCatalog;
    }
  }

  private getCanonicalLibraryRoot(): string {
    return canonicalPath(this.libraryDir);
  }

  private ensureLibraryDirOrNull(): string | null {
    let stat;
    try {
      stat = lstatSync(this.libraryDir);
    } catch (error) {
      if (hasErrnoCode(error, 'ENOENT')) {
        return null;
      }
      throw error;
    }
    const canonicalRoot = this.getCanonicalLibraryRoot();
    if (stat.isSymbolicLink()) {
      const targetStat = statSync(canonicalRoot);
      if (!targetStat.isDirectory()) {
        throw new KnowledgeError('invalid_library_dir', `Knowledge library path is not a directory: ${this.libraryDir}`);
      }
      return canonicalRoot;
    }
    if (!stat.isDirectory()) {
      throw new KnowledgeError('invalid_library_dir', `Knowledge library path is not a directory: ${this.libraryDir}`);
    }
    return canonicalRoot;
  }

  private walkDirectoryMarkdown(
    canonicalRoot: string,
    relSegments: string[],
    visit: (relPath: string, absPath: string) => void,
    visitedRealDirs: Set<string>,
  ): void {
    const absDir = join(this.libraryDir, ...relSegments);
    assertSymlinkContainment(this.libraryDir, canonicalRoot, relSegments);
    const realDir = realpathSync(absDir);
    if (visitedRealDirs.has(realDir)) return;
    visitedRealDirs.add(realDir);

    const entries = readdirSync(absDir).sort();
    for (const entry of entries) {
      if (entry === '.git' || entry === '.meta' || entry === '.lock') continue;
      const entrySegments = [...relSegments, entry];
      assertSymlinkContainment(this.libraryDir, canonicalRoot, entrySegments);

      const absEntry = join(this.libraryDir, ...entrySegments);
      const stat = lstatSync(absEntry);
      const effectiveStat = stat.isSymbolicLink() ? statSync(realpathSync(absEntry)) : stat;

      if (effectiveStat.isDirectory()) {
        if (entry.startsWith('.')) continue;
        this.walkDirectoryMarkdown(canonicalRoot, entrySegments, visit, visitedRealDirs);
      } else if (effectiveStat.isFile() && entry.endsWith('.md')) {
        visit(entrySegments.join('/'), absEntry);
      }
    }
  }

  private loadAllMarkdownFiles(): {
    exists: boolean;
    files: Map<string, string>;
    topLevelDirs: string[];
  } {
    const canonicalRoot = this.ensureLibraryDirOrNull();
    const files = new Map<string, string>();
    if (!canonicalRoot) {
      return { exists: false, files, topLevelDirs: [] };
    }

    const topEntries = readdirSync(this.libraryDir).sort();
    const topLevelDirs: string[] = [];
    const visitedRealDirs = new Set<string>([canonicalRoot]);

    for (const entry of topEntries) {
      if (entry === '.git' || entry === '.meta' || entry === '.lock') continue;
      assertSymlinkContainment(this.libraryDir, canonicalRoot, [entry]);
      const absEntry = join(this.libraryDir, entry);
      const stat = lstatSync(absEntry);
      const effectiveStat = stat.isSymbolicLink() ? statSync(realpathSync(absEntry)) : stat;

      if (effectiveStat.isDirectory()) {
        if (entry.startsWith('.')) continue;
        topLevelDirs.push(entry);
        this.walkDirectoryMarkdown(canonicalRoot, [entry], (relPath, absPath) => {
          files.set(relPath, decodeUtf8Strict(readFileSync(absPath), absPath));
        }, visitedRealDirs);
      } else if (effectiveStat.isFile() && entry.endsWith('.md')) {
        files.set(entry, decodeUtf8Strict(readFileSync(absEntry), absEntry));
      }
    }

    return { exists: true, files, topLevelDirs };
  }

  private discoverDomainDirs(canonicalRoot: string): string[] {
    const entries = readdirSync(this.libraryDir).sort();
    const domains: string[] = [];
    for (const entry of entries) {
      if (entry === '.git' || entry === '.meta' || entry === '.lock' || entry.startsWith('.')) continue;
      assertSymlinkContainment(this.libraryDir, canonicalRoot, [entry]);
      const absEntry = join(this.libraryDir, entry);
      const stat = lstatSync(absEntry);
      const effectiveStat = stat.isSymbolicLink() ? statSync(realpathSync(absEntry)) : stat;
      if (effectiveStat.isDirectory() && isValidDomainSlug(entry)) {
        domains.push(entry);
      }
    }
    return domains;
  }

  private visitDomainMarkdown(
    canonicalRoot: string,
    domain: string,
    visit: (relPath: string, absPath: string) => void,
  ): void {
    assertSymlinkContainment(this.libraryDir, canonicalRoot, [domain]);
    const absDomain = join(this.libraryDir, domain);
    let stat;
    try {
      stat = lstatSync(absDomain);
    } catch (error) {
      if (hasErrnoCode(error, 'ENOENT')) return;
      throw error;
    }
    const effectiveStat = stat.isSymbolicLink() ? statSync(realpathSync(absDomain)) : stat;
    if (!effectiveStat.isDirectory()) return;
    this.walkDirectoryMarkdown(canonicalRoot, [domain], visit, new Set<string>());
  }

  private loadDomainFiles(canonicalRoot: string, domain: string): Map<string, string> {
    const files = new Map<string, string>();
    this.visitDomainMarkdown(canonicalRoot, domain, (relPath, absPath) => {
      files.set(relPath, decodeUtf8Strict(readFileSync(absPath), absPath));
    });
    return files;
  }

  private *listSearchTopics(canonicalRoot: string, domains: string[]): Iterable<SearchTopicFile> {
    for (const domain of domains) {
      const files: SearchTopicFile[] = [];
      this.visitDomainMarkdown(canonicalRoot, domain, (relPath, absPath) => {
        const topicPath = relPath.slice(domain.length + 1);
        if (topicPath === 'README.md') return;
        const stat = statSync(absPath, { bigint: true, throwIfNoEntry: false });
        if (!stat?.isFile()) return;
        const { dev, ino, size, mtimeNs, ctimeNs } = stat;
        files.push({
          domain,
          topicPath,
          fingerprint: [dev, ino, size, mtimeNs, ctimeNs].join(':'),
          read: () => readFileUtf8Contained(this.libraryDir, canonicalRoot, relPath.split('/')),
        });
      });
      yield* files;
    }
  }

  private resolvePrimaryCheckout(projectDir: string): string {
    const resolvedProjectDir = resolve(projectDir);
    let isDir: boolean;
    try {
      isDir = existsSync(resolvedProjectDir) && statSync(resolvedProjectDir).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      throw new KnowledgeError('invalid_project_dir', `Project directory does not exist: ${resolvedProjectDir}`);
    }

    const gitResult = spawnSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: resolvedProjectDir,
      encoding: 'utf8',
    });
    if (gitResult.status === 0 && typeof gitResult.stdout === 'string') {
      const firstWorktreeLine = gitResult.stdout
        .split(/\r?\n/)
        .find((line) => line.startsWith('worktree '));
      if (firstWorktreeLine) {
        const primaryPath = firstWorktreeLine.slice('worktree '.length).trim();
        if (primaryPath.length > 0) {
          return resolve(primaryPath);
        }
      }
    }

    return resolvedProjectDir;
  }

  resolveProjectDomains(projectDir?: string): string[] {
    const targetDir = projectDir ?? this.projectDir;
    if (!targetDir) return [];
    const primaryCheckout = this.resolvePrimaryCheckout(targetDir);
    const configPath = join(primaryCheckout, '.paper-craft', 'knowledge.json');
    let raw: string;
    try {
      raw = decodeUtf8Strict(readFileSync(configPath), configPath);
    } catch (error) {
      if (hasErrnoCode(error, 'ENOENT')) {
        return [];
      }
      throw error;
    }
    return parseProjectKnowledgeConfig(raw).domains;
  }

  checkProject(projectDir: string): ProjectKnowledgeCheckResult {
    const primaryCheckout = this.resolvePrimaryCheckout(projectDir);
    const configPath = join(primaryCheckout, '.paper-craft', 'knowledge.json');
    let raw: string;
    try {
      raw = decodeUtf8Strict(readFileSync(configPath), configPath);
    } catch (error) {
      if (hasErrnoCode(error, 'ENOENT')) {
        return {
          exists: false,
          configPath,
          valid: true,
          domains: [],
          missingDomains: [],
          errors: [],
        };
      }
      return {
        exists: true,
        configPath,
        valid: false,
        domains: [],
        missingDomains: [],
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }

    let domains: string[];
    try {
      domains = parseProjectKnowledgeConfig(raw).domains;
    } catch (error) {
      return {
        exists: true,
        configPath,
        valid: false,
        domains: [],
        missingDomains: [],
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }

    const canonicalRoot = this.ensureLibraryDirOrNull();
    const missingDomains: string[] = [];
    for (const domain of domains) {
      if (!canonicalRoot) {
        missingDomains.push(domain);
        continue;
      }
      const readme = readFileUtf8Contained(this.libraryDir, canonicalRoot, [domain, 'README.md']);
      if (readme === null) {
        missingDomains.push(domain);
      }
    }

    return {
      exists: true,
      configPath,
      valid: missingDomains.length === 0,
      domains,
      missingDomains,
      errors: [],
    };
  }

  inspect(options: { domains?: string[]; topic?: string } = {}): InspectLibraryResult | TopicInspectResult {
    if (options.topic !== undefined) {
      const validated = validateKnowledgeRelPath(options.topic);
      if (validated.domain === null) {
        throw new KnowledgeError('invalid_input', `Topic path must belong to a domain: ${options.topic}`);
      }
      const canonicalRoot = this.ensureLibraryDirOrNull();
      if (!canonicalRoot) {
        throw new KnowledgeError('topic_not_found', `Topic not found (library does not exist): ${validated.relPath}`);
      }
      const content = readFileUtf8Contained(
        this.libraryDir,
        canonicalRoot,
        validated.relPath.split('/'),
      );
      if (content === null) {
        throw new KnowledgeError('topic_not_found', `Topic not found: ${validated.relPath}`);
      }
      const overview = parseMarkdownTopic(validated.domain, validated.subPath, content);
      const { records, errors } = this.readDomainIngestionRecords(canonicalRoot, validated.domain);
      if (errors.length > 0) {
        throw new KnowledgeError(
          'malformed_ingestion_record',
          `Malformed ingestion record in ${validated.domain}/.meta/ingestion.jsonl at line ${errors[0].line}: ${errors[0].message}`,
          { domain: validated.domain, errors },
        );
      }
      const sources = records.filter((r) => r.status === 'updated' && r.files.includes(validated.subPath));
      return { ...overview, sources };
    }

    const canonicalRoot = this.ensureLibraryDirOrNull();
    if (!canonicalRoot) {
      return {
        libraryDir: this.libraryDir,
        exists: false,
        rootReadmeDigest: null,
        domains: [],
      };
    }

    const rootReadme = readFileUtf8Contained(this.libraryDir, canonicalRoot, ['README.md']);
    const rootReadmeDigest = rootReadme !== null ? computeDigest(rootReadme) : null;

    let targetDomains: string[];
    if (options.domains !== undefined) {
      const seen = new Set<string>();
      targetDomains = [];
      for (const domain of options.domains) {
        if (!isValidDomainSlug(domain)) {
          throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${domain}`);
        }
        if (!seen.has(domain)) {
          seen.add(domain);
          targetDomains.push(domain);
        }
      }
      targetDomains.sort();
    } else {
      targetDomains = this.discoverDomainDirs(canonicalRoot);
    }

    const domainOverviews: DomainOverview[] = [];
    for (const domain of targetDomains) {
      const files = this.loadDomainFiles(canonicalRoot, domain);
      if (files.size === 0) continue;

      const readmePath = `${domain}/README.md`;
      const readmeContent = files.get(readmePath);
      const parsedReadme =
        readmeContent !== undefined ? parseDomainReadme(domain, readmeContent) : null;

      const topics: DomainOverview['topics'] = [];
      for (const [relPath, content] of [...files.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (relPath === readmePath) continue;
        const subPath = relPath.slice(domain.length + 1);
        const parsed = parseMarkdownTopic(domain, subPath, content);
        topics.push({
          topicPath: parsed.topicPath,
          title: parsed.title,
          summary: parsed.summary,
          baselineDigest: parsed.baselineDigest,
        });
      }

      domainOverviews.push({
        domain,
        readmeDigest: parsedReadme ? parsedReadme.readmeDigest : '',
        scopeSummary: parsedReadme ? parsedReadme.scopeSummary : '',
        includeSectionPresent: parsedReadme ? parsedReadme.includeSectionPresent : false,
        excludeSectionPresent: parsedReadme ? parsedReadme.excludeSectionPresent : false,
        knowledgeGaps: parsedReadme ? parsedReadme.knowledgeGaps : [],
        topicCount: topics.length,
        topics,
      });
    }

    return {
      libraryDir: this.libraryDir,
      exists: true,
      rootReadmeDigest,
      domains: domainOverviews,
    };
  }

  read(topicFullRelPath: string, options: { section?: string } = {}): ReadTopicResult {
    const validated = validateKnowledgeRelPath(topicFullRelPath);
    if (validated.domain === null) {
      throw new KnowledgeError('invalid_input', `Topic path must belong to a domain: ${topicFullRelPath}`);
    }
    const canonicalRoot = this.ensureLibraryDirOrNull();
    if (!canonicalRoot) {
      throw new KnowledgeError('topic_not_found', `Topic not found: ${validated.relPath}`);
    }

    const content = readFileUtf8Contained(
      this.libraryDir,
      canonicalRoot,
      validated.relPath.split('/'),
    );
    if (content === null) {
      throw new KnowledgeError('topic_not_found', `Topic not found: ${validated.relPath}`);
    }

    const overview = parseMarkdownTopic(validated.domain, validated.subPath, content);
    if (options.section !== undefined) {
      const sliced = sliceTopicSection(overview, content, options.section);
      return {
        domain: validated.domain,
        topicPath: validated.subPath,
        fullRelPath: validated.relPath,
        title: overview.title,
        section: sliced.heading.title,
        content: sliced.content,
        startLine: sliced.startLine,
        endLine: sliced.endLine,
        totalLines: sliced.totalLines,
        baselineDigest: overview.baselineDigest,
      };
    }

    return {
      domain: validated.domain,
      topicPath: validated.subPath,
      fullRelPath: validated.relPath,
      title: overview.title,
      content,
      startLine: 1,
      endLine: overview.lines,
      totalLines: overview.lines,
      baselineDigest: overview.baselineDigest,
    };
  }

  search(
    query: string,
    options: { domains?: string[]; all?: boolean; limit?: number } = {},
  ): SearchKnowledgeResult {
    if (typeof query !== 'string' || query.trim().length === 0) {
      throw new KnowledgeError('invalid_input', 'Search query must be a non-empty string');
    }
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
      throw new KnowledgeError('invalid_input', 'Search limit must be a positive integer');
    }

    const canonicalRoot = this.ensureLibraryDirOrNull();
    let domainsSearched: string[];
    if (options.all) {
      domainsSearched = canonicalRoot ? this.discoverDomainDirs(canonicalRoot) : [];
    } else if (options.domains !== undefined && options.domains.length > 0) {
      const seen = new Set<string>();
      domainsSearched = [];
      for (const d of options.domains) {
        if (!isValidDomainSlug(d)) {
          throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${d}`);
        }
        if (!seen.has(d)) {
          seen.add(d);
          domainsSearched.push(d);
        }
      }
      domainsSearched.sort();
    } else if (this.projectDir !== undefined) {
      domainsSearched = this.resolveProjectDomains(this.projectDir);
    } else {
      domainsSearched = canonicalRoot ? this.discoverDomainDirs(canonicalRoot) : [];
    }

    if (!canonicalRoot || domainsSearched.length === 0) {
      return {
        hits: [],
        totalMatched: 0,
        domainsSearched,
        matchMode: 'all_terms',
      };
    }

    return searchKnowledgeIndex(query, {
      libraryRoot: canonicalRoot,
      domainsSearched,
      listTopics: () => this.listSearchTopics(canonicalRoot, domainsSearched),
      limit: options.limit,
    });
  }

  private readDomainIngestionRecords(
    canonicalRoot: string | null,
    domain: string,
  ): { records: IngestionRecord[]; errors: Array<{ line: number; message: string }> } {
    if (!canonicalRoot) {
      return { records: [], errors: [] };
    }
    const content = readFileUtf8Contained(this.libraryDir, canonicalRoot, [
      domain,
      '.meta',
      'ingestion.jsonl',
    ]);
    if (content === null) {
      return { records: [], errors: [] };
    }
    return parseIngestionJsonl(content);
  }

  assessStatus(params: {
    domain: string;
    sourceKey: string;
    sourceVersion: string;
    scope: AssessmentScope;
    question?: string;
  }): AssessStatusResult {
    if (!isValidDomainSlug(params.domain)) {
      throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${params.domain}`);
    }
    const canonicalRoot = this.ensureLibraryDirOrNull();
    const { records, errors } = this.readDomainIngestionRecords(canonicalRoot, params.domain);
    if (errors.length > 0) {
      throw new KnowledgeError(
        'malformed_ingestion_record',
        `Malformed ingestion record in ${params.domain}/.meta/ingestion.jsonl at line ${errors[0].line}: ${errors[0].message}`,
        { domain: params.domain, errors },
      );
    }
    return evaluateAssessmentSkip(records, params);
  }

  check(options: { domains?: string[] } = {}): IntegrityReport {
    const loaded = this.loadAllMarkdownFiles();
    const issues: IntegrityIssue[] = [];

    let domainsToCheck: string[];
    if (options.domains !== undefined) {
      const seen = new Set<string>();
      domainsToCheck = [];
      for (const d of options.domains) {
        if (!isValidDomainSlug(d)) {
          throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${d}`);
        }
        if (!seen.has(d)) {
          seen.add(d);
          domainsToCheck.push(d);
        }
      }
      domainsToCheck.sort();
    } else {
      const domainSet = new Set<string>();
      for (const dir of loaded.topLevelDirs) {
        if (isValidDomainSlug(dir)) {
          domainSet.add(dir);
        } else {
          issues.push({
            code: 'invalid_topic_filename',
            file: dir,
            message: `Invalid domain directory name (must be lowercase kebab-case): ${dir}`,
          });
        }
      }
      for (const relPath of loaded.files.keys()) {
        const slashIdx = relPath.indexOf('/');
        if (slashIdx !== -1) {
          const dom = relPath.slice(0, slashIdx);
          if (isValidDomainSlug(dom)) {
            domainSet.add(dom);
          }
        }
      }
      domainsToCheck = [...domainSet].sort();
    }

    const report = validateVirtualSnapshot(loaded.files, domainsToCheck);
    issues.push(...report.issues);

    const canonicalRoot = this.ensureLibraryDirOrNull();
    for (const domain of report.domainsChecked) {
      const { errors } = this.readDomainIngestionRecords(canonicalRoot, domain);
      for (const err of errors) {
        issues.push({
          code: 'malformed_ingestion_record',
          domain,
          file: `${domain}/.meta/ingestion.jsonl`,
          line: err.line,
          message: err.message,
        });
      }
    }

    return {
      valid: issues.length === 0,
      domainsChecked: report.domainsChecked,
      topicFilesChecked: report.topicFilesChecked,
      issues,
    };
  }

  apply(batch: MutationBatch): ApplyResult {
    if (!batch || typeof batch !== 'object') {
      throw new KnowledgeError('invalid_input', 'Mutation batch must be an object');
    }
    if (!isValidDomainSlug(batch.domain)) {
      throw new KnowledgeError('invalid_domain', `Invalid domain slug: ${String(batch.domain)}`);
    }
    if (!Array.isArray(batch.mutations)) {
      throw new KnowledgeError('invalid_mutation_batch', 'Mutation batch "mutations" must be an array');
    }
    if (!Array.isArray(batch.expectedBaselines)) {
      throw new KnowledgeError('invalid_mutation_batch', 'Mutation batch "expectedBaselines" must be an array');
    }

    const allowCrossDomain = batch.allowCrossDomainPaths === true;

    if (batch.assessment !== undefined) {
      const a = batch.assessment;
      if (!a || typeof a !== 'object') {
        throw new KnowledgeError('invalid_mutation_batch', 'assessment must be an object');
      }
      if (a.status === 'no_op' || a.status === 'blocked') {
        if (batch.mutations.length !== 0) {
          throw new KnowledgeError(
            'invalid_mutation_batch',
            `Assessment status "${a.status}" requires mutations to be empty`,
          );
        }
      } else if (a.status === 'updated') {
        if (batch.mutations.length === 0) {
          throw new KnowledgeError(
            'invalid_mutation_batch',
            'Assessment status "updated" requires at least one mutation',
          );
        }
      } else {
        throw new KnowledgeError('invalid_mutation_batch', `Invalid assessment status: ${String(a.status)}`);
      }

      // Validate assessment shape eagerly before taking lock.
      validateIngestionRecord({
        source_key: a.source_key,
        ...(a.paper_id !== undefined ? { paper_id: a.paper_id } : {}),
        source_version: a.source_version,
        assessment: a.assessment,
        ...(a.question !== undefined ? { question: a.question } : {}),
        status: a.status,
        files: [],
        reason: a.reason,
        processed_at: a.processed_at ?? new Date().toISOString(),
      });
    } else if (batch.mutations.length === 0) {
      throw new KnowledgeError(
        'invalid_mutation_batch',
        'Mutation batch without assessment must contain at least one mutation',
      );
    }

    type NormalizedMutation =
      | { op: 'upsert'; path: string; domain: string | null; subPath: string; content: string }
      | { op: 'delete'; path: string; domain: string | null; subPath: string }
      | {
          op: 'move';
          from: string;
          fromDomain: string | null;
          fromSubPath: string;
          to: string;
          toDomain: string | null;
          toSubPath: string;
          content?: string;
        };

    const normalizedMutations: NormalizedMutation[] = [];
    const touchedPaths = new Set<string>();
    const affectedDomains = new Set<string>([batch.domain]);

    const assertDomainBoundary = (relPath: string, domain: string | null) => {
      if (allowCrossDomain) return;
      if (relPath === 'README.md') return;
      if (domain !== batch.domain) {
        throw new KnowledgeError(
          'cross_domain_mutation',
          `Mutation path "${relPath}" crosses outside domain "${batch.domain}" without allowCrossDomainPaths`,
          { path: relPath, domain: batch.domain },
        );
      }
    };

    const registerTouched = (relPath: string, domain: string | null) => {
      if (touchedPaths.has(relPath)) {
        throw new KnowledgeError(
          'conflicting_mutations',
          `Duplicate or conflicting mutation touches path "${relPath}"`,
          { path: relPath },
        );
      }
      touchedPaths.add(relPath);
      if (domain !== null) affectedDomains.add(domain);
    };

    for (const mutation of batch.mutations as FileMutation[]) {
      if (!mutation || typeof mutation !== 'object') {
        throw new KnowledgeError('invalid_mutation_batch', 'Each mutation must be an object');
      }
      if (mutation.op === 'upsert') {
        if (typeof mutation.content !== 'string') {
          throw new KnowledgeError('invalid_mutation_batch', `upsert mutation for "${mutation.path}" requires string content`);
        }
        const validated = validateKnowledgeRelPath(mutation.path);
        assertDomainBoundary(validated.relPath, validated.domain);
        registerTouched(validated.relPath, validated.domain);
        normalizedMutations.push({
          op: 'upsert',
          path: validated.relPath,
          domain: validated.domain,
          subPath: validated.subPath,
          content: mutation.content,
        });
      } else if (mutation.op === 'delete') {
        const validated = validateKnowledgeRelPath(mutation.path);
        assertDomainBoundary(validated.relPath, validated.domain);
        registerTouched(validated.relPath, validated.domain);
        normalizedMutations.push({
          op: 'delete',
          path: validated.relPath,
          domain: validated.domain,
          subPath: validated.subPath,
        });
      } else if (mutation.op === 'move') {
        if (mutation.content !== undefined && typeof mutation.content !== 'string') {
          throw new KnowledgeError('invalid_mutation_batch', `move mutation content must be a string when provided`);
        }
        const validatedFrom = validateKnowledgeRelPath(mutation.from);
        const validatedTo = validateKnowledgeRelPath(mutation.to);
        if (validatedFrom.relPath === validatedTo.relPath) {
          throw new KnowledgeError(
            'conflicting_mutations',
            `move mutation source and destination are identical: ${validatedFrom.relPath}`,
          );
        }
        assertDomainBoundary(validatedFrom.relPath, validatedFrom.domain);
        assertDomainBoundary(validatedTo.relPath, validatedTo.domain);
        registerTouched(validatedFrom.relPath, validatedFrom.domain);
        registerTouched(validatedTo.relPath, validatedTo.domain);
        normalizedMutations.push({
          op: 'move',
          from: validatedFrom.relPath,
          fromDomain: validatedFrom.domain,
          fromSubPath: validatedFrom.subPath,
          to: validatedTo.relPath,
          toDomain: validatedTo.domain,
          toSubPath: validatedTo.subPath,
          ...(mutation.content !== undefined ? { content: mutation.content } : {}),
        });
      } else {
        throw new KnowledgeError('invalid_mutation_batch', `Unsupported mutation op: ${String((mutation as { op?: unknown }).op)}`);
      }
    }

    const expectedMap = new Map<string, string | null>();
    for (const baseline of batch.expectedBaselines) {
      if (!baseline || typeof baseline !== 'object') {
        throw new KnowledgeError('invalid_mutation_batch', 'Each expectedBaseline must be an object');
      }
      if (baseline.digest !== null && (typeof baseline.digest !== 'string' || baseline.digest.length === 0)) {
        throw new KnowledgeError('invalid_mutation_batch', `Baseline digest for "${baseline.path}" must be a non-empty string or null`);
      }
      const validated = validateKnowledgeRelPath(baseline.path);
      if (expectedMap.has(validated.relPath)) {
        throw new KnowledgeError(
          'invalid_mutation_batch',
          `Duplicate expectedBaseline for path "${validated.relPath}"`,
        );
      }
      expectedMap.set(validated.relPath, baseline.digest);
    }

    for (const touched of touchedPaths) {
      if (!expectedMap.has(touched)) {
        throw new KnowledgeError(
          'missing_baseline',
          `Every touched path must appear in expectedBaselines; missing "${touched}"`,
          { path: touched },
        );
      }
    }

    const lockPath = join(this.libraryDir, '.lock');
    return withFileLock(lockPath, () => {
      const canonicalRoot = this.getCanonicalLibraryRoot();
      const loaded = this.loadAllMarkdownFiles();
      const currentFiles = loaded.files;

      for (const [relPath, expectedDigest] of expectedMap.entries()) {
        const currentContent = currentFiles.get(relPath);
        const actualDigest = currentContent !== undefined ? computeDigest(currentContent) : null;
        if (actualDigest !== expectedDigest) {
          throw new KnowledgeError(
            'baseline_conflict',
            `Baseline mismatch for "${relPath}": expected ${String(expectedDigest)}, got ${String(actualDigest)}`,
            { path: relPath, expected: expectedDigest, actual: actualDigest },
          );
        }
      }

      const nextFiles = new Map(currentFiles);
      const writes = new Map<string, string>();
      const deletes = new Set<string>();
      const changedFilesMap = new Map<string, string | null>();
      const domainFilesTouched = new Set<string>();

      for (const m of normalizedMutations) {
        if (m.op === 'upsert') {
          nextFiles.set(m.path, m.content);
          writes.set(m.path, m.content);
          changedFilesMap.set(m.path, computeDigest(m.content));
          if (m.domain === batch.domain) domainFilesTouched.add(m.subPath);
        } else if (m.op === 'delete') {
          if (!nextFiles.has(m.path)) {
            throw new KnowledgeError('topic_not_found', `Cannot delete non-existent file: ${m.path}`);
          }
          nextFiles.delete(m.path);
          deletes.add(m.path);
          changedFilesMap.set(m.path, null);
          if (m.domain === batch.domain) domainFilesTouched.add(m.subPath);
        } else if (m.op === 'move') {
          const prev = nextFiles.get(m.from);
          if (prev === undefined) {
            throw new KnowledgeError('topic_not_found', `Cannot move non-existent file: ${m.from}`);
          }
          const finalContent = m.content ?? prev;
          nextFiles.delete(m.from);
          nextFiles.set(m.to, finalContent);
          deletes.add(m.from);
          writes.set(m.to, finalContent);
          changedFilesMap.set(m.from, null);
          changedFilesMap.set(m.to, computeDigest(finalContent));
          if (m.fromDomain === batch.domain) domainFilesTouched.add(m.fromSubPath);
          if (m.toDomain === batch.domain) domainFilesTouched.add(m.toSubPath);
        }
      }

      const integrity = validateVirtualSnapshot(nextFiles, [...affectedDomains]);
      if (!integrity.valid) {
        throw new KnowledgeError(
          'integrity_failed',
          `Knowledge integrity check failed (${integrity.issues.length} issue(s)): ${integrity.issues[0]?.message ?? ''}`,
          { integrity },
        );
      }

      let recordedAssessment: IngestionRecord | null = null;
      let nextJsonlContent: string | undefined;

      if (batch.assessment !== undefined) {
        const { records, errors } = this.readDomainIngestionRecords(canonicalRoot, batch.domain);
        if (errors.length > 0) {
          throw new KnowledgeError(
            'malformed_ingestion_record',
            `Malformed ingestion record in ${batch.domain}/.meta/ingestion.jsonl at line ${errors[0].line}: ${errors[0].message}`,
            { domain: batch.domain, errors },
          );
        }
        const sortedDomainFiles =
          batch.assessment.status === 'updated' ? [...domainFilesTouched].sort() : [];

        recordedAssessment = validateIngestionRecord({
          source_key: batch.assessment.source_key,
          ...(batch.assessment.paper_id !== undefined ? { paper_id: batch.assessment.paper_id } : {}),
          source_version: batch.assessment.source_version,
          assessment: batch.assessment.assessment,
          ...(batch.assessment.question !== undefined ? { question: batch.assessment.question } : {}),
          status: batch.assessment.status,
          files: sortedDomainFiles,
          reason: batch.assessment.reason,
          processed_at: batch.assessment.processed_at ?? new Date().toISOString(),
        });

        const nextRecords = [...records, recordedAssessment];
        nextJsonlContent = nextRecords.map((r) => JSON.stringify(r)).join('\n') + '\n';
      }

      // Verify symlink containment on every path before writing or deleting.
      for (const relPath of writes.keys()) {
        const segments = relPath.split('/');
        assertSymlinkContainment(this.libraryDir, canonicalRoot, segments);
        const resolvedParent = canonicalPath(join(this.libraryDir, ...segments.slice(0, -1)));
        if (!containsPath(canonicalRoot, resolvedParent)) {
          throw new KnowledgeError('symlink_escape', `Target parent escapes library root: ${relPath}`);
        }
      }
      for (const relPath of deletes) {
        assertSymlinkContainment(this.libraryDir, canonicalRoot, relPath.split('/'));
      }
      if (nextJsonlContent !== undefined) {
        assertSymlinkContainment(this.libraryDir, canonicalRoot, [batch.domain, '.meta', 'ingestion.jsonl']);
      }

      for (const [relPath, content] of writes.entries()) {
        writeAtomicText(join(this.libraryDir, ...relPath.split('/')), content, 'topic');
      }
      for (const relPath of deletes) {
        if (writes.has(relPath)) continue;
        try {
          unlinkSync(join(this.libraryDir, ...relPath.split('/')));
        } catch (error) {
          if (!hasErrnoCode(error, 'ENOENT')) throw error;
        }
      }
      if (nextJsonlContent !== undefined) {
        writeAtomicText(
          join(this.libraryDir, batch.domain, '.meta', 'ingestion.jsonl'),
          nextJsonlContent,
          'ingestion',
        );
      }

      const changedFiles = [...changedFilesMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([path, digest]) => ({ path, digest }));

      return {
        domain: batch.domain,
        changedFiles,
        recordedAssessment,
        integrity,
      };
    });
  }
}
