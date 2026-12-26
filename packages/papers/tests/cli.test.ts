import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, vi } from 'vitest'
import { executeInProcessCli, executeInProcessCliAsync } from '../../../tests/support/in-process-cli.js'
import { main, runLocalCli } from '../src/cli.js'
import { resolveExternalPdf } from '../src/zotero.js'

vi.mock(import('node:os'), async (load) => {
  const os = await load()
  return { ...os, platform: vi.fn(os.platform) }
})

function cli(library: string, ...args: string[]) {
  const result = executeInProcessCli(() => runLocalCli([...args, '--library', library]))
  assert.equal(result.status, 0, result.stdout)
  return JSON.parse(result.stdout).result
}

test('import isolates source failures, copies local documents and preserves parsed BibTeX in an offline project', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-import-'))
  const library = join(root, 'library')
  const inbox = join(root, 'inbox')
  try {
    mkdirSync(join(inbox, 'sub'), { recursive: true })
    writeFileSync(join(inbox, 'sub', 'paper.md'), '# Body')
    writeFileSync(join(inbox, 'paper.pdf'), 'PDF')
    writeFileSync(join(inbox, 'ignored.txt'), 'other')
    symlinkSync(inbox, join(inbox, 'cycle'))
    writeFileSync(
      join(inbox, 'refs.bib'),
      `
      @article{DNA, author={Turing, Alan and Darwin and {WHO}}, title={Analysis of {DNA}},
        year=2024, journal={Journal}, doi={10.1234/dna}, publisher={Press}, address={City},
        language={English}, volume={7}, number={3}, pages={1--2}, abstract={Summary},
        isbn={123}, issn={456}, url={https://example.com}, series={Genomics},
        edition={2}, archiveprefix={arXiv}, eprint={2412.12345}}
      @book{NoAuthor,title={Notes},archiveprefix={arXiv},journaltitle={Annals}}
      @inproceedings{Talk,booktitle={Conference},date={2020-04-05}}
      @article{broken,`,
    )
    const result = cli(
      library,
      'import',
      inbox,
      join(inbox, 'cycle'),
      join(inbox, 'ignored.txt'),
      'doi:10.1234/test',
      'doi:bad',
      'arxiv:2301.12345',
      'arxiv:invalid',
    )
    assert.equal(result.filter((r: { status: string }) => r.status === 'added').length, 7, JSON.stringify(result))
    assert.equal(result.length, 12)
    const book = join(root, 'book.bib')
    writeFileSync(book, '@book{Orphan,title={Journal},author={,Ada}}')
    const [{ id: bookId }] = cli(library, 'import', book)
    assert.deepEqual(cli(library, 'get', bookId).authors, [{ first: 'Ada', last: '', role: 'author' }])
    rmSync(inbox, { recursive: true })
    const { papers } = cli(library, 'list')
    assert.equal(papers.length, 8)
    assert.equal(readFileSync(papers.find((p: { mdPath: string }) => p.mdPath).mdPath, 'utf8'), '# Body')
    const paper = cli(library, 'get', '10.1234/dna')
    assert.equal(paper.title, 'Analysis of DNA')
    assert.equal(paper.authors[2].last, 'WHO')
    assert.equal(paper.arxiv_id, '2412.12345')
    assert.equal(paper.publisher, 'Press')
    const project = ['--project', root]
    cli(library, 'add', paper.id, ...project)
    assert.equal(cli(library, 'cite', paper.id, ...project).citationKey, 'DNA')
    cli(library, 'update', paper.id, '--metadata', '{"citationKey":"Changed"}')
    assert.match(cli(library, 'export', '--bibtex', ...project).bibtex, /@article\{DNA,/)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('project section search narrows to a paper, navigates original text and rejects stale locators', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-section-cli-'))
  const library = join(root, 'library')
  const project = ['--collection-file', join(root, 'refs.jsonl')]
  const scoped = (...args: string[]) => cli(library, ...args, ...project)
  const rejected = (...args: string[]) => {
    const result = executeInProcessCli(() => runLocalCli([...args, ...project, '--library', library]))
    assert.equal(result.status, 1, result.stdout)
    return JSON.parse(result.stdout).error
  }
  try {
    const file = join(root, 'paper.md')
    const headings = Array.from({ length: 101 }, (_, i) => '## Method ' + i)
    writeFileSync(file, ['# Report', 'Control', ...headings, 'Control condition.'].join('\n'))
    const [{ id }] = cli(library, 'import', file)
    const [{ id: other }] = cli(library, 'import', '--metadata', '{"title":"Outside"}')
    scoped('add', id)
    assert.deepEqual(scoped('inspect'), { papersInScope: 1, papersWithMarkdown: 1 })
    const search = ['search', 'control', '--unit', 'section']
    assert.match(rejected(...search, '--paper', other).message, /scope/)
    assert.equal(rejected(...search, '--all').code, 'invalid_input')
    assert.equal(rejected('search', 'control', '--unit', 'unknown').code, 'invalid_input')
    const result = scoped(...search, '--paper', id, '--per-paper', '1')
    assert.equal(result.totalMatched, 2)
    assert.equal(result.hits.length, 1)
    const outline = scoped('outline', id)
    const tail = scoped('outline', '--id', id, '--offset', String(outline.nextOffset))
    assert.equal(tail.nextOffset, null)
    const last = tail.sections.at(-1)
    assert.equal(last.startLine, 103)
    const { locator, paper } = result.hits[0]
    assert.equal(paper.id, id)
    assert.equal('abstract' in paper, false)
    assert.equal('abstract' in scoped('search', 'control').hits[0].paper, true)
    assert.equal(locator.documentVersion, outline.documentVersion)
    const read = ['read', id, '--section', last.sectionId, '--document-version', locator.documentVersion]
    const source = scoped(...read)
    assert.equal(source.text, '## Method 100\nControl condition.')
    const verify = ['read', id, '--start', '104', '--end', '104', '--expected-hash', locator.contentHash]
    assert.equal(scoped(...verify).text, 'Control condition.')
    writeFileSync(source.mdPath, '# Replacement')
    assert.equal(rejected(...read).code, 'stale_index')
    assert.equal(rejected(...verify).code, 'stale_index')
    assert.notEqual(scoped('outline', id).documentVersion, locator.documentVersion)
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('manual metadata, attachment, enrichment and merge survive separate CLI sessions', () => {
  const root = mkdtempSync(join(tmpdir(), 'pc-manual-'))
  const library = join(root, 'library')
  try {
    const extra = join(root, 'table.csv')
    writeFileSync(extra, 'a,b')
    const [{ id }] = cli(library, 'import', '--metadata', '{"title":"Manual"}', '--attachment', extra)
    const [{ id: other }] = cli(library, 'import', 'https://doi.org/10.1234/example')
    cli(library, 'enrich', id, '--metadata', '{"title":"Changed","published":{"year":2024}}')
    cli(library, 'merge', id, other)
    const denied = executeInProcessCli(() =>
      runLocalCli(['update', id, '--project', root, '--library', library, '--metadata', '{"title":"Out-of-scope"}']),
    )
    assert.equal(denied.status, 1)
    assert.equal(cli(library, 'export', other).papers[0].id, id)
    const record = cli(library, 'get', other)
    assert.equal(record.id, id)
    assert.equal(record.title, 'Manual')
    assert.equal(record.published.year, 2024)
    assert.equal(record.doi, '10.1234/example')
    assert.equal(readFileSync(join(library, record.attachments[0]), 'utf8'), 'a,b')
  } finally {
    rmSync(root, { recursive: true })
  }
})

interface ZoteroSeedItem {
  itemKey: string
  itemType: string
  fields: Record<string, string>
  creators?: Array<{ firstName: string; lastName: string; creatorType: string }>
  attachments?: Array<{ attKey: string; contentType: string; path: string; deleted?: boolean }>
  deleted?: boolean
}

function createZotero7Sqlite(
  zoteroDir: string,
  opts: { baseAttachmentPath?: string; items: ZoteroSeedItem[]; keepWalOpen?: boolean },
): DatabaseSync | undefined {
  mkdirSync(zoteroDir, { recursive: true })
  if (opts.baseAttachmentPath !== undefined) {
    writeFileSync(
      join(zoteroDir, 'prefs.js'),
      `user_pref("extensions.zotero.baseAttachmentPath", ${JSON.stringify(opts.baseAttachmentPath)});\n`,
      'utf8',
    )
  }

  const db = new DatabaseSync(join(zoteroDir, 'zotero.sqlite'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT NOT NULL);
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER NOT NULL, key TEXT NOT NULL UNIQUE);
    CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT NOT NULL UNIQUE);
    CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE itemData (itemID INTEGER NOT NULL, fieldID INTEGER NOT NULL, valueID INTEGER NOT NULL, PRIMARY KEY (itemID, fieldID));
    CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT);
    CREATE TABLE creatorTypes (creatorTypeID INTEGER PRIMARY KEY, creatorType TEXT NOT NULL);
    CREATE TABLE itemCreators (itemID INTEGER NOT NULL, creatorID INTEGER NOT NULL, creatorTypeID INTEGER NOT NULL, orderIndex INTEGER NOT NULL);
    CREATE TABLE itemAttachments (itemID INTEGER PRIMARY KEY, parentItemID INTEGER, contentType TEXT, path TEXT);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
  `)

  const typeIds = new Map<string, number>()
  const fieldIds = new Map<string, number>()
  const creatorTypeIds = new Map<string, number>()
  let nextTypeId = 1
  let nextItemId = 1
  let nextFieldId = 1
  let nextValueId = 1
  let nextCreatorId = 1
  let nextCreatorTypeId = 1

  const ensureType = (name: string): number => {
    let id = typeIds.get(name)
    if (id === undefined) {
      id = nextTypeId++
      typeIds.set(name, id)
      db.prepare('INSERT INTO itemTypes (itemTypeID, typeName) VALUES (?, ?)').run(id, name)
    }
    return id
  }
  const attachmentTypeId = ensureType('attachment')

  const ensureField = (name: string): number => {
    let id = fieldIds.get(name)
    if (id === undefined) {
      id = nextFieldId++
      fieldIds.set(name, id)
      db.prepare('INSERT INTO fields (fieldID, fieldName) VALUES (?, ?)').run(id, name)
    }
    return id
  }

  const ensureCreatorType = (name: string): number => {
    let id = creatorTypeIds.get(name)
    if (id === undefined) {
      id = nextCreatorTypeId++
      creatorTypeIds.set(name, id)
      db.prepare('INSERT INTO creatorTypes (creatorTypeID, creatorType) VALUES (?, ?)').run(id, name)
    }
    return id
  }

  for (const seed of opts.items) {
    const itemId = nextItemId++
    const itemTypeId = ensureType(seed.itemType)
    db.prepare('INSERT INTO items (itemID, itemTypeID, key) VALUES (?, ?, ?)').run(itemId, itemTypeId, seed.itemKey)
    if (seed.deleted) {
      db.prepare('INSERT INTO deletedItems (itemID) VALUES (?)').run(itemId)
    }

    for (const [fieldName, value] of Object.entries(seed.fields)) {
      const fieldId = ensureField(fieldName)
      const valueId = nextValueId++
      db.prepare('INSERT INTO itemDataValues (valueID, value) VALUES (?, ?)').run(valueId, value)
      db.prepare('INSERT INTO itemData (itemID, fieldID, valueID) VALUES (?, ?, ?)').run(itemId, fieldId, valueId)
    }

    for (const [index, creator] of (seed.creators ?? []).entries()) {
      const creatorId = nextCreatorId++
      const creatorTypeId = ensureCreatorType(creator.creatorType)
      db.prepare('INSERT INTO creators (creatorID, firstName, lastName) VALUES (?, ?, ?)').run(
        creatorId,
        creator.firstName,
        creator.lastName,
      )
      db.prepare('INSERT INTO itemCreators (itemID, creatorID, creatorTypeID, orderIndex) VALUES (?, ?, ?, ?)').run(
        itemId,
        creatorId,
        creatorTypeId,
        index,
      )
    }

    for (const att of seed.attachments ?? []) {
      const attId = nextItemId++
      db.prepare('INSERT INTO items (itemID, itemTypeID, key) VALUES (?, ?, ?)').run(
        attId,
        attachmentTypeId,
        att.attKey,
      )
      db.prepare('INSERT INTO itemAttachments (itemID, parentItemID, contentType, path) VALUES (?, ?, ?, ?)').run(
        attId,
        itemId,
        att.contentType,
        att.path,
      )
      if (att.deleted) {
        db.prepare('INSERT INTO deletedItems (itemID) VALUES (?)').run(attId)
      }
    }
  }

  if (opts.keepWalOpen) {
    return db
  }
  db.close()
  return undefined
}

function createFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pc-papers-test-')))
  const libraryDir = join(root, 'library')
  const zoteroDir = join(root, 'Zotero')
  const pdfBaseDir = join(root, 'pdfs')
  mkdirSync(libraryDir, { recursive: true })
  mkdirSync(zoteroDir, { recursive: true })
  mkdirSync(pdfBaseDir, { recursive: true })
  return {
    root,
    libraryDir,
    zoteroDir,
    pdfBaseDir,
    close(): void {
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function readJsonlRaw(filePath: string): Array<Record<string, unknown>> {
  return readFileSync(filePath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

function macZoteroFixture() {
  const f = createFixture()
  const { zoteroDir } = f
  const config = join(f.root, 'Library', 'Application Support', 'Zotero')
  vi.stubEnv('HOME', f.root)
  vi.stubEnv('PC_PAPERS_ZOTERO_DIR', zoteroDir)
  vi.stubEnv('PC_PAPERS_ZOTERO_PROFILES', undefined)
  vi.mocked(platform).mockReturnValue('darwin')
  return {
    ...f,
    config,
    ini: join(config, 'profiles.ini'),
    async importPaper() {
      const output = await executeInProcessCliAsync(() =>
        main(['import', '--library', f.libraryDir, '--zotero', zoteroDir]),
      )
      assert.equal(output.status, 0, output.stdout)
      const records = readJsonlRaw(join(f.libraryDir, 'refs.jsonl'))
      assert.equal(records.length, 1)
      return records[0]
    },
    close() {
      vi.mocked(platform).mockReset()
      vi.unstubAllEnvs()
      f.close()
    },
  }
}

function basePref(dir: string) {
  return `user_pref("extensions.zotero.baseAttachmentPath", ${JSON.stringify(dir)});\n`
}

test('macOS Zotero import recovers missing linked PDFs and get resolves saved references without reimport', async () => {
  const f = macZoteroFixture()
  try {
    const profile = join(f.config, 'Profiles', 'sample.default')
    const prefs = join(profile, 'prefs.js')
    mkdirSync(profile, { recursive: true })
    mkdirSync(join(f.pdfBaseDir, 'biology'))
    const pdf = join(f.pdfBaseDir, 'biology', 'paper.pdf')
    writeFileSync(pdf, 'linked')
    writeFileSync(join(f.root, 'other.pdf'), 'outside')
    symlinkSync(join(f.root, 'other.pdf'), join(f.pdfBaseDir, 'escape.pdf'))
    createZotero7Sqlite(f.zoteroDir, {
      items: [
        {
          itemKey: 'PAPER',
          itemType: 'journalArticle',
          fields: { title: 'Linked' },
          attachments: [
            { attKey: 'LINK', contentType: 'application/pdf', path: 'attachments:biology/paper.pdf' },
            { attKey: 'GONE', contentType: 'application/pdf', path: 'attachments:missing.pdf' },
            { attKey: 'ESC', contentType: 'application/pdf', path: 'attachments:escape.pdf' },
            { attKey: 'DOT', contentType: 'application/pdf', path: 'attachments:../other.pdf' },
            { attKey: 'RAW', contentType: 'application/pdf', path: 'biology/paper.pdf' },
            { attKey: 'TXT', contentType: 'application/pdf', path: 'attachments:biology/paper.txt' },
          ],
        },
      ],
    })
    const initial = await f.importPaper()
    assert.equal(initial.external_pdf, null)
    writeFileSync(prefs, basePref(f.pdfBaseDir))
    const saved = await f.importPaper()
    assert.equal(saved.id, initial.id)
    assert.equal(saved.pdf_path, null)
    assert.equal(existsSync(join(f.libraryDir, 'files', String(saved.id), 'paper.pdf')), false)
    const external = saved.external_pdf as Record<string, unknown>
    assert.ok(external)
    assert.equal(external.attachmentKey, 'LINK')
    assert.equal(external.location, 'base')
    assert.equal(external.relativePath, 'biology/paper.pdf')
    assert.deepEqual(saved.external_pdfs, [saved.external_pdf])
    const get = () => cli(f.libraryDir, 'get', String(saved.id))
    assert.equal(get().pdfPath, pdf)
    assert.equal(cli(f.libraryDir, 'get', pdf).id, saved.id)
    rmSync(prefs)
    assert.equal(get().pdfPath, null)
    assert.deepEqual(get().external_pdf, saved.external_pdf)
    writeFileSync(prefs, basePref(f.pdfBaseDir))
    assert.equal(get().pdfPath, pdf)
    vi.mocked(platform).mockReturnValue('linux')
    assert.equal(get().pdfPath, null)
  } finally {
    f.close()
  }
})

test('macOS Zotero resolves same-name PDFs by data directory before profile defaults and rejects ambiguity', () => {
  const f = macZoteroFixture()
  try {
    const first = join(f.config, 'Profiles', 'first')
    const second = join(f.root, 'other profile')
    const firstPrefs = join(first, 'prefs.js')
    const secondPrefs = join(second, 'prefs.js')
    const local = join(f.zoteroDir, 'prefs.js')
    const relative = '[Profile0]\nIsRelative=1\nPath=Profiles/first\n'
    const absolute = `[Profile1]\nIsRelative=0\nPath=${second}\n`
    const binding = (dir: string) =>
      `user_pref("extensions.zotero.useDataDir", true);\nuser_pref("extensions.zotero.dataDir", ${JSON.stringify(dir)});\n`
    const resolve = () =>
      resolveExternalPdf({ provider: 'zotero', profile: 'default', location: 'base', relativePath: 'paper.pdf' })
    for (const dir of [first, second]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'paper.pdf'), dir)
    }
    writeFileSync(firstPrefs, basePref(first))
    writeFileSync(secondPrefs, binding(f.zoteroDir) + basePref(second))
    writeFileSync(f.ini, relative + 'Default=1\n' + absolute)
    assert.equal(resolve(), join(second, 'paper.pdf'))
    writeFileSync(firstPrefs, binding(f.zoteroDir) + basePref(first))
    assert.equal(resolve(), join(first, 'paper.pdf'))
    writeFileSync(f.ini, relative + absolute)
    assert.equal(resolve(), undefined)
    writeFileSync(secondPrefs, binding(second) + basePref(second))
    assert.equal(resolve(), join(first, 'paper.pdf'))
    writeFileSync(firstPrefs, binding(first) + basePref(first))
    assert.equal(resolve(), undefined)

    writeFileSync(firstPrefs, basePref(first))
    writeFileSync(local, basePref(second))
    assert.equal(resolve(), join(second, 'paper.pdf'))
    writeFileSync(local, 'user_pref("extensions.zotero.translators.better-bibtex.baseAttachmentPath", "/bogus");')
    assert.equal(resolve(), join(first, 'paper.pdf'))
  } finally {
    f.close()
  }
})

test('macOS Zotero refuses unsafe or malformed settings instead of using a different PDF', () => {
  const f = macZoteroFixture()
  try {
    const profile = join(f.config, 'Profiles', 'only')
    const local = join(f.zoteroDir, 'prefs.js')
    const prefs = join(profile, 'prefs.js')
    const ref = { provider: 'zotero', profile: 'work', location: 'base', relativePath: 'paper.pdf' } as const
    vi.stubEnv('PC_PAPERS_ZOTERO_PROFILES', JSON.stringify({ work: f.zoteroDir }))
    mkdirSync(profile, { recursive: true })
    writeFileSync(prefs, "user_pref('extensions.zotero.baseAttachmentPath', '~/pdfs');")
    const pdf = join(f.pdfBaseDir, 'paper.pdf')
    writeFileSync(pdf, 'linked')
    assert.equal(resolveExternalPdf(ref), pdf)
    for (const invalid of [
      basePref('relative'),
      'user_pref("extensions.zotero.baseAttachmentPath", 5);',
      'user_pref("extensions.zotero.baseAttachmentPath", "truncated',
    ]) {
      writeFileSync(local, invalid)
      assert.equal(resolveExternalPdf(ref), undefined, invalid)
    }
    rmSync(local)
    mkdirSync(local)
    assert.equal(resolveExternalPdf(ref), undefined)
    rmSync(local, { recursive: true })

    const valid = '[Profile0]\nIsRelative=1\nPath=Profiles/only\n'
    for (const malformed of [
      'Path=Profiles/only',
      '[Profile1]\nIsRelative=0\nPath=other',
      '[Profile1]\nIsRelative=1\nPath=../other',
    ]) {
      writeFileSync(f.ini, valid + malformed)
      assert.equal(resolveExternalPdf(ref), undefined, malformed)
    }
    writeFileSync(f.ini, valid)
    writeFileSync(prefs, basePref(f.pdfBaseDir) + 'user_pref("extensions.zotero.useDataDir", "true");')
    assert.equal(resolveExternalPdf(ref), undefined)
    writeFileSync(prefs, basePref(f.pdfBaseDir) + 'user_pref("extensions.zotero.useDataDir", true);')
    assert.equal(resolveExternalPdf(ref), undefined)
    writeFileSync(prefs, basePref(f.pdfBaseDir))
    mkdirSync(join(f.config, 'Profiles', 'other'))
    rmSync(f.ini)
    assert.equal(resolveExternalPdf(ref), undefined)

    const storage = join(f.zoteroDir, 'storage', 'ATT')
    mkdirSync(storage, { recursive: true })
    const stored = join(storage, 'paper.pdf')
    writeFileSync(stored, 'stored')
    assert.equal(resolveExternalPdf({ ...ref, location: 'storage', relativePath: 'ATT/paper.pdf' }), stored)
  } finally {
    f.close()
  }
})

// 1. Real node:sqlite Zotero 7 + WAL adapter & field extraction
test('optional Zotero importer reads a WAL snapshot and references PDFs in place', async () => {
  const f = createFixture()
  let openDb: DatabaseSync | undefined
  try {
    mkdirSync(join(f.pdfBaseDir, 'biology'))
    mkdirSync(join(f.zoteroDir, 'storage', 'ATT_STOR1'), { recursive: true })
    writeFileSync(join(f.pdfBaseDir, 'biology', 'smith2023.pdf'), 'linked')
    writeFileSync(join(f.zoteroDir, 'storage', 'ATT_STOR1', 'doe2018book.pdf'), 'stored')
    openDb = createZotero7Sqlite(f.zoteroDir, {
      baseAttachmentPath: f.pdfBaseDir,
      keepWalOpen: true,
      items: [
        {
          itemKey: 'ZKEY_ART1',
          itemType: 'journalArticle',
          fields: {
            title: 'Ecological Niche Dynamics',
            date: '2023-01-00 2023-01',
            publicationTitle: 'Nature Ecology',
            journalAbbreviation: 'Nat. Ecol.',
            volume: '12',
            issue: '3',
            pages: '101-115',
            language: 'en',
            abstractNote: 'Detailed study of niche dynamics.',
            DOI: 'https://doi.org/10.1038/s41559-023-0001',
            ISSN: '2397-334X',
            url: 'https://example.org/niche',
            extra: 'Citation Key: smith2023\nPMID: 36543210\nPMCID: PMC9876543\narXiv: 2301.01234',
          },
          creators: [
            { firstName: 'Jane', lastName: 'Smith', creatorType: 'author' },
            { firstName: 'John', lastName: 'Roe', creatorType: 'editor' },
          ],
          attachments: [
            {
              attKey: 'ATT_DEL1',
              contentType: 'application/pdf',
              path: join(f.pdfBaseDir, 'deleted', 'old.pdf'),
              deleted: true,
            },
            {
              attKey: 'ATT_PDF1',
              contentType: 'application/pdf',
              path: join(f.pdfBaseDir, 'biology', 'smith2023.pdf'),
            },
          ],
        },
        {
          itemKey: 'ZKEY_BOOK1',
          itemType: 'book',
          fields: {
            title: 'Foundations of Sampling',
            date: '2018-00-00 2018',
            publisher: 'Academic Press',
            place: 'Cambridge',
            edition: '2nd',
            series: 'Quantitative Methods',
            ISBN: '978-0-306-40615-7',
            abstractNote: 'Sampling theory monograph.',
            extra: 'Citation Key: doe2018book',
          },
          creators: [{ firstName: 'Alice', lastName: 'Doe', creatorType: 'author' }],
          attachments: [
            {
              attKey: 'ATT_STOR1',
              contentType: 'application/pdf',
              path: 'storage:doe2018book.pdf',
            },
          ],
        },
        {
          itemKey: 'ZKEY_WEB1',
          itemType: 'webpage',
          fields: {
            title: 'Unrelated Blog Post',
            date: '2024-05-09',
            url: 'https://example.org/blog',
          },
        },
      ],
    })

    // Confirm uncheckpointed data sits in -wal while source DB remains open
    assert.ok(existsSync(join(f.zoteroDir, 'zotero.sqlite-wal')))
    assert.ok(readFileSync(join(f.zoteroDir, 'zotero.sqlite-wal')).length > 0)

    const output = await executeInProcessCliAsync(() =>
      main(['import', '--library', f.libraryDir, '--zotero', f.zoteroDir]),
    )
    assert.equal(output.status, 0, output.stdout)
    assert.deepEqual(
      JSON.parse(output.stdout).result.map((r: { status: string }) => r.status),
      ['added', 'added', 'added'],
    )
    // Verify source DB was not locked and can still be queried/written
    assert.ok(openDb)
    const countRow = openDb.prepare('SELECT COUNT(*) AS cnt FROM items').get() as { cnt: number }
    assert.equal(countRow.cnt, 6)

    const rawRecords = readJsonlRaw(join(f.libraryDir, 'refs.jsonl'))
    assert.equal(rawRecords.length, 3)
    for (const rec of rawRecords) {
      assert.equal('tags' in rec, false)
      assert.equal('collections' in rec, false)
      assert.equal('notes' in rec, false)
      const pub = rec.published as Record<string, unknown>
      assert.notEqual(pub.month, 0)
      assert.notEqual(pub.day, 0)
      assert.equal(String(rec.md_path).startsWith('/'), false)
      assert.equal(String(rec.pdf_path).startsWith('/'), false)
    }

    const previousZoteroDir = process.env.PC_PAPERS_ZOTERO_DIR
    process.env.PC_PAPERS_ZOTERO_DIR = f.zoteroDir
    const linkedArticle = cli(f.libraryDir, 'get', 'https://doi.org/10.1038/s41559-023-0001')
    assert.equal(linkedArticle.pdfPath, join(f.pdfBaseDir, 'biology', 'smith2023.pdf'))
    assert.equal(cli(f.libraryDir, 'get', linkedArticle.pdfPath).id, linkedArticle.id)
    if (previousZoteroDir === undefined) delete process.env.PC_PAPERS_ZOTERO_DIR
    else process.env.PC_PAPERS_ZOTERO_DIR = previousZoteroDir

    openDb.close()
    openDb = undefined
    rmSync(f.zoteroDir, { recursive: true })
    rmSync(f.pdfBaseDir, { recursive: true })
    const batch = await executeInProcessCliAsync(() =>
      main(['import', '--library', f.libraryDir, '--zotero', f.zoteroDir, 'doi:10.1234/example']),
    )
    assert.deepEqual(
      JSON.parse(batch.stdout).result.map((r: { status: string }) => r.status),
      ['added', 'failed'],
    )
    assert.equal(cli(f.libraryDir, 'get', '10.1234/example').doi, '10.1234/example')
    const article = cli(f.libraryDir, 'get', 'https://doi.org/10.1038/s41559-023-0001')
    assert.equal(article.sources[0].id, 'ZKEY_ART1')
    assert.equal(article.doi, '10.1038/s41559-023-0001')
    assert.equal(article.pmid, '36543210')
    assert.equal(article.pmcid, 'PMC9876543')
    assert.equal(article.arxiv_id, '2301.01234')
    assert.deepEqual(article.published, { year: 2023, month: 1 })
    assert.equal(article.md_path, null)
    assert.equal(article.external_pdf.provider, 'zotero')
    assert.equal(article.external_pdf.attachmentKey, 'ATT_PDF1')
    assert.equal(existsSync(join(f.libraryDir, 'files', article.id, 'paper.pdf')), false)
    const book = cli(f.libraryDir, 'list').papers.find((p: { citationKey: string }) => p.citationKey === 'doe2018book')
    assert.equal(book.item_type, 'book')
    assert.equal(book.isbn, '978-0-306-40615-7')
    assert.deepEqual(book.published, { year: 2018 })
    assert.equal(book.external_pdf.provider, 'zotero')
    assert.equal(book.external_pdf.attachmentKey, 'ATT_STOR1')
    assert.equal(existsSync(join(f.libraryDir, 'files', book.id, 'paper.pdf')), false)
  } finally {
    openDb?.close()
    f.close()
  }
})
