import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const INSTALLER_PATH = path.join(REPO_ROOT, 'scripts', 'install-lefthook.mjs');
const LEFTHOOK_BIN_DIR = path.join(REPO_ROOT, 'node_modules', '.bin');

function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function runInstaller(cwd: string, extraEnv: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CI;
  delete env.GITHUB_ACTIONS;
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return spawnSync(process.execPath, [INSTALLER_PATH], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

function linkNodeModules(targetRepo: string): void {
  const targetModules = path.join(targetRepo, 'node_modules');
  fs.mkdirSync(targetModules, { recursive: true });
  fs.symlinkSync(
    path.join(REPO_ROOT, 'node_modules', 'lefthook'),
    path.join(targetModules, 'lefthook'),
    'dir',
  );
  fs.symlinkSync(LEFTHOOK_BIN_DIR, path.join(targetModules, '.bin'), 'dir');
}

describe('install-lefthook worktree-local installer', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-lefthook-test-')));
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function createRepoWithWorktree(): { mainDir: string; linkedDir: string } {
    const mainDir = path.join(tempRoot, 'main');
    const linkedDir = path.join(tempRoot, 'linked');
    fs.mkdirSync(mainDir, { recursive: true });
    runGit(mainDir, ['init', '--initial-branch=main']);
    runGit(mainDir, ['config', 'user.name', 'Hook Tester']);
    runGit(mainDir, ['config', 'user.email', 'hooks@example.invalid']);
    runGit(mainDir, ['config', 'commit.gpgsign', 'false']);
    fs.writeFileSync(path.join(mainDir, 'lefthook.yml'), 'pre-commit:\n  jobs:\n    - name: noop\n      run: "true"\n');
    runGit(mainDir, ['add', 'lefthook.yml']);
    runGit(mainDir, ['commit', '-m', 'Initial commit']);
    runGit(mainDir, ['worktree', 'add', '-b', 'feature', linkedDir]);
    linkNodeModules(mainDir);
    linkNodeModules(linkedDir);
    return { mainDir, linkedDir };
  }

  it('migrates legacy .husky/_ config and isolates hooks to the current worktree', () => {
    const { mainDir, linkedDir } = createRepoWithWorktree();
    runGit(mainDir, ['config', '--local', 'core.hooksPath', '.husky/_']);

    const installRes = runInstaller(linkedDir);
    expect(installRes.status, installRes.stderr).toBe(0);

    const linkedGitDir = runGit(linkedDir, ['rev-parse', '--absolute-git-dir']);
    const expectedHooksPath = path.join(linkedGitDir, 'pc-hooks');

    expect(runGit(linkedDir, ['config', '--show-scope', '--get', 'core.hooksPath'])).toBe(
      `worktree\t${expectedHooksPath}`,
    );
    expect(fs.existsSync(path.join(expectedHooksPath, '.pc-lefthook-owned'))).toBe(true);
    expect(fs.existsSync(path.join(expectedHooksPath, 'pre-commit'))).toBe(true);

    // Sibling main worktree should no longer inherit the deleted .husky/_ path.
    const mainHooksCheck = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: mainDir,
      encoding: 'utf8',
    });
    expect(mainHooksCheck.status).toBe(1);
    expect(runGit(mainDir, ['config', '--get', 'extensions.worktreeConfig'])).toBe('true');
  });

  it('refuses to overwrite a non-Husky user-owned core.hooksPath without explicit override', () => {
    const { mainDir, linkedDir } = createRepoWithWorktree();
    const customHooks = path.join(tempRoot, 'custom-hooks');
    fs.mkdirSync(customHooks, { recursive: true });
    runGit(mainDir, ['config', '--local', 'core.hooksPath', customHooks]);

    const refused = runInstaller(linkedDir);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('refusing to replace user-owned core.hooksPath');

    const overridden = runInstaller(linkedDir, { PC_LEFTHOOK_ALLOW_HOOKS_PATH_OVERRIDE: '1' });
    expect(overridden.status, overridden.stderr).toBe(0);
    expect(runGit(linkedDir, ['config', '--local', '--get', 'core.hooksPath'])).toBe(customHooks);
    expect(runGit(linkedDir, ['config', '--worktree', '--get', 'core.hooksPath'])).toContain('pc-hooks');
  });

  it('no-ops cleanly when CI=true', () => {
    const { linkedDir } = createRepoWithWorktree();
    const res = runInstaller(linkedDir, { CI: 'true' });
    expect(res.status, res.stderr).toBe(0);
    const gitDir = runGit(linkedDir, ['rev-parse', '--absolute-git-dir']);
    expect(fs.existsSync(path.join(gitDir, 'pc-hooks'))).toBe(false);
  });
});
