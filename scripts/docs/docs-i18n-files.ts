import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { relative, resolve, posix } from 'node:path';

const privatePath = (path: string) => path.split('/').includes('_ignore');
const outside = (path: string) => path === '..' || path.startsWith('../') || path.startsWith('/');
const skipped = new Set(['.git', 'node_modules', 'dist', 'vendor', '.paper-craft', '_ignore']);
const gitOutput = { encoding: 'utf8', maxBuffer: Infinity } as const;

export type DocsFiles = {
  paths: () => string[];
  read: (path: string) => string;
  entry: (path: string) => { path: string; isFile: boolean } | undefined;
};

function walk(dir = ''): string[] {
  const root = process.cwd();
  return readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink() || skipped.has(entry.name)) return [];
    const path = posix.join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

export const workingFiles: DocsFiles = {
  paths: walk,
  read: (path) => {
    const target = workingFiles.entry(path);
    if (!target?.isFile) throw new Error(`missing ${path}`);
    return readFileSync(resolve(process.cwd(), target.path), 'utf8');
  },
  entry: (path) => {
    if (outside(path) || privatePath(path)) return;
    try {
      const target = realpathSync(path || '.');
      const real = relative(realpathSync(process.cwd()), target);
      return {
        path: real,
        isFile: !outside(real) && !privatePath(real) && statSync(target).isFile(),
      };
    } catch {
      return undefined;
    }
  },
};

function gitPaths(args: string[]) {
  return execFileSync('git', [...args, '--', '.', ':(exclude)_ignore'], gitOutput)
    .split('\0')
    .filter(Boolean);
}

export function stagedPaths() {
  // Treat renames as deletion and addition so both pair groups are considered.
  return gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z']);
}

export function indexFiles(): DocsFiles {
  const files = new Map<string, { mode: string; oid: string }>();
  const dirs = new Set(['']);
  for (const line of gitPaths(['ls-files', '--stage', '-z'])) {
    const tab = line.indexOf('\t');
    const [mode, oid, stage] = line.slice(0, tab).split(' ');
    const path = line.slice(tab + 1);
    if (stage !== '0' || privatePath(path)) continue;
    files.set(path, { mode, oid });
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) dirs.add(dir);
  }
  const readBlob = (oid: string) => execFileSync('git', ['cat-file', 'blob', oid], gitOutput);

  function entry(path: string, seen = new Set<string>()): ReturnType<DocsFiles['entry']> {
    if (outside(path) || privatePath(path)) return { path, isFile: false };
    const segments = path.split('/');
    for (let index = 1; index <= segments.length; index++) {
      const prefix = segments.slice(0, index).join('/');
      const file = files.get(prefix);
      if (file?.mode !== '120000') continue;
      if (seen.has(prefix)) return;
      seen.add(prefix);
      const target = readBlob(file.oid);
      const resolved = target.startsWith('/')
        ? target
        : posix.normalize(posix.join(posix.dirname(prefix), target, ...segments.slice(index)));
      return entry(resolved === '.' ? '' : resolved, seen);
    }
    if (dirs.has(path)) return { path, isFile: false };
    const file = files.get(path);
    if (file) return { path, isFile: file.mode.startsWith('100') };
  }

  return {
    paths: () =>
      [...files]
        .filter(
          ([path, file]) =>
            file.mode.startsWith('100') && !path.split('/').some((part) => skipped.has(part)),
        )
        .map(([path]) => path),
    read: (path) => {
      const target = entry(path);
      if (!target?.isFile) throw new Error(`missing ${path}`);
      return readBlob(files.get(target.path)!.oid);
    },
    entry,
  };
}

export function localDestination(path: string, files: DocsFiles) {
  if (outside(path)) throw new Error('local destination leaves repository');
  if (privatePath(path)) throw new Error('local destination is in _ignore');
  const destination = files.entry(path);
  if (!destination) throw new Error('missing local destination');
  if (outside(destination.path)) throw new Error('local destination leaves repository');
  if (privatePath(destination.path)) throw new Error('local destination is in _ignore');
  return destination;
}
