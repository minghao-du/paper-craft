import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, requireClean, resolvePath } from './git.js';

export interface HandoffContext {
  workingDirectory: string;
  branch: string;
  commit: string;
  /** Stable for this workspace assignment, including all its retries. */
  scope: string;
}

export interface HandoffResult {
  status: 'clean' | 'saved' | 'restored' | 'preserved';
  reason?: string;
}

// Apply the index and working tree independently, including staged-only changes.
// Git checks deletions and additions against the existing files before writing.
function preparePatch(cwd: string, from: string, to: string, cached: boolean) {
  const patch = execFileSync('git', [
    'diff', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/', from, to, '--',
  ], { cwd, maxBuffer: 64 * 1024 * 1024 });
  if (/^(?:old mode |new mode |deleted file mode |new file mode |index [0-9a-f.]+ )160000$/m.test(patch.toString('latin1'))) {
    throw new Error('Submodule handoff requires manual recovery.');
  }
  const apply = (...options: string[]) => {
    if (patch.length) {
      execFileSync('git', ['apply', '--whitespace=nowarn', ...(cached ? ['--cached'] : []), ...options],
        { cwd, input: patch, stdio: 'pipe' });
    }
  };
  apply('--check');
  return apply;
}

// Snapshot only acknowledged literal paths. Build the working tree in an
// isolated index to avoid ever staging untracked files in the real checkout.
function captureTrees(cwd: string, changes: string, owned: readonly string[]) {
  const MAX_REPORTED_UNCONFIRMED = 10;
  const files: string[] = [];
  const unconfirmed: string[] = [];
  for (const line of changes.split('\0').slice(0, -1)) {
    const file = line.slice(3);
    if (!owned.includes(file) || /(^|\/)_ignore(\/|$)|\ufffd/.test(file) ||
        fs.lstatSync(path.join(cwd, file), { throwIfNoEntry: false })?.isDirectory()) {
      unconfirmed.push(file);
      continue;
    }
    // A staged deletion has no path in the working tree or the copied index.
    if (!line.startsWith('D ')) files.push(file);
  }
  if (unconfirmed.length > 0) {
    const shown = unconfirmed.slice(0, MAX_REPORTED_UNCONFIRMED).join(', ');
    const extra = unconfirmed.length > MAX_REPORTED_UNCONFIRMED
      ? ` (+${unconfirmed.length - MAX_REPORTED_UNCONFIRMED} more)`
      : '';
    throw new Error(`Preserved unconfirmed or unsupported changes at ${shown}${extra}`);
  }

  const index = git(cwd, 'write-tree');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-handoff-'));
  const temp = (...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') },
  }).trim();
  let tree: string;
  try {
    temp('read-tree', index);
    if (files.length) temp('--literal-pathspecs', 'add', '-A', '--', ...files);
    tree = temp('write-tree');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { index, tree };
}

// A private ref pins both trees without touching the user's stash or moving HEAD.
// Each saved commit has the original HEAD and an index commit as its parents.
// A restore marker retains that snapshot until delivery or a later suspension.
function handoff(
  ctx: HandoffContext,
  operation: 'inspect' | 'suspend' | 'resume' | 'finish' | 'abandon',
  owned: readonly string[] = [],
): HandoffResult {
  try {
    const cwd = fs.realpathSync(ctx.workingDirectory);
    const run = (...args: string[]) => git(cwd, ...args);
    const head = run('rev-parse', 'HEAD');
    if (!ctx.scope.trim() || !ctx.branch || head !== ctx.commit ||
        run('branch', '--show-current') !== ctx.branch || resolvePath(run('rev-parse', '--show-toplevel')) !== cwd) {
      throw new Error('Workspace assignment, branch or HEAD mismatch. Verify the original checkout.');
    }

    const gitDir = run('rev-parse', '--absolute-git-dir');
    const inProgress = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']
      .find((marker) => fs.existsSync(path.join(gitDir, marker)));
    if (inProgress) throw new Error('Resolve the interrupted Git operation first: ' + inProgress);

    const id = createHash('sha256').update(JSON.stringify([ctx.scope, cwd, ctx.branch])).digest('hex');
    const ref = 'refs/paper-craft/handoff/' + id;
    const previous = run('for-each-ref', '--format=%(objectname)', ref);
    const restored = previous && run('show', '--no-notes', '-s', '--format=%s', previous) === 'restored';
    const record = (tree: string, message: string, ...parents: string[]) =>
      run('-c', 'user.name=paper-craft', '-c', 'user.email=workspace@localhost',
        'commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message);

    if (operation === 'finish' || operation === 'abandon') {
      requireClean(cwd);
      if (previous) {
        if (!restored && operation !== 'abandon') {
          throw new Error('Pending work has not been restored. Resume or explicitly abandon it first.');
        }
        run('update-ref', '-d', ref, previous);
      }
      return { status: 'clean' };
    }

    if (previous && !restored && run('rev-parse', previous + '^1') !== head) {
      throw new Error('Work saved on a different HEAD. Recover the original revision first.');
    }

    if (operation === 'suspend') {
      const changes = execFileSync('git', ['status', '--porcelain', '-z', '--no-renames',
        '--untracked-files=all', '--ignore-submodules=none'], { cwd, encoding: 'utf8' });
      if (changes) {
        if (previous && !restored) throw new Error('Pending work exists. Resolve checkout changes before restoring.');
        const { index, tree } = captureTrees(cwd, changes, owned);
        const resetFiles = preparePatch(cwd, tree, head, false);
        const resetIndex = preparePatch(cwd, index, head, true);
        const staged = record(index, 'index', head);
        const snapshot = record(tree, 'saved', head, staged);
        run('update-ref', ref, snapshot, previous);
        resetFiles();
        resetIndex();
        requireClean(cwd);
        return { status: 'saved' };
      }
      // A retry that lost its edits before committing must not consume the snapshot.
      if (restored && run('rev-parse', previous + '^^') === head) {
        run('update-ref', ref, run('rev-parse', previous + '^'), previous);
        return { status: 'saved' };
      }
    }

    if (restored) return { status: 'restored' };
    requireClean(cwd);
    if (!previous) return { status: 'clean' };
    if (operation === 'inspect' || operation === 'suspend') return { status: 'saved' };

    const restoreFiles = preparePatch(cwd, head, previous, false);
    const restoreIndex = preparePatch(cwd, head, previous + '^2', true);
    const marker = record(head + '^{tree}', 'restored', previous);
    restoreFiles();
    restoreIndex();
    run('update-ref', ref, marker, previous);
    return { status: 'restored' };
  } catch (error) {
    return { status: 'preserved', reason: (error as Error).message };
  }
}

export function suspendWork(ctx: HandoffContext, ownedPaths: readonly string[]): HandoffResult {
  return handoff(ctx, 'suspend', ownedPaths);
}

export function inspectWork(ctx: HandoffContext): HandoffResult {
  return handoff(ctx, 'inspect');
}

export function resumeWork(ctx: HandoffContext): HandoffResult {
  return handoff(ctx, 'resume');
}

export function finishWork(ctx: HandoffContext, abandon = false): HandoffResult {
  return handoff(ctx, abandon ? 'abandon' : 'finish');
}
