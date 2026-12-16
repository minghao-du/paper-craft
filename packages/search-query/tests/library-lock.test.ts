import { spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { withLibraryLock } from '../src/library-lock.js'

test('writers exclude each other and a killed owner releases the library', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-writer-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { withLibraryLock } from './packages/search-query/src/library-lock.ts'
    withLibraryLock(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))
  `, root], { timeout: 5000 })
  expect(child.signal).toBe('SIGKILL')
  withLibraryLock(root, () => {
    expect(() => withLibraryLock(root, () => undefined)).toThrow(/locked/)
  })
})

test('library metadata and lock aliases cannot redirect locking outside the library', ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), 'pc-lock-path-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const meta = join(root, '.meta')
  const lock = join(meta, 'library-lock.sqlite')
  const acquire = () => withLibraryLock(root, () => undefined)
  symlinkSync(root, meta)
  expect(acquire).toThrow(/Unsafe library metadata/)
  rmSync(meta)
  mkdirSync(meta)
  writeFileSync(join(root, 'other'), '')
  linkSync(join(root, 'other'), lock)
  expect(acquire).toThrow(/Unsafe library lock/)
  rmSync(lock)
  symlinkSync(root, lock)
  expect(acquire).toThrow(/Unsafe library lock/)
})
