import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'vitest'
import { PaperLibrary } from '../src/index.js'

function fixture(cleanup: (fn: () => void) => void) {
  const root = mkdtempSync(join(tmpdir(), 'paper-sections-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const libraryDir = join(root, 'library')
  const library = new PaperLibrary({ libraryDir })
  const add = (title: string, text: string) => {
    const path = join(root, title + '.md')
    writeFileSync(path, text)
    const [result] = library.import([{ metadata: { title }, documents: [{ kind: 'markdown', path }] }])
    assert.ok(result.id, result.error ?? 'import failed')
    return result.id
  }
  return { library, libraryDir, add, project: library.forProject(join(root, 'project.jsonl')) }
}

test('section matches use local text and preserve scoped scores and multiline evidence positions', ({
  onTestFinished,
}) => {
  const { library, add, project } = fixture(onTestFinished)
  const id = add(
    'Birds',
    [
      'Preface',
      '## Methods',
      'Baseline',
      '### Models',
      '[Signal](hidden)',
      'estimates estimates',
      '',
      'signal estimates',
      '## Results',
      'Estimates',
    ].join('\r\n'),
  )
  project.add([id])
  library.writeNote(id, 'Zebras')
  const search = (query: string, title?: string) => project.search({ unit: 'section', query, title })
  const signal = search('"signal estimate"', 'Birds')
  assert.equal(signal.hits.length, 1)
  const { locator, matchedRanges, snippet } = signal.hits[0]
  assert.deepEqual(locator.section.sectionPath, ['Methods', 'Models'])
  assert.deepEqual(matchedRanges, [
    { startLine: 5, endLine: 6 },
    { startLine: 8, endLine: 8 },
  ])
  assert.match(snippet, /estimates/)
  assert.equal(
    library.read(id, { section: locator.section.sectionId, documentVersion: locator.documentVersion })
      .contentHash,
    locator.contentHash,
  )
  assert.equal(search('baseline estimates').totalMatched, 0)
  assert.equal(search('"signal estimate" baseline').totalMatched, 0)
  assert.equal(search('methods').hits.length, 1)
  assert.equal(search('zebras birds hidden').hits.length, 0)
  assert.equal(search('signal', 'fish').hits.length, 0)
  assert.deepEqual(search('preface').hits[0].locator.section.sectionPath, [])
  add('Birds outside', 'signal estimates\n' + 'example\n'.repeat(220) + 'zebra antigen')
  const [long] = library.search({ unit: 'section', query: 'example zebra' }).hits
  assert.ok(long.rangesTruncated)
  assert.match(long.snippet, /zebra/)
  assert.equal(long.matchedRanges.at(-1)?.endLine, 222)
  assert.deepEqual(search('"signal estimate"', 'Birds'), signal)
  assert.equal(library.search({ unit: 'section', query: '"signal estimate"' }).hits.length, 2)
})

test('Porter stemming runs once for matching, scoring and passage locations', ({ onTestFinished }) => {
  const { library, add } = fixture(onTestFinished)
  const id = add('Diffusion models', '## Methods\nDiffusion models in α diversity')
  const query = '"diffusion model"'
  const result = library.search({ query, title: query })
  assert.equal(result.hits[0].paper.id, id)
  assert.ok(result.hits[0].score > 0.0001)
  assert.deepEqual(library.search({ query: query + ' "diffusion models"', title: query }), result)
  const [section] = library.search({ query: query + ' α', title: query, unit: 'section' }).hits
  assert.deepEqual(section.matchedRanges, [{ startLine: 2, endLine: 2 }])
  assert.match(section.snippet, /Diffusion models/)
  assert.equal(library.search({ query: query + ' β' }).totalMatched, 0)
})

test('snapshot locators track masked-only edits and parser migrations; removed text stops matching', ({
  onTestFinished,
}) => {
  const { library, libraryDir, add } = fixture(onTestFinished)
  const id = add('Song', '## Vocal\nNote <!--old-->')
  const search = () => library.search({ unit: 'section', query: 'note' })
  const before = search()
  const path = library.get(id).mdPath!
  writeFileSync(path, '## Vocal\nNote <!--new-->')
  assert.deepEqual(search(), before)
  library.refreshIndex()
  const after = search()
  assert.notEqual(after.hits[0].locator.documentVersion, before.hits[0].locator.documentVersion)
  const db = new DatabaseSync(join(libraryDir, '.paper-craft', 'search.sqlite'))
  try {
    db.exec('UPDATE parser SET version = 0')
  } finally {
    db.close()
  }
  assert.throws(search, /pc-index/)
  assert.ok(library.refreshIndex().rebuilt)
  assert.deepEqual(search(), after)
  writeFileSync(path, '#')
  library.refreshIndex()
  assert.equal(search().hits.length, 0)
})
