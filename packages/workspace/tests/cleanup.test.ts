import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup } from '../src/cleanup.js';
import { resolvePath } from '../src/git.js';
import { mapCleanupResultToExternalReport, mapToCleanupRequest } from '../src/task-io.js';
import { CleanupCandidate, type VenvConfirmation, WorkspaceError } from '../src/types.js';

interface TestContext {
  tempDir: string;
  repoDir: string;
  originBare: string;
  cleanupEnv: () => void;
}

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf-8' });
  if (res.status !== 0) {
    throw new Error(`git command failed (${args.join(' ')}):\n${res.stderr || res.stdout}`);
  }
  return (res.stdout ?? '').trim();
}

interface SeedTemplate {
  templateDir: string;
  originBare: string;
  repoDir: string;
}

function createSeedTemplate(): SeedTemplate {
  const templateDir = resolvePath(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cleanup-tpl-')));
  const originBare = path.join(templateDir, 'origin.git');
  const repoDir = path.join(templateDir, 'repo');

  runGit(templateDir, 'init', '--bare', '--initial-branch=main', 'origin.git');
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, 'init', '--initial-branch=main');
  runGit(repoDir, 'config', 'user.name', 'Cleanup Tester');
  runGit(repoDir, 'config', 'user.email', 'cleanup@example.com');
  runGit(repoDir, 'config', 'commit.gpgsign', 'false');

  fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n', 'utf-8');
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Test Project\n', 'utf-8');
  runGit(repoDir, 'add', '.gitignore', 'README.md');
  runGit(repoDir, 'commit', '-m', 'Initial commit');
  runGit(repoDir, 'remote', 'add', 'origin', originBare);
  runGit(repoDir, 'push', '-u', 'origin', 'main');
  return { templateDir, originBare, repoDir };
}

function cloneFromTemplate(seed: SeedTemplate): TestContext {
  const rawTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-cleanup-test-'));
  const tempDir = resolvePath(rawTempDir);
  const originBare = path.join(tempDir, 'origin.git');
  const repoDir = path.join(tempDir, 'repo');

  fs.cpSync(seed.originBare, originBare, { recursive: true });
  fs.cpSync(seed.repoDir, repoDir, { recursive: true });
  const gitCfgPath = path.join(repoDir, '.git', 'config');
  fs.writeFileSync(gitCfgPath, fs.readFileSync(gitCfgPath, 'utf8').replaceAll(seed.originBare, originBare));

  const cleanupEnv = () => {
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup error
    }
  };

  return { tempDir, repoDir, originBare, cleanupEnv };
}

describe('Workspace Cleanup (cleanup)', () => {
  let seed: SeedTemplate;
  let ctx: TestContext;

  beforeAll(() => {
    seed = createSeedTemplate();
  });

  afterAll(() => {
    fs.rmSync(seed.templateDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    ctx = cloneFromTemplate(seed);
  });

  afterEach(() => {
    ctx.cleanupEnv();
  });

  it.each(['accepted', 'changed', 'remote exists', 'owned remote'] as const)(
    'cleans only evidenced zero-diff resources (%s)',
    (scenario) => {
      const branch = 'issue-194';
      const worktree = path.join(ctx.tempDir, branch);
      runGit(ctx.repoDir, 'worktree', 'add', '-b', branch, worktree);
      if (scenario === 'changed') {
        fs.writeFileSync(path.join(worktree, 'README.md'), 'unintegrated work');
        runGit(worktree, 'commit', '-am', 'Independent feature change');
      }
      const commit = runGit(worktree, 'rev-parse', 'HEAD');
      // Fetching and pushing can target different repositories in a fork checkout.
      const fork = path.join(ctx.tempDir, 'fork.git');
      runGit(ctx.repoDir, 'init', '--bare', fork);
      runGit(ctx.repoDir, 'remote', 'add', 'delivery', ctx.originBare);
      runGit(ctx.repoDir, 'remote', 'set-url', '--push', 'delivery', fork);
      if (scenario === 'remote exists' || scenario === 'owned remote') runGit(worktree, 'push', 'delivery', branch);

      // A concurrent upstream change does not introduce a feature-side PR diff.
      fs.writeFileSync(path.join(ctx.repoDir, 'upstream'), 'new base content');
      runGit(ctx.repoDir, 'add', 'upstream');
      runGit(ctx.repoDir, 'commit', '-m', 'Advance delivery base');
      runGit(ctx.repoDir, 'push', 'origin', 'main');
      const base = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
      const { request } = mapToCleanupRequest({
        task: { root_issue_id: '190' },
        inputs: { parameters: { candidates: [{
          kind: 'task_branch', branch, worktree, commit,
          delivery_target: 'owner/project', push_remote: 'delivery', no_change_base: base, consumers_finished: true,
          ownership_evidence: {
            root_issue_id: '190', issue: '194', source: 'accepted work receipt',
            pushed_repository: scenario === 'owned remote' ? 'worker/fork' : undefined,
          },
        }] } },
      }, { repoDir: ctx.repoDir });

      const result = cleanup(request, { ghRunner(args) {
        if (args[0] !== 'repo') throw new Error('No PR exists for this task');
        return JSON.stringify({ nameWithOwner: args[2] === fork ? 'worker/fork' : 'owner/project', defaultBranchRef: { name: 'main' } });
      } });
      const accepted = scenario === 'accepted' || scenario === 'owned remote';
      expect(result.outcome).toBe(accepted ? 'cleaned' : 'incomplete');
      expect(fs.existsSync(worktree)).toBe(!accepted);
      expect(runGit(ctx.repoDir, 'branch', '--list', branch).includes(branch)).toBe(!accepted);
      expect(runGit(ctx.repoDir, 'ls-remote', '--refs', fork, `refs/heads/${branch}`).includes(commit))
        .toBe(scenario === 'remote exists');
    },
  );

  it('should successfully clean delivered task branch, worktree, and remote branch', () => {
    const startTime = Date.now();

    // 1. Create task branch and commit
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-42');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-42.txt'), 'content 42\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-42.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 42 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-42');

    // 2. Create worktree for issue-42
    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-42');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-42');

    expect(fs.existsSync(worktreeDir)).toBe(true);

    // 3. Simulate PR merge into main on origin
    runGit(ctx.repoDir, 'merge', '--no-ff', 'issue-42', '-m', 'Merge PR #42');
    const mergeCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    // 4. Mock GitHub CLI runner
    const ghRunner = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          state: 'MERGED',
          headRefName: 'issue-42',
          headRefOid: taskCommit,
          baseRefName: 'main',
          mergeCommit: { oid: mergeCommit },
          headRepository: { name: 'test-repo' },
          headRepositoryOwner: { login: 'owner' },
        });
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return JSON.stringify({
          nameWithOwner: 'owner/test-repo',
          defaultBranchRef: { name: 'main' },
        });
      }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    };

    const receiptPath = path.join(ctx.tempDir, 'receipt.json');
    fs.writeFileSync(receiptPath, '{}', 'utf-8');

    // 5. Execute cleanup
    const result = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '42',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-42',
            commit: taskCommit,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 42,
            created: true,
            consumersFinished: true,
          },
        ],
        protectedPaths: [receiptPath],
      },
      { ghRunner },
    );

    expect(result.outcome).toBe('cleaned');
    expect(result.candidates).toHaveLength(1);

    const candRes = result.candidates[0];
    expect(candRes.worktree?.status).toBe('removed');
    expect(candRes.remoteBranch?.status).toBe('removed');
    expect(candRes.localBranch?.status).toBe('removed');

    // Verify disk and git states
    expect(fs.existsSync(worktreeDir)).toBe(false);

    const worktreeList = runGit(ctx.repoDir, 'worktree', 'list', '--porcelain');
    expect(worktreeList).not.toContain(worktreeDir);

    const localBranchCheck = spawnSync('git', ['show-ref', '--verify', 'refs/heads/issue-42'], {
      cwd: ctx.repoDir,
    });
    expect(localBranchCheck.status).not.toBe(0);

    const remoteBranchCheck = runGit(ctx.repoDir, 'ls-remote', '--refs', 'origin', 'refs/heads/issue-42');
    expect(remoteBranchCheck).toBe('');

    expect(Date.now() - startTime).toBeLessThan(10000);
  });

  it('should be idempotent and report already_absent when re-running on deleted resources', () => {
    // 1. Create and merge task branch
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-43');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-43.txt'), 'content 43\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-43.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 43 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-43');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-43');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-43');

    runGit(ctx.repoDir, 'merge', '--no-ff', 'issue-43', '-m', 'Merge PR #43');
    const mergeCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const ghRunner = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          state: 'MERGED',
          headRefName: 'issue-43',
          headRefOid: taskCommit,
          baseRefName: 'main',
          mergeCommit: { oid: mergeCommit },
          headRepository: { name: 'test-repo' },
          headRepositoryOwner: { login: 'owner' },
        });
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return JSON.stringify({
          nameWithOwner: 'owner/test-repo',
          defaultBranchRef: { name: 'main' },
        });
      }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    };

    const request = {
      sourceCheckout: ctx.repoDir,
      rootIssueId: '43',
      candidates: [
        {
          kind: 'task_branch' as const,
          worktree: worktreeDir,
          branch: 'issue-43',
          commit: taskCommit,
          baseBranch: 'main',
          deliveryTarget: 'owner/test-repo',
          baseRemote: 'origin',
          pushRemote: 'origin',
          pr: 43,
          created: true,
          consumersFinished: true,
        },
      ],
      protectedPaths: [],
    };

    // First cleanup run
    const result1 = cleanup(request, { ghRunner });
    expect(result1.outcome).toBe('cleaned');
    expect(result1.candidates[0].worktree?.status).toBe('removed');
    expect(result1.candidates[0].remoteBranch?.status).toBe('removed');
    expect(result1.candidates[0].localBranch?.status).toBe('removed');

    // Second cleanup run (idempotent)
    const result2 = cleanup(request, { ghRunner });
    expect(result2.outcome).toBe('cleaned');
    expect(result2.candidates[0].worktree?.status).toBe('already_absent');
    expect(result2.candidates[0].remoteBranch?.status).toBe('already_absent');
    expect(result2.candidates[0].localBranch?.status).toBe('already_absent');
  });

  it('should retain dirty worktree with untracked or ignored files and report incomplete', () => {
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-44');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-44.txt'), 'content 44\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-44.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 44 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-44');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-44');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-44');

    runGit(ctx.repoDir, 'merge', '--no-ff', 'issue-44', '-m', 'Merge PR #44');
    const mergeCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    // Introduce an uncommitted untracked file into worktree
    fs.writeFileSync(path.join(worktreeDir, 'untracked.txt'), 'uncommitted changes', 'utf-8');

    const ghRunner = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          state: 'MERGED',
          headRefName: 'issue-44',
          headRefOid: taskCommit,
          baseRefName: 'main',
          mergeCommit: { oid: mergeCommit },
          headRepository: { name: 'test-repo' },
          headRepositoryOwner: { login: 'owner' },
        });
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return JSON.stringify({
          nameWithOwner: 'owner/test-repo',
          defaultBranchRef: { name: 'main' },
        });
      }
      throw new Error(`Unexpected gh: ${args.join(' ')}`);
    };

    const result = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '44',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-44',
            commit: taskCommit,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 44,
            created: true,
            consumersFinished: true,
          },
        ],
        protectedPaths: [],
      },
      { ghRunner },
    );

    expect(result.outcome).toBe('incomplete');
    expect(result.candidates[0].worktree?.status).toBe('retained');
    expect(result.candidates[0].worktree?.reasonCode).toBe('DIRTY_WORKTREE');
    expect(result.candidates[0].remoteBranch?.status).toBe('retained');
    expect(result.candidates[0].localBranch?.status).toBe('retained');

    // Ensure worktree is preserved on disk
    expect(fs.existsSync(worktreeDir)).toBe(true);
  });

  it('should retain locked worktree and report incomplete', () => {
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-45');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-45.txt'), 'content 45\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-45.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 45 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-45');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-45');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-45');

    // Lock the worktree
    runGit(ctx.repoDir, 'worktree', 'lock', worktreeDir, '--reason', 'Active testing');

    const result = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '45',
      candidates: [
        {
          kind: 'task_branch',
          worktree: worktreeDir,
          branch: 'issue-45',
          commit: taskCommit,
          baseBranch: 'main',
          deliveryTarget: 'owner/test-repo',
          pr: 45,
          created: true,
          consumersFinished: true,
        },
      ],
      protectedPaths: [],
    });

    expect(result.outcome).toBe('incomplete');
    expect(result.candidates[0].worktree?.status).toBe('retained');
    expect(result.candidates[0].worktree?.reasonCode).toBe('LOCKED_WORKTREE');
  });

  it('should retain resources when ownership or consumer finished verification fails', () => {
    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-46');
    const fakeCommit = '0123456789abcdef0123456789abcdef01234567';

    // 1. created=false and no valid historical ownership
    const res1 = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '46',
      candidates: [
        {
          kind: 'task_branch',
          worktree: worktreeDir,
          branch: 'issue-46',
          commit: fakeCommit,
          created: false,
          consumersFinished: true,
        },
      ],
      protectedPaths: [],
    });

    expect(res1.outcome).toBe('incomplete');
    expect(res1.candidates[0].worktree?.status).toBe('retained');
    expect(res1.candidates[0].worktree?.reasonCode).toBe('OWNERSHIP_UNVERIFIED');

    // 2. consumersFinished=false
    const res2 = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '46',
      candidates: [
        {
          kind: 'task_branch',
          worktree: worktreeDir,
          branch: 'issue-46',
          commit: fakeCommit,
          created: true,
          consumersFinished: false,
        },
      ],
      protectedPaths: [],
    });

    expect(res2.outcome).toBe('incomplete');
    expect(res2.candidates[0].worktree?.status).toBe('retained');
    expect(res2.candidates[0].worktree?.reasonCode).toBe('CONSUMERS_NOT_FINISHED');

    // 3. valid historical ownership evidence
    const res3 = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '46',
      candidates: [
        {
          kind: 'task_branch',
          worktree: worktreeDir,
          branch: 'issue-46',
          commit: fakeCommit,
          created: false,
          ownershipEvidence: {
            issue: 46,
            source: 'test',
            root_issue_id: '46',
          },
          consumersFinished: true,
        },
      ],
      protectedPaths: [],
    });

    // Ownership check passes, so it proceeds to next checks (e.g. unregistered directory or path check)
    expect(res3.candidates[0].worktree?.reasonCode).not.toBe('OWNERSHIP_UNVERIFIED');
  });

  it('should protect sourceCheckout, primaryCheckout, and protectedPaths', () => {
    const fakeCommit = '0123456789abcdef0123456789abcdef01234567';
    const receiptDir = path.join(ctx.tempDir, 'receipts');
    fs.mkdirSync(receiptDir, { recursive: true });
    const receiptFile = path.join(receiptDir, 'cleanup-receipt.json');
    fs.writeFileSync(receiptFile, '{}', 'utf-8');

    // 1. Try to delete source checkout
    const resSource = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '47',
      candidates: [
        {
          kind: 'task_branch',
          worktree: ctx.repoDir,
          branch: 'issue-47',
          commit: fakeCommit,
          created: true,
          consumersFinished: true,
        },
      ],
      protectedPaths: [receiptFile],
    });

    expect(resSource.outcome).toBe('incomplete');
    expect(resSource.candidates[0].worktree?.status).toBe('retained');
    expect(resSource.candidates[0].worktree?.reasonCode).toBe('PROTECTED_RESOURCE');

    // 2. Try to delete directory overlapping protected path
    const resProtected = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '47',
      candidates: [
        {
          kind: 'task_branch',
          worktree: receiptDir,
          branch: 'issue-47',
          commit: fakeCommit,
          created: true,
          consumersFinished: true,
        },
      ],
      protectedPaths: [receiptFile],
    });

    expect(resProtected.outcome).toBe('incomplete');
    expect(resProtected.candidates[0].worktree?.status).toBe('retained');
    expect(resProtected.candidates[0].worktree?.reasonCode).toBe('PROTECTED_RESOURCE');
  });

  it('should clean detached worktrees when verificationCompleted is confirmed', () => {
    const initialCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    const detachedDir = path.join(ctx.tempDir, 'worktrees', 'detached-1');

    runGit(ctx.repoDir, 'worktree', 'add', '--detach', detachedDir, initialCommit);
    expect(fs.existsSync(detachedDir)).toBe(true);

    // 1. Without verificationCompleted -> retained
    const res1 = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '48',
      candidates: [
        {
          kind: 'detached',
          worktree: detachedDir,
          commit: initialCommit,
          ownershipEvidence: {
            issue: 48,
            source: 'test',
            root_issue_id: '48',
          },
          consumersFinished: true,
          verificationCompleted: false,
        },
      ],
      protectedPaths: [],
    });

    expect(res1.outcome).toBe('incomplete');
    expect(res1.candidates[0].worktree?.status).toBe('retained');
    expect(res1.candidates[0].worktree?.reasonCode).toBe('VERIFICATION_NOT_COMPLETED');
    expect(fs.existsSync(detachedDir)).toBe(true);

    // 2. With verificationCompleted -> removed
    const res2 = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '48',
      candidates: [
        {
          kind: 'detached',
          worktree: detachedDir,
          commit: initialCommit,
          ownershipEvidence: {
            issue: 48,
            source: 'test',
            root_issue_id: '48',
          },
          consumersFinished: true,
          verificationCompleted: true,
        },
      ],
      protectedPaths: [],
    });

    expect(res2.outcome).toBe('cleaned');
    expect(res2.candidates[0].worktree?.status).toBe('removed');
    expect(res2.candidates[0].localBranch).toBeUndefined();
    expect(res2.candidates[0].remoteBranch).toBeUndefined();
    expect(fs.existsSync(detachedDir)).toBe(false);
  });

  it('should preserve partial progress when Candidate A succeeds and Candidate B is retained', () => {
    // Set up Candidate A
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-50');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-50.txt'), 'content 50\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-50.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 50 commit');
    const commitA = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-50');

    const worktreeA = path.join(ctx.tempDir, 'worktrees', 'issue-50');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeA, 'issue-50');

    runGit(ctx.repoDir, 'merge', '--no-ff', 'issue-50', '-m', 'Merge PR #50');
    const mergeCommitA = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    // Set up Candidate B with dirty worktree
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-51');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-51.txt'), 'content 51\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-51.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 51 commit');
    const commitB = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-51');

    const worktreeB = path.join(ctx.tempDir, 'worktrees', 'issue-51');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeB, 'issue-51');

    // Make worktree B dirty
    fs.writeFileSync(path.join(worktreeB, 'uncommitted.txt'), 'dirty\n', 'utf-8');

    const ghRunner = (args: string[]) => {
      const prId = args[2];
      if (prId === '50') {
        return JSON.stringify({
          state: 'MERGED',
          headRefName: 'issue-50',
          headRefOid: commitA,
          baseRefName: 'main',
          mergeCommit: { oid: mergeCommitA },
          headRepository: { name: 'test-repo' },
          headRepositoryOwner: { login: 'owner' },
        });
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return JSON.stringify({
          nameWithOwner: 'owner/test-repo',
          defaultBranchRef: { name: 'main' },
        });
      }
      throw new Error(`Unexpected call for PR ${prId}`);
    };

    const result = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '50',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeA,
            branch: 'issue-50',
            commit: commitA,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 50,
            created: true,
            consumersFinished: true,
          },
          {
            kind: 'task_branch',
            worktree: worktreeB,
            branch: 'issue-51',
            commit: commitB,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 51,
            created: true,
            consumersFinished: true,
          },
        ],
        protectedPaths: [],
      },
      { ghRunner },
    );

    expect(result.outcome).toBe('incomplete');
    expect(result.candidates).toHaveLength(2);

    // Candidate A successfully removed!
    const candA = result.candidates[0];
    expect(candA.worktree?.status).toBe('removed');
    expect(candA.remoteBranch?.status).toBe('removed');
    expect(candA.localBranch?.status).toBe('removed');
    expect(fs.existsSync(worktreeA)).toBe(false);

    // Candidate B retained!
    const candB = result.candidates[1];
    expect(candB.worktree?.status).toBe('retained');
    expect(candB.worktree?.reasonCode).toBe('DIRTY_WORKTREE');
    expect(fs.existsSync(worktreeB)).toBe(true);
  });

  it('should validate request inputs and throw WorkspaceError on invalid root options', () => {
    // 1. Missing sourceCheckout
    expect(() =>
      cleanup({
        sourceCheckout: '',
        rootIssueId: '99',
        candidates: [],
        protectedPaths: [],
      }),
    ).toThrow(WorkspaceError);

    // 2. Non-existent sourceCheckout
    expect(() =>
      cleanup({
        sourceCheckout: path.join(ctx.tempDir, 'non-existent'),
        rootIssueId: '99',
        candidates: [],
        protectedPaths: [],
      }),
    ).toThrow(WorkspaceError);

    // 3. Missing rootIssueId
    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '',
        candidates: [],
        protectedPaths: [],
      }),
    ).toThrow(WorkspaceError);

    // 4. Non-array candidates
    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '99',
        candidates: null as unknown as [],
        protectedPaths: [],
      }),
    ).toThrow(WorkspaceError);
  });

  it('should strictly validate candidate kind and boolean flags upfront before side effects', () => {
    // 1. Candidate missing explicit kind
    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '99',
        candidates: [
          {
            branch: 'issue-99',
            created: true,
          } as unknown as CleanupCandidate,
        ],
        protectedPaths: [],
      }),
    ).toThrow(/must have explicit kind 'task_branch' or 'detached'/);

    // 2. Candidate with invalid kind
    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '99',
        candidates: [
          {
            kind: 'invalid_kind' as unknown as 'task_branch',
            branch: 'issue-99',
          },
        ],
        protectedPaths: [],
      }),
    ).toThrow(/must have explicit kind 'task_branch' or 'detached'/);

    // 3. Candidate with non-boolean flag (string "false")
    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '99',
        candidates: [
          {
            kind: 'task_branch',
            branch: 'issue-99',
            created: 'false' as unknown as boolean,
          },
        ],
        protectedPaths: [],
      }),
    ).toThrow(/must be a boolean or omitted/);

    // 4. Preflight validation aborts before side effects when later candidate is malformed
    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-99');
    fs.mkdirSync(worktreeDir, { recursive: true });

    expect(() =>
      cleanup({
        sourceCheckout: ctx.repoDir,
        rootIssueId: '99',
        candidates: [
          // Candidate A is valid
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-99',
            commit: '0123456789abcdef0123456789abcdef01234567',
            created: true,
            consumersFinished: true,
          },
          // Candidate B is missing kind
          {
            branch: 'issue-100',
          } as unknown as CleanupCandidate,
        ],
        protectedPaths: [],
      }),
    ).toThrow(WorkspaceError);

    // Verify candidate A worktree directory is untouched because validation aborted upfront
    expect(fs.existsSync(worktreeDir)).toBe(true);
  });

  it('should mark outcome incomplete when unresolved inventory is present', () => {
    const result = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '99',
      candidates: [],
      unresolved: ['stale-worktree-outside-scope'],
      protectedPaths: [],
    });

    expect(result.outcome).toBe('incomplete');
    expect(result.unresolved).toEqual(['stale-worktree-outside-scope']);
  });

  it('auto-cleans caches and unlinks shared paths while retaining a worktree with user-private contents', () => {
    fs.writeFileSync(
      path.join(ctx.repoDir, '.gitignore'),
      '.paper-craft/\n.venv\n.venv/\n.pytest_cache/\n__pycache__/\n*.pyc\n.snakemake/\n.custom_cache/\n.DS_Store\n/_ignore/\n',
      'utf-8',
    );
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Add ignore patterns');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const primaryPython = path.join(ctx.repoDir, '.venv', 'bin', 'python3');
    fs.mkdirSync(path.dirname(primaryPython), { recursive: true });
    fs.writeFileSync(primaryPython, '#!/bin/sh\n', 'utf-8');
    const primaryIgnoreDoc = path.join(ctx.repoDir, '_ignore', 'proposal.md');
    fs.mkdirSync(path.dirname(primaryIgnoreDoc), { recursive: true });
    fs.writeFileSync(primaryIgnoreDoc, '# keep primary _ignore\n', 'utf-8');

    const configDir = path.join(ctx.repoDir, '.paper-craft');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'workspace-config.json'),
      JSON.stringify(
        {
          schema_version: '1.0',
          delivery_target: 'owner/test-repo',
          base_remote: 'origin',
          push_remote: 'origin',
          base_branch: 'main',
          worktree_container: '../worktrees',
          shared_paths: ['.venv'],
          cleanable_ignored: ['.custom_cache', '_ignore'],
        },
        null,
        2,
      ),
      'utf-8',
    );

    runGit(ctx.repoDir, 'checkout', '-b', 'issue-70');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-70.txt'), 'task 70\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-70.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 70');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-70');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-70');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-70');
    fs.symlinkSync(path.join(ctx.repoDir, '.venv'), path.join(worktreeDir, '.venv'));
    fs.mkdirSync(path.join(worktreeDir, '.pytest_cache', 'v'), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, '.pytest_cache', 'v', 'lastfailed'), '{}', 'utf-8');
    fs.mkdirSync(path.join(worktreeDir, 'src', '__pycache__'), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, 'src', '__pycache__', 'mod.pyc'), 'pyc', 'utf-8');
    fs.writeFileSync(path.join(worktreeDir, '.DS_Store'), 'finder', 'utf-8');
    fs.writeFileSync(path.join(worktreeDir, 'src', '.DS_Store'), 'finder', 'utf-8');
    fs.mkdirSync(path.join(worktreeDir, '.snakemake', 'metadata'), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, '.snakemake', 'metadata', 'm'), 'meta', 'utf-8');
    fs.mkdirSync(path.join(worktreeDir, '.custom_cache'), { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, '.custom_cache', 'c.bin'), 'cache', 'utf-8');

    runGit(ctx.repoDir, 'merge', '--no-ff', 'issue-70', '-m', 'Merge PR #70');
    const mergeCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const detachedDir = path.join(ctx.tempDir, 'worktrees', 'verify-70');
    runGit(ctx.repoDir, 'worktree', 'add', '--detach', detachedDir, mergeCommit);
    fs.symlinkSync(path.join(ctx.repoDir, '.venv'), path.join(detachedDir, '.venv'));
    fs.mkdirSync(path.join(detachedDir, '.pytest_cache'), { recursive: true });
    fs.writeFileSync(path.join(detachedDir, '.pytest_cache', 'README.md'), 'cache', 'utf-8');
    fs.mkdirSync(path.join(detachedDir, '_ignore'), { recursive: true });
    const detachedPrivateFile = path.join(detachedDir, '_ignore', 'audit.md');
    fs.writeFileSync(detachedPrivateFile, '# audit\n', 'utf-8');

    const ghRunner = (args: string[]) => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return JSON.stringify({
          state: 'MERGED',
          headRefName: 'issue-70',
          headRefOid: taskCommit,
          baseRefName: 'main',
          mergeCommit: { oid: mergeCommit },
          headRepository: { name: 'test-repo' },
          headRepositoryOwner: { login: 'owner' },
        });
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        return JSON.stringify({
          nameWithOwner: 'owner/test-repo',
          defaultBranchRef: { name: 'main' },
        });
      }
      throw new Error(`Unexpected gh: ${args.join(' ')}`);
    };

    const result = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '70',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-70',
            commit: taskCommit,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 70,
            created: true,
            consumersFinished: true,
          },
          {
            kind: 'detached',
            worktree: detachedDir,
            commit: mergeCommit,
            ownershipEvidence: { rootIssueId: '70', issue: '70', source: 'verify-receipt' },
            consumersFinished: true,
            verificationCompleted: true,
          },
        ],
        protectedPaths: [],
      },
      { ghRunner },
    );

    expect(result.outcome).toBe('incomplete');
    expect(fs.existsSync(worktreeDir)).toBe(false);
    expect(fs.readFileSync(detachedPrivateFile, 'utf8')).toBe('# audit\n');
    expect(JSON.stringify(result)).not.toContain('audit.md');
    // Primary checkout's .venv target and _ignore/ must remain untouched
    expect(fs.existsSync(primaryPython)).toBe(true);
    expect(fs.existsSync(primaryIgnoreDoc)).toBe(true);
  });

  it('retains worktree and preserves caches when protected ignored files exist or PR is unmerged', () => {
    fs.writeFileSync(
      path.join(ctx.repoDir, '.gitignore'),
      '.paper-craft/\n.pytest_cache/\nresults/\n.venv\n.venv/\n',
      'utf-8',
    );
    runGit(ctx.repoDir, 'add', '.gitignore');
    runGit(ctx.repoDir, 'commit', '-m', 'Add ignore rules');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    const configDir = path.join(ctx.repoDir, '.paper-craft');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'workspace-config.json'),
      JSON.stringify(
        {
          schema_version: '1.0',
          delivery_target: 'owner/test-repo',
          base_remote: 'origin',
          push_remote: 'origin',
          base_branch: 'main',
          worktree_container: '../worktrees',
          protected_ignored: ['.pytest_cache/keep.txt'],
        },
        null,
        2,
      ),
      'utf-8',
    );

    runGit(ctx.repoDir, 'checkout', '-b', 'issue-71');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-71.txt'), 'task 71\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-71.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 71');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-71');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-71');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-71');

    // Mix of cleanable cache, protected_ignored, real .venv, and results/
    const cacheFile = path.join(worktreeDir, '.pytest_cache', 'tmp.txt');
    const keepFile = path.join(worktreeDir, '.pytest_cache', 'keep.txt');
    const resultsFile = path.join(worktreeDir, 'results', 'out.csv');
    const realVenvFile = path.join(worktreeDir, '.venv', 'pyvenv.cfg');
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.mkdirSync(path.dirname(resultsFile), { recursive: true });
    fs.mkdirSync(path.dirname(realVenvFile), { recursive: true });
    fs.writeFileSync(cacheFile, 'tmp', 'utf-8');
    fs.writeFileSync(keepFile, 'keep', 'utf-8');
    fs.writeFileSync(resultsFile, 'a,b\n1,2\n', 'utf-8');
    fs.writeFileSync(realVenvFile, 'home = /usr/bin', 'utf-8');

    const ghRunnerOpen = () =>
      JSON.stringify({
        state: 'OPEN',
        headRefName: 'issue-71',
        headRefOid: taskCommit,
        baseRefName: 'main',
        headRepository: { name: 'test-repo' },
        headRepositoryOwner: { login: 'owner' },
      });

    const resDirty = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '71',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-71',
            commit: taskCommit,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 71,
            created: true,
            consumersFinished: true,
          },
        ],
        protectedPaths: [],
      },
      { ghRunner: ghRunnerOpen },
    );

    expect(resDirty.outcome).toBe('incomplete');
    expect(resDirty.candidates[0].worktree?.reasonCode).toBe('DIRTY_WORKTREE');
    expect(resDirty.candidates[0].worktree?.reason).toContain('.pytest_cache/keep.txt');
    // Zero partial deletions occurred
    expect(fs.existsSync(cacheFile)).toBe(true);
    expect(fs.existsSync(keepFile)).toBe(true);
    expect(fs.existsSync(resultsFile)).toBe(true);
    expect(fs.existsSync(realVenvFile)).toBe(true);

    // Even with only safe cache remaining, an OPEN PR must NOT delete the cache
    fs.rmSync(keepFile);
    fs.rmSync(path.join(worktreeDir, 'results'), { recursive: true, force: true });
    fs.rmSync(path.join(worktreeDir, '.venv'), { recursive: true, force: true });

    const resUnmerged = cleanup(
      {
        sourceCheckout: ctx.repoDir,
        rootIssueId: '71',
        candidates: [
          {
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-71',
            commit: taskCommit,
            baseBranch: 'main',
            deliveryTarget: 'owner/test-repo',
            baseRemote: 'origin',
            pushRemote: 'origin',
            pr: 71,
            created: true,
            consumersFinished: true,
          },
        ],
        protectedPaths: [],
      },
      { ghRunner: ghRunnerOpen },
    );
    expect(resUnmerged.outcome).toBe('incomplete');
    expect(resUnmerged.candidates[0].remoteBranch?.reasonCode).toBe('PR_VERIFICATION_FAILED');
    expect(fs.existsSync(cacheFile)).toBe(true);
  });
  function detachedPreservationFixture(): {
    worktree: string;
    run: (confirmation?: VenvConfirmation) => ReturnType<typeof cleanup>;
  } {
    const worktree = path.join(ctx.tempDir, 'verify');
    runGit(ctx.repoDir, 'worktree', 'add', '--detach', worktree);
    const candidate = {
      kind: 'detached',
      worktree,
      commit: runGit(worktree, 'rev-parse', 'HEAD'),
      ownership_evidence: { root_issue_id: '72', issue: '72', source: 'verify-receipt' },
      consumers_finished: true,
      verification_completed: true,
    };
    return {
      worktree,
      run: (venvConfirmation) => cleanup(mapToCleanupRequest({
        task: { root_issue_id: '72' },
        inputs: { parameters: { candidates: [{
          ...candidate,
          ...(venvConfirmation ? { venv_confirmation: venvConfirmation } : {}),
        }] } },
      }, { repoDir: ctx.repoDir }).request),
    };
  }

  function writeAt(root: string, relative: string, content: string): void {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  it('retains both outputs on conflict and merges durable results across an idempotent retry', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(ctx.repoDir, '.paper-craft/workspace-config.json', JSON.stringify({
      schema_version: '1.0',
      preserve_paths: ['custom/output'],
      shared_paths: ['processed/shared'],
      cleanable_ignored: ['results/', 'logs/'],
      protected_ignored: ['research-state'],
    }));
    writeAt(ctx.repoDir, '.git/info/exclude', 'results/\nlogs/\nresearch-state/\n.pytest_cache/\n');
    writeAt(worktree, 'results/a.csv', 'new result');
    writeAt(ctx.repoDir, 'results/a.csv', 'existing result');
    writeAt(worktree, 'processed/data', 'input');
    writeAt(ctx.repoDir, 'processed/shared/source', 'primary data');
    fs.symlinkSync(path.join(ctx.repoDir, 'processed/shared'), path.join(worktree, 'processed/shared'));
    writeAt(worktree, 'logs/run.log', 'log');
    writeAt(worktree, 'research-state/notes.md', 'notes');
    writeAt(worktree, 'custom/output/trace', 'trace');
    writeAt(worktree, '.pytest_cache/data', 'cache');

    expect(run().candidates[0].worktree?.reason).toContain('results/a.csv');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'results/a.csv'), 'utf8')).toBe('existing result');
    expect(fs.readFileSync(path.join(worktree, 'results/a.csv'), 'utf8')).toBe('new result');
    expect(fs.existsSync(path.join(worktree, '.pytest_cache/data'))).toBe(true);
    expect(fs.existsSync(path.join(ctx.repoDir, 'processed/data'))).toBe(false);

    writeAt(ctx.repoDir, 'results/a.csv', 'new result');
    expect(run()).toMatchObject({ outcome: 'cleaned', candidates: [{
      worktree: { status: 'removed' }, preservation: { destination: ctx.repoDir, count: 5 },
    }] });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.readFileSync(path.join(ctx.repoDir, 'results/a.csv'), 'utf8')).toBe('new result');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'processed/data'), 'utf8')).toBe('input');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'processed/shared/source'), 'utf8')).toBe('primary data');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'logs/run.log'), 'utf8')).toBe('log');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'research-state/notes.md'), 'utf8')).toBe('notes');
    expect(fs.readFileSync(path.join(ctx.repoDir, 'custom/output/trace'), 'utf8')).toBe('trace');
    expect(run().candidates[0].worktree?.status).toBe('already_absent');
  });

  it('preserves a real environment as a unit and retains the source when a symlink still depends on it', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(worktree, '.venv/pyvenv.cfg', 'home = /usr/bin\n');
    writeAt(worktree, '.venv/bin/entrypoint', `#!${worktree}/.venv/bin/python\n`);
    fs.symlinkSync(path.join(worktree, '.venv/bin/entrypoint'), path.join(worktree, '.venv/bin/python'));

    expect(run().candidates[0].worktree?.reason).toMatch(/still targets the source worktree/i);
    expect(fs.readlinkSync(path.join(ctx.repoDir, '.venv/bin/python')))
      .toBe(path.join(worktree, '.venv/bin/entrypoint'));
    expect(fs.readFileSync(path.join(ctx.repoDir, '.venv/bin/entrypoint'), 'utf8')).toContain(worktree);
    expect(fs.existsSync(path.join(worktree, '.venv/pyvenv.cfg'))).toBe(true);
    expect(run().outcome).toBe('incomplete');
  });

  it('requires matching usability evidence before clearing a relocatable real environment', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(worktree, '.venv/pyvenv.cfg', 'home = /usr/bin\n');
    writeAt(worktree, '.venv/lib/python3/site-packages/module.py', `# Built in ${worktree}\n`);
    fs.mkdirSync(path.join(worktree, '.venv/bin'));
    fs.symlinkSync('/bin/sh', path.join(worktree, '.venv/bin/python'));
    fs.symlinkSync('python', path.join(worktree, '.venv/bin/python3'));
    const pending = run();
    const reason = pending.candidates[0].worktree?.reason;
    expect(pending.outcome).toBe('incomplete');
    expect(reason).toContain('Confirm usability');
    expect(pending.candidates[0]).toMatchObject({
      preservation: { destination: ctx.repoDir, count: 1 },
      worktree: { reasonCode: 'VENV_CONFIRMATION_REQUIRED' },
    });
    expect(fs.existsSync(worktree)).toBe(true);
    const fingerprint = reason?.match(/fingerprint=([a-f0-9]{64})/)?.[1];
    expect(fingerprint).toBeDefined();
    const evidence = { destination: path.join(ctx.repoDir, '.venv'), fingerprint: fingerprint!, source: 'fixture verification receipt' };
    expect(run({ ...evidence, fingerprint: 'a'.repeat(64) }).outcome).toBe('incomplete');
    expect(run({ ...evidence, destination: path.join(worktree, '.venv') }).outcome).toBe('incomplete');
    expect(run(evidence).outcome).toBe('cleaned');
    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.readlinkSync(path.join(ctx.repoDir, '.venv/bin/python3'))).toBe('python');
    expect(fs.readFileSync(path.join(ctx.repoDir, '.venv/lib/python3/site-packages/module.py'), 'utf8'))
      .toBe(`# Built in ${worktree}\n`);
  });

  it('retains protected examples in bounded diagnostics and blocks unsafe destination traversal', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(ctx.repoDir, '.paper-craft/workspace-config.json', JSON.stringify({
      schema_version: '1.0',
      protected_ignored: ['results/private'],
    }));
    writeAt(ctx.repoDir, '.git/info/exclude', 'results/\n');
    writeAt(worktree, 'results/private/a', 'private');
    for (let index = 0; index < 20; index += 1) {
      writeAt(worktree, `unknown/${'a'.repeat(220)}-${index}`, 'unknown');
    }
    const reason = run().candidates[0].worktree?.reason;
    expect(reason).toContain('results/private/a');
    expect(reason).toContain('more');
    expect(Buffer.byteLength(reason ?? '')).toBeLessThanOrEqual(2048);
    fs.rmSync(path.join(worktree, 'unknown'), { recursive: true });
    fs.rmSync(path.join(worktree, 'results/private'), { recursive: true });
    fs.mkdirSync(path.join(ctx.tempDir, 'outside'));
    fs.symlinkSync(path.join(ctx.tempDir, 'outside'), path.join(ctx.repoDir, 'results'));
    writeAt(worktree, 'results/write.csv', 'important');
    expect(run().candidates[0].worktree?.reason).toContain('Unsafe parent');
    expect(fs.readdirSync(path.join(ctx.tempDir, 'outside'))).toEqual([]);
    expect(fs.existsSync(path.join(worktree, 'results/write.csv'))).toBe(true);
  });

  it('retains an output file that would occupy a tracked but locally absent destination directory', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(ctx.repoDir, 'results/folder/tracked', 'tracked');
    runGit(ctx.repoDir, 'add', 'results/folder/tracked');
    runGit(ctx.repoDir, 'commit', '-m', 'Track result fixture');
    fs.rmSync(path.join(ctx.repoDir, 'results/folder'), { recursive: true });
    writeAt(worktree, 'results/folder', 'important output');
    expect(run().candidates[0].worktree?.reason).toContain('Tracked destination results/folder');
    expect(fs.existsSync(path.join(ctx.repoDir, 'results/folder'))).toBe(false);
    expect(fs.readFileSync(path.join(worktree, 'results/folder'), 'utf8')).toBe('important output');
  });

  function withGitShim(script: string, run: () => void): void {
    const gitPath = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    const shim = path.join(ctx.tempDir, 'bin');
    fs.mkdirSync(shim);
    fs.writeFileSync(path.join(shim, 'git'), `#!/bin/sh
real_git="${gitPath}"
${script}
exec "$real_git" "$@"
`, { mode: 0o755 });
    const previousPath = process.env.PATH;
    process.env.PATH = `${shim}${path.delimiter}${previousPath ?? ''}`;
    try {
      run();
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  }

  it('retains the worktree on Git status overflow and reports separately inventoried protected paths', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(ctx.repoDir, '.paper-craft/workspace-config.json', JSON.stringify({
      schema_version: '1.0', protected_ignored: ['results/private'],
    }));
    writeAt(ctx.repoDir, '.git/info/exclude', 'results/\n');
    writeAt(worktree, 'results/private/a', 'private');
    writeAt(worktree, 'results/report.csv', 'durable output');
    // Answer the targeted status query with real Git while exercising
    // the buffer limit without creating tens of thousands of files.
    withGitShim(`
if [ "$#" -eq 8 ] && [ "$3" = "--porcelain=v1" ]; then
  exec "${process.execPath}" -e 'process.stdout.write(("?? unknown/other" + String.fromCharCode(0)).repeat(1100000))'
fi
`, () => {
      const reason = run().candidates[0].worktree?.reason;
      expect(reason).toContain('Git status inventory is incomplete');
      expect(reason).toContain('results/private/a');
      expect(Buffer.byteLength(reason ?? '')).toBeLessThanOrEqual(2048);
      expect(fs.existsSync(path.join(ctx.repoDir, 'results/report.csv'))).toBe(false);
      expect(fs.existsSync(path.join(worktree, 'results/report.csv'))).toBe(true);
    });
  });

  it('retains staged bytes after worktree removal when the verified destination disappears', () => {
    const { worktree, run } = detachedPreservationFixture();
    writeAt(worktree, 'results/report.csv', 'sole durable output');
    const primaryCopy = path.join(ctx.repoDir, 'results/report.csv');
    withGitShim(`
if [ "$1" = "worktree" ] && [ "$2" = "remove" ]; then
  "$real_git" "$@" || exit "$?"
  exec "${process.execPath}" -e 'require("node:fs").unlinkSync(process.argv[1])' "${primaryCopy}"
fi
`, () => {
      const response = run().candidates[0];
      expect(response.worktree?.reasonCode).toBe('STAGED_SOURCE_RETAINED');
      expect(response.preservation).toBeUndefined();
      expect(fs.existsSync(worktree)).toBe(false);
      expect(fs.existsSync(primaryCopy)).toBe(false);
      const stage = fs.readdirSync(ctx.tempDir).find((name) => name.startsWith('.pc-cleanup-'));
      expect(stage).toBeDefined();
      expect(fs.readFileSync(path.join(ctx.tempDir, stage!, 'results/report.csv'), 'utf8'))
        .toBe('sole durable output');
      expect(run().candidates[0].worktree?.reason).toContain(path.join(ctx.tempDir, stage!));
    });
  });

  it('cleans up a merged branch with verifiedMerge via pure Git even when ghRunner throws, and rejects invalid mergedCommit SHAs', () => {
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-201');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-201.txt'), 'content 201\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-201.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 201 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-201');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-201');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-201');

    runGit(ctx.repoDir, 'merge', '--squash', 'issue-201');
    runGit(ctx.repoDir, 'commit', '-m', 'Squash merge PR #201');
    const mergeCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', 'origin', 'main');

    expect(() =>
      mapToCleanupRequest({
        task: { root_issue_id: '201' },
        inputs: {
          parameters: {
            candidates: [{
              kind: 'task_branch',
              branch: 'issue-201',
              commit: taskCommit,
              verified_merge: { merged_commit: 'not-a-sha' },
              created: true,
              consumers_finished: true,
            }],
          },
        },
      }, { repoDir: ctx.repoDir }),
    ).toThrow(/valid full commit SHA/i);

    const { request } = mapToCleanupRequest({
      task: { root_issue_id: '201' },
      inputs: {
        parameters: {
          candidates: [{
            kind: 'task_branch',
            worktree: worktreeDir,
            branch: 'issue-201',
            commit: taskCommit,
            base_branch: 'main',
            delivery_target: 'owner/test-repo',
            base_remote: 'origin',
            push_remote: 'origin',
            verified_merge: {
              merged_commit: mergeCommit,
              head_repository: 'owner/test-repo',
            },
            created: true,
            consumers_finished: true,
          }],
        },
      },
    }, { repoDir: ctx.repoDir });

    const result = cleanup(request, {
      ghRunner: (args) => {
        throw new Error(`ghRunner must not be invoked when verifiedMerge is supplied: ${args.join(' ')}`);
      },
    });

    expect(result.outcome).toBe('cleaned');
    expect(result.candidates[0].worktree?.status).toBe('removed');
    expect(result.candidates[0].remoteBranch?.status).toBe('removed');
    expect(result.candidates[0].localBranch?.status).toBe('removed');
    expect(fs.existsSync(worktreeDir)).toBe(false);
    expect(runGit(ctx.repoDir, 'ls-remote', '--refs', 'origin', 'refs/heads/issue-201')).toBe('');
  });

  it('reconciles primary checkout under lock on cleaned outcome and keeps cleaned outcome when primary is dirty', () => {
    runGit(ctx.repoDir, 'checkout', '-b', 'issue-202');
    fs.writeFileSync(path.join(ctx.repoDir, 'issue-202.txt'), 'content 202\n', 'utf-8');
    runGit(ctx.repoDir, 'add', 'issue-202.txt');
    runGit(ctx.repoDir, 'commit', '-m', 'Task 202 commit');
    const taskCommit = runGit(ctx.repoDir, 'rev-parse', 'HEAD');
    runGit(ctx.repoDir, 'push', '-u', 'origin', 'issue-202');

    const worktreeDir = path.join(ctx.tempDir, 'worktrees', 'issue-202');
    runGit(ctx.repoDir, 'checkout', 'main');
    runGit(ctx.repoDir, 'worktree', 'add', worktreeDir, 'issue-202');

    // Merge on origin via a separate clone so primary checkout remains behind origin/main
    const mergerClone = path.join(ctx.tempDir, 'merger');
    runGit(ctx.tempDir, 'clone', ctx.originBare, mergerClone);
    runGit(mergerClone, 'config', 'user.name', 'Merger');
    runGit(mergerClone, 'config', 'user.email', 'merger@example.com');
    runGit(mergerClone, 'config', 'commit.gpgsign', 'false');
    runGit(mergerClone, 'merge', '--no-ff', 'origin/issue-202', '-m', 'Merge PR #202');
    const mergeCommit = runGit(mergerClone, 'rev-parse', 'HEAD');
    runGit(mergerClone, 'push', 'origin', 'main');

    const syncedResult = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '202',
      candidates: [
        {
          kind: 'task_branch',
          worktree: worktreeDir,
          branch: 'issue-202',
          commit: taskCommit,
          baseBranch: 'main',
          deliveryTarget: 'owner/test-repo',
          baseRemote: 'origin',
          pushRemote: 'origin',
          verifiedMerge: { mergedCommit: mergeCommit, headRepository: 'owner/test-repo' },
          created: true,
          consumersFinished: true,
        },
      ],
      protectedPaths: [],
      reconcilePrimary: {
        expectedRepository: 'owner/test-repo',
        baseRemote: 'origin',
        baseBranch: 'main',
        targetCommit: mergeCommit,
      },
    });

    expect(syncedResult.outcome).toBe('cleaned');
    expect(syncedResult.primaryCheckout).toEqual({
      status: 'synced',
      branch: 'main',
      commit: mergeCommit,
      targetCommit: mergeCommit,
    });
    expect(fs.readFileSync(path.join(ctx.repoDir, 'issue-202.txt'), 'utf-8')).toBe('content 202\n');
    expect(mapCleanupResultToExternalReport(syncedResult).primary_checkout).toEqual({
      status: 'synced',
      branch: 'main',
      commit: mergeCommit,
      target_commit: mergeCommit,
    });

    // Advance origin/main again while primary checkout has uncommitted changes -> cleaned + skipped
    fs.writeFileSync(path.join(mergerClone, 'later.txt'), 'later\n', 'utf-8');
    runGit(mergerClone, 'add', 'later.txt');
    runGit(mergerClone, 'commit', '-m', 'Later merge');
    const laterCommit = runGit(mergerClone, 'rev-parse', 'HEAD');
    runGit(mergerClone, 'push', 'origin', 'main');

    const detachedVerify = path.join(ctx.tempDir, 'worktrees', 'verify-202');
    runGit(ctx.repoDir, 'worktree', 'add', '--detach', detachedVerify, mergeCommit);
    fs.writeFileSync(path.join(ctx.repoDir, 'local-uncommitted.txt'), 'keep me\n', 'utf-8');

    const skippedResult = cleanup({
      sourceCheckout: ctx.repoDir,
      rootIssueId: '202',
      candidates: [
        {
          kind: 'detached',
          worktree: detachedVerify,
          commit: mergeCommit,
          ownershipEvidence: { rootIssueId: '202', issue: '202', source: 'verify-receipt' },
          consumersFinished: true,
          verificationCompleted: true,
        },
      ],
      protectedPaths: [],
      reconcilePrimary: {
        baseRemote: 'origin',
        baseBranch: 'main',
        targetCommit: laterCommit,
      },
    });

    expect(skippedResult.outcome).toBe('cleaned');
    expect(fs.existsSync(detachedVerify)).toBe(false);
    expect(skippedResult.primaryCheckout?.status).toBe('skipped');
    expect(skippedResult.primaryCheckout?.branch).toBe('main');
    expect(skippedResult.primaryCheckout?.commit).toBe(mergeCommit);
    expect(skippedResult.primaryCheckout?.targetCommit).toBe(laterCommit);
    expect(skippedResult.primaryCheckout?.reason).toContain('Uncommitted or untracked changes');
    expect(mapCleanupResultToExternalReport(skippedResult).primary_checkout?.status).toBe('skipped');
  });
});
