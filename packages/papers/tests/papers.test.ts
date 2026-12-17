import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { symlinkSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'vitest'
import { executeInProcessCli } from '../../../tests/support/in-process-cli.js'
import { runLocalCli } from '../src/cli.js'
import { PaperLibrary, type PaperMetadata } from '../src/index.js'

const metadata = {
  title: 'Avian DNA',
  authors: [{ last: 'Lee', first: 'Jin', role: 'author' }],
  venue: 'Birds',
  published: { year: 2024 },
}
function fixture(cleanup: (fn: () => void) => void) {
  const root = mkdtempSync(join(tmpdir(), 'papers-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const libraryDir = join(root, 'library')
  const library = new PaperLibrary({ libraryDir })
  const file = join(root, 'project.jsonl')
  const project = library.forProject(file)
  const add = (fields: Partial<PaperMetadata>) => {
    const [result] = library.import([{ metadata: fields }])
    assert.ok(result.id, result.error ?? 'import failed')
    return result.id
  }
  return { library, project, root, file, add, libraryDir }
}

test('project citation keys stay pinned across global edits, collisions and repeated calls', ({ onTestFinished }) => {
  const { library, project, file, add, libraryDir } = fixture(onTestFinished)
  assert.throws(() => new PaperLibrary({ libraryDir, projectRefsFile: file }), /forProject/)
  assert.throws(() => library.forProject(join(libraryDir, 'refs.jsonl')), /outside library/)
  assert.equal(project.checkProject().status, 'absent')
  assert.equal(existsSync(file), false)
  const a = add({ ...metadata, citationKey: 'Birds' })
  const b = add(metadata)
  const c = add({ title: 'Outside' })
  assert.equal(project.add([a, a]).addedCount, 1)
  assert.equal(project.add([a, b]).alreadyPresentCount, 1)
  assert.equal(project.cite(a), 'Birds')
  library.update(a, { citationKey: 'Renamed' })
  library.update(b, { citationKey: 'Birds' })
  assert.equal(project.cite(a), 'Birds')
  const pinned = readFileSync(file, 'utf8')
  const bib = project.exportBibtex()
  assert.match(bib, /@misc\{Birds,/)
  assert.match(bib, /@misc\{Lee2024Avian,/)
  assert.match(bib, /\{DNA\}/)
  assert.equal(readFileSync(file, 'utf8'), pinned)
  assert.equal(project.cite(b), 'Birds2')
  assert.match(project.exportBibtex({ ids: [b] }), /@misc\{Birds2,/)
  assert.match(library.exportBibtex({ ids: [a] }), /Renamed/)
  assert.equal(project.checkProject().status, 'valid')
  assert.equal(project.get(a).citationKey, 'Birds')
  assert.equal(project.list({ limit: 1 }).nextOffset, 1)
  assert.equal(project.search({ query: 'outside', scope: { kind: 'all' } }).totalMatched, 0)
  assert.throws(() => project.cite(c), /outside/)
  assert.throws(() => project.get(c), /scope/)
  assert.throws(() => project.read(c), /scope/)
  assert.throws(() => project.exportBibtex({ ids: [c] }), /scope/)
  assert.throws(() => project.search({ query: 'Outside', scope: { kind: 'papers', ids: [c] } }), /scope/)
  assert.throws(() => library.list({ scope: 'project' }), /forProject/)
  assert.throws(() => library.exportBibtex(), /authors, year/)
  assert.equal(project.remove([c]).alreadyAbsentCount, 1)
  assert.equal(project.remove([a]).removedCount, 1)
  assert.equal(project.list().total, 1)
})

test('merged aliases are scoped, conflicting keys fail closed and broken membership is diagnosable', ({
  onTestFinished,
}) => {
  const { library, project, file, add } = fixture(onTestFinished)
  const a = add(metadata),
    b = add(metadata)
  project.add([b, a])
  project.cite(b)
  const saved = readFileSync(file, 'utf8')
  project.cite(a)
  library.merge([a, b])
  assert.equal(library.search({ query: 'avian' }).totalMatched, 1)
  assert.throws(() => project.list(), /conflicting/)
  writeFileSync(file, JSON.stringify({ id: b, citationKey: 'Lee2024Avian' }) + '\n' + JSON.stringify({ id: a }) + '\n')
  assert.equal(project.get(a).citationKey, 'Lee2024Avian')
  writeFileSync(file, saved)
  assert.equal(project.get(b).id, a)
  assert.equal(project.list().total, 1)
  assert.equal(project.cite(b), 'Lee2024Avian')
  assert.equal(project.remove([b]).removedIds[0], a)
  writeFileSync(file, '{"id":"missing"}\n')
  assert.equal(project.checkProject().status, 'missing_in_global')
  assert.equal(project.remove(['missing']).removedCount, 1)
  writeFileSync(file, '{"id":"x","citationKey":"key"}\n{"id":"x"}\n{"id":"y","citationKey":"key"}\n{}\n')
  assert.equal(project.checkProject().parseErrors.length, 3)
  assert.throws(() => project.add([a]), /Line 2/)
  rmSync(file)
  mkdirSync(file)
  assert.throws(() => project.checkProject(), /regular file/)
})

test('primary content is searchable independently of metadata, read hashes cover entire original source, note writes guarded', ({
  onTestFinished,
}) => {
  const { library, project, root, add } = fixture(onTestFinished)
  const pdf = join(root, 'file.pdf')
  writeFileSync(pdf, '%PDF')
  const [pdfResult] = library.import([{ documents: [{ kind: 'pdf', path: pdf }] }])
  const savedPdf = library.get(pdfResult.id!).pdfPath!
  assert.equal(library.get(savedPdf).id, pdfResult.id)
  assert.throws(() => library.get('~/foreign.md'), /scope/)
  const path = join(root, 'test.md')
  const text = '# Paper\r\nEvidence affinity maturation.\r\n'
  writeFileSync(path, text)
  const [{ id }] = library.import([{ documents: [{ kind: 'markdown', path }] }])
  assert.ok(id)
  const source = library.get(id).mdPath!
  assert.equal(library.get(pathToFileURL(source).href).id, id)
  assert.equal(library.get(source).id, id)
  assert.equal(library.search({ query: '"affinity maturation"' }).hits[0].paper.id, id)
  const read = library.read(id, { startLine: 2 })
  assert.equal(read.text, 'Evidence affinity maturation.')
  assert.equal(read.contentHash, 'sha256:' + createHash('sha256').update(text).digest('hex'))
  writeFileSync(source, '# New\nEvidence changes')
  assert.equal(library.search({ query: 'affinity' }).totalMatched, 1)
  assert.equal(library.refreshIndex().updated, 1)
  assert.equal(library.search({ query: 'affinity' }).totalMatched, 0)
  assert.equal(library.search({ query: 'changes' }).totalMatched, 1)
  assert.notEqual(library.read(id).contentHash, read.contentHash)
  project.add([id])
  assert.throws(() => project.cite(id), /title, authors, year/)
  assert.throws(() => library.read(add(metadata)), /no Markdown/)
  assert.throws(() => library.read(id, { endLine: 201 }), /200/)
  assert.throws(() => library.writeNote(id, ''), /empty/)
  assert.throws(() => library.writeNote(id, '\x00'), /valid UTF/)
  assert.throws(() => library.writeNote(id, 'x'.repeat(64001)), /limit/)
  const note = library.writeNote(id, 'note\n'.repeat(240))
  assert.throws(() => library.writeNote(id, 'abc'), /already exists/)
  assert.equal(project.read(id, { notes: true }).endLine, 240)
  assert.equal(library.search({ query: 'note' }).totalMatched, 1)
  writeFileSync(note.notePath, 'changedterm\n')
  assert.equal(library.search({ query: 'changedterm' }).totalMatched, 0)
  assert.equal(library.refreshIndex().updated, 1)
  assert.equal(library.search({ query: 'note' }).totalMatched, 0)
  assert.equal(library.search({ query: 'changedterm' }).totalMatched, 1)
  assert.equal(library.writeNote(id, 'new', { overwrite: true }).overwritten, true)
  assert.equal(project.read(id, { notes: true }).text, 'new')
})

test('BM25 ranks fields, stems terms, requires all clauses within scope and respects phrase adjacency across index rebuilds', ({
  onTestFinished,
}) => {
  const { library, project, add, libraryDir } = fixture(onTestFinished)
  const ids = [
    add({ title: 'Germinal centers' }),
    add({ authors: [{ first: 'Germinal', last: 'Centers', role: 'author' }] }),
    add({ title: 'Alpha beta' }),
    add({ abstract: 'Germinal centers' }),
    add({ venue: 'Germinal centers' }),
  ]
  library.writeNote(ids[2], 'Germinal centers')
  const rank = () => library.search({ query: 'germinal center' }).hits.map((h) => h.paper.id)
  assert.deepEqual(rank(), ids)
  const gamma = add({ title: 'Gamma' })
  add({ title: 'Alpha beta gamma' })
  project.add([ids[2], gamma])
  const empty = project.search({ query: 'alpha beta gamma' })
  assert.deepEqual(empty, { hits: [], totalMatched: 0, truncated: false })
  assert.deepEqual(project.search({ query: '"alpha beta" gamma' }), empty)
  assert.deepEqual(project.search({ title: '"alpha beta" gamma' }), empty)
  assert.equal(project.search({ query: '"germinal centers" alpha' }).hits[0].paper.id, ids[2])
  assert.equal(library.search({ query: 'alpha beta gamma' }).totalMatched, 1)
  assert.equal(library.search({ query: '"alpha gamma"' }).totalMatched, 0)
  assert.equal(library.search({ query: 'germinal OR NOT (center):* ^' }).totalMatched, 0)
  add({ title: 'Gamma beta gamma' })
  assert.deepEqual(project.search({ query: 'alpha beta gamma' }), empty)
  rmSync(join(libraryDir, '.paper-craft', 'search.sqlite'))
  assert.throws(rank, /pc-index papers/)
  assert.equal(existsSync(join(libraryDir, '.paper-craft', 'search.sqlite')), false)
  assert.equal(library.refreshIndex().rebuilt, true)
  assert.deepEqual(rank(), ids)
  assert.deepEqual(project.search({ query: 'alpha beta gamma' }), empty)
})

test('paper index CLI reconciles external catalog edits and repairs damaged or outdated indexes', ({
  onTestFinished,
}) => {
  const { add, library, project, libraryDir } = fixture(onTestFinished)
  const id = add(metadata)
  project.add([id])
  const other = add({ title: 'Obsolete' })
  const cli = (...args: string[]) => executeInProcessCli(() => runLocalCli(['index', ...args, '--library', libraryDir]))
  const path = join(libraryDir, '.paper-craft', 'search.sqlite')
  const catalog = join(libraryDir, 'refs.jsonl')
  const [ref] = readFileSync(catalog, 'utf8').split('\n')
  writeFileSync(catalog, ref.replace('Avian DNA', 'Genome'))
  assert.equal(library.search({ query: 'Obsolete' }).hits[0].paper.id, other)
  assert.equal(project.search({ query: 'Avian' }).hits[0].paper.title, metadata.title)
  assert.equal(cli().status, 0)
  assert.equal(library.search({ query: 'Obsolete' }).totalMatched, 0)
  const revised = library.search({ query: 'Genome' })
  assert.equal(revised.hits[0].paper.id, id)
  assert.equal(library.refreshIndex().updated, 0)
  assert.equal(cli('--rebuild').status, 0)
  assert.deepEqual(library.search({ query: 'Genome' }), revised)
  const db = new DatabaseSync(path)
  db.exec("UPDATE doc_meta SET reference_json='invalid'")
  db.close()
  assert.throws(() => library.search({ query: 'Genome' }), /pc-index papers/)
  assert.equal(cli().status, 0)
  assert.deepEqual(library.search({ query: 'Genome' }), revised)
  for (const content of ['corrupt', '']) {
    writeFileSync(path, content)
    assert.throws(() => library.search({ query: 'Genome' }), /pc-index papers/)
    assert.equal(cli().status, 0)
    assert.deepEqual(library.search({ query: 'Genome' }), revised)
  }
})

test('a failed index update preserves committed imports, blocks stale reads and can be repaired', ({
  onTestFinished,
}) => {
  const { library, libraryDir, root } = fixture(onTestFinished)
  const internal = join(libraryDir, '.paper-craft')
  mkdirSync(libraryDir)
  symlinkSync(root, internal)
  const file = join(root, 'example.md')
  writeFileSync(file, 'unique evidence')
  const [result] = library.import([{ documents: [{ kind: 'markdown', path: file }] }])
  assert.equal(result.status, 'added')
  assert.match(result.indexWarning!, /Unsafe paper index directory/)
  assert.equal(library.read(result.id!).text.trim(), 'unique evidence')
  rmSync(internal)
  library.refreshIndex()
  const path = join(internal, 'search.sqlite')
  const sidecar = path + '-journal'
  symlinkSync(file, sidecar)
  assert.match(library.update(result.id!, { title: 'New' }).indexWarning!, /Unsafe paper index file/)
  rmSync(sidecar)
  writeFileSync(path + '-wal', 'in use')
  assert.throws(() => library.refreshIndex({ rebuild: true }), /Close other SQLite connections/)
  assert.equal(readFileSync(path + '-wal', 'utf8'), 'in use')
  rmSync(path + '-wal')
  assert.match(library.writeNote(result.id!, 'More').indexWarning!, /earlier change/)
  assert.throws(() => library.search({ query: 'unique' }), /Pending changes/)
  assert.equal(library.refreshIndex().updated, 1)
  assert.equal(library.search({ query: 'More' }).hits[0].paper.title, 'New')
})

test('metadata filters and date ordering tolerate incomplete records and paginate deterministically', ({
  onTestFinished,
}) => {
  const { library, add } = fixture(onTestFinished)
  const doi = '10.1234/abc'
  const id = add({ ...metadata, doi })
  assert.equal(library.get('https://doi.org/10.1234/ABC').id, id)
  add({ title: 'Avian DNA' })
  add({ title: 'Avian DNA' })
  add(metadata)
  for (const published of [
    { year: 2020 },
    { year: 2024, month: 2, day: 1 },
    { year: 2024, month: 2, day: 2 },
    { year: 2025 },
  ])
    add({ ...metadata, published })
  assert.equal(
    library.search({ authors: ['Lee', 'Lee, J', 'J Lee'], yearFrom: 2023, yearTo: 2024, venue: 'birds', doi })
      .totalMatched,
    1,
  )
  assert.equal(library.search({ authors: ['Lee,'] }).totalMatched, 6)
  assert.equal(library.search({ yearFrom: 2023, yearTo: 2024 }).totalMatched, 4)
  assert.equal(library.search({ venue: 'none' }).totalMatched, 0)
  assert.equal(library.search({ query: 'avian' }).totalMatched, 8)
  assert.equal(
    library.search({ title: 'Avian', authors: [], sort: 'date', limit: 2 }).hits[0].paper.published?.year,
    2025,
  )
  assert.equal(library.search({ query: 'avian', scope: { kind: 'papers', ids: [id] } }).totalMatched, 1)
  assert.equal(library.search({ doi }).totalMatched, 1)
  assert.throws(() => library.list({ offset: -1 }), /offset/)
  // U+19B0 is a letter today but a separator for unicode61.
  for (const query of ['avian\u19b0DNA', 'avian \u19b1', '"avian \u19b1"']) {
    assert.throws(() => library.search({ query }), /Unsupported search character/)
  }
  assert.throws(() => library.search({ query: 'avian "DNA' }), /Unclosed/)
  assert.throws(() => library.search({ title: 'avian ""' }), /Quoted phrase/)
  assert.throws(() => library.search({ query: 'avian "..."' }), /Quoted phrase/)
  assert.throws(() => library.search({ query: 'xx', limit: 51 }), /limit/)
  for (const filter of [
    { query: ' ' },
    { query: '...' },
    { title: '...' },
    { title: ' ' },
    { venue: ' ' },
    { doi: ' ' },
    { authors: [''] },
    { yearFrom: -1 },
    { yearTo: -1 },
    { yearFrom: 2024, yearTo: 2023 },
    {},
  ]) {
    assert.throws(() => library.search(filter), /Paper search/)
  }
})
test('CLI resolves linked Git worktrees to primary checkout, rejects missing search scope, and exports BibTeX', ({
  onTestFinished,
}) => {
  const f = fixture(onTestFinished)
  const primaryRepo = join(f.root, 'primary-repo')
  const linkedWorktree = join(f.root, 'linked-worktree')
  mkdirSync(primaryRepo, { recursive: true })

  execFileSync('git', ['init', '-b', 'main'], { cwd: primaryRepo, stdio: 'pipe' })
  writeFileSync(join(primaryRepo, 'README.md'), '# Project\n', 'utf8')
  execFileSync('git', ['add', 'README.md'], { cwd: primaryRepo, stdio: 'pipe' })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], {
    cwd: primaryRepo,
    stdio: 'pipe',
  })
  execFileSync('git', ['worktree', 'add', linkedWorktree, '-b', 'feature'], {
    cwd: primaryRepo,
    stdio: 'pipe',
  })
  const id = f.add(metadata)
  const cli = (...args: string[]) => executeInProcessCli(() => runLocalCli([...args, '--library', f.libraryDir]))
  const add = cli('add', id, '--project', linkedWorktree)
  assert.equal(add.status, 0, add.stderr)
  assert.equal(existsSync(join(linkedWorktree, '.paper-craft', 'refs.jsonl')), false)
  assert.equal(JSON.parse(readFileSync(join(primaryRepo, '.paper-craft', 'refs.jsonl'), 'utf8')).id, id)
  assert.equal(cli('search', 'avian').status, 1)
  assert.match(cli('search', 'avian', '--project', linkedWorktree).stdout, /Avian DNA/)
  assert.match(cli('export', '--bibtex', '--project', linkedWorktree).stdout, /Lee2024Avian/)
})

test('section ranking diversifies scoped evidence without hiding counts, ties or date order', ({ onTestFinished }) => {
  const { library, project, root, add } = fixture(onTestFinished)
  const paper = (year: number, text: string) => {
    const path = join(root, year + '.md')
    writeFileSync(path, text)
    const [{ id }] = library.import([{
      metadata: { title: 'Study ' + year, published: { year } },
      documents: [{ kind: 'markdown', path }],
    }])
    assert.ok(id)
    return id
  }
  const top = paper(2020, '# Finch\n'.repeat(4))
  const other = paper(2021, '# Methods\nfinch')
  paper(2022, '# Finch')
  project.add([top, other, add(metadata)])
  const query = { unit: 'section', query: 'finch' } as const
  const result = project.search(query)
  assert.deepEqual(project.inspect(), { papersInScope: 3, papersWithMarkdown: 2 })
  assert.deepEqual(result.coverage, project.inspect())
  assert.equal(result.totalMatchedPapers, 2)
  assert.deepEqual(result.hits.map(hit => hit.paper.id), [top, other, top, top, top])
  assert.deepEqual(result.hits.map(hit => hit.locator.section.startLine), [1, 1, 2, 3, 4])
  assert.equal(result.hits[0].matchedSections, 4)
  assert.equal(project.search({ ...query, sort: 'date' }).hits[0].paper.id, other)
  const limited = project.search({ ...query, perPaper: 1 })
  assert.equal(limited.totalMatched, 5)
  assert.equal(limited.truncated, true)
  assert.deepEqual(limited.hits, result.hits.slice(0, 2))
  assert.throws(() => project.search({ unit: 'section', yearFrom: 2020 }), /requires a query/)
  assert.throws(() => project.search({ query: 'finch', perPaper: 1 }), /requires section/)
  assert.throws(() => project.search({ ...query, perPaper: 0 }), /Per-paper/)
})
