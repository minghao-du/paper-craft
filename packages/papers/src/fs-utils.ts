import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code
}

export function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    const parent = dirname(path)
    if (parent === path) throw error
    return join(canonicalPath(parent), relative(parent, path))
  }
}

export function containsPath(root: string, target: string): boolean {
  const fromRoot = relative(root, target)
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot)
}

export function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes('..') &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(value)
  )
}

export function writeAtomicText(filePath: string, content: string, tempPrefix: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tempPath = join(dir, `.${tempPrefix}-${randomUUID()}.tmp`)
  const fd = openSync(tempPath, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, content, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tempPath, filePath)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch {
      // Preserve primary write error.
    }
    throw error
  }
}

export function withFileLock<T>(lockPath: string, fn: () => T): T {
  mkdirSync(dirname(lockPath), { recursive: true })
  let fd: number
  try {
    fd = openSync(lockPath, 'wx', 0o600)
  } catch (error) {
    if (hasCode(error, 'EEXIST')) {
      throw new Error(`File is locked at ${lockPath}`, { cause: error })
    }
    throw error
  }
  closeSync(fd)
  try {
    return fn()
  } finally {
    try {
      unlinkSync(lockPath)
    } catch {
      // Ignore cleanup failure after operation has completed.
    }
  }
}

export function cleanDoi(raw?: string | null): string {
  if (!raw) return ''
  let cleaned = raw.trim()
  cleaned = cleaned.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
  cleaned = cleaned.replace(/^doi:\s*/i, '')
  return cleaned.trim()
}

export function validCitationKey(key: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9:._+-]*$/.test(key)
}
