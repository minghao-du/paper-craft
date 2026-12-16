import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { PaperLibrary } from '../src/index.js'

test('scoped outline and subtree reads follow the current source independently of the index', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'paper-outline-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const libraryDir = join(root, 'library')
  const library = new PaperLibrary({ libraryDir })
  const project = library.forProject(join(root, 'project.jsonl'))
  const path = join(root, 'paper.md')
  const lines = [
    'Preface', '# Paper', 'Methods', '---', 'Intro', '#### Data', '~~~', '# code', '~~~',
    '<!-- # hidden -->', '#### Data', 'analysis', '## Results', 'outcomes',
  ]
  writeFileSync(path, lines.join('\r\n'))
  const [{ id }] = library.import([{ documents: [{ kind: 'markdown', path }] }])
  assert.ok(id)
  const { locator } = library.search({ unit: 'section', query: 'analysis' }).hits[0]
  assert.throws(() => project.outline(id), /scope/)
  assert.throws(() => project.read(locator), /scope/)
  project.add([id])
  rmSync(join(libraryDir, '.paper-craft', 'search.sqlite'))
  const { sections, documentVersion, contentHash } = project.outline(id)
  assert.deepEqual(
    sections.map(s => [s.sectionPath, s.parentId, s.startLine, s.ownEndLine, s.endLine]),
    [
      [[], null, 1, 1, 1],
      [['Paper'], null, 2, 2, 14],
      [['Paper', 'Methods'], sections[1].sectionId, 3, 5, 12],
      [['Paper', 'Methods', 'Data'], sections[2].sectionId, 6, 10, 10],
      [['Paper', 'Methods', 'Data'], sections[2].sectionId, 11, 12, 12],
      [['Paper', 'Results'], sections[1].sectionId, 13, 14, 14],
    ],
  )
  const section = sections[2].sectionId
  const address = { section, documentVersion }
  const first = project.read(id, { ...address, endLine: 10 })
  assert.equal(first.text, lines.slice(2, 10).join('\r\n'))
  assert.equal(first.nextLine, 11)
  const last = project.read(id, { ...address, startLine: first.nextLine })
  assert.equal(last.nextLine, null)
  assert.equal(last.text, project.read(id, { section: sections[4].sectionId, documentVersion }).text)
  assert.equal(last.text, '#### Data\r\nanalysis')
  assert.equal(project.read(locator).text, last.text)
  assert.equal(project.read(id, { expectedHash: contentHash, startLine: 12, endLine: 12 }).text, 'analysis')
  assert.throws(() => project.read(id, { ...address, startLine: 2 }), /outside/)
  assert.throws(() => project.read(id, { ...address, startLine: 13 }), /outside/)
  assert.throws(() => project.read(id, { ...address, endLine: 13 }), /outside/)
  assert.throws(() => project.read(id, { ...address, notes: true }), /primary/)
  assert.throws(() => project.read(id, { ...address, section: 'missing' }), /Unknown section/)
  assert.throws(() => project.read(id, { section }), /version/)

  writeFileSync(last.mdPath, 'one\ntwo')
  assert.throws(() => project.read(id, address), /Stale document/)
  assert.throws(() => project.read(locator), /Stale document/)
  assert.throws(() => project.read(id, { expectedHash: contentHash }), /content changed/)
  const fresh = project.outline(id)
  assert.equal(fresh.sections.length, 1)
  assert.equal(project.read(id, {
    documentVersion: fresh.documentVersion, section: fresh.sections[0].sectionId,
  }).text, 'one\ntwo')
})
