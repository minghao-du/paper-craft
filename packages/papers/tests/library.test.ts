import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'vitest'
import { PaperLibrary } from '../src/store.js'
import type { PaperInput } from '../src/types.js'

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'papers-library-'))
  roots.push(root)
  const libraryDir = join(root, 'library')
  return { root, libraryDir, library: new PaperLibrary({ libraryDir }), catalog: join(libraryDir, 'refs.jsonl') }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test('independent copies, hash identity, and per-paper rollback survive removal of original documents', () => {
  const { root, libraryDir, catalog, library } = fixture()
  const path = join(root, 'source.md')
  const pdf = join(root, 'source.pdf')
  const attachment = join(root, 'data.csv')
  writeFileSync(pdf, 'PDF')
  writeFileSync(attachment, 'example')
  writeFileSync(path, '![image](fig.png)')
  const input: PaperInput = {
    documents: [
      { kind: 'pdf', path: pdf },
      { kind: 'markdown', path },
      { kind: 'attachment', path: attachment },
    ],
  }
  const batch = library.import([input, { metadata: { title: 'other' } }])
  assert.deepEqual(
    batch.map((x) => x.status),
    ['failed', 'added'],
  )
  assert.equal(readFileSync(catalog, 'utf8').trim().split('\n').length, 1)
  assert.ok(
    readdirSync(join(libraryDir, 'files'), { recursive: true, withFileTypes: true }).every((entry) =>
      entry.isDirectory(),
    ),
  )
  writeFileSync(join(root, 'fig.png'), 'image')
  const { id } = library.import([input])[0]
  assert.ok(id)
  assert.equal(library.import([input])[0].status, 'unchanged')
  writeFileSync(pdf, 'new')
  assert.deepEqual(library.enrich(id, input).conflicts, ['pdf_path'])
  rmSync(path)
  rmSync(join(root, 'fig.png'))
  const ref = new PaperLibrary({ libraryDir }).get(id)
  assert.equal(ref.title, null)
  assert.equal(readFileSync(join(libraryDir, ref.pdf_path!), 'utf8'), 'PDF')
  assert.equal(readFileSync(join(libraryDir, 'files', id, 'fig.png'), 'utf8'), 'image')
  assert.equal(readFileSync(join(libraryDir, ref.attachments[0]), 'utf8'), 'example')
  assert.equal(ref.attachments.length, 1)
  assert.equal(library.read(id).text.trim(), '![image](fig.png)')
})

test('import fills gaps, preserves conflicting values, reports similar titles and blocks incompatible identities', () => {
  const { library } = fixture()
  const source = { type: 'external', id: '1', library: 'articles' }
  const a = { source, metadata: { title: 'Example', doi: 'https://doi.org/10.1111/ABC', citationKey: 'e' } }
  const id = library.import([a])[0].id!
  assert.equal(library.get(id).doi, '10.1111/abc')
  assert.equal(library.import([a])[0].status, 'unchanged')
  assert.deepEqual(library.get(id).sources, [source])
  const extra = { metadata: { title: 'New title', doi: '10.1111/abc', published: { year: 2023, month: 1, day: 1 } } }
  assert.deepEqual(library.import([extra])[0].conflicts, ['title'])
  assert.equal(library.get(id).title, 'Example')
  assert.equal(library.get(id).published?.year, 2023)
  const b = { metadata: { arxiv_id: 'arXiv:2401.12345', title: 'example', citationKey: 'e' } }
  const result = library.import([b])[0]
  assert.deepEqual(result.possibleDuplicates, [id])
  assert.deepEqual(result.conflicts, ['citationKey'])
  assert.equal(library.import([b])[0].id, result.id)
  assert.throws(() => library.enrich(result.id!, a), /Contradictory/)
  assert.throws(() => library.enrich(id, { source, metadata: { doi: '10.1111/def' } }), /Contradictory/)
  library.update(id, { title: null, authors: [{ first: 'John', last: 'Doe', role: 'author' }] })
  assert.equal(library.get(id).title, null)
  assert.equal(library.get(id).authors?.[0].last, 'Doe')
  assert.throws(() => library.update(result.id!, { citationKey: 'e' }), /Duplicate/)
  assert.throws(() => library.update(result.id!, { citationKey: 'bad key' }), /Invalid/)
  assert.throws(() => library.update('missing', {}), /Unknown/)
  assert.equal(library.get(result.id!).citationKey, null)
})

test('external Zotero PDFs stay linked, deduplicate by locator, and survive merges without copying', () => {
  const { library, libraryDir, catalog } = fixture()
  const first = {
    kind: 'pdf' as const,
    path: '/unresolved/zotero.pdf',
    external: {
      provider: 'zotero' as const,
      profile: 'default',
      library: 'library-1',
      itemKey: 'ITEM1',
      attachmentKey: 'ATT1',
      location: 'storage' as const,
      relativePath: 'ATT1/paper.pdf',
    },
  }
  const id = library.import([{ metadata: { title: 'External paper' }, documents: [first] }])[0].id!
  const duplicate = library.import([{ documents: [first] }])[0]
  assert.equal(duplicate.status, 'unchanged')
  const ref = library.get(id)
  assert.equal(ref.external_pdf?.attachmentKey, 'ATT1')
  assert.deepEqual(ref.external_pdfs.map((item) => item.attachmentKey), ['ATT1'])
  assert.equal(ref.pdf_path, null)
  assert.equal(existsSync(join(libraryDir, 'files', id)), false)
  const second = {
    ...first,
    external: { ...first.external, attachmentKey: 'ATT2', relativePath: 'ATT2/other.pdf' },
  }
  const alternateId = library.import([{ metadata: { title: 'Alternate' }, documents: [second] }])[0].id!
  library.merge([id, alternateId])
  assert.deepEqual(library.get(id).external_pdfs.map((item) => item.attachmentKey), ['ATT1', 'ATT2'])
  const third = {
    ...first,
    external: { ...first.external, attachmentKey: 'ATT3', relativePath: 'ATT3/other.pdf' },
  }
  const overlapping = library.import([{ metadata: { title: 'Overlapping' }, documents: [third, second] }])[0].id!
  library.merge([id, overlapping])
  assert.deepEqual(library.get(id).external_pdfs.map((item) => item.attachmentKey), ['ATT1', 'ATT2', 'ATT3'])
  const legacyId = library.import([{ metadata: { title: 'Legacy' } }])[0].id!
  const legacyRecords = readFileSync(catalog, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  delete legacyRecords.find((record) => record.id === legacyId)!.external_pdfs
  writeFileSync(catalog, legacyRecords.map((record) => JSON.stringify(record)).join('\n') + '\n')
  const reopened = new PaperLibrary({ libraryDir })
  reopened.merge([id, legacyId])
  const invalid = library.import([{ documents: [{ ...first, kind: 'markdown' as const }] }])[0]
  assert.equal(invalid.status, 'failed')
  assert.match(invalid.error!, /Only external PDF documents are supported/)
})

test('merge preserves chains of historical IDs and notes and does not drop alternate documents', () => {
  const { root, library, libraryDir } = fixture()
  const inputs = ['a', 'b', 'c'].map((title) => {
    const path = join(root, title + '.md')
    writeFileSync(path, title)
    return { metadata: { title }, documents: [{ kind: 'markdown' as const, path }] }
  })
  const [a, b, c] = library.import(inputs).map((x) => x.id!)
  library.writeNote(b, 'second')
  library.writeNote(c, 'third')
  library.merge([a, b])
  assert.equal(library.read(b, { notes: true }).text.trim(), 'second')
  const merged = library.merge([c, a])
  assert.equal(library.get(b).id, c)
  assert.equal(library.read(a, { notes: true }).text.trim(), 'third')
  assert.deepEqual(
    merged.attachments.map((p) => readFileSync(join(libraryDir, p), 'utf8').trim()),
    ['b', 'a', 'second'],
  )
  assert.deepEqual(library.merge([b, c]), merged)
  assert.throws(() => library.merge([a]), /at least two/)
  const [x, y] = library
    .import([{ metadata: { doi: '10.1234/a' } }, { metadata: { doi: '10.1234/b' } }])
    .map((r) => r.id!)
  assert.throws(() => library.merge([x, y]), /distinct/)
  assert.equal(library.get(y).id, y)
  const duplicate = library.import([{ metadata: { title: 'duplicate' } }])[0].id!
  library.merge([x, c, duplicate])
  assert.equal(library.get(duplicate).id, x)
  assert.equal(library.read(x).text.trim(), 'c')
})

test('malformed inputs, asset traversal and corrupted catalogs fail without mutating existing records', () => {
  const { root, libraryDir, catalog, library } = fixture()
  const bad = [
    {},
    { metadata: { title: 5 } },
    { metadata: { authors: [{ first: '', last: '', role: 'editor' }] } },
    { metadata: { authors: [{}] } },
    { metadata: { published: { year: 0 } } },
    { metadata: { id: 'sentinel' } },
    { source: { type: 'x', id: '' } },
    { documents: [{ kind: 'bad' }] },
    { documents: [{ kind: 'pdf', path: root }] },
  ]
  assert.ok(library.import(bad as PaperInput[]).every((r) => r.status === 'failed'))
  assert.equal(existsSync(catalog), false)
  const id = library.import([{ metadata: { title: 'one' } }])[0].id!
  const ref = JSON.parse(readFileSync(catalog, 'utf8'))
  const path = join(root, 'source.md')
  for (const asset of ['../outside', 'notes.md', '/absolute', '.env']) {
    writeFileSync(path, '![x](' + asset + ')')
    assert.throws(() => library.enrich(id, { documents: [{ kind: 'markdown', path }] }), /Unsafe/)
    assert.equal(existsSync(join(libraryDir, 'files', id, 'paper.md')), false)
  }
  writeFileSync(path, '![remote](https://example.org) <img src="asset.jpg">')
  writeFileSync(join(root, 'asset.jpg'), 'image')
  const dir = join(libraryDir, 'files', id)
  rmSync(dir, { recursive: true })
  symlinkSync(root, dir)
  assert.throws(() => library.enrich(id, { documents: [{ kind: 'markdown', path }] }), /Unsafe/)
  rmSync(dir)
  library.enrich(id, { documents: [{ kind: 'markdown', path }] })
  assert.equal(readFileSync(join(dir, 'asset.jpg'), 'utf8'), 'image')
  for (const record of [{}, { ...ref, id: '../escape' }, { ...ref, pdf_path: '../escape' }]) {
    writeFileSync(catalog, JSON.stringify(record))
    assert.throws(() => library.get(id), /Invalid|Unsafe/)
  }
  rmSync(catalog)
  mkdirSync(join(root, 'catalog'))
  symlinkSync(join(root, 'catalog'), catalog)
  assert.throws(() => library.get(id), /Unsafe/)
})
