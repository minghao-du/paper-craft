import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  assert.equal(library.search({ query: 'note' }).totalMatched, 0)
  assert.equal(library.search({ query: 'changedterm' }).totalMatched, 1)
  assert.equal(library.writeNote(id, 'new', { overwrite: true }).overwritten, true)
  assert.equal(project.read(id, { notes: true }).text, 'new')
})

test('BM25 ranks fields, stems terms, respects phrase adjacency and scopes partial fallback even with read-only cache', ({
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
  const partial = project.search({ query: 'alpha beta gamma' })
  assert.equal(partial.matchMode, 'partial_fallback')
  assert.equal(partial.totalMatched, 2)
  assert.equal(library.search({ query: 'alpha beta gamma' }).totalMatched, 1)
  assert.equal(library.search({ query: '"alpha gamma"' }).totalMatched, 0)
  assert.equal(library.search({ query: 'germinal OR NOT (center):* ^' }).matchMode, 'partial_fallback')
  const internal = join(libraryDir, '.paper-craft')
  rmSync(join(internal, 'search.sqlite'))
  chmodSync(internal, 0o555)
  try {
    assert.deepEqual(rank(), ids)
    assert.equal(existsSync(join(internal, 'search.sqlite')), false)
  } finally {
    chmodSync(internal, 0o755)
  }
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
  assert.throws(() => library.search({ query: 'xx', limit: 51 }), /limit/)
  for (const filter of [
    { query: ' ' },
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
