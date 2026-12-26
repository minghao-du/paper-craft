import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  copyFileWithCloneFallback,
  materializeReadOnlyProjection,
  unlockDirectoryTree,
} from '../src/readonly-view.js';
import { prepare } from '../src/prepare.js';
import { WorkspaceError } from '../src/types.js';
import { getGitCommonDir, resolvePath } from '../src/git.js';

interface TestContext {
  tempDir: string;
  repoDir: string;
  originBare: string;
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
  const rawTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-prepare-test-'));
  const tempDir = resolvePath(rawTempDir);
  const originBare = path.join(tempDir, 'origin.git');
  const repoDir = path.join(tempDir, 'repo');

  // Initialize bare origin repository
  runGit(tempDir, 'init', '--bare', '--initial-branch=main', 'origin.git');

  // Initialize primary checkout
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, 'init', '--initial-branch=main');
  runGit(repoDir, 'config', 'user.name', 'Prepare Tester');
  runGit(repoDir, 'config', 'user.email', 'tester@example.com');
  runGit(repoDir, 'config', 'commit.gpgsign', 'false');

  // Commit initial files
  fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Test Project\n', 'utf-8');
  runGit(repoDir, 'add', '.gitignore', 'README.md');
  runGit(repoDir, 'commit', '-m', 'Initial commit');

  // Set up origin remote and push
  runGit(repoDir, 'remote', 'add', 'origin', originBare);
  runGit(repoDir, 'push', '-u', 'origin', 'main');

  // Set up workspace config
  const configDir = path.join(repoDir, '.paper-craft');
  fs.mkdirSync(configDir, { recursive: true });
  const configContent = {
    schema_version: '1.0',
    delivery_target: 'owner/test-repo',
    base_remote: 'origin',
    push_remote: 'origin',
    base_branch: 'main',
    worktree_container: '../worktrees',
    workflow: 'default',
    delivery_attempts_max: 3,
    replans_max: 2,
  };
  fs.writeFileSync(
    path.join(configDir, 'workspace-config.json'),
    JSON.stringify(configContent, null, 2),
    'utf-8',
  );

  const cleanup = () => {
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignored
    }
  };

  return { tempDir, repoDir, originBare, cleanup };
}

describe('Workspace Preparation (prepare)', () => {
  let ctx: TestContext;

  beforeEach(() => {
    ctx = setupTestEnvironment();
  });

  afterEach(() => {
    ctx.cleanup();
  });

  it('should successfully create an issue workspace', () => {
    const startTime = Date.now();
    const result = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 42 },
    });

    const elapsedSeconds = (Date.now() - startTime) / 1000;
    expect(elapsedSeconds).toBeLessThan(120);

    expect(result.disposition).toBe('created');
    expect(result.branch).toBe('issue-42');
    expect(result.baseBranch).toBe('main');
    expect(result.baseRemote).toBe('origin');
    expect(result.pushRemote).toBe('origin');
    expect(result.deliveryTarget).toBe('owner/test-repo');
    expect(result.sourceCheckout).toBe(ctx.repoDir);

    const expectedWorktreePath = resolvePath(path.join(ctx.tempDir, 'worktrees', 'issue-42'));
    expect(result.path).toBe(expectedWorktreePath);
    expect(fs.existsSync(result.path)).toBe(true);

    // Verify git branch inside worktree
    const currentBranch = runGit(result.path, 'branch', '--show-current');
    expect(currentBranch).toBe('issue-42');
  });

  it('should return reused disposition on subsequent calls without destroying existing content', () => {
    const res1 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 101 },
    });
    expect(res1.disposition).toBe('created');

    // Add a custom file to the worktree
    const customFilePath = path.join(res1.path, 'task-notes.txt');
    fs.writeFileSync(customFilePath, 'task progress notes', 'utf-8');
    runGit(res1.path, 'add', 'task-notes.txt');
    runGit(res1.path, 'commit', '-m', 'Add task notes');
    const newHead = runGit(res1.path, 'rev-parse', 'HEAD');

    // Call prepare again
    const res2 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 101 },
    });

    expect(res2.disposition).toBe('reused');
    expect(res2.path).toBe(res1.path);
    expect(res2.commit).toBe(newHead);
    expect(fs.existsSync(customFilePath)).toBe(true);
    expect(fs.readFileSync(customFilePath, 'utf-8')).toBe('task progress notes');
  });

  it('should reuse workspace when expectedHead matches, and throw HEAD_MISMATCH when it does not', () => {
    const res1 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 202 },
    });
    const headCommit = res1.commit;

    // Successful reuse with matching expectedHead
    const reused = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 202, expectedHead: headCommit },
    });
    expect(reused.disposition).toBe('reused');
    expect(reused.commit).toBe(headCommit);

    // Fails with HEAD_MISMATCH when expectedHead differs
    const mismatchedSha = '1111111111111111111111111111111111111111';
    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 202, expectedHead: mismatchedSha },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 202, expectedHead: mismatchedSha },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('HEAD_MISMATCH');
    }
  });

  it('should throw WORKTREE_CONFLICT when expectedHead is specified but workspace does not exist', () => {
    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: {
          kind: 'issue',
          issue: 303,
          expectedHead: '1234567890abcdef1234567890abcdef12345678',
        },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: {
          kind: 'issue',
          issue: 303,
          expectedHead: '1234567890abcdef1234567890abcdef12345678',
        },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('WORKTREE_CONFLICT');
      expect((err as WorkspaceError).message).toContain(
        'Cannot create new worktree when expectedHead is specified',
      );
    }
  });

  it('should support detached worktree creation and reuse', () => {
    const mainHead = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    const detachedPath = path.join(ctx.tempDir, 'detached-verification');

    // Create detached worktree
    const created = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: mainHead, path: detachedPath },
    });

    expect(created.disposition).toBe('created');
    expect(created.branch).toBeNull();
    expect(created.commit).toBe(mainHead);
    expect(created.path).toBe(resolvePath(detachedPath));

    // Verify it is detached
    const currentBranch = runGit(detachedPath, 'branch', '--show-current');
    expect(currentBranch).toBe('');

    // Reuse detached worktree
    const reused = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: mainHead, path: detachedPath },
    });
    expect(reused.disposition).toBe('reused');
    expect(reused.branch).toBeNull();
    expect(reused.commit).toBe(mainHead);
  });

  it('should throw UNCLEAN_CHECKOUT when sourceCheckout contains uncommitted changes', () => {
    // Add untracked dirty file to source checkout
    fs.writeFileSync(path.join(ctx.repoDir, 'uncommitted.txt'), 'dirty work', 'utf-8');

    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 404 },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 404 },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('UNCLEAN_CHECKOUT');
    }
  });

  it('should throw WORKTREE_CONFLICT when target path is occupied by an unregistered directory', () => {
    const targetDir = path.join(ctx.tempDir, 'worktrees', 'issue-505');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'existing-file.txt'), 'blocking content', 'utf-8');

    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 505 },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 505 },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('WORKTREE_CONFLICT');
      expect((err as WorkspaceError).message).toContain(
        'Target directory already exists and is not a registered worktree',
      );
    }
  });

  it('should reject protected base branch when passed as issue branch', () => {
    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 606, branch: 'main' },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 606, branch: 'main' },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('INVALID_INPUT');
      expect((err as WorkspaceError).message).toContain('protected base branch');
    }
  });

  it('should reject target path inside or occupying primary checkout', () => {
    const insidePrimary = path.join(ctx.repoDir, 'nested-forbidden');
    expect(() => {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'branch', branch: 'feat-nested', path: insidePrimary },
      });
    }).toThrowError(WorkspaceError);

    try {
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'branch', branch: 'feat-nested', path: insidePrimary },
      });
    } catch (err) {
      expect(err).toBeInstanceOf(WorkspaceError);
      expect((err as WorkspaceError).code).toBe('WORKTREE_CONFLICT');
    }
  });

  it('links shared_paths across issue/reuse and projects non-env shared_paths in detached worktrees', () => {
    fs.writeFileSync(
      path.join(ctx.repoDir, '.gitignore'),
      '.paper-craft/\n.venv\n.venv/\n.opt-cache\n',
      'utf-8',
    );
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Ignore .venv and .opt-cache');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const venvDir = path.join(ctx.repoDir, '.venv', 'bin');
    fs.mkdirSync(venvDir, { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n', 'utf-8');
    fs.writeFileSync(path.join(venvDir, 'python3'), '#!/bin/sh\n', 'utf-8');
    fs.writeFileSync(path.join(ctx.repoDir, '.paper-craft', 'compute.md'), '# Compute\n', 'utf-8');

    const configPath = path.join(ctx.repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    cfg.shared_paths = ['.venv', '.opt-cache', '.paper-craft/compute.md'];
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');

    const created = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 701 },
    });
    expect(created.primaryCheckout).toBe(ctx.repoDir);
    expect(created.sharedPaths).toEqual([
      { path: '.venv', role: 'shared', status: 'linked' },
      { path: '.opt-cache', role: 'shared', status: 'linked' },
      { path: '.paper-craft/compute.md', role: 'shared', status: 'linked' },
    ]);
    // Never mkdir absent shared_paths in primaryCheckout
    expect(fs.existsSync(path.join(ctx.repoDir, '.opt-cache'))).toBe(false);
    const worktreeVenv = path.join(created.path, '.venv');
    expect(fs.lstatSync(worktreeVenv).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(created.path, '.opt-cache')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(path.join(worktreeVenv, 'bin', 'python3'))).toBe(true);

    // Reusing preserves existing symlinks (including dangling .opt-cache) as 'reused' and restores unlinked ones
    fs.unlinkSync(worktreeVenv);
    const reused = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 701 },
    });
    expect(reused.disposition).toBe('reused');
    expect(reused.sharedPaths).toEqual([
      { path: '.venv', role: 'shared', status: 'linked' },
      { path: '.opt-cache', role: 'shared', status: 'reused' },
      { path: '.paper-craft/compute.md', role: 'shared', status: 'reused' },
    ]);
    expect(fs.lstatSync(worktreeVenv).isSymbolicLink()).toBe(true);

    // Detached verification worktrees symlink runtime envs (.venv, absent .opt-cache) and readonly-project non-env files
    const detachedPath = path.join(ctx.tempDir, 'worktrees', 'verify-701');
    const detached = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: created.commit, path: detachedPath },
    });
    expect(detached.sharedPaths).toEqual([
      { path: '.venv', role: 'shared', status: 'linked' },
      { path: '.opt-cache', role: 'shared', status: 'linked' },
      { path: '.paper-craft/compute.md', role: 'shared', status: 'readonly_projected' },
    ]);
    expect(fs.lstatSync(path.join(detachedPath, '.venv')).isSymbolicLink()).toBe(true);
    const projectedCompute = path.join(detachedPath, '.paper-craft', 'compute.md');
    expect(fs.lstatSync(projectedCompute).isFile()).toBe(true);
    expect(fs.lstatSync(projectedCompute).mode & 0o777).toBe(0o444);
    // Primary compute.md stays writable
    expect((fs.lstatSync(path.join(ctx.repoDir, '.paper-craft', 'compute.md')).mode & 0o200) !== 0).toBe(true);
  });

  it('links output_paths in feature worktrees, creates absent primary dirs, and rejects non-directory primary targets', () => {
    fs.writeFileSync(
      path.join(ctx.repoDir, '.gitignore'),
      '.paper-craft/\nresults\nlogs\n',
      'utf-8',
    );
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Ignore results and logs');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const configPath = path.join(ctx.repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    cfg.output_paths = ['results', 'logs'];
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');

    const created = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 710 },
    });
    expect(created.sharedPaths).toEqual([
      { path: 'results', role: 'output', status: 'linked' },
      { path: 'logs', role: 'output', status: 'linked' },
    ]);
    expect(fs.statSync(path.join(ctx.repoDir, 'results')).isDirectory()).toBe(true);
    expect(fs.lstatSync(path.join(created.path, 'results')).isSymbolicLink()).toBe(true);

    const reused = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 710 },
    });
    expect(reused.sharedPaths).toEqual([
      { path: 'results', role: 'output', status: 'reused' },
      { path: 'logs', role: 'output', status: 'reused' },
    ]);

    // Primary output_paths target as a regular file must fail with CONFIG_INVALID
    fs.rmSync(path.join(ctx.repoDir, 'logs'), { recursive: true, force: true });
    fs.writeFileSync(path.join(ctx.repoDir, 'logs'), 'not-a-dir', 'utf-8');
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 711 },
      }),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  it('projects output_paths and non-env shared_paths read-only in detached verification worktrees while keeping scratch writable', () => {
    fs.writeFileSync(
      path.join(ctx.repoDir, '.gitignore'),
      '.paper-craft/\nresults\nabsent_out\ndata/raw\n',
      'utf-8',
    );
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Ignore output and data paths');
    runGit(ctx.repoDir, 'push', 'origin', 'main');
    const head = runGit(ctx.repoDir, 'rev-parse', 'HEAD');

    fs.mkdirSync(path.join(ctx.repoDir, 'results', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, 'results', 'nested', 'summary.csv'), 'x,y\n1,2\n', 'utf-8');
    fs.writeFileSync(path.join(ctx.repoDir, 'results', 'run.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    fs.mkdirSync(path.join(ctx.repoDir, 'data', 'raw'), { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, 'data', 'raw', 'sample.txt'), 'raw-data\n', 'utf-8');
    // Ensure .git / _ignore / symlinks inside projected dir are stripped from projection
    fs.mkdirSync(path.join(ctx.repoDir, 'results', '_ignore'), { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, 'results', '_ignore', 'secret.txt'), 'secret', 'utf-8');

    const configPath = path.join(ctx.repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;
    cfg.shared_paths = ['data/raw'];
    cfg.output_paths = ['results', 'absent_out'];
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');

    const detachedPath = path.join(ctx.tempDir, 'worktrees', 'verify-ro');
    const prepared = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: head, path: detachedPath },
    });
    expect(prepared.sharedPaths).toEqual([
      { path: 'results', role: 'output', status: 'readonly_projected' },
      { path: 'absent_out', role: 'output', status: 'readonly_projected' },
      { path: 'data/raw', role: 'shared', status: 'readonly_projected' },
    ]);
    expect(fs.existsSync(path.join(ctx.repoDir, 'absent_out'))).toBe(false);
    expect(fs.statSync(path.join(detachedPath, 'absent_out')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(detachedPath, 'absent_out')).mode & 0o777).toBe(0o555);
    expect(fs.existsSync(path.join(detachedPath, 'results', '_ignore'))).toBe(false);
    expect(fs.statSync(path.join(detachedPath, 'results', 'run.sh')).mode & 0o777).toBe(0o555);
    expect(fs.statSync(path.join(detachedPath, 'results', 'nested', 'summary.csv')).mode & 0o777).toBe(0o444);

    // Writes into projected output_paths fail with EACCES/EPERM, while scratch/ remains writable
    expect(() => fs.writeFileSync(path.join(detachedPath, 'results', 'new.txt'), 'x')).toThrow();
    expect(() => fs.writeFileSync(path.join(detachedPath, 'absent_out', 'new.txt'), 'x')).toThrow();
    fs.mkdirSync(path.join(detachedPath, 'scratch'), { recursive: true });
    fs.writeFileSync(path.join(detachedPath, 'scratch', 'check.log'), 'ok\n');
    fs.rmSync(path.join(detachedPath, 'scratch'), { recursive: true, force: true });

    // Reusing detached worktree clears and refreshes the projection cleanly
    fs.writeFileSync(path.join(ctx.repoDir, 'results', 'nested', 'summary.csv'), 'x,y\n3,4\n', 'utf-8');
    const reused = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: head, path: detachedPath },
    });
    expect(reused.disposition).toBe('reused');
    expect(fs.readFileSync(path.join(detachedPath, 'results', 'nested', 'summary.csv'), 'utf8')).toBe('x,y\n3,4\n');

    // Detached with readOnly: false links instead of projecting
    const rwDetachedPath = path.join(ctx.tempDir, 'worktrees', 'verify-rw');
    const rwDetached = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: head, path: rwDetachedPath, readOnly: false },
    });
    expect(rwDetached.sharedPaths).toEqual([
      { path: 'results', role: 'output', status: 'linked' },
      { path: 'absent_out', role: 'output', status: 'linked' },
      { path: 'data/raw', role: 'shared', status: 'linked' },
    ]);
    expect(fs.lstatSync(path.join(rwDetachedPath, 'results')).isSymbolicLink()).toBe(true);

    // Exercise Node-walk fallback (non-macOS / non-APFS), cp-clone failure fallback, and COPYFILE_FICLONE fallbacks
    const fallbackOut = path.join(ctx.tempDir, 'fallback-copy.txt');
    for (const code of ['ENOTSUP', 'ENOSYS', 'EXDEV'] as const) {
      let calls = 0;
      copyFileWithCloneFallback(
        path.join(ctx.repoDir, 'results', 'nested', 'summary.csv'),
        fallbackOut,
        (src, dst, mode) => {
          calls += 1;
          if (calls === 1 && mode === fs.constants.COPYFILE_FICLONE) {
            const err = new Error(`mock ${code}`) as NodeJS.ErrnoException;
            err.code = code;
            throw err;
          }
          fs.copyFileSync(src, dst, mode);
        },
      );
      expect(calls).toBe(2);
    }
    expect(() =>
      copyFileWithCloneFallback(
        path.join(ctx.repoDir, 'results', 'nested', 'summary.csv'),
        fallbackOut,
        () => {
          const err = new Error('enoent') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        },
      ),
    ).toThrow(/enoent/);

    const fallbackWt = path.join(ctx.tempDir, 'fallback-wt');
    fs.mkdirSync(fallbackWt, { recursive: true });
    const manifest = materializeReadOnlyProjection(
      getGitCommonDir(ctx.repoDir),
      ctx.repoDir,
      fallbackWt,
      head,
      [{ relPath: 'results', role: 'output', primaryTargetExists: true, targetIsDirectory: true }],
      { useCpClone: true, cloneRunner: () => 1 },
    );
    expect(manifest.projectedRoots).toEqual(['results']);
    expect(fs.statSync(path.join(fallbackWt, 'results', 'nested', 'summary.csv')).mode & 0o777).toBe(0o444);

    // Also cover useCpClone: true with succeeding cloneRunner, defaultCloneCopyRunner, direct useCpClone: false path, and unlockDirectoryTree skipping symlinks
    const cloneSuccessWt = path.join(ctx.tempDir, 'clone-success-wt');
    fs.mkdirSync(cloneSuccessWt, { recursive: true });
    const cloneSuccessManifest = materializeReadOnlyProjection(
      getGitCommonDir(ctx.repoDir),
      ctx.repoDir,
      cloneSuccessWt,
      head,
      [{ relPath: 'results', role: 'output', primaryTargetExists: true, targetIsDirectory: true }],
      {
        useCpClone: true,
        cloneRunner: (src, dst) => {
          fs.cpSync(src, dst, { recursive: true });
          return 0;
        },
      },
    );
    expect(cloneSuccessManifest.projectedRoots).toEqual(['results']);
    expect(fs.existsSync(path.join(cloneSuccessWt, 'results', '_ignore'))).toBe(false);
    expect(fs.statSync(path.join(cloneSuccessWt, 'results', 'nested', 'summary.csv')).mode & 0o777).toBe(0o444);

    const defaultCloneWt = path.join(ctx.tempDir, 'default-clone-wt');
    fs.mkdirSync(defaultCloneWt, { recursive: true });
    const defaultCloneManifest = materializeReadOnlyProjection(
      getGitCommonDir(ctx.repoDir),
      ctx.repoDir,
      defaultCloneWt,
      head,
      [{ relPath: 'results', role: 'output', primaryTargetExists: true, targetIsDirectory: true }],
      { useCpClone: true },
    );
    expect(defaultCloneManifest.projectedRoots).toEqual(['results']);

    const fallbackWt2 = path.join(ctx.tempDir, 'fallback-wt-2');
    fs.mkdirSync(fallbackWt2, { recursive: true });
    materializeReadOnlyProjection(
      getGitCommonDir(ctx.repoDir),
      ctx.repoDir,
      fallbackWt2,
      head,
      [{ relPath: 'results', role: 'output', primaryTargetExists: true, targetIsDirectory: true }],
      { useCpClone: false },
    );
    const unlockTestDir = path.join(ctx.tempDir, 'unlock-symlink-test');
    fs.mkdirSync(unlockTestDir, { recursive: true });
    fs.symlinkSync('missing', path.join(unlockTestDir, 'dangling-link'));
    unlockDirectoryTree(unlockTestDir);

    // Conflict when unmanifested destination already exists in worktree
    expect(() =>
      materializeReadOnlyProjection(
        getGitCommonDir(ctx.repoDir),
        ctx.repoDir,
        fallbackWt,
        head,
        [{ relPath: 'results', role: 'output', primaryTargetExists: true, targetIsDirectory: true }],
      ),
    ).not.toThrow(); // clearReadOnlyView cleared manifested 'results' first
    fs.mkdirSync(path.join(fallbackWt, 'conflict-dir'), { recursive: true });
    expect(() =>
      materializeReadOnlyProjection(
        getGitCommonDir(ctx.repoDir),
        ctx.repoDir,
        fallbackWt,
        head,
        [{ relPath: 'conflict-dir', role: 'output', primaryTargetExists: false, targetIsDirectory: false }],
      ),
    ).toThrow(expect.objectContaining({ code: 'WORKTREE_CONFLICT' }));

    // Reject primary symlink resolving outside primaryCheckout
    const outsideFile = path.join(ctx.tempDir, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'secret');
    fs.symlinkSync(outsideFile, path.join(ctx.repoDir, 'results', 'escape-link'));
    expect(() =>
      materializeReadOnlyProjection(
        getGitCommonDir(ctx.repoDir),
        ctx.repoDir,
        fallbackWt,
        head,
        [{ relPath: 'results/escape-link', role: 'shared', primaryTargetExists: true, targetIsDirectory: false }],
      ),
    ).toThrow(expect.objectContaining({ code: 'CONFIG_INVALID' }));
  });

  it('enforces environment hygiene against local virtualenvs and cross-worktree editable .pth/__editable__ installs', () => {
    fs.writeFileSync(path.join(ctx.repoDir, '.gitignore'), '.paper-craft/\n.venv\n.conda\n.pixi\n', 'utf-8');
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Ignore .venv and .conda');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const issueRes = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'issue', issue: 720 },
    });

    // Local .venv directory in linked worktree must block
    fs.mkdirSync(path.join(issueRes.path, '.venv'), { recursive: true });
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 720 },
      }),
    ).toThrow(/must be configured in primary checkout/);
    fs.rmSync(path.join(issueRes.path, '.venv'), { recursive: true, force: true });

    // Local .pixi directory in linked worktree must block with managed Pixi error
    fs.mkdirSync(path.join(issueRes.path, '.pixi'), { recursive: true });
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 720 },
      }),
    ).toThrow(/Managed Pixi runtime '\.pixi' must be maintained in primary checkout/);
    fs.rmSync(path.join(issueRes.path, '.pixi'), { recursive: true, force: true });

    // Clean primary .venv pointing inside primary is permitted (including non-file entries, python dir without site-packages, relative .pth, and safe quoted path)
    const sitePackages = path.join(ctx.repoDir, '.venv', 'lib', 'python3.12', 'site-packages');
    const winSitePackages = path.join(ctx.repoDir, '.venv', 'Lib', 'site-packages');
    fs.mkdirSync(path.join(ctx.repoDir, '.venv', 'lib', 'python3.11'), { recursive: true });
    fs.mkdirSync(path.join(ctx.repoDir, '.venv', 'lib', 'pkgconfig'), { recursive: true });
    fs.mkdirSync(path.join(sitePackages, 'pkg_dir'), { recursive: true });
    fs.mkdirSync(winSitePackages, { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n', 'utf-8');
    fs.writeFileSync(
      path.join(sitePackages, 'clean.pth'),
      `${path.join(ctx.repoDir, 'src')}\n../../../../repo/src\nimport sys; sys.path.insert(0, '${path.join(ctx.repoDir, 'lib')}')\n`,
      'utf-8',
    );
    fs.writeFileSync(path.join(sitePackages, 'ignored.txt'), 'not-a-pth\n', 'utf-8');
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 720 },
      }),
    ).not.toThrow();

    // Poisoned .pth in primary checkout's .venv pointing into linked worktree must block
    fs.writeFileSync(
      path.join(sitePackages, 'editable.pth'),
      `# comment\n${path.join(issueRes.path, 'src')}\n`,
      'utf-8',
    );
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 721 },
      }),
    ).toThrow(/contains an editable install pointing to disposable worktree/);
    fs.unlinkSync(path.join(sitePackages, 'editable.pth'));

    const pixiPackages = path.join(ctx.repoDir, '.pixi', 'envs', 'analysis', 'lib', 'python3.12', 'site-packages');
    fs.mkdirSync(pixiPackages, { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, '.pixi', 'envs', 'CACHEDIR.TAG'), 'cache');
    const binding = path.join(pixiPackages, 'project.pth');
    fs.writeFileSync(binding, path.join(issueRes.path, 'src'));
    expect(() => prepare({
      sourceCheckout: ctx.repoDir, target: { kind: 'issue', issue: 721 },
    })).toThrow(/.pixi\/envs\/analysis.*editable install/);
    fs.unlinkSync(binding);

    // Poisoned __editable__*.py in Lib/site-packages pointing into worktree_container_resolved (unregistered dir) must block
    const unregWorktreeTarget = path.join(ctx.tempDir, 'worktrees', 'unregistered-wt', 'src');
    fs.writeFileSync(
      path.join(winSitePackages, '__editable___pkg_0_1_0_finder.py'),
      `MAPPING = {'pkg': '${unregWorktreeTarget}'}\n`,
      'utf-8',
    );
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 721 },
      }),
    ).toThrow(/contains an editable install pointing to disposable worktree/);
  });

  it('rejects shared_paths that are unignored or ignored only with a trailing slash', () => {
    fs.mkdirSync(path.join(ctx.repoDir, 'dir_slash'), { recursive: true });
    fs.writeFileSync(path.join(ctx.repoDir, '.gitignore'), '.paper-craft/\ndir_slash/\n', 'utf-8');
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Ignore dir_slash with trailing slash only');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const configPath = path.join(ctx.repoDir, '.paper-craft', 'workspace-config.json');
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>;

    cfg.shared_paths = ['unignored_env'];
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 702 },
      }),
    ).toThrowError(/not ignored by Git/);

    cfg.shared_paths = ['dir_slash'];
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), 'utf-8');
    expect(() =>
      prepare({
        sourceCheckout: ctx.repoDir,
        target: { kind: 'issue', issue: 703 },
      }),
    ).toThrowError(/trailing slash/);
  });

  it('fetches origin/main automatically for remote-only detached commits and resolves base when commit is omitted', () => {
    const otherClone = path.join(ctx.tempDir, 'other-clone');
    runGit(ctx.tempDir, 'clone', ctx.originBare, otherClone);
    runGit(otherClone, 'config', 'user.name', 'Remote Tester');
    runGit(otherClone, 'config', 'user.email', 'remote@example.com');
    runGit(otherClone, 'config', 'commit.gpgsign', 'false');

    // Push a commit from another clone so ctx.repoDir does not have it locally yet
    fs.writeFileSync(path.join(otherClone, 'remote-only.txt'), 'from remote\n', 'utf-8');
    runGit(otherClone, 'add', 'remote-only.txt');
    runGit(otherClone, 'commit', '-m', 'Remote commit 1');
    const remoteCommit1 = runGit(otherClone, 'rev-parse', 'HEAD');
    runGit(otherClone, 'push', 'origin', 'main');

    const detached1 = path.join(ctx.tempDir, 'worktrees', 'detached-remote-1');
    const res1 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', commit: remoteCommit1, path: detached1 },
    });
    expect(res1.disposition).toBe('created');
    expect(res1.branch).toBeNull();
    expect(res1.commit).toBe(remoteCommit1);
    expect(fs.readFileSync(path.join(detached1, 'remote-only.txt'), 'utf-8')).toBe('from remote\n');

    // Push a second commit and omit target.commit -> resolves fetched origin/main
    fs.writeFileSync(path.join(otherClone, 'remote-latest.txt'), 'latest\n', 'utf-8');
    runGit(otherClone, 'add', 'remote-latest.txt');
    runGit(otherClone, 'commit', '-m', 'Remote commit 2');
    const remoteCommit2 = runGit(otherClone, 'rev-parse', 'HEAD');
    runGit(otherClone, 'push', 'origin', 'main');

    const detached2 = path.join(ctx.tempDir, 'worktrees', 'detached-remote-2');
    const res2 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', path: detached2 },
    });
    expect(res2.disposition).toBe('created');
    expect(res2.branch).toBeNull();
    expect(res2.commit).toBe(remoteCommit2);
    expect(fs.readFileSync(path.join(detached2, 'remote-latest.txt'), 'utf-8')).toBe('latest\n');

    const reused2 = prepare({
      sourceCheckout: ctx.repoDir,
      target: { kind: 'detached', path: detached2 },
    });
    expect(reused2.disposition).toBe('reused');
    expect(reused2.commit).toBe(remoteCommit2);
  });
});
