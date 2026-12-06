import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CLEANABLE_IGNORED,
  isManagedSharedSymlink,
  listWorktreeStatus,
  matchesAnyPattern,
  type IgnoredCleanupPolicy,
} from './ignored-policy.js';
import type { VenvConfirmation } from './types.js';

const MAX_EXAMPLE_BYTES = 230;
const MAX_DIAGNOSTIC_BYTES = 2_000;
const VENV = '.venv';
const normalizeKey = (name: string): string => name.normalize('NFC').toLowerCase();
const within = (candidate: string, parent: string): boolean =>
  candidate === parent || candidate.startsWith(`${parent}/`);

export function boundedCleanupReason(reason: string, maxBytes = MAX_DIAGNOSTIC_BYTES): string {
  const escaped = Array.from(reason, (character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127
      ? JSON.stringify(character).slice(1, -1)
      : character;
  }).join('');
  const raw = Buffer.from(escaped);
  return raw.length <= maxBytes
    ? escaped
    : `${raw.subarray(0, maxBytes - 5).toString('utf8')}…`;
}

function blockerReason(protectedPaths: string[], problems: string[], incomplete: boolean): string {
  const examples = protectedPaths.slice(0, 3);
  const seenRoots = new Set(examples.map((entry) => entry.split('/')[0]));
  const selected = new Set<string>();
  const limit = protectedPaths.length ? 3 : 6;
  for (const problem of problems) {
    const root = problem.split('/')[0];
    if (seenRoots.has(root)) continue;
    selected.add(problem);
    seenRoots.add(root);
    if (selected.size === limit) break;
  }
  for (const problem of problems) {
    if (selected.size === limit) break;
    selected.add(problem);
  }
  examples.push(...selected);
  const remaining = protectedPaths.length + problems.length - examples.length;
  const details = examples.map((entry) => boundedCleanupReason(entry, MAX_EXAMPLE_BYTES));
  if (remaining > 0) details.push(`${remaining} more`);
  const prefix = incomplete
    ? 'Git status inventory is incomplete. Run git status in the worktree and resolve the inventory error before retrying.'
    : 'Candidate contains material that blocks cleanup.';
  return boundedCleanupReason(details.length ? `${prefix} ${details.join(', ')}.` : prefix);
}

function lstat(file: string): fs.Stats | undefined {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function safeName(name: string): boolean {
  return name.split('/').every((part) => part && part !== '.' && part !== '..'
    && normalizeKey(part) !== '.git' && !/[\\\uFFFD]/.test(part));
}

/** Check every parent without traversing a symlink. */
function checkedPath(root: string, name: string): string {
  if (!safeName(name) || !lstat(root)?.isDirectory()) throw new Error(`Unsafe path ${name}`);
  const segments = name.split('/');
  let parent = root;
  for (const segment of segments.slice(0, -1)) {
    parent = path.join(parent, segment);
    const stat = lstat(parent);
    if (stat && (!stat.isDirectory() || lstat(path.join(parent, '.git')))) {
      throw new Error(`Unsafe parent for ${name}`);
    }
  }
  return path.join(root, ...segments);
}

interface TrackedPaths {
  files: Set<string>;
  directories: Set<string>;
}

function trackedPaths(root: string): TrackedPaths {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0 || result.stdout.includes('\uFFFD')) {
    throw new Error('Git index inventory is incomplete');
  }
  const files = new Set(result.stdout.split('\0').filter(Boolean).map(normalizeKey));
  const directories = new Set<string>();
  for (const file of files) {
    let parent = path.posix.dirname(file);
    while (parent !== '.' && !directories.has(parent)) {
      directories.add(parent);
      parent = path.posix.dirname(parent);
    }
  }
  return { files, directories };
}

function tracksPath(index: TrackedPaths, name: string): boolean {
  let prefix = normalizeKey(name);
  while (prefix !== '.') {
    if (index.files.has(prefix)) return true;
    prefix = path.posix.dirname(prefix);
  }
  return false;
}

const emptyIndex = { files: new Set<string>(), directories: new Set<string>() };

type Entry = { name: string; kind: 'directory' | 'file' | 'symlink'; fingerprint: string };
type Disposable = { name: string; fingerprint: string; directory: boolean };

export interface PreservationPlan {
  source: string;
  primary: string;
  entries: Entry[];
  venv: Entry[];
  venvAtPrimary: boolean;
  disposable: Disposable[];
}

function statKey(stat: fs.Stats): string {
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

function fingerprintFile(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const start = fs.fstatSync(fd);
    if (!start.isFile()) throw new Error('Expected an ordinary file');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let length = 0;
    for (;;) {
      const count = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      length += count;
      hash.update(buffer.subarray(0, count));
    }
    if (length !== start.size || statKey(start) !== statKey(fs.fstatSync(fd))) {
      throw new Error('File changed while it was being checked');
    }
    return `${start.mode & 0o777}:${hash.digest('hex')}`;
  } finally {
    fs.closeSync(fd);
  }
}

function describe(file: string, name: string, allowLinks: boolean): Entry {
  const stat = lstat(file);
  if (stat?.isDirectory() && !lstat(path.join(file, '.git'))) {
    return { name, kind: 'directory', fingerprint: '' };
  }
  if (stat?.isFile()) return { name, kind: 'file', fingerprint: fingerprintFile(file) };
  if (allowLinks && stat?.isSymbolicLink()) {
    return { name, kind: 'symlink', fingerprint: fs.readlinkSync(file) };
  }
  throw new Error(`Unsupported preservation entry ${name}`);
}

function collect(
  root: string,
  name: string,
  index: TrackedPaths,
  visit: (entry: Entry, children: string[]) => void,
  allowLinks = false,
  skip?: (name: string) => boolean,
): void {
  if (skip?.(name)) return;
  const file = checkedPath(root, name);
  const stat = lstat(file);
  if (!stat) return;
  if (tracksPath(index, name)) {
    if (allowLinks) throw new Error(`Tracked entry in ${VENV}: ${name}`);
    return;
  }
  const children = stat.isDirectory() ? fs.readdirSync(file).sort() : [];
  visit(describe(file, name, allowLinks), children);
  for (const child of children) collect(root, `${name}/${child}`, index, visit, allowLinks, skip);
}

function validateDestination(primary: string, entry: Entry, index: TrackedPaths): boolean {
  const { name } = entry;
  if (tracksPath(index, name) || index.directories.has(normalizeKey(name))) {
    throw new Error(`Tracked destination ${name}`);
  }
  const destination = checkedPath(primary, name);
  if (!lstat(destination)) return false;
  const existing = describe(destination, name, entry.kind === 'symlink');
  if (entry.kind !== existing.kind || entry.fingerprint !== existing.fingerprint) {
    throw new Error(`Preservation conflict at ${name}`);
  }
  return true;
}

function sameInventory(before: Entry[], after: Entry[]): boolean {
  return before.length === after.length && before.every((entry, index) => {
    const other = after[index];
    return entry.name === other.name && entry.kind === other.kind
      && entry.fingerprint === other.fingerprint;
  });
}

/** A published symlink that enters the worktree will break when it is removed. */
function venvDependsOnWorktree(source: string, primary: string, entries: Entry[]): boolean {
  return entries.some((entry) => {
    if (entry.kind !== 'symlink') return false;
    const link = checkedPath(primary, entry.name);
    const target = path.resolve(path.dirname(link), entry.fingerprint);
    if (within(target, source)) return true;
    try {
      return within(fs.realpathSync(link), source);
    } catch {
      // A dangling link can still be acceptable to a consumer that verified
      // the environment with the original worktree unavailable.
      return false;
    }
  });
}

export function planPreservation(
  source: string,
  primary: string,
  policy: IgnoredCleanupPolicy,
): { plan?: PreservationPlan; reason?: string } {
  if (lstat(path.join(source, '_ignore'))) {
    return { reason: 'Worktree contains the user-private _ignore path' };
  }
  const status = listWorktreeStatus(source);
  // Older project configurations protect the entire research-state directory.
  // Its durable contents now have a destination, while explicit descendants
  // and other protected patterns still stop cleanup.
  const legacyResearchState = policy.protectedIgnored.filter((pattern) => pattern !== 'research-state');
  const isProtected = (name: string): boolean => matchesAnyPattern(
    name, within(name, 'research-state') ? legacyResearchState : policy.protectedIgnored,
  ) !== null || within(name, 'scratch');
  const protectedPaths = status.ignored.filter(isProtected);
  if (status.incomplete && protectedPaths.length < 3 && policy.protectedIgnored.length) {
    // Large ordinary inventories can fill Git's output buffer before ignored
    // records arrive. Ask Git for protected candidates separately in that case.
    const pathspecs = policy.protectedIgnored.slice(0, 50).map((pattern) =>
      pattern.includes('/') && !/[*?]/.test(pattern)
        ? `:(top,literal)${pattern}`
        : `:(top,glob)${pattern.includes('/') ? '' : '**/'}${pattern}`);
    for (const name of listWorktreeStatus(source, pathspecs).ignored.filter(isProtected)) {
      if (!protectedPaths.includes(name)) protectedPaths.push(name);
      if (protectedPaths.length === 3) break;
    }
  }
  const preserveRoots = [...new Set([...policy.preservePaths, VENV])];
  const sharedPaths = [...policy.sharedPaths, VENV];
  const shared = (name: string): boolean => {
    if (!sharedPaths.includes(name) || !safeName(name)
      || !isManagedSharedSymlink(source, primary, name, sharedPaths)) {
      return false;
    }
    try {
      checkedPath(source, name);
      const target = lstat(checkedPath(primary, name));
      return Boolean(target && !target.isSymbolicLink() && (name !== VENV || target.isDirectory()));
    } catch {
      return false;
    }
  };
  const caches = [...DEFAULT_CLEANABLE_IGNORED, ...policy.cleanableIgnored];
  const blockers = [...status.trackedChanges, ...status.untracked.filter((name) =>
    !preserveRoots.some((root) => within(name, root)) && !shared(name))];
  const disposableNames = status.untracked.filter(shared);
  for (const name of status.ignored) {
    if (isProtected(name)) continue;
    if (shared(name)) {
      disposableNames.push(name);
    } else if (!preserveRoots.some((root) => within(name, root))) {
      if (matchesAnyPattern(name, caches)) disposableNames.push(name);
      else blockers.push(name);
    }
  }
  if (status.incomplete || protectedPaths.length || blockers.length) {
    return { reason: blockerReason(protectedPaths, blockers, status.incomplete) };
  }

  try {
    const sourceIndex = trackedPaths(source);
    const primaryIndex = trackedPaths(primary);
    const entries: Entry[] = [];
    const venv: Entry[] = [];
    const destinations = new Set<string>();
    for (const root of preserveRoots.filter((name) =>
      name !== VENV && !preserveRoots.some((other) => other !== name && within(name, other)))) {
      collect(source, root, sourceIndex, (entry, children) => {
        if (isProtected(entry.name)) {
          throw new Error(`Protected entry ${entry.name}`);
        }
        const key = normalizeKey(entry.name);
        if (destinations.has(key)) throw new Error(`Ambiguous destination ${entry.name}`);
        destinations.add(key);
        if (entry.kind === 'directory' && children.length > 0) return;
        validateDestination(primary, entry, primaryIndex);
        entries.push(entry);
      }, false, (name) => !isProtected(name) && shared(name));
    }

    const sourceVenv = checkedPath(source, VENV);
    let venvAtPrimary = false;
    if (lstat(sourceVenv) && !shared(VENV)) {
      if (!lstat(sourceVenv)?.isDirectory()) throw new Error(`Unverified ${VENV} symlink or file`);
      collect(source, VENV, sourceIndex, (entry) => {
        if (isProtected(entry.name)) {
          throw new Error(`Protected entry ${entry.name}`);
        }
        venv.push(entry);
      }, true);
      venvAtPrimary = Boolean(lstat(checkedPath(primary, VENV)));
      if (venvAtPrimary) {
        const existing: Entry[] = [];
        collect(primary, VENV, primaryIndex, (entry) => existing.push(entry), true);
        if (!sameInventory(venv, existing)) throw new Error(`Preservation conflict at ${VENV}`);
      } else if (primaryIndex.files.has(VENV) || primaryIndex.directories.has(VENV)) {
        throw new Error(`Tracked destination ${VENV}`);
      }
    }
    const disposable = [...new Set(disposableNames)].map((name) => {
      const file = checkedPath(source, name);
      const stat = lstat(file);
      if (!stat || tracksPath(sourceIndex, name) || (stat.isDirectory() && fs.readdirSync(file).length)) {
        throw new Error(`Cannot safely clear ${name}`);
      }
      return { name, directory: stat.isDirectory(), fingerprint: statKey(stat) };
    });
    return { plan: { source, primary, entries, venv, venvAtPrimary, disposable } };
  } catch (error) {
    return { reason: boundedCleanupReason((error as Error).message) };
  }
}

function publishEntry(plan: PreservationPlan, entry: Entry, index: TrackedPaths): void {
  const destination = checkedPath(plan.primary, entry.name);
  if (validateDestination(plan.primary, entry, index)) return;
  if (entry.kind === 'directory') {
    fs.mkdirSync(destination, { recursive: true });
    return;
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const scratch = fs.mkdtempSync(path.join(plan.primary, '.pc-preserve-'));
  try {
    const temp = path.join(scratch, 'file');
    fs.copyFileSync(checkedPath(plan.source, entry.name), temp, fs.constants.COPYFILE_EXCL);
    if (describe(temp, entry.name, false).fingerprint !== entry.fingerprint) {
      throw new Error(`Changed preservation source ${entry.name}`);
    }
    try {
      fs.linkSync(temp, checkedPath(plan.primary, entry.name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      validateDestination(plan.primary, entry, index);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function publishVenv(plan: PreservationPlan): void {
  const scratch = fs.mkdtempSync(path.join(plan.primary, '.pc-preserve-'));
  try {
    const staged = path.join(scratch, VENV);
    fs.cpSync(checkedPath(plan.source, VENV), staged, {
      recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true,
    });
    const inventory: Entry[] = [];
    collect(scratch, VENV, emptyIndex, (entry) => inventory.push(entry), true);
    if (!sameInventory(plan.venv, inventory)) throw new Error(`Changed preservation source ${VENV}`);
    const destination = checkedPath(plan.primary, VENV);
    const index = trackedPaths(plan.primary);
    if (index.files.has(VENV) || index.directories.has(VENV)) throw new Error(`Tracked destination ${VENV}`);
    // Reserve the exact name exclusively before publishing the complete directory.
    fs.mkdirSync(destination);
    const reservation = statKey(fs.lstatSync(destination));
    try {
      if (statKey(fs.lstatSync(destination)) !== reservation) {
        throw new Error(`Preservation conflict at ${VENV}`);
      }
      fs.renameSync(staged, destination);
    } catch (error) {
      const remaining = lstat(destination);
      if (remaining && reservation === statKey(remaining)) fs.rmdirSync(destination);
      throw error;
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function publishPreservation(plan: PreservationPlan): void {
  const index = trackedPaths(plan.primary);
  for (const entry of plan.entries) publishEntry(plan, entry, index);
  if (plan.venv.length && !plan.venvAtPrimary) publishVenv(plan);
}

export class RetainedVenv extends Error {
  constructor(
    message: string,
    readonly reasonCode: 'VENV_CONFIRMATION_REQUIRED' | 'VENV_DEPENDS_ON_WORKTREE',
  ) {
    super(message);
  }
}

export function recheckPreservation(
  plan: PreservationPlan,
  policy: IgnoredCleanupPolicy,
  confirmation?: VenvConfirmation,
): PreservationPlan {
  const current = planPreservation(plan.source, plan.primary, policy);
  if (!current.plan) throw new Error(current.reason);
  const { entries, venv, disposable } = current.plan;
  if (!sameInventory(plan.entries, entries) || !sameInventory(plan.venv, venv)
    || JSON.stringify(plan.disposable) !== JSON.stringify(disposable)) {
    throw new Error('Worktree material changed while being preserved');
  }
  if ((venv.length && !current.plan.venvAtPrimary)
    || entries.some((entry) => !lstat(checkedPath(plan.primary, entry.name)))) {
    throw new Error('A preservation destination disappeared during cleanup');
  }
  if (venv.length) {
    const destination = path.join(plan.primary, VENV);
    const fingerprint = createHash('sha256').update(JSON.stringify(venv)).digest('hex');
    const published = `Preserved the complete ${VENV} (fingerprint=${fingerprint}) at ${destination}.`;
    if (venvDependsOnWorktree(plan.source, plan.primary, venv)) {
      throw new RetainedVenv(
        `${published} A symlink in the published environment still targets the source worktree. Resolve that dependency before retrying cleanup.`,
        'VENV_DEPENDS_ON_WORKTREE',
      );
    }
    if (confirmation?.destination !== destination || confirmation.fingerprint !== fingerprint) {
      throw new RetainedVenv(
        `${published} Confirm usability at the primary checkout with the source worktree unavailable, then provide matching venv_confirmation evidence.`,
        'VENV_CONFIRMATION_REQUIRED',
      );
    }
  }
  return current.plan;
}

export function verifyPreservationDestination(plan: PreservationPlan): void {
  if (!plan.entries.length && !plan.venv.length) return;
  const index = trackedPaths(plan.primary);
  if (plan.entries.some((entry) => !validateDestination(plan.primary, entry, index))) {
    throw new Error('A preservation destination disappeared during cleanup');
  }
  if (plan.venv.length) {
    const inventory: Entry[] = [];
    collect(plan.primary, VENV, index, (entry) => inventory.push(entry), true);
    if (!sameInventory(plan.venv, inventory)) {
      throw new Error(`Changed preservation destination ${VENV}`);
    }
    if (venvDependsOnWorktree(plan.source, plan.primary, inventory)) {
      throw new Error(`A symlink in the published ${VENV} targets the source worktree`);
    }
  }
}

function stagingPrefix(source: string): string {
  const identity = createHash('sha256').update(source).digest('hex').slice(0, 16);
  return `.pc-cleanup-${path.basename(source).slice(0, 40)}-${identity}-`;
}

export function findRetainedCleanupStage(source: string): string | undefined {
  const parent = path.dirname(source);
  const stat = lstat(parent);
  if (!stat) return undefined;
  if (!stat.isDirectory()) throw new Error(`Cannot inspect cleanup staging beside ${source}`);
  const name = fs.readdirSync(parent).find((entry) => entry.startsWith(stagingPrefix(source)));
  return name ? path.join(parent, name) : undefined;
}

/** Stage source entries beside the worktree so failures can restore them. */
export function stageCleanup(plan: PreservationPlan): {
  path?: string;
  restore: () => void;
  discard: () => void;
} {
  if (!plan.entries.length && !plan.venv.length && !plan.disposable.length) {
    return { restore: () => {}, discard: () => {} };
  }
  const staging = fs.mkdtempSync(path.join(path.dirname(plan.source), stagingPrefix(plan.source)));
  const moved: Array<{ name: string; staged: string }> = [];
  const verifyStagedPreservation = (): void => {
    for (const entry of plan.entries) {
      const staged = checkedPath(staging, entry.name);
      const live = describe(staged, entry.name, false);
      if (live.kind !== entry.kind || live.fingerprint !== entry.fingerprint
        || (live.kind === 'directory' && fs.readdirSync(staged).length)) {
        throw new Error(`Changed preservation source ${entry.name}`);
      }
    }
    if (plan.venv.length) {
      const inventory: Entry[] = [];
      collect(staging, VENV, emptyIndex, (entry) => inventory.push(entry), true);
      if (!sameInventory(plan.venv, inventory)) throw new Error(`Changed preservation source ${VENV}`);
    }
  };
  const discard = (): void => {
    verifyPreservationDestination(plan);
    verifyStagedPreservation();
    fs.rmSync(staging, { recursive: true, force: true });
  };
  const restore = (): void => {
    try {
      for (const { name, staged } of [...moved].reverse()) {
        const original = checkedPath(plan.source, name);
        if (lstat(original)) throw new Error(`Rollback destination changed at ${name}`);
        fs.renameSync(staged, original);
      }
      fs.rmSync(staging, { recursive: true });
    } catch (error) {
      throw new Error(`Retained staged source at ${staging}. ${(error as Error).message}`, { cause: error });
    }
  };
  const move = (name: string): string => {
    const destination = checkedPath(staging, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.renameSync(checkedPath(plan.source, name), destination);
    moved.push({ name, staged: destination });
    return destination;
  };
  try {
    for (const entry of plan.entries) move(entry.name);
    if (plan.venv.length) move(VENV);
    verifyStagedPreservation();
    for (const entry of plan.disposable) {
      const source = checkedPath(plan.source, entry.name);
      const current = lstat(source);
      if (!current || statKey(current) !== entry.fingerprint) {
        throw new Error(`Changed disposable path ${entry.name}`);
      }
      const staged = move(entry.name);
      const movedStat = fs.lstatSync(staged);
      if (movedStat.ino !== current.ino || movedStat.dev !== current.dev
        || (entry.directory && fs.readdirSync(staged).length)) {
        throw new Error(`Changed disposable path ${entry.name}`);
      }
    }
  } catch (error) {
    restore();
    throw error;
  }
  return { path: staging, restore, discard };
}
