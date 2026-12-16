import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Serialise synchronous source writes and index maintenance, independent of
// cache location. The empty file stays in place. Only the OS lock is transient.
export function withLibraryLock<T>(root: string, operation: () => T): T {
  const dir = join(root, '.meta')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Error(`Unsafe library metadata directory: ${dir}`)
  const path = join(dir, 'library-lock.sqlite')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false })
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Unsafe library lock: ${path + suffix}`)
  }

  const db = new DatabaseSync(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    return operation()
  } finally {
    // Closing rolls back the empty transaction, even if the operation threw.
    db.close()
  }
}
