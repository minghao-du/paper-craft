import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { test } from 'vitest'
import { executeInProcessCli } from '../../../tests/support/in-process-cli.js'
import { runLocalCli } from '../src/cli.js'
import {
  canonicalPath,
  PaperStore,
  type MetadataSource,
  type ProjectCheckResult,
  type Reference,
  type ZoteroSourceItem,
} from '../src/index.js'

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
    db.prepare('INSERT INTO items (itemID, itemTypeID, key) VALUES (?, ?, ?)').run(
      itemId,
      itemTypeId,
      seed.itemKey,
    )
    if (seed.deleted) {
      db.prepare('INSERT INTO deletedItems (itemID) VALUES (?)').run(itemId)
    }

    for (const [fieldName, value] of Object.entries(seed.fields)) {
      const fieldId = ensureField(fieldName)
      const valueId = nextValueId++
      db.prepare('INSERT INTO itemDataValues (valueID, value) VALUES (?, ?)').run(valueId, value)
      db.prepare('INSERT INTO itemData (itemID, fieldID, valueID) VALUES (?, ?, ?)').run(
        itemId,
        fieldId,
        valueId,
      )
    }

    for (const [index, creator] of (seed.creators ?? []).entries()) {
      const creatorId = nextCreatorId++
      const creatorTypeId = ensureCreatorType(creator.creatorType)
      db.prepare('INSERT INTO creators (creatorID, firstName, lastName) VALUES (?, ?, ?)').run(
        creatorId,
        creator.firstName,
        creator.lastName,
      )
      db.prepare(
        'INSERT INTO itemCreators (itemID, creatorID, creatorTypeID, orderIndex) VALUES (?, ?, ?, ?)',
      ).run(itemId, creatorId, creatorTypeId, index)
    }

    for (const att of seed.attachments ?? []) {
      const attId = nextItemId++
      db.prepare('INSERT INTO items (itemID, itemTypeID, key) VALUES (?, ?, ?)').run(
        attId,
        attachmentTypeId,
        att.attKey,
      )
      db.prepare(
        'INSERT INTO itemAttachments (itemID, parentItemID, contentType, path) VALUES (?, ?, ?, ?)',
      ).run(attId, itemId, att.contentType, att.path)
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

function makeItem(overrides: Partial<ZoteroSourceItem> & { itemKey: string }): ZoteroSourceItem {
  return {
    itemType: 'journalArticle',
    title: 'Untitled Study',
    authors: [{ first: 'Ada', last: 'Lovelace', role: 'author' }],
    published: { year: 2023 },
    venue: 'Journal of Testing',
    abstract: 'Abstract text.',
    doi: '',
    pdfAttachments: [],
    ...overrides,
  }
}

function createFixture() {
  const root = canonicalPath(mkdtempSync(join(tmpdir(), 'pc-papers-test-')))
  const libraryDir = join(root, 'library')
  const zoteroDir = join(root, 'zotero')
  const pdfBaseDir = join(root, 'pdfs')
  mkdirSync(libraryDir, { recursive: true })
  mkdirSync(zoteroDir, { recursive: true })
  mkdirSync(pdfBaseDir, { recursive: true })
  return {
    root,
    libraryDir,
    zoteroDir,
    pdfBaseDir,
    writeMd(relPath: string, content: string): string {
      const full = join(libraryDir, relPath)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, content, 'utf8')
      return full
    },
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

// 1. Real node:sqlite Zotero 7 + WAL adapter & field extraction
test('ZoteroSqliteSource snapshots uncheckpointed Zotero 7 WAL DB and resolves machine-local paths', () => {
  const f = createFixture()
  let openDb: DatabaseSync | undefined
  try {
    f.writeMd('smith2023.md', '# Ecological Niche Dynamics\n\nEvidence body.\n')
    f.writeMd('doe2018book.md', '# Foundations of Sampling\n\nBook body.\n')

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

    const store = new PaperStore({ libraryDir: f.libraryDir, zoteroDir: f.zoteroDir })
    const syncResult = store.sync()
    assert.equal(syncResult.total, 2)
    assert.equal(syncResult.added, 2)

    // Verify source DB was not locked and can still be queried/written
    assert.ok(openDb)
    const countRow = openDb.prepare('SELECT COUNT(*) AS cnt FROM items').get() as { cnt: number }
    assert.equal(countRow.cnt, 6)

    const rawRecords = readJsonlRaw(join(f.libraryDir, 'refs.jsonl'))
    assert.equal(rawRecords.length, 2)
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

    const article = store.get('smith2023')
    assert.equal(article.zotero_key, 'ZKEY_ART1')
    assert.equal(article.doi, '10.1038/s41559-023-0001')
    assert.equal(article.pmid, '36543210')
    assert.equal(article.pmcid, 'PMC9876543')
    assert.equal(article.arxiv_id, '2301.01234')
    assert.deepEqual(article.published, { year: 2023, month: 1 })
    assert.equal(article.md_path, 'smith2023.md')
    assert.equal(article.mdPath, join(f.libraryDir, 'smith2023.md'))
    assert.equal(article.pdf_path, 'biology/smith2023.pdf')
    assert.equal(article.pdfPath, join(f.pdfBaseDir, 'biology', 'smith2023.pdf'))
    assert.equal(store.get('https://doi.org/10.1038/s41559-023-0001').id, 'smith2023')

    const book = store.get('doe2018book')
    assert.equal(book.item_type, 'book')
    assert.equal(book.isbn, '978-0-306-40615-7')
    assert.deepEqual(book.published, { year: 2018 })
    assert.equal(book.pdf_path, 'storage:ATT_STOR1/doe2018book.pdf')
    assert.equal(book.pdfPath, join(f.zoteroDir, 'storage', 'ATT_STOR1', 'doe2018book.pdf'))
  } finally {
    openDb?.close()
    f.close()
  }
})

// 2. 5-tier matching cascade & atomic fail-fast invariants
test('5-tier matching cascade resolves every tier and sync aborts atomically on errors', () => {
  const f = createFixture()
  try {
    let items: ZoteroSourceItem[] = [
      makeItem({ itemKey: 'K_TIER1', citationKey: 'tier1Initial', title: 'Initial Tier1' }),
    ]
    const source: MetadataSource = {
      load: () => ({ items }),
    }
    const store = new PaperStore({ libraryDir: f.libraryDir, metadataSource: source })

    // Seed Tier 1 record first
    f.writeMd('tier1-custom-name.md', '# Initial Tier1\n\nTier 1 initial.\n')
    assert.equal(store.sync().added, 1)

    // Now rename citationKey & title in Zotero; tier1-custom-name.md still matches via previous md_path -> zotero_key
    items = [
      makeItem({ itemKey: 'K_TIER1', citationKey: 'tier1Renamed', title: 'Changed Completely' }),
      makeItem({ itemKey: 'K_TIER2', citationKey: 'exactCiteKey2022', title: 'Tier Two Paper' }),
      makeItem({
        itemKey: 'K_TIER3',
        citationKey: 'smith2023gp',
        title: 'Unmatched Title In Md',
        pdfAttachments: [{ filename: 'Smith 2023 - Genotype–Phenotype!.pdf' }],
      }),
      makeItem({
        itemKey: 'K_TIER4_DOI',
        citationKey: 'doiMatched2021',
        title: 'DOI Target Paper',
        doi: '10.1000/tier4-doi',
      }),
      makeItem({
        itemKey: 'K_TIER4_ISBN',
        citationKey: 'isbnMatched2020',
        itemType: 'book',
        title: 'ISBN Target Book',
        isbn: '978-0-14-044913-6',
      }),
      makeItem({
        itemKey: 'K_TIER5_OLD',
        citationKey: 'shared2019',
        title: 'Shared Title Across Years',
        published: { year: 2019 },
      }),
      makeItem({
        itemKey: 'K_TIER5_NEW',
        citationKey: 'shared2022',
        title: 'Shared Title Across Years',
        published: { year: 2022 },
      }),
    ]

    f.writeMd('nested/exactCiteKey2022.md', '# Different Heading\n\nTier 2 body.\n')
    f.writeMd('smith-2023-genotypephenotype.md', '# Another Heading\n\nTier 3 en-dash slug.\n')
    f.writeMd('by-doi.md', '# Arbitrary Heading\n\nSee https://doi.org/10.1000/tier4-doi for details.\n')
    f.writeMd('by-isbn.md', '# Book Notes\n\nISBN-13: 978-0-14-044913-6\n')
    f.writeMd('by-title-year.md', '# Shared Title Across Years\n\nPublished in 2022.\n')

    const matched = store.sync()
    assert.equal(matched.total, 6)
    assert.deepEqual(
      store.list().papers.map((p) => p.id),
      [
        'doiMatched2021',
        'exactCiteKey2022',
        'isbnMatched2020',
        'shared2022',
        'smith2023gp',
        'tier1Renamed',
      ],
    )

    const globalRefsPath = join(f.libraryDir, 'refs.jsonl')
    const validSnapshot = readFileSync(globalRefsPath, 'utf8')

    // Fail-fast 1: unmatched .md
    const unmatchedPath = f.writeMd('orphan.md', '# Completely Unknown Paper\n\nNo metadata.\n')
    assert.throws(() => store.sync(), /Unmatched markdown file/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), validSnapshot)
    rmSync(unmatchedPath)

    // Fail-fast 2: ambiguous match (two items share title & no year disambiguation)
    items.push(
      makeItem({ itemKey: 'K_AMB1', citationKey: 'ambOne', title: 'Duplicate Study Title', published: { year: 2020 } }),
      makeItem({ itemKey: 'K_AMB2', citationKey: 'ambTwo', title: 'Duplicate Study Title', published: { year: 2021 } }),
    )
    const ambigPath = f.writeMd('ambig.md', '# Duplicate Study Title\n\nNo year clue here.\n')
    assert.throws(() => store.sync(), /Ambiguous Zotero match/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), validSnapshot)
    rmSync(ambigPath)
    items = items.filter((it) => it.itemKey !== 'K_AMB1' && it.itemKey !== 'K_AMB2')

    // Fail-fast 3: matched item missing citationKey
    items.push(makeItem({ itemKey: 'K_NOKEY', title: 'Missing Citation Key Item', doi: '10.1000/nokey' }))
    const noKeyPath = f.writeMd('nokey.md', '# Missing Citation Key Item\n\n10.1000/nokey\n')
    assert.throws(() => store.sync(), /missing citationKey/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), validSnapshot)
    rmSync(noKeyPath)
    items = items.filter((it) => it.itemKey !== 'K_NOKEY')

    // Fail-fast 4: cross-file collision on zotero_key
    const dupPath = f.writeMd('duplicate-doi.md', '# Duplicate DOI\n\n10.1000/tier4-doi\n')
    assert.throws(() => store.sync(), /Multiple markdown files matched Zotero item K_TIER4_DOI/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), validSnapshot)
    rmSync(dupPath)

    // Fail-fast 5: missing libraryDir
    const movedLib = join(f.root, 'library-moved')
    renameSync(f.libraryDir, movedLib)
    assert.throws(() => store.sync(), /Cannot access paper library directory/)
    renameSync(movedLib, f.libraryDir)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), validSnapshot)
  } finally {
    f.close()
  }
})

// 3. File moves, deletions, citationKey renames, & project .paper-craft/refs.jsonl cascade + lazy self-healing
test('sync cascades renames, warns on global deletions, prunes missing projects, and self-heals clones', () => {
  const f = createFixture()
  try {
    let items: ZoteroSourceItem[] = [
      makeItem({
        itemKey: 'K_ALPHA',
        citationKey: 'alpha2023',
        title: 'Alpha Original Title',
        doi: '10.1000/alpha',
      }),
      makeItem({
        itemKey: 'K_BETA',
        citationKey: 'beta2024',
        title: 'Beta Study',
        doi: '10.1000/beta',
      }),
    ]
    const source: MetadataSource = { load: () => ({ items }) }

    const projectA = join(f.root, 'project-a')
    const projectARefs = join(projectA, '.paper-craft', 'refs.jsonl')
    mkdirSync(projectA, { recursive: true })

    const storeA = new PaperStore({
      libraryDir: f.libraryDir,
      projectRefsFile: projectARefs,
      metadataSource: source,
    })

    const alphaMd = f.writeMd('alpha2023.md', '# Alpha Original Title\n\n10.1000/alpha\n')
    const betaMd = f.writeMd('beta2024.md', '# Beta Study\n\n10.1000/beta\n')
    const alphaNotePath = f.writeMd('notes/alpha2023.md', '# Alpha Summary Note\n\nInitial note.\n')
    const firstSync = storeA.sync()
    assert.equal(firstSync.total, 2)
    assert.equal(storeA.get('alpha2023').hasNote, true)
    assert.equal(storeA.get('beta2024').hasNote, false)
    storeA.add(['alpha2023', 'beta2024'])

    // Move .md file -> updates md_path in place without changing id or zotero_key
    mkdirSync(join(f.libraryDir, 'moved'), { recursive: true })
    renameSync(alphaMd, join(f.libraryDir, 'moved', 'alpha-relocated.md'))
    const moveSync = storeA.sync()
    assert.equal(moveSync.updated, 1)
    assert.deepEqual(moveSync.idChanges, [])
    assert.equal(storeA.get('alpha2023').md_path, 'moved/alpha-relocated.md')
    assert.equal(existsSync(alphaNotePath), true)

    // Rename citationKey in Zotero -> dry-run leaves notes/<oldId>.md untouched; real sync cascades note rename
    items = items.map((item) =>
      item.itemKey === 'K_ALPHA'
        ? { ...item, citationKey: 'alpha2023renamed', title: 'Alpha Updated Title' }
        : item,
    )
    const dryRenameResult = storeA.sync({ dryRun: true })
    assert.equal(dryRenameResult.dryRun, true)
    assert.deepEqual(dryRenameResult.idChanges, [
      { zoteroKey: 'K_ALPHA', oldId: 'alpha2023', newId: 'alpha2023renamed' },
    ])
    assert.equal(existsSync(alphaNotePath), true)
    assert.equal(existsSync(join(f.libraryDir, 'notes', 'alpha2023renamed.md')), false)

    const renameSyncResult = storeA.sync()
    assert.deepEqual(renameSyncResult.idChanges, [
      { zoteroKey: 'K_ALPHA', oldId: 'alpha2023', newId: 'alpha2023renamed' },
    ])
    assert.equal(renameSyncResult.refreshedProjects, 1)
    assert.equal(existsSync(alphaNotePath), false)
    assert.equal(existsSync(join(f.libraryDir, 'notes', 'alpha2023renamed.md')), true)
    assert.equal(storeA.get('alpha2023renamed').hasNote, true)
    assert.deepEqual(
      storeA.list({ scope: 'project' }).papers.map((p) => p.id),
      ['alpha2023renamed', 'beta2024'],
    )

    // Delete beta2024.md -> removed globally, preserved in projectRefsFile with missing_in_global warning
    rmSync(betaMd)
    const deleteSync = storeA.sync()
    assert.equal(deleteSync.removed, 1)
    assert.deepEqual(
      storeA.list({ scope: 'all' }).papers.map((p) => p.id),
      ['alpha2023renamed'],
    )
    assert.equal(deleteSync.projectWarnings.length, 1)
    assert.equal(deleteSync.projectWarnings[0].code, 'missing_in_global')
    assert.equal(deleteSync.projectWarnings[0].paperId, 'beta2024')
    assert.deepEqual(
      storeA.list({ scope: 'project' }).papers.map((p) => p.id),
      ['alpha2023renamed', 'beta2024'],
    )

    // Unregistered cloned project .paper-craft/refs.jsonl reconciles in memory on read without mutating disk or creating .lock
    const staleEntry: Reference = {
      id: 'alpha2023',
      zotero_key: 'K_ALPHA',
      item_type: 'journalArticle',
      doi: '10.1000/alpha',
      title: 'Stale Cloned Title',
      authors: [{ first: 'Ada', last: 'Lovelace', role: 'author' }],
      published: { year: 2023 },
      venue: 'Journal of Testing',
      abstract: 'Old abstract.',
      md_path: 'alpha2023.md',
    }
    const clone1Refs = join(f.root, 'clone1', '.paper-craft', 'refs.jsonl')
    const clone2Refs = join(f.root, 'clone2', '.paper-craft', 'refs.jsonl')
    mkdirSync(join(f.root, 'clone1', '.paper-craft'), { recursive: true })
    mkdirSync(join(f.root, 'clone2', '.paper-craft'), { recursive: true })
    writeFileSync(clone1Refs, JSON.stringify(staleEntry) + '\n', 'utf8')
    writeFileSync(clone2Refs, JSON.stringify(staleEntry) + '\n', 'utf8')

    const clone1Store = new PaperStore({ libraryDir: f.libraryDir, projectRefsFile: clone1Refs })
    const listedClone = clone1Store.list({ scope: 'project' })
    assert.equal(listedClone.papers[0].id, 'alpha2023renamed')
    assert.equal(listedClone.papers[0].title, 'Alpha Updated Title')
    assert.equal(readJsonlRaw(clone1Refs)[0].id, 'alpha2023')
    assert.equal(existsSync(`${clone1Refs}.lock`), false)

    const clone2Store = new PaperStore({ libraryDir: f.libraryDir, projectRefsFile: clone2Refs })
    const searchedClone = clone2Store.search({ scope: { kind: 'project' }, query: 'Alpha' })
    assert.equal(searchedClone.hits[0].paper.id, 'alpha2023renamed')
    assert.ok(clone2Store.exportBibtex({ scope: 'project' }).includes('alpha2023renamed'))
    assert.equal(readJsonlRaw(clone2Refs)[0].id, 'alpha2023')
    assert.equal(existsSync(`${clone2Refs}.lock`), false)

    const addReconciled = clone1Store.add(['alpha2023renamed'])
    assert.deepEqual(addReconciled, {
      addedCount: 0,
      addedIds: [],
      alreadyPresentCount: 1,
      alreadyPresentIds: ['alpha2023renamed'],
    })
    assert.equal(readJsonlRaw(clone1Refs)[0].id, 'alpha2023renamed')
    assert.equal(readJsonlRaw(clone1Refs)[0].title, 'Alpha Updated Title')

    // Delete registered project root -> pruned from state.json on sync
    const statePath = join(f.libraryDir, '.paper-craft', 'state.json')
    assert.ok(
      (JSON.parse(readFileSync(statePath, 'utf8')) as { registeredProjects: string[] }).registeredProjects.includes(
        projectARefs,
      ),
    )
    rmSync(projectA, { recursive: true, force: true })
    storeA.sync()
    assert.equal(
      (JSON.parse(readFileSync(statePath, 'utf8')) as { registeredProjects: string[] }).registeredProjects.includes(
        projectARefs,
      ),
      false,
    )
  } finally {
    f.close()
  }
})

// 4. Structured + note-indexed search, live line reads, comment/URL masking, & path-traversal / corrupt-JSONL safety
test('search masking, metadata filters, live reads, and corrupt/traversal guards protect integrity', () => {
  const f = createFixture()
  try {
    const maskedText = [
      '<!--',
      '# Hidden Comment Title',
      'commentonlykeyword',
      '-->',
      '# Real Masked Title',
      '',
      '![Visible fossil caption](assets/urlonlykeyword(plot).png)',
      '',
      '[Visible link](https://example.test/linkonlykeyword "titleonlykeyword")',
      '',
      '[ref]: https://example.test/referenceonlykeyword',
      '',
      '```md',
      'codekeyword inside fence',
      '```',
      '',
      'Long paragraph ' + 'fossil '.repeat(220),
    ].join('\r\n')

    const note1Path = f.writeMd('notes/masked2023.md', maskedText)
    f.writeMd('masked2023.md', '# Real Masked Title\n\nBody with fulltextonlysecret.\n')
    const paper2Path = f.writeMd(
      'filtered2021.md',
      [
        '# Coral Reef Resilience',
        '',
        'Line two intro.',
        'Line four context.',
        '## Methods',
        'Bleaching recovery dynamics across reefs.',
        'Line seven details.',
      ].join('\n'),
    )

    const source: MetadataSource = {
      load: () => ({
        items: [
          makeItem({
            itemKey: 'K_MASK',
            citationKey: 'masked2023',
            title: 'Real Masked Title',
            authors: [{ first: 'Grace', last: 'Hopper', role: 'author' }],
            published: { year: 2023 },
            venue: 'Proceedings of Masking',
            doi: '10.1000/masked',
          }),
          makeItem({
            itemKey: 'K_FILT',
            citationKey: 'filtered2021',
            title: 'Coral Reef Resilience',
            authors: [{ first: 'Charles', last: 'Darwin', role: 'author' }],
            published: { year: 2021 },
            venue: 'Nature Ecology',
            doi: '10.1000/reef',
          }),
        ],
      }),
    }

    const projectRefsFile = join(f.root, 'proj', '.paper-craft', 'refs.jsonl')
    const store = new PaperStore({
      libraryDir: f.libraryDir,
      projectRefsFile,
      metadataSource: source,
    })
    store.sync()
    store.add(['masked2023'])

    // Comment & link metadata masking in notes + non-indexing of raw paper .md body
    for (const secret of [
      'commentonlykeyword',
      'urlonlykeyword',
      'linkonlykeyword',
      'titleonlykeyword',
      'referenceonlykeyword',
      'fulltextonlysecret',
    ]) {
      assert.deepEqual(store.search({ scope: { kind: 'all' }, query: secret }).hits, [], secret)
    }

    const fossilRes = store.search({ scope: { kind: 'all' }, query: 'fossil' })
    assert.equal(fossilRes.matchMode, 'all_terms')
    assert.equal(fossilRes.totalMatched, 1)
    assert.equal(fossilRes.truncated, false)
    assert.equal(fossilRes.hits.length, 1)
    const fossilHit = fossilRes.hits[0]
    assert.equal(fossilHit.paper.id, 'masked2023')
    assert.ok(fossilHit.score > 0)
    assert.equal(fossilHit.paper.hasNote, true)
    assert.ok(fossilHit.snippet && fossilHit.snippet.length > 0)
    assert.equal(fossilHit.snippet.includes('\u0001'), false)
    assert.equal(fossilHit.snippet.includes('\u0002'), false)
    assert.match(fossilHit.snippet, /fossil/i)

    const codeRes = store.search({ scope: { kind: 'all' }, query: 'codekeyword' })
    assert.deepEqual(
      codeRes.hits.map((h) => h.paper.id),
      ['masked2023'],
    )

    // Metadata filters + query-less search
    const byMeta = store.search({
      scope: { kind: 'all' },
      authors: ['Darwin, Ch'],
      yearFrom: 2020,
      yearTo: 2022,
      venue: 'nature',
      doi: 'https://doi.org/10.1000/reef',
    })
    assert.equal(byMeta.matchMode, 'filter_only')
    assert.equal(byMeta.totalMatched, 1)
    assert.equal(byMeta.truncated, false)
    assert.deepEqual(
      byMeta.hits.map((h) => h.paper.id),
      ['filtered2021'],
    )
    assert.equal(byMeta.hits[0].score, 0)
    assert.equal(byMeta.hits[0].snippet, undefined)
    assert.equal(byMeta.hits[0].paper.hasNote, false)

    // Live read() line range, past-EOF, overly long line, and notes reads
    const ranged = store.read('filtered2021', { startLine: 5, endLine: 7 })
    assert.equal(ranged.source, 'paper')
    assert.equal(ranged.startLine, 5)
    assert.equal(ranged.endLine, 7)
    assert.equal(ranged.nextLine, null)
    assert.match(ranged.text, /^## Methods\nBleaching recovery/)
    assert.throws(() => store.read('filtered2021', { startLine: 99 }), /past the end/)

    const noteRead = store.read('masked2023', { notes: true })
    assert.equal(noteRead.id, 'masked2023')
    assert.equal(noteRead.source, 'notes')
    assert.ok(noteRead.text.includes('codekeyword inside fence'))
    assert.ok(noteRead.text.includes('fossil'))
    assert.throws(() => store.read('filtered2021', { notes: true }), /does not have a summary note/)

    writeFileSync(paper2Path, '# Coral Reef Resilience\n' + 'x'.repeat(12_050) + '\n', 'utf8')
    assert.throws(() => store.read('filtered2021', { startLine: 1, endLine: 5 }), /output limit/)

    // Fail-fast integrity check when notes/<id>.md is replaced with a symbolic link
    rmSync(note1Path)
    symlinkSync(paper2Path, note1Path)
    assert.throws(() => store.search({ scope: { kind: 'all' }, query: 'Coral' }), /Invalid summary note/)
    assert.throws(() => store.read('masked2023', { notes: true }), /Invalid summary note/)
    rmSync(note1Path)

    // Path-traversal & corrupt JSONL safety (global and project)
    const globalRefsPath = join(f.libraryDir, 'refs.jsonl')
    const validGlobal = readFileSync(globalRefsPath, 'utf8')
    writeFileSync(join(f.root, 'outside.md'), '# Outside\nSecret.\n', 'utf8')
    const tampered = readJsonlRaw(globalRefsPath)
    tampered[0].md_path = '../outside.md'
    const tamperedContent = tampered.map((r) => JSON.stringify(r)).join('\n') + '\n'
    writeFileSync(globalRefsPath, tamperedContent, 'utf8')
    assert.throws(() => store.read('filtered2021'), /Invalid md_path/)
    assert.throws(() => store.search({ scope: { kind: 'all' }, query: 'Secret' }), /Invalid md_path/)
    assert.throws(() => store.sync(), /Invalid md_path/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), tamperedContent)

    writeFileSync(globalRefsPath, '{corrupt-json\n', 'utf8')
    assert.throws(() => store.list(), /Malformed JSON/)
    assert.throws(() => store.sync(), /Malformed JSON/)
    assert.equal(readFileSync(globalRefsPath, 'utf8'), '{corrupt-json\n')

    writeFileSync(globalRefsPath, validGlobal, 'utf8')
    writeFileSync(projectRefsFile, '{corrupt-project\n', 'utf8')
    assert.throws(() => store.list({ scope: 'project' }), /Malformed JSON/)
    assert.throws(() => store.add(['filtered2021']), /Malformed JSON/)
    assert.throws(() => store.remove(['masked2023']), /Malformed JSON/)
    assert.equal(readFileSync(projectRefsFile, 'utf8'), '{corrupt-project\n')
  } finally {
    f.close()
  }
})

// 5. CLI flags, linked Git worktree primary-checkout resolution, & BibTeX export
test('CLI resolves linked Git worktrees to primary checkout, rejects missing search scope, and exports BibTeX', () => {
  const f = createFixture()
  try {
    const primaryRepo = join(f.root, 'primary-repo')
    const linkedWorktree = join(f.root, 'linked-worktree')
    mkdirSync(primaryRepo, { recursive: true })

    execFileSync('git', ['init', '-b', 'main'], { cwd: primaryRepo, stdio: 'pipe' })
    writeFileSync(join(primaryRepo, 'README.md'), '# Project\n', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: primaryRepo, stdio: 'pipe' })
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { cwd: primaryRepo, stdio: 'pipe' },
    )
    execFileSync('git', ['worktree', 'add', linkedWorktree, '-b', 'feature'], {
      cwd: primaryRepo,
      stdio: 'pipe',
    })

    f.writeMd('esl2024.md', '# Evolution of ESL-PSC and mRNA with $\\alpha$-diversity\n\nEvidence.\n')
    createZotero7Sqlite(f.zoteroDir, {
      items: [
        {
          itemKey: 'K_CLI1',
          itemType: 'journalArticle',
          fields: {
            title: 'Evolution of ESL-PSC and mRNA with $\\alpha$-diversity',
            date: '2024-07-15',
            publicationTitle: 'Molecular Biology & Evolution',
            DOI: '10.1093/molbev/msae001',
            extra: 'Citation Key: esl2024',
          },
          creators: [{ firstName: 'Marie', lastName: 'Curie', creatorType: 'author' }],
        },
      ],
    })

    const runCli = (args: string[], input?: string) =>
      executeInProcessCli(() => runLocalCli(args, input !== undefined ? { stdinText: input } : undefined))

    const syncRes = runCli(['sync', '--library', f.libraryDir, '--zotero', f.zoteroDir])
    assert.equal(syncRes.status, 0, syncRes.stderr)
    const syncJson = JSON.parse(syncRes.stdout) as { ok: boolean; result: { total: number } }
    assert.equal(syncJson.ok, true)
    assert.equal(syncJson.result.total, 1)

    // --project <linked-worktree> writes to <primary-checkout>/.paper-craft/refs.jsonl
    const addRes = runCli(['add', 'esl2024', '--library', f.libraryDir, '--project', linkedWorktree])
    assert.equal(addRes.status, 0, addRes.stderr)
    assert.equal((JSON.parse(addRes.stdout) as { ok: boolean }).ok, true)
    assert.ok(existsSync(join(primaryRepo, '.paper-craft', 'refs.jsonl')))
    assert.equal(existsSync(join(linkedWorktree, '.paper-craft', 'refs.jsonl')), false)

    // Search via linked worktree reads primary checkout selection
    const projSearch = runCli([
      'search',
      'Evolution',
      '--library',
      f.libraryDir,
      '--project',
      linkedWorktree,
    ])
    assert.equal(projSearch.status, 0, projSearch.stderr)
    const projSearchJson = JSON.parse(projSearch.stdout) as {
      ok: boolean
      result: { hits: Array<{ paper: { id: string } }> }
    }
    assert.equal(projSearchJson.ok, true)
    assert.deepEqual(
      projSearchJson.result.hits.map((h) => h.paper.id),
      ['esl2024'],
    )

    // CLI search --title + --sort date JSON contract
    const titleSearch = runCli([
      'search',
      '--title',
      'Evolution',
      '--sort',
      'date',
      '--library',
      f.libraryDir,
      '--project',
      linkedWorktree,
    ])
    assert.equal(titleSearch.status, 0, titleSearch.stderr)
    const titleSearchJson = JSON.parse(titleSearch.stdout) as {
      ok: boolean
      result: {
        totalMatched: number
        matchMode: string
        truncated: boolean
        hits: Array<{ paper: { id: string; hasNote: boolean }; score: number }>
      }
    }
    assert.equal(titleSearchJson.ok, true)
    assert.equal(titleSearchJson.result.totalMatched, 1)
    assert.equal(titleSearchJson.result.matchMode, 'all_terms')
    assert.equal(titleSearchJson.result.truncated, false)
    assert.equal(titleSearchJson.result.hits[0].paper.id, 'esl2024')
    assert.equal(titleSearchJson.result.hits[0].paper.hasNote, false)
    assert.ok(titleSearchJson.result.hits[0].score > 0)

    // CLI get via file:// URI
    const eslUri = pathToFileURL(join(f.libraryDir, 'esl2024.md')).href
    const getByUri = runCli(['get', eslUri, '--library', f.libraryDir])
    assert.equal(getByUri.status, 0, getByUri.stderr)
    const getByUriJson = JSON.parse(getByUri.stdout) as { ok: boolean; result: { id: string } }
    assert.equal(getByUriJson.ok, true)
    assert.equal(getByUriJson.result.id, 'esl2024')

    // CLI read --notes error when missing, then write-note via stdin (overwrite protection + --overwrite) + read --notes
    const missingNoteRead = runCli(['read', 'esl2024', '--notes', '--library', f.libraryDir])
    assert.notEqual(missingNoteRead.status, 0)
    const missingNoteJson = JSON.parse(missingNoteRead.stdout) as {
      ok: boolean
      error: { code: string; message: string }
    }
    assert.equal(missingNoteJson.ok, false)
    assert.equal(missingNoteJson.error.code, 'operation_failed')
    assert.match(missingNoteJson.error.message, /does not have a summary note/)

    const writeInitial = runCli(
      ['write-note', 'esl2024', '--library', f.libraryDir],
      '# ESL-PSC Notes\n\nKey takeaway from CLI note.\n',
    )
    assert.equal(writeInitial.status, 0, writeInitial.stderr)
    const writeInitialJson = JSON.parse(writeInitial.stdout) as {
      ok: boolean
      result: { id: string; note_path: string; overwritten: boolean; lines: number }
    }
    assert.equal(writeInitialJson.ok, true)
    assert.equal(writeInitialJson.result.id, 'esl2024')
    assert.equal(writeInitialJson.result.note_path, 'notes/esl2024.md')
    assert.equal(writeInitialJson.result.overwritten, false)
    assert.equal(writeInitialJson.result.lines, 3)

    const writeConflict = runCli(
      ['write-note', 'esl2024', '--library', f.libraryDir],
      '# Conflicting Update\n',
    )
    assert.notEqual(writeConflict.status, 0)
    const writeConflictJson = JSON.parse(writeConflict.stdout) as {
      ok: boolean
      error: { code: string; message: string }
    }
    assert.equal(writeConflictJson.ok, false)
    assert.match(writeConflictJson.error.message, /already exists/)

    const writeOverwrite = runCli(
      ['write-note', 'esl2024', '--overwrite', '--library', f.libraryDir],
      '# ESL-PSC Notes\n\nKey takeaway from CLI note.\nOverwritten takeaway.\n',
    )
    assert.equal(writeOverwrite.status, 0, writeOverwrite.stderr)
    const writeOverwriteJson = JSON.parse(writeOverwrite.stdout) as {
      ok: boolean
      result: { overwritten: boolean; lines: number }
    }
    assert.equal(writeOverwriteJson.ok, true)
    assert.equal(writeOverwriteJson.result.overwritten, true)
    assert.equal(writeOverwriteJson.result.lines, 4)

    const noteReadCli = runCli(['read', 'esl2024', '--notes', '--library', f.libraryDir])
    assert.equal(noteReadCli.status, 0, noteReadCli.stderr)
    const noteReadJson = JSON.parse(noteReadCli.stdout) as {
      ok: boolean
      result: { id: string; source: string; text: string }
    }
    assert.equal(noteReadJson.ok, true)
    assert.equal(noteReadJson.result.id, 'esl2024')
    assert.equal(noteReadJson.result.source, 'notes')
    assert.ok(noteReadJson.result.text.includes('Key takeaway from CLI note.'))
    assert.ok(noteReadJson.result.text.includes('Overwritten takeaway.'))

    // Reject missing search scope
    const noScope = runCli(['search', 'Evolution', '--library', f.libraryDir])
    assert.notEqual(noScope.status, 0)
    const noScopeJson = JSON.parse(noScope.stdout) as {
      ok: boolean
      error: { code: string; message: string }
    }
    assert.equal(noScopeJson.ok, false)
    assert.equal(noScopeJson.error.code, 'invalid_input')

    // export --bibtex protects inner-caps ({ESL-PSC}, {mRNA}) and math ({$\alpha$})
    const bibRes = runCli([
      'export',
      '--bibtex',
      '--library',
      f.libraryDir,
      '--project',
      linkedWorktree,
    ])
    assert.equal(bibRes.status, 0, bibRes.stderr)
    const bibJson = JSON.parse(bibRes.stdout) as { ok: boolean; result: { bibtex: string } }
    assert.equal(bibJson.ok, true)
    assert.match(bibJson.result.bibtex, /^@article\{esl2024,/m)
    assert.ok(bibJson.result.bibtex.includes('{ESL-PSC}'))
    assert.ok(bibJson.result.bibtex.includes('{mRNA}'))
    assert.ok(bibJson.result.bibtex.includes('{$\\alpha$}'))
  } finally {
    f.close()
  }
})

// 6. checkProject & check CLI: absent, stale/missing_in_global, legacy repair, & fail-fast guards
test('checkProject reports absent project refs.jsonl without requiring Zotero or creating files', () => {
  const f = createFixture()
  try {
    const projectDir = join(f.root, 'absent-project')
    mkdirSync(projectDir, { recursive: true })
    const projectRefsFile = join(projectDir, '.paper-craft', 'refs.jsonl')

    const store = new PaperStore({ libraryDir: f.libraryDir, projectRefsFile })
    const result = store.checkProject()
    assert.deepEqual(result, {
      exists: false,
      projectRefsFile,
      valid: true,
      status: 'absent',
      total: 0,
      globalIndexPresent: false,
      staleCount: 0,
      missingInGlobal: [],
      parseErrors: [],
      repairable: [],
      unresolvable: [],
      repaired: false,
    })
    assert.equal(existsSync(projectRefsFile), false)

    // CLI check requires --project or --collection-file
    const missingFlag = executeInProcessCli(() => runLocalCli(['check', '--library', f.libraryDir]))
    assert.notEqual(missingFlag.status, 0)
    const missingJson = JSON.parse(missingFlag.stdout) as { ok: boolean; error: { code: string } }
    assert.equal(missingJson.ok, false)
    assert.equal(missingJson.error.code, 'invalid_input')
  } finally {
    f.close()
  }
})

test('checkProject detects missing_in_global and refreshes stale entries via CLI --repair without touching global state', () => {
  const f = createFixture()
  try {
    const globalRef: Reference = {
      id: 'alpha2024new',
      zotero_key: 'K_ALPHA',
      item_type: 'journalArticle',
      doi: '10.1000/alpha',
      title: 'Alpha Fresh Title',
      authors: [{ first: 'Ada', last: 'Lovelace', role: 'author' }],
      published: { year: 2024 },
      venue: 'Nature',
      abstract: 'Updated abstract.',
      md_path: 'alpha2024new.md',
    }
    const staleProjectRef: Reference = {
      ...globalRef,
      id: 'alpha2024old',
      title: 'Alpha Stale Title',
      md_path: 'alpha2024old.md',
    }
    const missingGlobalRef: Reference = {
      id: 'ghost2020',
      zotero_key: 'K_GHOST',
      item_type: 'journalArticle',
      doi: '10.1000/ghost',
      title: 'Missing Globally',
      authors: [{ first: 'Alan', last: 'Turing', role: 'author' }],
      published: { year: 2020 },
      venue: 'Mind',
      abstract: 'Ghost paper.',
      md_path: 'ghost2020.md',
    }

    const globalRefsPath = join(f.libraryDir, 'refs.jsonl')
    const globalContent = JSON.stringify(globalRef) + '\n'
    writeFileSync(globalRefsPath, globalContent, 'utf8')
    const statePath = join(f.libraryDir, '.paper-craft', 'state.json')

    const projectRefsFile = join(f.root, 'proj', '.paper-craft', 'refs.jsonl')
    mkdirSync(join(projectRefsFile, '..'), { recursive: true })
    writeFileSync(
      projectRefsFile,
      [JSON.stringify(staleProjectRef), JSON.stringify(missingGlobalRef)].join('\n') + '\n',
      'utf8',
    )

    // Intentionally omit zoteroDir/metadataSource to prove check never touches Zotero SQLite
    const store = new PaperStore({ libraryDir: f.libraryDir, projectRefsFile })
    const missingCheck = store.checkProject()
    assert.equal(missingCheck.valid, true)
    assert.equal(missingCheck.status, 'missing_in_global')
    assert.equal(missingCheck.staleCount, 1)
    assert.deepEqual(missingCheck.missingInGlobal, [
      { id: 'ghost2020', zoteroKey: 'K_GHOST', title: 'Missing Globally' },
    ])

    // Remove the missing entry so only the stale entry remains; test CLI dry-run and --repair
    writeFileSync(projectRefsFile, JSON.stringify(staleProjectRef) + '\n', 'utf8')

    const runCheckCli = (extraArgs: string[]) =>
      executeInProcessCli(() =>
        runLocalCli([
          'check',
          '--library',
          f.libraryDir,
          '--collection-file',
          projectRefsFile,
          ...extraArgs,
        ]),
      )

    const dryRunRes = runCheckCli(['--repair', '--dry-run'])
    assert.equal(dryRunRes.status, 0, dryRunRes.stderr)
    const dryRunJson = JSON.parse(dryRunRes.stdout) as { ok: boolean; result: ProjectCheckResult }
    assert.equal(dryRunJson.ok, true)
    assert.equal(dryRunJson.result.status, 'needs_refresh')
    assert.equal(dryRunJson.result.repaired, false)
    assert.equal(dryRunJson.result.staleCount, 1)
    assert.equal(readJsonlRaw(projectRefsFile)[0].id, 'alpha2024old')

    const repairRes = runCheckCli(['--repair'])
    assert.equal(repairRes.status, 0, repairRes.stderr)
    const repairJson = JSON.parse(repairRes.stdout) as { ok: boolean; result: ProjectCheckResult }
    assert.equal(repairJson.ok, true)
    assert.equal(repairJson.result.status, 'repaired')
    assert.equal(repairJson.result.repaired, true)
    assert.equal(repairJson.result.valid, true)
    assert.equal(readJsonlRaw(projectRefsFile)[0].id, 'alpha2024new')
    assert.equal(readJsonlRaw(projectRefsFile)[0].title, 'Alpha Fresh Title')

    // Global refs.jsonl and state.json must remain untouched
    assert.equal(readFileSync(globalRefsPath, 'utf8'), globalContent)
    assert.equal(existsSync(statePath), false)
  } finally {
    f.close()
  }
})

test('checkProject diagnoses legacy refs.jsonl, repairs deterministically via --repair, and fails fast on unresolvable or missing global index', () => {
  const f = createFixture()
  try {
    const globalRef1: Reference = {
      id: 'smith2023',
      zotero_key: '5W8B2HGR',
      item_type: 'journalArticle',
      doi: '10.1000/smith',
      title: 'Smith Legacy Paper',
      authors: [{ first: 'Jane', last: 'Smith', role: 'author' }],
      published: { year: 2023 },
      venue: 'Science',
      abstract: 'Smith abstract.',
      md_path: 'smith2023.md',
    }
    const globalRef2: Reference = {
      id: 'jones2022new',
      zotero_key: 'K_JONES',
      item_type: 'journalArticle',
      doi: '10.1000/jones-unique',
      title: 'Jones Renamed Paper',
      authors: [{ first: 'Bob', last: 'Jones', role: 'author' }],
      published: { year: 2022 },
      venue: 'Cell',
      abstract: 'Jones abstract.',
      md_path: 'jones2022new.md',
    }
    const globalRefAmbig1: Reference = {
      id: 'ambigA',
      zotero_key: 'K_AMBIG_A',
      item_type: 'journalArticle',
      doi: '10.1000/shared-doi',
      title: 'Ambig A',
      authors: [{ first: 'A', last: 'Author', role: 'author' }],
      published: { year: 2021 },
      venue: 'V1',
      abstract: '',
      md_path: 'ambigA.md',
    }
    const globalRefAmbig2: Reference = {
      id: 'ambigB',
      zotero_key: 'K_AMBIG_B',
      item_type: 'journalArticle',
      doi: '10.1000/shared-doi',
      title: 'Ambig B',
      authors: [{ first: 'B', last: 'Author', role: 'author' }],
      published: { year: 2021 },
      venue: 'V2',
      abstract: '',
      md_path: 'ambigB.md',
    }

    const projectRefsFile = join(f.root, 'legacy-proj', '.paper-craft', 'refs.jsonl')
    mkdirSync(join(projectRefsFile, '..'), { recursive: true })
    const legacyLines = [
      JSON.stringify({
        id: 'smithOld',
        doi: '10.1000/smith',
        title: 'Smith Legacy Paper',
        source: { type: 'zotero', id: '5W8B2HGR' },
      }),
      // Duplicate source.id + DOI fallback line
      JSON.stringify({
        id: 'jonesLegacyOldId',
        doi: 'https://doi.org/10.1000/JONES-UNIQUE',
        title: 'Jones Legacy Paper',
      }),
      JSON.stringify({
        id: 'smithOld',
        doi: '10.1000/smith',
        title: 'Duplicate Smith',
        source: { type: 'zotero', id: '5W8B2HGR' },
      }),
    ]
    const legacyContent = legacyLines.join('\n') + '\n'
    writeFileSync(projectRefsFile, legacyContent, 'utf8')

    const store = new PaperStore({ libraryDir: f.libraryDir, projectRefsFile })

    // Missing global refs.jsonl -> invalid with unresolvable lines, and --repair fails fast
    const noGlobalCheck = store.checkProject()
    assert.equal(noGlobalCheck.valid, false)
    assert.equal(noGlobalCheck.status, 'invalid')
    assert.equal(noGlobalCheck.globalIndexPresent, false)
    assert.equal(noGlobalCheck.parseErrors.length, 3)
    assert.equal(noGlobalCheck.unresolvable.length, 3)
    assert.throws(() => store.checkProject({ repair: true }), /global refs\.jsonl is missing/i)
    assert.equal(readFileSync(projectRefsFile, 'utf8'), legacyContent)

    // Write global refs.jsonl (read-only input for checkProject)
    const globalRefsPath = join(f.libraryDir, 'refs.jsonl')
    const globalContent =
      [globalRef1, globalRef2, globalRefAmbig1, globalRefAmbig2].map((r) => JSON.stringify(r)).join('\n') + '\n'
    writeFileSync(globalRefsPath, globalContent, 'utf8')

    // Now legacy lines are repairable
    const checkWithGlobal = store.checkProject()
    assert.equal(checkWithGlobal.valid, false)
    assert.equal(checkWithGlobal.status, 'invalid')
    assert.equal(checkWithGlobal.globalIndexPresent, true)
    assert.equal(checkWithGlobal.parseErrors.length, 3)
    assert.deepEqual(checkWithGlobal.repairable, [
      { line: 1, matchedId: 'smith2023', zoteroKey: '5W8B2HGR' },
      { line: 2, matchedId: 'jones2022new', zoteroKey: 'K_JONES' },
      { line: 3, matchedId: 'smith2023', zoteroKey: '5W8B2HGR' },
    ])
    assert.deepEqual(checkWithGlobal.unresolvable, [])

    // Dry-run repair preserves file on disk
    const dryRepair = store.checkProject({ repair: true, dryRun: true })
    assert.equal(dryRepair.valid, true)
    assert.equal(dryRepair.status, 'invalid')
    assert.equal(dryRepair.repaired, false)
    assert.equal(dryRepair.total, 2)
    assert.equal(readFileSync(projectRefsFile, 'utf8'), legacyContent)

    // Actual repair deduplicates and sorts deterministically without modifying global refs.jsonl
    const repaired = store.checkProject({ repair: true })
    assert.equal(repaired.valid, true)
    assert.equal(repaired.status, 'repaired')
    assert.equal(repaired.repaired, true)
    assert.equal(repaired.total, 2)
    assert.deepEqual(
      readJsonlRaw(projectRefsFile).map((r) => r.id),
      ['jones2022new', 'smith2023'],
    )
    assert.equal(readFileSync(globalRefsPath, 'utf8'), globalContent)

    // Unresolvable line (ambiguous DOI or unknown legacy record) refuses --repair without dropping lines
    const withUnresolvable =
      legacyContent + JSON.stringify({ id: 'unknownAmbig', doi: '10.1000/shared-doi', title: 'Ambig' }) + '\n'
    writeFileSync(projectRefsFile, withUnresolvable, 'utf8')
    const unresCheck = store.checkProject()
    assert.equal(unresCheck.valid, false)
    assert.equal(unresCheck.unresolvable.length, 1)
    assert.equal(unresCheck.unresolvable[0].line, 4)
    assert.throws(() => store.checkProject({ repair: true }), /unresolvable/)
    assert.equal(readFileSync(projectRefsFile, 'utf8'), withUnresolvable)
  } finally {
    f.close()
  }
})

// 7. BM25 field weights, Porter stemming, exact phrases/hyphens, scoped fallback, live note healing, & read-only fallback
test('BM25 ranks weighted fields, stems phrases/hyphens, scopes 0-hit OR fallback, self-heals notes, and falls back to memory when read-only', () => {
  const f = createFixture()
  const internalDir = join(f.libraryDir, '.paper-craft')
  try {
    const items: ZoteroSourceItem[] = [
      makeItem({
        itemKey: 'K_WTITLE',
        citationKey: 'w_title',
        title: 'Germinal centers',
        published: { year: 2020, month: 1, day: 1 },
        venue: 'Neutral Venue',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_WAUTHOR',
        citationKey: 'w_author',
        title: 'Neutral Paper',
        authors: [{ first: 'Germinal', last: 'Centers', role: 'author' }],
        published: { year: 2024, month: 12, day: 1 },
        venue: 'Neutral Venue',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_WNOTE',
        citationKey: 'w_note',
        title: 'Neutral Paper',
        published: { year: 2025, month: 3, day: 20 },
        venue: 'Neutral Venue',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_WABSTRACT',
        citationKey: 'w_abstract',
        title: 'Neutral Paper',
        published: { year: 2025, month: 6, day: 2 },
        venue: 'Neutral Venue',
        abstract: 'Mechanism of germinal centers formation.',
      }),
      makeItem({
        itemKey: 'K_WVENUE',
        citationKey: 'w_venue',
        title: 'Neutral Paper',
        published: { year: 2025, month: 6, day: 15 },
        venue: 'Germinal Centers Journal',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_PHRASE_ADJ',
        citationKey: 'phrase_adj',
        title: 'Affinity study',
        abstract: 'B cell affinity maturation dynamics.',
      }),
      makeItem({
        itemKey: 'K_PHRASE_SEP',
        citationKey: 'phrase_sep',
        title: 'Separated study',
        abstract: 'B cell maturation of affinity dynamics.',
      }),
      makeItem({
        itemKey: 'K_HYPHEN',
        citationKey: 'hyphen_cov',
        title: 'SARS-CoV-2 antibody response',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_SCOPE_G',
        citationKey: 'scope_g',
        title: 'Alpha beta gamma global',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_SCOPE_P1',
        citationKey: 'scope_p1',
        title: 'Alpha beta project',
        abstract: 'Neutral summary.',
      }),
      makeItem({
        itemKey: 'K_SCOPE_P2',
        citationKey: 'scope_p2',
        title: 'Gamma project',
        abstract: 'Neutral summary.',
      }),
    ]

    for (const item of items) {
      f.writeMd(`${item.citationKey}.md`, `# ${item.title}\n`)
    }
    f.writeMd('notes/w_note.md', 'Germinal centers note.\n')

    const projectRefsFile = join(f.root, 'scoped-proj', '.paper-craft', 'refs.jsonl')
    const store = new PaperStore({
      libraryDir: f.libraryDir,
      projectRefsFile,
      metadataSource: { load: () => ({ items }) },
    })
    store.sync()
    store.add(['scope_p1', 'scope_p2'])

    // 1. Field weight order: title (10x) > authors (4x) > notes (3x) > abstract (2x) > venue (1x)
    const weighted = store.search({ scope: { kind: 'all' }, query: 'germinal centers' })
    assert.equal(weighted.matchMode, 'all_terms')
    assert.equal(weighted.totalMatched, 5)
    assert.deepEqual(
      weighted.hits.map((h) => h.paper.id),
      ['w_title', 'w_author', 'w_note', 'w_abstract', 'w_venue'],
    )
    for (let i = 1; i < weighted.hits.length; i++) {
      assert.ok(weighted.hits[i - 1].score > weighted.hits[i].score)
      assert.ok(weighted.hits[i].score > 0)
    }
    const noteHit = weighted.hits.find((h) => h.paper.id === 'w_note')!
    const absHit = weighted.hits.find((h) => h.paper.id === 'w_abstract')!
    assert.equal(noteHit.paper.hasNote, true)
    assert.match(noteHit.snippet ?? '', /Germinal centers note/)
    assert.equal(absHit.paper.hasNote, false)
    assert.match(absHit.snippet ?? '', /Mechanism of germinal centers formation/)

    // 2. Porter stemming, exact phrase adjacency, hyphenated tokens, & operator sanitization
    const stemmed = store.search({ scope: { kind: 'all' }, query: 'germinal center' })
    assert.deepEqual(
      stemmed.hits.map((h) => h.paper.id),
      ['w_title', 'w_author', 'w_note', 'w_abstract', 'w_venue'],
    )

    const phrase = store.search({ scope: { kind: 'all' }, query: '"affinity maturation"' })
    assert.deepEqual(
      phrase.hits.map((h) => h.paper.id),
      ['phrase_adj'],
    )

    const hyphen = store.search({ scope: { kind: 'all' }, query: 'SARS-CoV-2 antibody' })
    assert.deepEqual(
      hyphen.hits.map((h) => h.paper.id),
      ['hyphen_cov'],
    )

    const hostile = store.search({ scope: { kind: 'all' }, query: 'germinal OR NOT (center):* ^' })
    assert.equal(hostile.matchMode, 'partial_fallback')
    assert.equal(hostile.totalMatched, 5)

    // 3. Scoped 0-hit partial_fallback regression check
    const allAlphaBetaGamma = store.search({ scope: { kind: 'all' }, query: 'alpha beta gamma' })
    assert.equal(allAlphaBetaGamma.matchMode, 'all_terms')
    assert.deepEqual(
      allAlphaBetaGamma.hits.map((h) => h.paper.id),
      ['scope_g'],
    )

    const projAlphaBetaGamma = store.search({ scope: { kind: 'project' }, query: 'alpha beta gamma' })
    assert.equal(projAlphaBetaGamma.matchMode, 'partial_fallback')
    assert.deepEqual(
      projAlphaBetaGamma.hits.map((h) => h.paper.id),
      ['scope_p1', 'scope_p2'],
    )
    assert.ok(projAlphaBetaGamma.hits[0].score > projAlphaBetaGamma.hits[1].score)

    // 4. --sort date sorts all matches by (year, month, day) descending before applying limit
    const sortedByDate = store.search({
      scope: { kind: 'all' },
      query: 'germinal centers',
      sort: 'date',
      limit: 2,
    })
    assert.equal(sortedByDate.totalMatched, 5)
    assert.equal(sortedByDate.truncated, true)
    assert.deepEqual(
      sortedByDate.hits.map((h) => h.paper.id),
      ['w_venue', 'w_abstract'],
    )

    // 5. Live note self-healing without sync()
    assert.equal(store.get('phrase_adj').hasNote, false)
    f.writeMd('notes/phrase_adj.md', 'Healed note keyword alphaone.\n')
    const healedCreate = store.search({ scope: { kind: 'all' }, query: 'alphaone' })
    assert.deepEqual(
      healedCreate.hits.map((h) => h.paper.id),
      ['phrase_adj'],
    )
    assert.equal(healedCreate.hits[0].paper.hasNote, true)
    assert.match(healedCreate.hits[0].snippet ?? '', /alphaone/)

    f.writeMd('notes/phrase_adj.md', 'Updated note keyword betatwo with longer text.\n')
    assert.deepEqual(store.search({ scope: { kind: 'all' }, query: 'alphaone' }).hits, [])
    const healedEdit = store.search({ scope: { kind: 'all' }, query: 'betatwo' })
    assert.deepEqual(
      healedEdit.hits.map((h) => h.paper.id),
      ['phrase_adj'],
    )
    assert.match(healedEdit.hits[0].snippet ?? '', /betatwo/)

    // 6. Read-only .paper-craft directory falls back transparently to :memory: SQLite
    for (const file of ['search.sqlite', 'search.sqlite-wal', 'search.sqlite-shm']) {
      rmSync(join(internalDir, file), { force: true })
    }
    chmodSync(internalDir, 0o555)
    try {
      const memResult = store.search({ scope: { kind: 'all' }, query: 'germinal centers' })
      assert.equal(memResult.matchMode, 'all_terms')
      assert.deepEqual(
        memResult.hits.map((h) => h.paper.id),
        ['w_title', 'w_author', 'w_note', 'w_abstract', 'w_venue'],
      )
      assert.equal(existsSync(join(internalDir, 'search.sqlite')), false)
    } finally {
      chmodSync(internalDir, 0o755)
    }
  } finally {
    f.close()
  }
})

// 8. get() path/file:// resolution, fail-fast boundaries, writeNote(), & decoupled read --notes limits
test('get resolves markdown paths and file:// URIs while writeNote enforces guards, indexes immediately, and reads beyond 200 lines', () => {
  const f = createFixture()
  try {
    const nestedMdPath = f.writeMd('nested/my paper.md', '# Nested Study\n\n10.1038/nested-study\n')
    const unsyncedMdPath = f.writeMd('unsynced.md', '# Unsynced Paper\n')
    const outsideMdPath = join(f.root, 'outside.md')
    writeFileSync(outsideMdPath, '# Outside Paper\n', 'utf8')

    const items: ZoteroSourceItem[] = [
      makeItem({
        itemKey: 'K_NESTED',
        citationKey: 'nested2024',
        title: 'Nested Study',
        doi: '10.1038/nested-study',
      }),
    ]
    const store = new PaperStore({
      libraryDir: f.libraryDir,
      metadataSource: { load: () => ({ items }) },
    })

    // Initial sync with only nested/my paper.md (remove unsynced.md temporarily so sync succeeds, then recreate it)
    rmSync(unsyncedMdPath)
    store.sync()
    writeFileSync(unsyncedMdPath, '# Unsynced Paper\n', 'utf8')

    // get() resolves via absolute path, library-relative path, file:// URI with #L10 & %20, and https://doi.org/
    assert.equal(store.get(nestedMdPath).id, 'nested2024')
    assert.equal(store.get('nested/my paper.md').id, 'nested2024')
    const nestedUri = `${pathToFileURL(nestedMdPath).href}#L10`
    assert.ok(nestedUri.includes('my%20paper.md#L10'))
    assert.equal(store.get(nestedUri).id, 'nested2024')
    assert.equal(store.get('https://doi.org/10.1038/nested-study').id, 'nested2024')

    // get() fail-fast boundaries
    assert.throws(() => store.get(unsyncedMdPath), /not synced in refs\.jsonl; run sync first/)
    assert.throws(() => store.get(outsideMdPath), /outside paper library/)
    assert.throws(() => store.get('notes/nested2024.md'), /summary notes/)

    // writeNote() fail-fast guards
    assert.throws(() => store.writeNote('missing2024', '# Note\n'), /Unknown paper ID/)
    assert.throws(() => store.writeNote('nested2024', '   \n\t '), /must not be empty/)

    mkdirSync(join(f.libraryDir, 'notes'), { recursive: true })
    const symlinkNotePath = join(f.libraryDir, 'notes', 'nested2024.md')
    symlinkSync(nestedMdPath, symlinkNotePath)
    assert.throws(() => store.writeNote('nested2024', '# Note\n'), /Invalid summary note/)
    rmSync(symlinkNotePath)

    // Write >260-line (~16 KB) multi-section note -> updates hasNote, indexes immediately, reads in 1 call
    const sectionLines = [
      '# Nested Study Summary',
      '',
      '## Key Claims',
      'Unique initial token xylophonealpha appears here.',
      '',
    ]
    for (let i = 1; i <= 265; i++) {
      sectionLines.push(`Line ${i}: detailed structured observation for section ${i % 5} with consistent padding text.`)
    }
    const longNote = sectionLines.join('\n') + '\n'
    assert.ok(longNote.length > 15_000)

    const written = store.writeNote('nested2024', longNote)
    assert.equal(written.id, 'nested2024')
    assert.equal(written.note_path, 'notes/nested2024.md')
    assert.equal(written.overwritten, false)
    assert.equal(written.lines, sectionLines.length)
    assert.equal(store.get('nested2024').hasNote, true)

    const initialSearch = store.search({ scope: { kind: 'all' }, query: 'xylophonealpha' })
    assert.deepEqual(
      initialSearch.hits.map((h) => h.paper.id),
      ['nested2024'],
    )

    const fullRead = store.read('nested2024', { notes: true })
    assert.equal(fullRead.source, 'notes')
    assert.equal(fullRead.startLine, 1)
    assert.equal(fullRead.endLine, sectionLines.length)
    assert.equal(fullRead.nextLine, null)
    assert.ok(fullRead.text.includes(`Line 265:`))

    // Rejects overwrite without overwrite: true
    assert.throws(() => store.writeNote('nested2024', '# Replacement\n'), /already exists/)

    // Overwrite with >64,000 chars total (each line < 64,000) -> paginates cleanly via nextLine and updates FTS index
    const bigLines: string[] = ['# Overwritten Huge Note', 'Unique replacement token zephyrbeta appears here.']
    const filler = 'a'.repeat(590)
    for (let i = 1; i <= 120; i++) {
      bigLines.push(`Chunk ${String(i).padStart(3, '0')}: ${filler}`)
    }
    const bigNote = bigLines.join('\n') + '\n'
    assert.ok(bigNote.length > 64_000)

    const overwritten = store.writeNote('nested2024', bigNote, { overwrite: true })
    assert.equal(overwritten.overwritten, true)
    assert.equal(overwritten.lines, bigLines.length)

    assert.deepEqual(store.search({ scope: { kind: 'all' }, query: 'xylophonealpha' }).hits, [])
    assert.deepEqual(
      store.search({ scope: { kind: 'all' }, query: 'zephyrbeta' }).hits.map((h) => h.paper.id),
      ['nested2024'],
    )

    const page1 = store.read('nested2024', { notes: true })
    assert.equal(page1.startLine, 1)
    assert.ok(page1.nextLine !== null && page1.nextLine > 1 && page1.nextLine <= bigLines.length)
    assert.equal(page1.endLine, page1.nextLine - 1)
    assert.ok(page1.text.length <= 64_000)

    const page2 = store.read('nested2024', { notes: true, startLine: page1.nextLine })
    assert.equal(page2.startLine, page1.nextLine)
    assert.equal(page2.endLine, bigLines.length)
    assert.equal(page2.nextLine, null)
    assert.equal(`${page1.text}\n${page2.text}\n`, bigNote)
  } finally {
    f.close()
  }
})
