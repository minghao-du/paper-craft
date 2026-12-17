import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeInProcessCli } from '../../../tests/support/in-process-cli.js';
import { runCli as runKnowledgeCli } from '../src/cli.js';
import {
  KnowledgeError,
  KnowledgeStore,
  computeDigest,
  parseProjectKnowledgeConfig,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function validDomainReadme(domainTitle: string, gaps: string[] = []): string {
  const gapSection =
    gaps.length > 0 ? `\n## Knowledge gaps\n\n${gaps.map((g) => `- ${g}`).join('\n')}\n` : '';
  return `# ${domainTitle}

## Scope

Core concepts, empirical results, and canonical methods for ${domainTitle}.

## Include

- Peer-reviewed mechanisms and benchmarks

## Exclude

- Ephemeral project notes
${gapSection}`;
}

function runCli(args: string[], env: Record<string, string> = {}): {
  status: number | null;
  stdout: string;
  stderr: string;
  json: Record<string, unknown>;
} {
  const res = executeInProcessCli(() => runKnowledgeCli(args), { env });
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    json: JSON.parse(res.stdout) as Record<string, unknown>,
  };
}

beforeEach(() => {
  vi.stubEnv('XDG_CACHE_HOME', makeTempDir('pc-know-cache-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('KnowledgeStore and model contracts', () => {
  it('initializes a domain via apply, inspects outlines, reads sections, and ignores code/comments', () => {
    const libraryDir = join(makeTempDir('pc-know-lib-'), 'library');
    const store = new KnowledgeStore({ libraryDir });

    const attentionDoc = `# Attention Mechanisms

Scaled dot-product attention computes weighted value aggregations from query-key compatibility scores.

## Core Mechanism

Uses softmax over scaled dot products and relates to [Scaling Laws](sub/scaling.md#compute-optimal).

\`\`\`markdown
# Fake Heading Inside Fence
[broken-in-fence](does-not-exist.md)
[external-in-fence](https://example.com/ignored)
research-state/should-be-ignored.md
@ignored2024 doi:10.1000/ignored
\`\`\`

<!--
## Fake Heading Inside Comment
[broken-in-comment](also-missing.md)
_ignore/should-be-ignored.md
https://example.com/comment-ignored
-->

## Limitations

Quadratic sequence-length complexity remains a bottleneck.
`;

    const scalingDoc = `# Scaling Laws

Power-law relationships between compute, parameters, and dataset size.

## Compute Optimal

Chinchilla scaling balances tokens and parameter count proportionally with compute budget.
`;

    const applyResult = store.apply({
      domain: 'ml',
      expectedBaselines: [
        { path: 'ml/README.md', digest: null },
        { path: 'ml/attention.md', digest: null },
        { path: 'ml/sub/scaling.md', digest: null },
      ],
      mutations: [
        { op: 'upsert', path: 'ml/README.md', content: validDomainReadme('Machine Learning', ['Sparse attention hardware limits']) },
        { op: 'upsert', path: 'ml/attention.md', content: attentionDoc },
        { op: 'upsert', path: 'ml/sub/scaling.md', content: scalingDoc },
      ],
      assessment: {
        source_key: 'arxiv:1706.03762',
        paper_id: 'vaswani2017',
        source_version: 'sha256:paperv1',
        assessment: 'domain',
        status: 'updated',
        reason: 'Initialized attention and scaling notes',
        processed_at: '2026-01-01T00:00:00Z',
      },
    });

    expect(applyResult.integrity.valid).toBe(true);
    expect(applyResult.recordedAssessment?.files).toEqual([
      'README.md',
      'attention.md',
      'sub/scaling.md',
    ]);

    const libOverview = store.inspect();
    expect('domains' in libOverview).toBe(true);
    if ('domains' in libOverview) {
      expect(libOverview.exists).toBe(true);
      expect(libOverview.domains).toHaveLength(1);
      expect(libOverview.domains[0].domain).toBe('ml');
      expect(libOverview.domains[0].includeSectionPresent).toBe(true);
      expect(libOverview.domains[0].excludeSectionPresent).toBe(true);
      expect(libOverview.domains[0].knowledgeGaps).toEqual(['Sparse attention hardware limits']);
      expect(libOverview.domains[0].topicCount).toBe(2);
    }

    const topicOverview = store.inspect({ topic: 'ml/attention.md' });
    expect('headings' in topicOverview).toBe(true);
    if ('headings' in topicOverview) {
      expect(topicOverview.headings.map((h) => h.title)).toEqual([
        'Attention Mechanisms',
        'Core Mechanism',
        'Limitations',
      ]);
      expect(topicOverview.links).toEqual(['sub/scaling.md#compute-optimal']);
      expect(topicOverview.sources).toHaveLength(1);
      expect(topicOverview.sources[0].source_key).toBe('arxiv:1706.03762');
      expect(topicOverview.sources[0].paper_id).toBe('vaswani2017');
    }

    const sectionRead = store.read('ml/attention.md', { section: '#core-mechanism' });
    expect(sectionRead.section).toBe('Core Mechanism');
    expect(sectionRead.content).toContain('softmax over scaled dot products');
    expect(sectionRead.content).not.toContain('Quadratic sequence-length');

    expect(() => store.read('ml/attention.md', { section: 'Nonexistent' })).toThrowError(KnowledgeError);
    try {
      store.read('ml/attention.md', { section: 'Nonexistent' });
    } catch (err) {
      expect((err as KnowledgeError).code).toBe('section_not_found');
      expect((err as KnowledgeError).message).toContain('Core Mechanism');
    }
  });

  it('rejects baseline conflicts and rolls back integrity failures with zero disk writes', () => {
    const libraryDir = makeTempDir('pc-know-rollback-');
    const store = new KnowledgeStore({ libraryDir });

    const readme = validDomainReadme('Biology');
    store.apply({
      domain: 'bio',
      expectedBaselines: [
        { path: 'bio/README.md', digest: null },
        { path: 'bio/cell.md', digest: null },
      ],
      mutations: [
        { op: 'upsert', path: 'bio/README.md', content: readme },
        { op: 'upsert', path: 'bio/cell.md', content: '# Cell Biology\n\nBaseline content.\n' },
      ],
    });

    const cellDigest = computeDigest('# Cell Biology\n\nBaseline content.\n');

    // Stale baseline conflict
    expect(() =>
      store.apply({
        domain: 'bio',
        expectedBaselines: [{ path: 'bio/cell.md', digest: 'sha256:stale' }],
        mutations: [{ op: 'upsert', path: 'bio/cell.md', content: '# Cell Biology\n\nOverwritten.\n' }],
      }),
    ).toThrowError(KnowledgeError);
    try {
      store.apply({
        domain: 'bio',
        expectedBaselines: [{ path: 'bio/cell.md', digest: 'sha256:stale' }],
        mutations: [{ op: 'upsert', path: 'bio/cell.md', content: '# Cell Biology\n\nOverwritten.\n' }],
      });
    } catch (err) {
      expect((err as KnowledgeError).code).toBe('baseline_conflict');
    }

    // Integrity failure (broken link + forbidden external references) must leave zero side effects
    const metaPath = join(libraryDir, 'bio', '.meta', 'ingestion.jsonl');
    try {
      store.apply({
        domain: 'bio',
        expectedBaselines: [
          { path: 'bio/cell.md', digest: cellDigest },
          { path: 'bio/new-topic.md', digest: null },
        ],
        mutations: [
          {
            op: 'upsert',
            path: 'bio/cell.md',
            content:
              '# Cell Biology\n\nSee [missing](missing.md), [ext](https://example.org), @unknown2025, doi:10.1000/bad, https://bare.example.com, and Smith et al. 2020.\n',
          },
          { op: 'upsert', path: 'bio/new-topic.md', content: '# New Topic\n\nShould never be written.\n' },
        ],
        assessment: {
          source_key: 'doi:10.1000/test',
          source_version: 'sha256:v1',
          assessment: 'domain',
          status: 'updated',
          reason: 'Should roll back',
        },
      });
      expect.unreachable('Expected integrity_failed');
    } catch (err) {
      const kErr = err as KnowledgeError;
      expect(kErr.code).toBe('integrity_failed');
      const report = (kErr.details as { integrity: { issues: Array<{ code: string; message: string }> } }).integrity;
      const codes = report.issues.map((i) => i.code);
      expect(codes).toContain('broken_relative_link');
      const extMessages = report.issues
        .filter((i) => i.code === 'forbidden_external_reference')
        .map((i) => i.message);
      expect(extMessages.some((m) => m.includes('https://example.org'))).toBe(true);
      expect(extMessages.some((m) => m.includes('@unknown2025'))).toBe(true);
      expect(extMessages.some((m) => m.includes('doi:10.1000/bad'))).toBe(true);
      expect(extMessages.some((m) => m.includes('https://bare.example.com'))).toBe(true);
      expect(extMessages.some((m) => m.includes('et al.'))).toBe(true);
    }

    expect(existsSync(join(libraryDir, 'bio', 'new-topic.md'))).toBe(false);
    expect(existsSync(metaPath)).toBe(false);
    expect(readFileSync(join(libraryDir, 'bio', 'cell.md'), 'utf8')).toBe('# Cell Biology\n\nBaseline content.\n');

    // Move preserves exact UTF-8 content when omitted, and delete removes source
    const moveRes = store.apply({
      domain: 'bio',
      expectedBaselines: [
        { path: 'bio/cell.md', digest: cellDigest },
        { path: 'bio/cell-archive.md', digest: null },
      ],
      mutations: [{ op: 'move', from: 'bio/cell.md', to: 'bio/cell-archive.md' }],
    });
    expect(moveRes.changedFiles).toEqual([
      { path: 'bio/cell-archive.md', digest: cellDigest },
      { path: 'bio/cell.md', digest: null },
    ]);
    expect(existsSync(join(libraryDir, 'bio', 'cell.md'))).toBe(false);
    expect(readFileSync(join(libraryDir, 'bio', 'cell-archive.md'), 'utf8')).toBe(
      '# Cell Biology\n\nBaseline content.\n',
    );
  });

  it('enforces assessment status invariants and targeted vs domain skip logic', () => {
    const libraryDir = makeTempDir('pc-know-status-');
    const store = new KnowledgeStore({ libraryDir });

    store.apply({
      domain: 'nlp',
      expectedBaselines: [{ path: 'nlp/README.md', digest: null }],
      mutations: [{ op: 'upsert', path: 'nlp/README.md', content: validDomainReadme('NLP') }],
    });

    // no_op/blocked must have mutations: []; updated must have non-empty mutations
    expect(() =>
      store.apply({
        domain: 'nlp',
        expectedBaselines: [{ path: 'nlp/topic.md', digest: null }],
        mutations: [{ op: 'upsert', path: 'nlp/topic.md', content: '# T\n' }],
        assessment: {
          source_key: 'doi:10.1000/a',
          source_version: 'sha256:v1',
          assessment: 'domain',
          status: 'no_op',
          reason: 'Irrelevant',
        },
      }),
    ).toThrowError(KnowledgeError);

    expect(() =>
      store.apply({
        domain: 'nlp',
        expectedBaselines: [],
        mutations: [],
        assessment: {
          source_key: 'doi:10.1000/a',
          source_version: 'sha256:v1',
          assessment: 'domain',
          status: 'updated',
          reason: 'Claimed update with no files',
        },
      }),
    ).toThrowError(KnowledgeError);

    // Record targeted no_op
    const targetedRes = store.apply({
      domain: 'nlp',
      expectedBaselines: [],
      mutations: [],
      assessment: {
        source_key: 'doi:10.1000/a',
        source_version: 'sha256:v1',
        assessment: 'targeted',
        question: 'Does it cover  tokenization?',
        status: 'no_op',
        reason: 'Paper only studies decoding',
      },
    });
    expect(targetedRes.recordedAssessment?.files).toEqual([]);

    // Same targeted question (normalized) skips
    const sameQuestion = store.assessStatus({
      domain: 'nlp',
      sourceKey: 'doi:10.1000/a',
      sourceVersion: 'sha256:v1',
      scope: 'targeted',
      question: ' does it cover tokenization? ',
    });
    expect(sameQuestion.shouldSkip).toBe(true);

    // Different targeted question does NOT skip
    const diffQuestion = store.assessStatus({
      domain: 'nlp',
      sourceKey: 'doi:10.1000/a',
      sourceVersion: 'sha256:v1',
      scope: 'targeted',
      question: 'Does it cover beam search?',
    });
    expect(diffQuestion.shouldSkip).toBe(false);

    // Domain scope with only targeted prior MUST NOT skip with reason 'only_targeted_prior'
    const domainAfterTargeted = store.assessStatus({
      domain: 'nlp',
      sourceKey: 'doi:10.1000/a',
      sourceVersion: 'sha256:v1',
      scope: 'domain',
    });
    expect(domainAfterTargeted.shouldSkip).toBe(false);
    expect(domainAfterTargeted.reason).toBe('only_targeted_prior');

    // Blocked record must NOT cause skip
    store.apply({
      domain: 'nlp',
      expectedBaselines: [],
      mutations: [],
      assessment: {
        source_key: 'doi:10.1000/b',
        source_version: 'sha256:b1',
        assessment: 'domain',
        status: 'blocked',
        reason: 'Missing full text',
      },
    });
    const blockedStatus = store.assessStatus({
      domain: 'nlp',
      sourceKey: 'doi:10.1000/b',
      sourceVersion: 'sha256:b1',
      scope: 'domain',
    });
    expect(blockedStatus.shouldSkip).toBe(false);

    // Full domain assessment skips both domain and targeted for same version, but not unknown or changed version
    store.apply({
      domain: 'nlp',
      expectedBaselines: [{ path: 'nlp/decoding.md', digest: null }],
      mutations: [{ op: 'upsert', path: 'nlp/decoding.md', content: '# Decoding\n\nBeam search notes.\n' }],
      assessment: {
        source_key: 'doi:10.1000/a',
        source_version: 'sha256:v1',
        assessment: 'domain',
        status: 'updated',
        reason: 'Full domain pass',
      },
    });

    expect(
      store.assessStatus({
        domain: 'nlp',
        sourceKey: 'doi:10.1000/a',
        sourceVersion: 'sha256:v1',
        scope: 'targeted',
        question: 'Any new question?',
      }).shouldSkip,
    ).toBe(true);

    expect(
      store.assessStatus({
        domain: 'nlp',
        sourceKey: 'doi:10.1000/a',
        sourceVersion: 'sha256:v2',
        scope: 'domain',
      }).shouldSkip,
    ).toBe(false);

    expect(
      store.assessStatus({
        domain: 'nlp',
        sourceKey: 'doi:10.1000/a',
        sourceVersion: 'unknown',
        scope: 'domain',
      }).shouldSkip,
    ).toBe(false);
  });

  it('rejects broken phrases and unsupported letters or numbers even when the library is absent', () => {
    const store = new KnowledgeStore({ libraryDir: join(makeTempDir('pc-know-query-'), 'missing') });
    for (const query of ['"bias', 'bias ""', 'bias "---"', '---', 'α diversity', '"扩散 model"', 'model２']) {
      expect(() => store.search(query)).toThrow(expect.objectContaining({ code: 'invalid_input' }));
    }
    expect(store.search('diversity')).toEqual({ hits: [], totalMatched: 0, domainsSearched: [] });
  });

  it('requires all terms in the same topic and excludes .meta', () => {
    const libraryDir = makeTempDir('pc-know-search-');
    const store = new KnowledgeStore({ libraryDir });

    store.apply({
      domain: 'ml',
      expectedBaselines: [
        { path: 'ml/README.md', digest: null },
        { path: 'ml/optimizers.md', digest: null },
        { path: 'ml/regularization.md', digest: null },
      ],
      mutations: [
        { op: 'upsert', path: 'ml/README.md', content: validDomainReadme('ML') },
        {
          op: 'upsert',
          path: 'ml/optimizers.md',
          content: `# Adam Optimizer\n\nAdaptive moment estimation for gradient descent.\n\n## Momentum Decay\n\nUses exponential moving averages of gradients.\n`,
        },
        {
          op: 'upsert',
          path: 'ml/regularization.md',
          content: `# Weight Decay\n\nDecoupled regularization improves Adam generalization.\n`,
        },
      ],
      assessment: {
        source_key: 'doi:10.1000/opt',
        source_version: 'sha256:v1',
        assessment: 'domain',
        status: 'updated',
        reason: 'metametaonlytoken internal tracking note',
      },
    });

    // .meta/ingestion.jsonl must never be searched
    const metaSearch = store.search('metametaonlytoken', { all: true });
    expect(metaSearch.hits).toHaveLength(0);

    const allTerms = store.search('adam momentum', { domains: ['ml'] });
    expect(allTerms).not.toHaveProperty('matchMode');
    expect(allTerms.hits).toHaveLength(1);
    expect(allTerms.hits[0].fullRelPath).toBe('ml/optimizers.md');
    expect(allTerms.hits[0].section).toBe('Momentum Decay');
    expect(allTerms.hits[0].snippet.length).toBeLessThanOrEqual(240);

    const ranked = store.search('adam', { domains: ['ml'] });
    expect(ranked.hits.map((hit) => hit.fullRelPath)).toEqual(['ml/optimizers.md', 'ml/regularization.md']);
    expect(store.search('adam quantum', { domains: ['ml'] })).toMatchObject({ totalMatched: 0, hits: [] });
  });

  it('keeps positional phrases mandatory in scoped matching and intact in excerpts', () => {
    const libraryDir = makeTempDir('pc-know-phrase-search-');
    for (const [domain, topics] of [
      ['stats', {
        'tradeoff': '# Risk\n\n## Variance in Practice\n\nCompare bias with variance and a tradeoff.\n\n'
          + '## Model Selection\n\n' + 'Compare the choices. '.repeat(30)
          + 'The BIAS-variance\ntradeoff matters. Canary canary values vary.\n',
        'headings': '# Choices\n\n## Bias\n\n## Variance Tradeoff\n\nCanary values vary.\n',
        'paragraphs': '# Choices\n\nThe bias\n\nvariance tradeoff matters.\n',
        'latency': '# Latency\n\nOnly bias is measured.\n',
      }],
      ['systems', { 'pipeline': '# Latency\n\nWe measured the bias variance tradeoff.\n' }],
    ] as const) {
      const dir = join(libraryDir, domain);
      mkdirSync(dir);
      writeFileSync(join(dir, 'README.md'), validDomainReadme(domain));
      for (const [name, content] of Object.entries(topics)) {
        writeFileSync(join(dir, `${name}.md`), content);
      }
    }

    const store = new KnowledgeStore({ libraryDir });
    store.refreshIndex();
    const query = '"bias-variance tradeoff" latency';
    const scope = { domains: ['stats'] };
    expect(store.search(query, { all: true })).toMatchObject({
      totalMatched: 1,
      hits: [{ fullRelPath: 'systems/pipeline.md' }],
    });
    expect(store.search(query, scope)).toMatchObject({ hits: [], totalMatched: 0 });
    const { hits } = store.search('"bias-variance tradeoff"', scope);
    expect(hits.map(({ fullRelPath }) => fullRelPath)).toEqual(['stats/tradeoff.md']);
    const [exact] = hits;
    expect(exact?.section).toBe('Model Selection');
    expect(exact?.snippet).toContain('BIAS-variance tradeoff');
    expect(store.search('"canary canary"', scope).hits.map(({ fullRelPath }) => fullRelPath))
      .toEqual(['stats/tradeoff.md']);
    expect(store.search('"bias-variance bias" "tradeoff variance"', scope).hits).toEqual([]);
    expect(store.search('bias variance tradeoff', scope).totalMatched).toBe(3);
  });

  it('reuses the persisted index and refreshes external edits, renames, additions, and deletions', () => {
    const libraryDir = makeTempDir('pc-know-search-refresh-');
    const cacheHome = makeTempDir('pc-know-search-cache-');
    vi.stubEnv('XDG_CACHE_HOME', cacheHome);
    const topicDir = join(libraryDir, 'stats');
    const topicPath = join(topicDir, 'estimators.md');
    const original = '# Estimators\n\n## Calibration\n\nIsotonic calibration adjusts predicted probabilities.\n';
    const edited = original.replace('Isotonic', 'Monotone');
    const sentinel = new Date('2000-01-01T00:00:00Z');
    mkdirSync(topicDir);
    writeFileSync(join(topicDir, 'README.md'), validDomainReadme('Statistics'));
    writeFileSync(topicPath, original);
    utimesSync(topicPath, sentinel, sentinel);
    const openStore = () => new KnowledgeStore({ libraryDir });

    expect(() => openStore().search('isotonic')).toThrow('/pc-index knowledge');
    expect(runCli(['index', '--library', libraryDir]).json.result).toEqual({
      rebuilt: true, updated: 1, removed: 0, total: 1,
    });
    const cold = openStore().search('isotonic', { all: true });
    expect(cold.hits).toHaveLength(1);
    expect(cold.hits[0].baselineDigest).toBe(computeDigest(original));

    expect(readdirSync(libraryDir)).toEqual(['.meta', 'stats']);
    const cacheDir = join(cacheHome, 'paper-craft');
    const dbFiles = readdirSync(cacheDir).filter((file) => file.endsWith('.sqlite'));
    expect(dbFiles).toHaveLength(1);
    const cachePath = join(cacheDir, dbFiles[0]);
    utimesSync(cachePath, sentinel, sentinel);
    const persisted = statSync(cachePath);
    expect(openStore().search('isotonic', { all: true })).toEqual(cold);
    expect(openStore().refreshIndex()).toEqual({ rebuilt: false, updated: 0, removed: 0, total: 1 });
    const reused = statSync(cachePath);
    expect(reused.ino).toBe(persisted.ino);
    expect(reused.mtimeMs).toBe(persisted.mtimeMs);

    // Preserve size and mtime across the edit, as when restoring a file from a synchronized copy.
    writeFileSync(topicPath, edited);
    utimesSync(topicPath, sentinel, sentinel);
    expect(openStore().search('isotonic')).toEqual(cold);
    expect(openStore().refreshIndex()).toEqual({ rebuilt: false, updated: 1, removed: 0, total: 1 });
    expect(openStore().search('isotonic', { all: true }).hits).toEqual([]);
    const fresh = openStore().search('monotone', { all: true });
    expect(fresh.hits).toMatchObject([{
      fullRelPath: 'stats/estimators.md',
      section: 'Calibration',
      snippet: 'Monotone calibration adjusts predicted probabilities.',
      baselineDigest: computeDigest(edited),
    }]);
    const readable = openStore().read(fresh.hits[0].fullRelPath, { section: fresh.hits[0].section });
    expect(readable.baselineDigest).toBe(fresh.hits[0].baselineDigest);
    expect(readable.content).toContain(fresh.hits[0].snippet);

    const movedPath = join(topicDir, 'probabilities.md');
    renameSync(topicPath, movedPath);
    writeFileSync(join(topicDir, 'validation.md'), '# Monotone Validation\n');
    expect(openStore().refreshIndex()).toMatchObject({ updated: 2, removed: 1 });
    expect(openStore().search('monotone', { all: true }).hits.map((hit) => hit.fullRelPath).sort()).toEqual([
      'stats/probabilities.md',
      'stats/validation.md',
    ]);

    rmSync(movedPath);
    expect(runCli(['index', '--rebuild', '--library', libraryDir]).json.result).toMatchObject({ rebuilt: true, total: 1 });
    expect(openStore().search('monotone', { all: true }).hits.map((hit) => hit.fullRelPath)).toEqual([
      'stats/validation.md',
    ]);
  });

  it('keeps scoped misses local and distinguishes an unavailable cache from zero hits', () => {
    const libraryDir = makeTempDir('pc-know-search-uncached-');
    mkdirSync(join(libraryDir, 'stats'));
    writeFileSync(join(libraryDir, 'stats', 'README.md'), validDomainReadme('Statistics'));
    writeFileSync(join(libraryDir, 'stats', 'resampling.md'), '# Resampling\n\nUse stratified bootstrap.\n');
    writeFileSync(join(libraryDir, 'stats', 'bootstrap.md'), '# Bootstrap\n\nBootstrap bootstrap.\n');
    const query = 'stratified bootstrap latency';
    const scope = { domains: ['stats'], limit: 1 };
    const store = new KnowledgeStore({ libraryDir });
    store.refreshIndex();
    const scoped = store.search(query, scope);
    expect(scoped).toMatchObject({
      domainsSearched: ['stats'],
      totalMatched: 0,
      hits: [],
    });

    mkdirSync(join(libraryDir, 'systems'));
    writeFileSync(join(libraryDir, 'systems', 'README.md'), validDomainReadme('Systems'));
    writeFileSync(
      join(libraryDir, 'systems', 'pipeline.md'),
      '# Latency Budget\n\nRun stratified bootstrap on latency samples.\n',
    );
    store.refreshIndex();
    expect(store.search(query, { all: true })).toMatchObject({
      totalMatched: 1,
      hits: [{ fullRelPath: 'systems/pipeline.md' }],
    });
    expect(store.search(query, scope)).toEqual(scoped);

    // A file in place of the cache directory makes this failure deterministic even when tests run as root.
    const blockedCacheHome = join(makeTempDir('pc-know-unavailable-cache-'), 'blocked');
    writeFileSync(blockedCacheHome, 'Unwritable cache location');
    vi.stubEnv('XDG_CACHE_HOME', blockedCacheHome);
    expect(() => store.search(query, scope)).toThrow('/pc-index knowledge');
    const path = 'stats/method.md';
    const result = store.apply({
      domain: 'stats',
      mutations: [{ op: 'upsert', path, content: '# Method\n\nMonte Carlo sampling.\n' }],
      expectedBaselines: [{ path, digest: null }],
    });
    expect(result.indexWarning).toContain('/pc-index knowledge');
    expect(store.read(path).content).toContain('Monte Carlo');
  });

  it('invalidates other caches, repairs corruption, and preserves results across incremental moves and rebuilds', () => {
    const libraryDir = makeTempDir('pc-know-multi-');
    const firstCache = process.env.XDG_CACHE_HOME!;
    const store = new KnowledgeStore({ libraryDir });
    const path = 'ml/first.md';
    const content = '# First\n\nGradient.\n';
    store.apply({
      domain: 'ml',
      expectedBaselines: [{ path: 'ml/README.md', digest: null }, { path, digest: null }],
      mutations: [
        { op: 'upsert', path: 'ml/README.md', content: validDomainReadme('ML') },
        { op: 'upsert', path, content },
      ],
    });
    vi.stubEnv('XDG_CACHE_HOME', makeTempDir('pc-know-second-'));
    store.refreshIndex();
    rmSync(join(libraryDir, '.meta', 'search-digests.json'));
    expect(store.refreshIndex({ rebuild: true }).rebuilt).toBe(true);
    const to = 'ml/second.md';
    store.apply({
      domain: 'ml',
      expectedBaselines: [{ path, digest: computeDigest(content) }, { path: to, digest: null }],
      mutations: [{ op: 'move', from: path, to }],
    });
    const moved = store.search('gradient');
    expect(moved.hits.map(hit => hit.fullRelPath)).toEqual([to]);
    vi.stubEnv('XDG_CACHE_HOME', firstCache);
    expect(() => store.search('gradient')).toThrow('/pc-index knowledge');
    expect(store.refreshIndex()).toMatchObject({ updated: 1, removed: 1 });
    expect(store.search('gradient')).toEqual(moved);
    const dir = join(firstCache, 'paper-craft');
    writeFileSync(join(libraryDir, '.meta', 'search-revision.json'), Buffer.from([0xff]));
    writeFileSync(join(libraryDir, '.meta', 'search-digests.json'), Buffer.from([0xff]));
    expect(() => store.search('gradient')).toThrow('/pc-index knowledge');
    store.refreshIndex();
    expect(store.search('gradient')).toEqual(moved);
    writeFileSync(join(dir, readdirSync(dir)[0]), 'corrupt');
    expect(() => store.search('gradient')).toThrow('/pc-index knowledge');
    expect(store.refreshIndex().rebuilt).toBe(true);
    expect(store.search('gradient')).toEqual(moved);
  });

  it('enforces forbidden_private_reference and cross-domain inbound link protection', () => {
    const libraryDir = makeTempDir('pc-know-cross-');
    const store = new KnowledgeStore({ libraryDir });

    store.apply({
      domain: 'ml',
      expectedBaselines: [
        { path: 'ml/README.md', digest: null },
        { path: 'ml/attention.md', digest: null },
      ],
      mutations: [
        { op: 'upsert', path: 'ml/README.md', content: validDomainReadme('ML') },
        { op: 'upsert', path: 'ml/attention.md', content: '# Attention\n\n## Core Mechanism\n\nDetails.\n' },
      ],
    });

    store.apply({
      domain: 'bio',
      expectedBaselines: [
        { path: 'bio/README.md', digest: null },
        { path: 'bio/protein-folding.md', digest: null },
      ],
      mutations: [
        { op: 'upsert', path: 'bio/README.md', content: validDomainReadme('Bio') },
        {
          op: 'upsert',
          path: 'bio/protein-folding.md',
          content: '# Protein Folding\n\nBuilds on [Attention](../ml/attention.md#core-mechanism).\n',
        },
      ],
    });

    // Deleting ml/attention.md breaks bio/protein-folding.md's inbound link
    const attentionDigest = computeDigest('# Attention\n\n## Core Mechanism\n\nDetails.\n');
    try {
      store.apply({
        domain: 'ml',
        expectedBaselines: [{ path: 'ml/attention.md', digest: attentionDigest }],
        mutations: [{ op: 'delete', path: 'ml/attention.md' }],
      });
      expect.unreachable('Expected cross-domain inbound link failure');
    } catch (err) {
      const kErr = err as KnowledgeError;
      expect(kErr.code).toBe('integrity_failed');
      const issues = (kErr.details as { integrity: { issues: Array<{ code: string; file: string }> } }).integrity
        .issues;
      expect(issues.some((i) => i.code === 'broken_relative_link' && i.file === 'bio/protein-folding.md')).toBe(
        true,
      );
    }

    // Forbidden private references and link_outside_root
    try {
      store.apply({
        domain: 'ml',
        expectedBaselines: [{ path: 'ml/bad.md', digest: null }],
        mutations: [
          {
            op: 'upsert',
            path: 'ml/bad.md',
            content: '# Bad\n\nSee research-state/notes.md and [secret](../ml/.meta/ingestion.jsonl).\n',
          },
        ],
      });
      expect.unreachable('Expected integrity failure');
    } catch (err) {
      const kErr = err as KnowledgeError;
      expect(kErr.code).toBe('integrity_failed');
      const codes = (
        kErr.details as { integrity: { issues: Array<{ code: string }> } }
      ).integrity.issues.map((i) => i.code);
      expect(codes).toContain('forbidden_private_reference');
      expect(codes).toContain('link_outside_root');
    }
  });

  it('rejects symlink escapes immediately and reports malformed ingestion records in check', () => {
    const outer = makeTempDir('pc-know-sym-');
    const libraryDir = join(outer, 'lib');
    const secretFile = join(outer, 'secret.md');
    writeFileSync(secretFile, '# Secret\n', 'utf8');

    const store = new KnowledgeStore({ libraryDir });
    store.apply({
      domain: 'sys',
      expectedBaselines: [{ path: 'sys/README.md', digest: null }],
      mutations: [{ op: 'upsert', path: 'sys/README.md', content: validDomainReadme('Systems') }],
    });

    // Corrupt ingestion.jsonl and verify check() reports malformed_ingestion_record
    mkdirSync(join(libraryDir, 'sys', '.meta'), { recursive: true });
    writeFileSync(join(libraryDir, 'sys', '.meta', 'ingestion.jsonl'), '{"bad":true}\n', 'utf8');
    const report = store.check({ domains: ['sys'] });
    expect(report.valid).toBe(false);
    expect(report.issues.some((i) => i.code === 'malformed_ingestion_record' && i.line === 1)).toBe(true);

    // Add symlink escaping libraryDir
    symlinkSync(secretFile, join(libraryDir, 'sys', 'escape.md'));
    for (const fn of [
      () => store.inspect(),
      () => store.read('sys/escape.md'),
      () => store.refreshIndex(),
      () => store.check(),
    ]) {
      expect(fn).toThrowError(KnowledgeError);
      try {
        fn();
      } catch (err) {
        expect((err as KnowledgeError).code).toBe('symlink_escape');
      }
    }
  });

  it('resolves project domains from primary checkout across git worktrees and validates config schema', () => {
    const outer = makeTempDir('pc-know-wt-');
    const libraryDir = join(outer, 'lib');
    const primaryRepo = join(outer, 'repo');
    const worktreeDir = join(outer, 'repo-wt');

    mkdirSync(primaryRepo, { recursive: true });
    execFileSync('git', ['init'], { cwd: primaryRepo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: primaryRepo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: primaryRepo });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: primaryRepo });
    execFileSync('git', ['worktree', 'add', worktreeDir, '-b', 'feat'], { cwd: primaryRepo });

    mkdirSync(join(primaryRepo, '.paper-craft'), { recursive: true });
    writeFileSync(
      join(primaryRepo, '.paper-craft', 'knowledge.json'),
      JSON.stringify({ domains: ['ml', 'missing-domain'] }),
      'utf8',
    );

    const store = new KnowledgeStore({ libraryDir, projectDir: worktreeDir });
    store.apply({
      domain: 'ml',
      expectedBaselines: [{ path: 'ml/README.md', digest: null }],
      mutations: [{ op: 'upsert', path: 'ml/README.md', content: validDomainReadme('ML') }],
    });

    expect(store.resolveProjectDomains()).toEqual(['ml', 'missing-domain']);
    const projectCheck = store.checkProject(worktreeDir);
    expect(projectCheck.exists).toBe(true);
    expect(projectCheck.valid).toBe(false);
    expect(projectCheck.missingDomains).toEqual(['missing-domain']);

    expect(() => parseProjectKnowledgeConfig(JSON.stringify({ domains: ['ml'], extra: 1 }))).toThrowError(
      KnowledgeError,
    );
    expect(() => parseProjectKnowledgeConfig(JSON.stringify({ domains: ['Bad_Slug'] }))).toThrowError(
      KnowledgeError,
    );
  });

  it('supports CLI end-to-end commands with standard JSON envelope', () => {
    const outer = makeTempDir('pc-know-cli-');
    const libraryDir = join(outer, 'lib');
    const batchFile = join(outer, 'batch.json');

    writeFileSync(
      batchFile,
      JSON.stringify({
        domain: 'stats',
        expectedBaselines: [
          { path: 'stats/README.md', digest: null },
          { path: 'stats/bayes.md', digest: null },
        ],
        mutations: [
          { op: 'upsert', path: 'stats/README.md', content: validDomainReadme('Statistics') },
          {
            op: 'upsert',
            path: 'stats/bayes.md',
            content: '# Bayesian Inference\n\n## Posterior\n\nUpdates prior beliefs using likelihood.\n',
          },
        ],
        assessment: {
          source_key: 'isbn:978-0-1234',
          source_version: 'sha256:ed1',
          assessment: 'domain',
          status: 'updated',
          reason: 'Added posterior notes',
        },
      }),
      'utf8',
    );

    const applyOut = runCli(['apply', '--file', batchFile, '--library', libraryDir]);
    expect(applyOut.status).toBe(0);
    expect(applyOut.json.ok).toBe(true);

    const inspectOut = runCli(['inspect', '--domain', 'stats', '--library', libraryDir]);
    expect(inspectOut.status).toBe(0);
    expect((inspectOut.json.result as { domains: unknown[] }).domains).toHaveLength(1);

    const readOut = runCli(['read', 'stats/bayes.md', '--section', 'posterior', '--library', libraryDir]);
    expect(readOut.status).toBe(0);
    expect((readOut.json.result as { content: string }).content).toContain('Updates prior beliefs');

    const searchOut = runCli(['search', 'posterior likelihood', '--all', '--library', libraryDir]);
    expect(searchOut.status).toBe(0);
    expect((searchOut.json.result as { hits: unknown[] }).hits).toHaveLength(1);

    const statusOut = runCli([
      'status',
      '--domain',
      'stats',
      '--source-key',
      'isbn:978-0-1234',
      '--source-version',
      'sha256:ed1',
      '--library',
      libraryDir,
    ]);
    expect(statusOut.status).toBe(0);
    expect((statusOut.json.result as { shouldSkip: boolean }).shouldSkip).toBe(true);

    // Introduce a broken link manually and ensure `check` exits 0 with ok:true and valid:false
    writeFileSync(join(libraryDir, 'stats', 'broken.md'), '# Broken\n\nSee [nope](nope.md).\n', 'utf8');
    const checkOut = runCli(['check', '--domain', 'stats', '--library', libraryDir]);
    expect(checkOut.status).toBe(0);
    expect(checkOut.json.ok).toBe(true);
    expect((checkOut.json.result as { valid: boolean }).valid).toBe(false);

    // Missing section returns ok:false and exit code 1
    const errOut = runCli(['read', 'stats/bayes.md', '--section', 'missing', '--library', libraryDir]);
    expect(errOut.status).toBe(1);
    expect(errOut.json.ok).toBe(false);
    expect((errOut.json.error as { code: string }).code).toBe('section_not_found');
  });
});
