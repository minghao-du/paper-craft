import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { executeInProcessCli } from '../../../tests/support/in-process-cli.js';
import { runNonInteractiveCli } from '../src/config-cli.js';
import { getConfigFilePath, saveWorkspaceConfig } from '../src/config.js';
import {
  ALLOWED_WORKSPACE_CONFIG_KEYS,
  auditWorkspaceProject,
  isLocalCheckAllowed,
  loadWorkspaceConfig,
  resolveRoute,
  validateCompute,
  validateWorkspaceConfig,
  type ComputeConfig,
} from '../src/index.js';

describe('compute-config schema, helpers, audit, and CLI subcommands', () => {
  let tmpRoot: string;
  let skillPath: string;
  let repoDir: string;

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

  function validCompute(): ComputeConfig {
    return {
      routes: { cpu: 'hpc_cpu', gpu: null },
      backends: {
        hpc_cpu: {
          platform_skill: skillPath,
          transport: 'ssh',
          connection: 'cluster-login',
          remote_workspace: '/scratch/user/project',
          use_git: false,
          environment_paths: { conda: '/opt/conda/envs/proj' },
        },
      },
      local_checks: [
        {
          command: 'pnpm lint',
          scope: 'static lint only',
          loads_workflow: false,
        },
      ],
    };
  }

  beforeEach(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-compute-cfg-')));
    const skillDir = path.join(tmpRoot, 'skills', 'slurm');
    fs.mkdirSync(skillDir, { recursive: true });
    skillPath = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillPath, '# Slurm Skill\n', 'utf8');

    const bareOrigin = path.join(tmpRoot, 'origin.git');
    git(tmpRoot, 'init', '--bare', '--initial-branch=main', bareOrigin);

    repoDir = path.join(tmpRoot, 'repo');
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, 'init', '--initial-branch=main');
    git(repoDir, 'config', 'user.name', 'Tester');
    git(repoDir, 'config', 'user.email', 'tester@example.invalid');
    git(repoDir, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Test\n', 'utf8');
    git(repoDir, 'add', '.gitignore', 'README.md');
    git(repoDir, 'commit', '-m', 'Initial');
    git(repoDir, 'remote', 'add', 'origin', bareOrigin);
    git(repoDir, 'push', 'origin', 'main');
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('validateCompute accepts valid ssh and platform backends and rejects schema violations', () => {
    expect(ALLOWED_WORKSPACE_CONFIG_KEYS).toContain('compute');

    const colabSkillDir = path.join(tmpRoot, 'skills', 'colab');
    fs.mkdirSync(colabSkillDir, { recursive: true });
    const colabSkillPath = path.join(colabSkillDir, 'SKILL.md');
    fs.writeFileSync(colabSkillPath, '# Colab Skill\n', 'utf8');

    const validBoth: ComputeConfig = {
      ...validCompute(),
      routes: { cpu: 'hpc_cpu', gpu: 'colab_gpu' },
      backends: {
        ...validCompute().backends,
        colab_gpu: {
          platform_skill: colabSkillPath,
          transport: 'platform',
          remote_workspace: 'colab-notebook-workspace',
          use_git: true,
        },
      },
    };
    expect(validateCompute(validBoth)).toEqual([]);

    expect(validateCompute(null)).toEqual(["Field 'compute' must be a JSON object"]);
    expect(validateCompute([])).toEqual(["Field 'compute' must be a JSON object"]);

    const dirNamedSkill = path.join(tmpRoot, 'dir-skill', 'SKILL.md');
    fs.mkdirSync(dirNamedSkill, { recursive: true });
    const wrongBasename = path.join(tmpRoot, 'skills', 'slurm', 'README.md');
    fs.writeFileSync(wrongBasename, '# Not skill\n', 'utf8');

    const errors = validateCompute({
      extra_top: true,
      routes: { cpu: 'missing_backend', gpu: 123, tpu: 'x' },
      backends: {
        '': 'not-an-object',
        bad_ssh: {
          unknown_backend_key: 1,
          platform_skill: 'relative/SKILL.md',
          transport: 'ssh',
          connection: '   ',
          remote_workspace: 'relative/path',
          use_git: 'yes',
          environment_paths: { '': '' },
        },
        bad_platform: {
          platform_skill: wrongBasename,
          transport: 'platform',
          connection: 'forbidden-on-platform',
          remote_workspace: '',
          use_git: false,
          environment_paths: 'not-object',
        },
        bad_skill_dir: {
          platform_skill: dirNamedSkill,
          transport: 'ssh',
          connection: 'host',
          remote_workspace: '/scratch/proj/',
          use_git: true,
        },
        bad_skill_missing: {
          platform_skill: path.join(tmpRoot, 'missing', 'SKILL.md'),
          transport: 'ftp',
          remote_workspace: '/ok',
          use_git: false,
        },
        bad_skill_empty: {
          platform_skill: '',
          transport: 'ssh',
          connection: 'host',
          remote_workspace: '/ok',
          use_git: false,
        },
      },
      local_checks: [
        'not-object',
        { command: '', scope: '', loads_workflow: 'no', extra: 1 },
      ],
    });

    const joined = errors.join('\n');
    expect(joined).toContain("Unknown key 'extra_top'");
    expect(joined).toContain("Unknown route 'tpu'");
    expect(joined).toContain("references undefined backend 'missing_backend'");
    expect(joined).toContain("Field 'compute.routes.gpu' must be a non-empty backend name or null");
    expect(joined).toContain('Compute backend name must be a non-empty string');
    expect(joined).toContain("Compute backend '' must be a JSON object");
    expect(joined).toContain("Unknown key 'unknown_backend_key'");
    expect(joined).toContain('must be an absolute path');
    expect(joined).toContain("requires non-empty string 'connection' when transport is 'ssh'");
    expect(joined).toContain('must be an absolute POSIX path');
    expect(joined).toContain("field 'use_git' must be a boolean");
    expect(joined).toContain('contains an empty label');
    expect(joined).toContain('must be a non-empty string');
    expect(joined).toContain('must point to a SKILL.md file');
    expect(joined).toContain("must not define 'connection' when transport is 'platform'");
    expect(joined).toContain("field 'environment_paths' must be an object");
    expect(joined).toContain('is not a file');
    expect(joined).toContain('must not have a trailing slash');
    expect(joined).toContain('does not exist');
    expect(joined).toContain("field 'transport' must be 'ssh' or 'platform'");
    expect(joined).toContain("Field 'compute.local_checks[0]' must be a JSON object");
    expect(joined).toContain("Unknown key 'extra' in 'compute.local_checks[1]'");
    expect(joined).toContain("Field 'compute.local_checks[1].command' must be a non-empty string");
    expect(joined).toContain("Field 'compute.local_checks[1].scope' must be a non-empty string");
    expect(joined).toContain("Field 'compute.local_checks[1].loads_workflow' must be a boolean");

    const missingFieldsErrors = validateCompute({
      routes: {},
      backends: 'not-object',
      local_checks: 'not-array',
    });
    expect(missingFieldsErrors.join('\n')).toContain("Field 'compute.backends' must be a JSON object");
    expect(missingFieldsErrors.join('\n')).toContain("Missing route 'cpu'");
    expect(missingFieldsErrors.join('\n')).toContain("Missing route 'gpu'");
    expect(missingFieldsErrors.join('\n')).toContain("Field 'compute.local_checks' must be an array");

    expect(validateCompute({ routes: 'bad', backends: {}, local_checks: [] })).toContain(
      "Field 'compute.routes' must be a JSON object with 'cpu' and 'gpu'",
    );
  });

  it('resolveRoute and isLocalCheckAllowed enforce exact route and command semantics', () => {
    const cfg = validCompute();
    expect(resolveRoute(cfg, 'cpu')).toEqual({
      name: 'hpc_cpu',
      ...cfg.backends.hpc_cpu,
    });
    expect(() => resolveRoute(cfg, 'gpu')).toThrow('route gpu is unconfigured; run /pc-config');

    const brokenCfg: ComputeConfig = {
      ...cfg,
      routes: { cpu: 'ghost', gpu: null },
    };
    expect(() => resolveRoute(brokenCfg, 'cpu')).toThrow("references undefined backend 'ghost'");

    expect(isLocalCheckAllowed(cfg, 'pnpm lint')).toBe(true);
    expect(isLocalCheckAllowed(cfg, 'pnpm lint --fix')).toBe(false);
    expect(isLocalCheckAllowed(cfg, 'pytest')).toBe(false);
  });

  it('CLI compute set, resolve, local-check, validation errors, and audit work end-to-end', () => {
    expect(runCli(['init', '--repo-dir', repoDir, '--defaults']).status).toBe(0);

    // Missing compute key triggers finding in audit and errors in resolve/local-check
    const auditBefore = auditWorkspaceProject(repoDir);
    expect(auditBefore.findings).toEqual([
      'compute configuration missing; run /pc-config',
    ]);
    const resolveMissing = runCli(['compute', 'resolve', '--repo-dir', repoDir]);
    expect(resolveMissing.status).toBe(1);
    expect(resolveMissing.stderr).toContain('compute configuration missing; run /pc-config');

    const localCheckMissing = runCli([
      'compute', 'local-check', '--repo-dir', repoDir, '--command', 'pnpm lint',
    ]);
    expect(localCheckMissing.status).toBe(1);
    expect(localCheckMissing.stderr).toContain('compute configuration missing; run /pc-config');

    // Invalid compute set leaves file untouched
    const configPath = getConfigFilePath(repoDir);
    const beforeBytes = fs.readFileSync(configPath, 'utf8');
    const badComputeFile = path.join(tmpRoot, 'bad-compute.json');
    fs.writeFileSync(badComputeFile, JSON.stringify({ routes: { cpu: 'nope', gpu: null }, backends: {}, local_checks: [] }), 'utf8');

    const badSet = runCli(['compute', 'set', '--repo-dir', repoDir, '--file', badComputeFile]);
    expect(badSet.status).toBe(1);
    expect(badSet.stderr).toContain("references undefined backend 'nope'");
    expect(fs.readFileSync(configPath, 'utf8')).toBe(beforeBytes);

    // Valid compute set replaces only compute key and writes atomically
    const goodCompute = validCompute();
    const goodComputeFile = path.join(tmpRoot, 'good-compute.json');
    fs.writeFileSync(goodComputeFile, JSON.stringify(goodCompute, null, 2), 'utf8');

    const goodSet = runCli(['compute', 'set', '--repo-dir', repoDir, '--file', goodComputeFile]);
    expect(goodSet.status, goodSet.stderr).toBe(0);
    expect(JSON.parse(goodSet.stdout)).toEqual(goodCompute);

    const savedAfter = loadWorkspaceConfig({ repoDir })?.data;
    expect(savedAfter?.compute).toEqual(goodCompute);
    expect(savedAfter?.base_remote).toBe('origin');
    expect(validateWorkspaceConfig(savedAfter, repoDir)).toEqual([]);

    // Audit finding clears once compute is set
    const auditAfter = auditWorkspaceProject(repoDir);
    expect(auditAfter.findings).toEqual([]);

    // compute resolve (whole object and --route)
    const resolveAll = runCli(['compute', 'resolve', '--repo-dir', repoDir]);
    expect(resolveAll.status).toBe(0);
    expect(JSON.parse(resolveAll.stdout)).toEqual(goodCompute);

    const resolveCpu = runCli(['compute', 'resolve', '--repo-dir', repoDir, '--route', 'cpu']);
    expect(resolveCpu.status).toBe(0);
    expect(JSON.parse(resolveCpu.stdout)).toEqual({
      name: 'hpc_cpu',
      ...goodCompute.backends.hpc_cpu,
    });

    const resolveGpu = runCli(['compute', 'resolve', '--repo-dir', repoDir, '--route', 'gpu']);
    expect(resolveGpu.status).toBe(1);
    expect(resolveGpu.stderr).toContain('route gpu is unconfigured; run /pc-config');

    const resolveBadRoute = runCli(['compute', 'resolve', '--repo-dir', repoDir, '--route', 'tpu']);
    expect(resolveBadRoute.status).toBe(1);
    expect(resolveBadRoute.stderr).toContain("Invalid --route 'tpu'");

    // compute local-check exits 0 for both allowed and disallowed
    const allowedRes = runCli(['compute', 'local-check', '--repo-dir', repoDir, '--command', 'pnpm lint']);
    expect(allowedRes.status).toBe(0);
    expect(JSON.parse(allowedRes.stdout)).toEqual({ allowed: true });

    const deniedRes = runCli(['compute', 'local-check', '--repo-dir', repoDir, '--command', 'pnpm lint --fix']);
    expect(deniedRes.status).toBe(0);
    expect(JSON.parse(deniedRes.stdout)).toEqual({ allowed: false });

    // CLI error handling & help coverage
    expect(runCli(['--help']).stdout).toContain('compute resolve');
    expect(runCli(['--help']).stdout).toContain('remote-plan');
    expect(runCli(['compute']).status).toBe(1);
    expect(runCli(['compute', 'bogus']).status).toBe(1);
    expect(runCli(['compute', 'resolve', 'extra']).status).toBe(1);
    expect(runCli(['compute', 'local-check', '--repo-dir', repoDir]).status).toBe(1);
    expect(runCli(['compute', 'set', '--repo-dir', repoDir]).status).toBe(1);
    expect(runCli(['unknown-cmd']).stderr).toContain("'compute', or 'remote-plan'");

    expect(() => saveWorkspaceConfig({ primaryCheckout: '', config: {} })).toThrow(
      'primaryCheckout is required',
    );
    const relSaved = saveWorkspaceConfig({
      primaryCheckout: repoDir,
      config: { ...savedAfter, workflow: 'rel-save' },
      configPath: '.paper-craft/custom-ws.json',
      force: true,
    });
    expect(relSaved.configPath).toBe(path.join(repoDir, '.paper-craft', 'custom-ws.json'));
    expect(JSON.parse(fs.readFileSync(relSaved.configPath, 'utf8')).workflow).toBe('rel-save');

    // compute set fails cleanly when workspace config is missing
    const uninitializedRepo = path.join(tmpRoot, 'uninit');
    fs.mkdirSync(uninitializedRepo);
    git(uninitializedRepo, 'init', '--initial-branch=main');
    const missingWsSet = runCli(['compute', 'set', '--repo-dir', uninitializedRepo, '--file', goodComputeFile]);
    expect(missingWsSet.status).toBe(1);
    expect(missingWsSet.stderr).toContain('Workspace configuration is missing');
  });
});
