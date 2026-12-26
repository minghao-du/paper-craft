import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolvePath } from '../src/git.js';
import { reconcilePrimaryCheckout } from '../src/primary.js';
import { WorkspaceError } from '../src/types.js';

interface TestContext {
  tempDir: string;
  repoDir: string;
  originBare: string;
  otherClone: string;
  initialCommit: string;
  cleanup: () => void;
}

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (res.status !== 0) {
    throw new Error(`git command failed (${args.join(' ')}):\n${res.stderr || res.stdout}`);
  }
  return (res.stdout ?? '').trim();
}

function setupTestEnvironment(): TestContext {
  const rawTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-primary-test-'));
  const tempDir = resolvePath(rawTempDir);
  const originBare = path.join(tempDir, 'origin.git');
  const repoDir = path.join(tempDir, 'repo');
  const otherClone = path.join(tempDir, 'other');

  runGit(tempDir, 'init', '--bare', '--initial-branch=main', 'origin.git');

  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, 'init', '--initial-branch=main');
  runGit(repoDir, 'config', 'user.name', 'Primary Tester');
  runGit(repoDir, 'config', 'user.email', 'primary@example.com');
  runGit(repoDir, 'config', 'commit.gpgsign', 'false');

  fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n/.pixi\n', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Test Project\n', 'utf-8');
  runGit(repoDir, 'add', '.gitignore', 'README.md');
  runGit(repoDir, 'commit', '-m', 'Initial commit');
  const initialCommit = runGit(repoDir, 'rev-parse', 'HEAD');

  runGit(repoDir, 'remote', 'add', 'origin', originBare);
  runGit(repoDir, 'push', '-u', 'origin', 'main');

  runGit(tempDir, 'clone', originBare, otherClone);
  runGit(otherClone, 'config', 'user.name', 'Other Contributor');
  runGit(otherClone, 'config', 'user.email', 'other@example.com');
  runGit(otherClone, 'config', 'commit.gpgsign', 'false');

  return {
    tempDir,
    repoDir,
    originBare,
    otherClone,
    initialCommit,
    cleanup: () => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

describe('Primary Checkout Synchronization (reconcilePrimaryCheckout)', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestEnvironment();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('fast-forwards clean primary checkout on base branch when origin/main advances', () => {
    fs.writeFileSync(path.join(ctx.otherClone, 'integrated.txt'), 'merged content\n', 'utf-8');
    runGit(ctx.otherClone, 'add', 'integrated.txt');
    runGit(ctx.otherClone, 'commit', '-m', 'Integrate PR');
    const advancedCommit = runGit(ctx.otherClone, 'rev-parse', 'HEAD');
    runGit(ctx.otherClone, 'push', 'origin', 'main');

    const result = reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });

    expect(result.workingDirectory).toBe(ctx.repoDir);
    expect(result.baseRemote).toBe('origin');
    expect(result.baseBranch).toBe('main');
    expect(result.branch).toBe('main');
    expect(result.commit).toBe(advancedCommit);
    expect(result.sync).toEqual({ status: 'synced' });
    expect(result.sync.manualSyncCommand).toBeUndefined();
    expect(fs.readFileSync(path.join(ctx.repoDir, 'integrated.txt'), 'utf-8')).toBe('merged content\n');
  });

  it('allows unrelated advances but protects the primary Pixi manifest through queue and execution', () => {
    const users = path.join(ctx.repoDir, '.pixi', 'pc-runtime', 'gpu', 'users');
    fs.mkdirSync(users, { recursive: true });
    const job = path.join(users, 'queued');
    fs.writeFileSync(job, '{}');
    const sync = () => reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });
    const advance = (file: string) => {
      fs.writeFileSync(path.join(ctx.otherClone, file), 'updated');
      runGit(ctx.otherClone, 'add', file);
      runGit(ctx.otherClone, 'commit', '-m', 'advance');
      runGit(ctx.otherClone, 'push', 'origin', 'main');
    };
    advance('README.md');
    expect(sync().sync.status).toBe('synced');
    advance('pixi.toml');
    expect(sync().sync).toMatchObject({ status: 'skipped', reason: expect.stringContaining('Active runtime') });
    const manifest = path.join(ctx.repoDir, 'pixi.toml');
    expect(fs.existsSync(manifest)).toBe(false);
    fs.unlinkSync(job);
    expect(sync().sync.status).toBe('synced');
    expect(fs.readFileSync(manifest, 'utf8')).toBe('updated');
  });

  it('skips cleanly in best-effort mode when primary checkout is dirty or on a non-base branch', () => {
    fs.writeFileSync(path.join(ctx.otherClone, 'integrated.txt'), 'merged content\n', 'utf-8');
    runGit(ctx.otherClone, 'add', 'integrated.txt');
    runGit(ctx.otherClone, 'commit', '-m', 'Integrate PR');
    runGit(ctx.otherClone, 'push', 'origin', 'main');

    // 1. Dirty primary checkout on main
    const dirtyFile = path.join(ctx.repoDir, 'local-notes.txt');
    fs.writeFileSync(dirtyFile, 'untracked note\n', 'utf-8');
    const dirtyResult = reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });
    expect(dirtyResult.sync.status).toBe('skipped');
    expect(dirtyResult.sync.reason).toContain('Uncommitted or untracked changes');
    expect(dirtyResult.sync.manualSyncCommand).toBe(
      `git -C '${ctx.repoDir}' pull --ff-only 'origin' 'main'`,
    );
    expect(dirtyResult.branch).toBe('main');
    expect(dirtyResult.commit).toBe(ctx.initialCommit);

    // 2. Clean primary checkout on another branch
    fs.unlinkSync(dirtyFile);
    runGit(ctx.repoDir, 'checkout', '-b', 'feature-work');
    const offBranchResult = reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });
    expect(offBranchResult.sync.status).toBe('skipped');
    expect(offBranchResult.sync.reason).toContain("branch 'feature-work'");
    expect(offBranchResult.sync.reason).toContain("expected 'main'");
    expect(offBranchResult.sync.manualSyncCommand).toBe(
      `git -C '${ctx.repoDir}' checkout 'main' && git -C '${ctx.repoDir}' pull --ff-only 'origin' 'main'`,
    );
    expect(offBranchResult.branch).toBe('feature-work');
    expect(offBranchResult.commit).toBe(ctx.initialCommit);
  });

  it('omits manualSyncCommand when primary branch is diverged or has no remote', () => {
    // 1. Diverged local commit on main vs origin/main
    fs.writeFileSync(path.join(ctx.otherClone, 'remote-change.txt'), 'remote\n', 'utf-8');
    runGit(ctx.otherClone, 'add', 'remote-change.txt');
    runGit(ctx.otherClone, 'commit', '-m', 'Remote advance');
    runGit(ctx.otherClone, 'push', 'origin', 'main');

    fs.writeFileSync(path.join(ctx.repoDir, 'local-change.txt'), 'local\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'local-change.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Local diverge');

    const divergedResult = reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });
    expect(divergedResult.sync.status).toBe('skipped');
    expect(divergedResult.sync.reason).toContain('has diverged');
    expect(divergedResult.sync.manualSyncCommand).toBeUndefined();

    // 2. No remote configured
    runGit(ctx.repoDir, 'remote', 'remove', 'origin');
    const noRemoteResult = reconcilePrimaryCheckout({ workingDirectory: ctx.repoDir });
    expect(noRemoteResult.sync.status).toBe('skipped');
    expect(noRemoteResult.sync.reason).toBe('No base Git remote is configured.');
    expect(noRemoteResult.sync.manualSyncCommand).toBeUndefined();
  });

  it('enforces minIntegratedCommit postconditions and succeeds offline when already an ancestor', () => {
    fs.writeFileSync(path.join(ctx.otherClone, 'integrated.txt'), 'merged content\n', 'utf-8');
    runGit(ctx.otherClone, 'add', 'integrated.txt');
    runGit(ctx.otherClone, 'commit', '-m', 'Integrate PR');
    const advancedCommit = runGit(ctx.otherClone, 'rev-parse', 'HEAD');
    runGit(ctx.otherClone, 'push', 'origin', 'main');

    // 1. Off-base branch -> WORKTREE_CONFLICT
    runGit(ctx.repoDir, 'checkout', '-b', 'side-branch');
    expect(() =>
      reconcilePrimaryCheckout({
        workingDirectory: ctx.repoDir,
        minIntegratedCommit: advancedCommit,
      }),
    ).toThrow(expect.objectContaining({ code: 'WORKTREE_CONFLICT' }));

    // 2. Dirty on base branch -> UNCLEAN_CHECKOUT
    runGit(ctx.repoDir, 'checkout', 'main');
    const dirtyFile = path.join(ctx.repoDir, 'dirty.txt');
    fs.writeFileSync(dirtyFile, 'dirty\n', 'utf-8');
    expect(() =>
      reconcilePrimaryCheckout({
        workingDirectory: ctx.repoDir,
        minIntegratedCommit: advancedCommit,
      }),
    ).toThrow(expect.objectContaining({ code: 'UNCLEAN_CHECKOUT' }));

    // 3. Behind and unreachable remote -> HEAD_MISMATCH
    fs.unlinkSync(dirtyFile);
    const brokenRemote = path.join(ctx.tempDir, 'missing-remote.git');
    runGit(ctx.repoDir, 'remote', 'set-url', 'origin', brokenRemote);
    try {
      reconcilePrimaryCheckout({
        workingDirectory: ctx.repoDir,
        minIntegratedCommit: advancedCommit,
      });
      expect.unreachable('Expected HEAD_MISMATCH');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('HEAD_MISMATCH');
    }

    // 4. Sync first, then break remote: offline verification succeeds when minIntegratedCommit is an ancestor
    runGit(ctx.repoDir, 'remote', 'set-url', 'origin', ctx.originBare);
    const synced = reconcilePrimaryCheckout({
      workingDirectory: ctx.repoDir,
      minIntegratedCommit: advancedCommit,
    });
    expect(synced.sync.status).toBe('synced');
    expect(synced.commit).toBe(advancedCommit);

    runGit(ctx.repoDir, 'remote', 'set-url', 'origin', brokenRemote);
    const offlineOk = reconcilePrimaryCheckout({
      workingDirectory: ctx.repoDir,
      minIntegratedCommit: advancedCommit,
    });
    expect(offlineOk.commit).toBe(advancedCommit);
    expect(offlineOk.branch).toBe('main');
    expect(offlineOk.sync.status).toBe('skipped');
    expect(offlineOk.sync.reason).toBeDefined();
  });
});
