import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { KnowledgeError } from './types.js';

export function hasErrnoCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code;
}

export function canonicalPath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch (error) {
    if (!hasErrnoCode(error, 'ENOENT')) throw error;
    const parent = dirname(targetPath);
    if (parent === targetPath) throw error;
    return join(canonicalPath(parent), relative(parent, targetPath));
  }
}

export function containsPath(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

/**
 * Walk every path segment inside `libraryDir` with `lstatSync` and reject
 * any symlink whose `realpathSync` target escapes `canonicalLibraryRoot`.
 */
export function assertSymlinkContainment(
  libraryDir: string,
  canonicalLibraryRoot: string,
  segments: readonly string[],
): void {
  let current = libraryDir;
  for (const segment of segments) {
    current = join(current, segment);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (hasErrnoCode(error, 'ENOENT')) {
        return;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) {
      let resolved: string;
      try {
        resolved = realpathSync(current);
      } catch (error) {
        throw new KnowledgeError(
          'symlink_escape',
          `Symlink target cannot be resolved safely inside knowledge root: ${current}`,
          { path: current, cause: error instanceof Error ? error.message : String(error) },
        );
      }
      if (!containsPath(canonicalLibraryRoot, resolved)) {
        throw new KnowledgeError(
          'symlink_escape',
          `Symlink escapes knowledge library root: ${current} -> ${resolved}`,
          { path: current, resolved },
        );
      }
    }
  }
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function decodeUtf8Strict(buffer: Buffer, filePath: string): string {
  try {
    return utf8Decoder.decode(buffer);
  } catch (error) {
    throw new KnowledgeError(
      'invalid_utf8',
      `File is not valid UTF-8: ${filePath}`,
      { filePath, cause: error instanceof Error ? error.message : String(error) },
    );
  }
}

export function readFileUtf8Contained(
  libraryDir: string,
  canonicalLibraryRoot: string,
  relSegments: readonly string[],
): string | null {
  assertSymlinkContainment(libraryDir, canonicalLibraryRoot, relSegments);
  const fullPath = join(libraryDir, ...relSegments);
  try {
    const stat = lstatSync(fullPath);
    if (stat.isSymbolicLink()) {
      const resolved = realpathSync(fullPath);
      if (!containsPath(canonicalLibraryRoot, resolved)) {
        throw new KnowledgeError(
          'symlink_escape',
          `Symlink escapes knowledge library root: ${fullPath} -> ${resolved}`,
          { path: fullPath, resolved },
        );
      }
    }
    return decodeUtf8Strict(readFileSync(fullPath), fullPath);
  } catch (error) {
    if (hasErrnoCode(error, 'ENOENT')) {
      return null;
    }
    throw error;
  }
}

export function writeAtomicText(filePath: string, content: string, tempPrefix: string): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = join(dir, `.${tempPrefix}-${randomUUID()}.tmp`);
  const fd = openSync(tempPath, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Preserve primary write error.
    }
    throw error;
  }
}

export function withFileLock<T>(lockPath: string, fn: () => T): T {
  mkdirSync(dirname(lockPath), { recursive: true });
  let fd: number;
  try {
    fd = openSync(lockPath, 'wx', 0o600);
  } catch (error) {
    if (hasErrnoCode(error, 'EEXIST')) {
      throw new KnowledgeError('library_locked', `Knowledge library is locked at ${lockPath}`);
    }
    throw error;
  }
  closeSync(fd);
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore cleanup failure after operation has completed.
    }
  }
}
