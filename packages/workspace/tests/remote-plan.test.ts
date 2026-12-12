import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeInProcessCli } from '../../../tests/support/in-process-cli.js';
import { runNonInteractiveCli } from '../src/config-cli.js';
import { matchesAnyPattern } from '../src/ignored-policy.js';
import {
  planRemoteRun,
  saveWorkspaceConfig,
  type ComputeConfig,
} from '../src/index.js';

describe('remote-plan lifecycle, manifest filtering, and allocate_script', () => {
  let tmpRoot: string;
  let repoDir: string;
  let skillPath: string;
  let remoteDurableRoot: string;
  const manifestPathsToClean: string[] = [];

  function git(cwd: string, ...args: string[]): string {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (res.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    }
    return (res.stdout ?? '').trim();
  }

  function runCli(args: string[]) {
    return executeInProcessCli(() => runNonInteractiveCli(args), { cwd: repoDir });
  }

  function baseConfig(compute?: ComputeConfig): Record<string, unknown> {
    return {
      schema_version: '1.0',
      delivery_target: 'acme/project',
      base_remote: 'origin',
      push_remote: 'origin',
      base_branch: 'main',
      worktree_container: '../worktrees',
      workflow: 'default',
      delivery_attempts_max: 3,
      replans_max: 2,
      shared_paths: ['.venv', 'data/raw'],
      output_paths: ['results'],
      cleanable_ignored: ['local/smoke'],
      ...(compute ? { compute } : {}),
    };
  }

  beforeEach(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-remote-plan-test-')));
    const skillDir = path.join(tmpRoot, 'skills', 'slurm');
    fs.mkdirSync(skillDir, { recursive: true });
    skillPath = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillPath, '# Slurm Skill\n', 'utf8');

    remoteDurableRoot = path.join(tmpRoot, 'remote-durable');
    fs.mkdirSync(remoteDurableRoot, { recursive: true });

    const bareOrigin = path.join(tmpRoot, 'origin.git');
    git(tmpRoot, 'init', '--bare', '--initial-branch=main', bareOrigin);

    repoDir = path.join(tmpRoot, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, 'init', '--initial-branch=main');
    git(repoDir, 'config', 'user.name', 'Tester');
    git(repoDir, 'config', 'user.email', 'tester@example.invalid');
    git(repoDir, 'config', 'commit.gpgsign', 'false');

    fs.writeFileSync(
      path.join(repoDir, '.gitignore'),
      '.paper-craft/\n/.venv\n/data/raw\n/results\ngit_ignored.txt\n',
      'utf8',
    );
    fs.mkdirSync(path.join(repoDir, 'src', 'results'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'main.py'), 'print("hi")\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'src', 'results', 'helper.py'), 'def help(): pass\n', 'utf8');

    // Intentionally track a cleanable file and _ignore file to verify manifest excludes them even when tracked
    fs.mkdirSync(path.join(repoDir, 'src', '__pycache__'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', '__pycache__', 'main.cpython-312.pyc'), 'pyc', 'utf8');
    fs.mkdirSync(path.join(repoDir, 'local', 'smoke'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'local', 'smoke', 'run.log'), 'log', 'utf8');
    fs.mkdirSync(path.join(repoDir, '_ignore'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '_ignore', 'private.txt'), 'secret', 'utf8');

    git(repoDir, 'add', '.gitignore', 'src/main.py', 'src/results/helper.py', 'src/__pycache__/main.cpython-312.pyc', 'local/smoke/run.log', '_ignore/private.txt');
    git(repoDir, 'commit', '-m', 'Initial commit');
    git(repoDir, 'remote', 'add', 'origin', bareOrigin);
    git(repoDir, 'push', 'origin', 'main');

    // Untracked-not-ignored file (must be included) and gitignored / shared / output / cleanable untracked files (must be excluded)
    fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'scripts', 'new_job.py'), 'print("untracked")\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'git_ignored.txt'), 'ignored', 'utf8');
    fs.writeFileSync(path.join(repoDir, '.DS_Store'), 'mac', 'utf8');
    fs.mkdirSync(path.join(repoDir, '.venv', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.venv', 'bin', 'python'), '', 'utf8');
    fs.mkdirSync(path.join(repoDir, 'data', 'raw'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'data', 'raw', 'sample.csv'), 'a,b\n', 'utf8');
    fs.mkdirSync(path.join(repoDir, 'results'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'results', 'fig1.png'), 'png', 'utf8');
  });

  afterEach(() => {
    while (manifestPathsToClean.length > 0) {
      const p = manifestPathsToClean.pop()!;
      fs.rmSync(path.dirname(p), { recursive: true, force: true });
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('builds remote plan, filters manifest via ignored-policy, matches artifact-policy, and executes allocate_script', () => {
    const compute: ComputeConfig = {
      routes: { cpu: 'slurm_cpu', gpu: null },
      backends: {
        slurm_cpu: {
          platform_skill: skillPath,
          transport: 'ssh',
          connection: 'hpc-cluster',
          remote_workspace: remoteDurableRoot,
          use_git: false,
        },
      },
      local_checks: [],
    };
    saveWorkspaceConfig({
      primaryCheckout: repoDir,
      config: baseConfig(compute),
      force: true,
    });

    const cliRes = runCli(['remote-plan', '--repo-dir', repoDir, '--route', 'cpu', '--checkout', repoDir]);
    expect(cliRes.status, cliRes.stderr).toBe(0);
    const plan = JSON.parse(cliRes.stdout) as ReturnType<typeof planRemoteRun>;
    manifestPathsToClean.push(plan.staging_manifest_path);

    expect(plan.backend).toEqual({ name: 'slurm_cpu', ...compute.backends.slurm_cpu });
    expect(plan.run_root).toMatch(new RegExp(`^${remoteDurableRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.run\\.[0-9a-f]+$`));

    // Manifest includes tracked and untracked-not-ignored files, excludes _ignore, shared_paths, output_paths, cleanable, gitignored
    const manifestLines = fs
      .readFileSync(plan.staging_manifest_path, 'utf8')
      .split('\n')
      .filter(Boolean);
    expect(manifestLines).toEqual([
      '.gitignore',
      'scripts/new_job.py',
      'src/main.py',
      'src/results/helper.py',
    ]);

    // Declaration matches artifact-policy CLI and agrees with manifest classification
    const policyRes = runCli(['artifact-policy', '--repo-dir', repoDir]);
    expect(policyRes.status).toBe(0);
    expect(plan.artifact_declaration).toEqual(JSON.parse(policyRes.stdout));
    for (const entry of manifestLines) {
      expect(matchesAnyPattern(entry, plan.artifact_declaration.disposable)).toBeNull();
      expect(
        plan.artifact_declaration.outputs.some((out) => entry === out || entry.startsWith(`${out}/`)),
      ).toBe(false);
    }

    expect(plan.transfer_hint).toBe(
      `rsync -a --files-from=${plan.staging_manifest_path} ${repoDir}/ hpc-cluster:${plan.run_root}/code/`,
    );
    expect(plan.deliver_command).toBe(
      `python3 ${plan.run_root}/control/deliver-artifacts.py --scratch ${plan.run_root}/output --project ${remoteDurableRoot} --declaration ${plan.run_root}/control/artifacts.json`,
    );

    // Inspect allocate_script requirements and run it under POSIX sh
    expect(plan.allocate_script).toContain('set -eu');
    expect(plan.allocate_script).toContain('.git');
    expect(plan.allocate_script).not.toContain('mkdir -p');

    const scriptFile = path.join(tmpRoot, 'allocate.sh');
    fs.writeFileSync(scriptFile, plan.allocate_script, 'utf8');

    // 1. Fails if durable root is missing
    fs.rmSync(remoteDurableRoot, { recursive: true, force: true });
    const missingRootRun = spawnSync('sh', [scriptFile], { encoding: 'utf8' });
    expect(missingRootRun.status).not.toBe(0);
    expect(missingRootRun.stderr).toContain('Durable root does not exist');

    // 2. Fails if durable root contains .git
    fs.mkdirSync(path.join(remoteDurableRoot, '.git'), { recursive: true });
    const gitRootRun = spawnSync('sh', [scriptFile], { encoding: 'utf8' });
    expect(gitRootRun.status).not.toBe(0);
    expect(gitRootRun.stderr).toContain('must not contain .git');

    // 3. Succeeds on clean existing durable root and creates code, output, control/logs
    fs.rmSync(path.join(remoteDurableRoot, '.git'), { recursive: true, force: true });
    const okRun = spawnSync('sh', [scriptFile], { encoding: 'utf8' });
    expect(okRun.status, okRun.stderr).toBe(0);
    expect(fs.statSync(path.join(plan.run_root, 'code')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(plan.run_root, 'output')).isDirectory()).toBe(true);
    expect(fs.statSync(path.join(plan.run_root, 'control', 'logs')).isDirectory()).toBe(true);

    // 4. Second run fails because mkdir on run_root is exclusive (no -p)
    const collisionRun = spawnSync('sh', [scriptFile], { encoding: 'utf8' });
    expect(collisionRun.status).not.toBe(0);
  });

  it('produces empty staging manifest when all files are excluded', () => {
    const emptyRepo = path.join(tmpRoot, 'empty-repo');
    const bare = path.join(tmpRoot, 'empty-origin.git');
    git(tmpRoot, 'init', '--bare', '--initial-branch=main', bare);
    fs.mkdirSync(emptyRepo);
    git(emptyRepo, 'init', '--initial-branch=main');
    git(emptyRepo, 'remote', 'add', 'origin', bare);
    fs.writeFileSync(path.join(emptyRepo, '.git', 'info', 'exclude'), '.paper-craft/\n', 'utf8');
    fs.writeFileSync(path.join(emptyRepo, '.DS_Store'), 'mac', 'utf8');

    const compute: ComputeConfig = {
      routes: { cpu: 'slurm_cpu', gpu: null },
      backends: {
        slurm_cpu: {
          platform_skill: skillPath,
          transport: 'ssh',
          connection: 'hpc-cluster',
          remote_workspace: remoteDurableRoot,
          use_git: false,
        },
      },
      local_checks: [],
    };
    saveWorkspaceConfig({
      primaryCheckout: emptyRepo,
      config: {
        schema_version: '1.0',
        delivery_target: 'acme/empty',
        base_remote: 'origin',
        push_remote: 'origin',
        base_branch: 'main',
        worktree_container: '../worktrees',
        compute,
      },
      force: true,
    });

    const plan = planRemoteRun({ repoDir: emptyRepo, route: 'cpu', checkout: emptyRepo });
    manifestPathsToClean.push(plan.staging_manifest_path);
    expect(fs.readFileSync(plan.staging_manifest_path, 'utf8')).toBe('');
  });

  it('rejects platform backends, null routes, missing compute config, and invalid CLI flags', () => {
    // Missing compute key
    saveWorkspaceConfig({
      primaryCheckout: repoDir,
      config: baseConfig(),
      force: true,
    });
    expect(() => planRemoteRun({ repoDir, route: 'cpu', checkout: repoDir })).toThrow(
      'compute configuration missing; run /pc-config',
    );

    // Platform backend and null route
    const compute: ComputeConfig = {
      routes: { cpu: 'colab_cpu', gpu: null },
      backends: {
        colab_cpu: {
          platform_skill: skillPath,
          transport: 'platform',
          remote_workspace: 'colab-drive',
          use_git: true,
        },
      },
      local_checks: [],
    };
    saveWorkspaceConfig({
      primaryCheckout: repoDir,
      config: baseConfig(compute),
      force: true,
    });

    expect(() => planRemoteRun({ repoDir, route: 'cpu', checkout: repoDir })).toThrow(
      /handled by the platform skill/,
    );
    expect(() => planRemoteRun({ repoDir, route: 'gpu', checkout: repoDir })).toThrow(
      'route gpu is unconfigured; run /pc-config',
    );

    const cliPlatform = runCli(['remote-plan', '--repo-dir', repoDir, '--route', 'cpu', '--checkout', repoDir]);
    expect(cliPlatform.status).toBe(1);
    expect(cliPlatform.stderr).toContain('handled by the platform skill');

    expect(runCli(['remote-plan', '--repo-dir', repoDir]).status).toBe(1);
    expect(runCli(['remote-plan', '--repo-dir', repoDir, '--route', 'cpu']).status).toBe(1);
    expect(runCli(['remote-plan', '--repo-dir', repoDir, '--route', 'tpu', '--checkout', repoDir]).status).toBe(1);
  });
});
