import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeInProcessCli, executeInProcessCliAsync } from '../../../tests/support/in-process-cli.js';
import { runNonInteractiveCli } from '../src/config-cli.js';
import { main as workspaceCliMain } from '../src/cli.js';
import {
  ALLOWED_PAPER_CRAFT_FILES,
  ALLOWED_WORKSPACE_CONFIG_KEYS,
  DEFAULT_CLEANABLE_IGNORED,
  DEFAULT_DELIVERY_ATTEMPTS_MAX,
  DEFAULT_REPLANS_MAX,
  DEFAULT_WORKFLOW,
  DEFAULT_WORKTREE_CONTAINER,
  SCHEMA_VERSION,
  auditWorkspaceProject,
  findPrimaryCheckout,
  findUnknownWorkspaceConfigKeys,
  loadPrHygieneConfig,
  loadWorkspaceConfig,
  parseRepoFromUrl,
  prepareSnakemakeCleanup,
  prepareWorkspaceConfigInitialization,
  resolveWorkspaceConfig,
  saveWorkspaceConfigInitialization,
  validateSharedPathGitHygiene,
  validateWorkspaceConfig,
} from '../src/index.js';
import { atomicWriteJson, getConfigFilePath } from '../src/config.js';

describe('workspace-config unit and CLI tests', () => {
  let templateDir: string;
  let stdTplOrigin: string;
  let stdTplRepo: string;
  let forkTplOrigin: string;
  let forkTplUpstream: string;
  let forkTplRepo: string;
  let tempBaseDir: string;

  beforeAll(() => {
    templateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-config-tpl-')));

    const stdRoot = path.join(templateDir, 'standard');
    stdTplOrigin = path.join(stdRoot, 'origin.git');
    stdTplRepo = path.join(stdRoot, 'repo');
    fs.mkdirSync(stdRoot, { recursive: true });
    git(stdRoot, 'init', '--bare', '--initial-branch=main', 'origin.git');
    fs.mkdirSync(stdTplRepo, { recursive: true });
    git(stdTplRepo, 'init', '--initial-branch=main');
    git(stdTplRepo, 'config', 'user.name', 'Config Tester');
    git(stdTplRepo, 'config', 'user.email', 'tester@example.invalid');
    git(stdTplRepo, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(stdTplRepo, 'README.md'), '# Main Repo\n');
    git(stdTplRepo, 'add', 'README.md');
    git(stdTplRepo, 'commit', '-m', 'Initial commit');
    git(stdTplRepo, 'remote', 'add', 'origin', stdTplOrigin);
    git(stdTplRepo, 'push', 'origin', 'main');

    const forkRoot = path.join(templateDir, 'fork');
    forkTplOrigin = path.join(forkRoot, 'origin.git');
    forkTplUpstream = path.join(forkRoot, 'upstream.git');
    forkTplRepo = path.join(forkRoot, 'repo');
    fs.mkdirSync(forkRoot, { recursive: true });
    git(forkRoot, 'init', '--bare', '--initial-branch=main', 'origin.git');
    git(forkRoot, 'init', '--bare', '--initial-branch=main', 'upstream.git');
    fs.mkdirSync(forkTplRepo, { recursive: true });
    git(forkTplRepo, 'init', '--initial-branch=main');
    git(forkTplRepo, 'config', 'user.name', 'Fork Tester');
    git(forkTplRepo, 'config', 'user.email', 'fork@example.invalid');
    git(forkTplRepo, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(forkTplRepo, 'README.md'), '# Fork Repo\n');
    git(forkTplRepo, 'add', 'README.md');
    git(forkTplRepo, 'commit', '-m', 'Initial commit');
    git(forkTplRepo, 'remote', 'add', 'origin', forkTplOrigin);
    git(forkTplRepo, 'remote', 'add', 'upstream', forkTplUpstream);
    git(forkTplRepo, 'push', 'origin', 'main');
    git(forkTplRepo, 'push', 'upstream', 'main');
  });

  afterAll(() => {
    fs.rmSync(templateDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    tempBaseDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-config-test-')));
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tempBaseDir)) {
        fs.rmSync(tempBaseDir, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup errors
    }
  });

  function git(cwd: string, ...args: string[]): string {
    const res = spawnSync('git', args, { cwd, encoding: 'utf-8', timeout: 10000 });
    if (res.status !== 0) {
      throw new Error(`Git command failed (${args.join(' ')}):\n${res.stderr}`);
    }
    return (res.stdout ?? '').trim();
  }

  function setupStandardRepo(name = 'main-repo'): {
    repoDir: string;
    originBare: string;
  } {
    const originBare = path.join(tempBaseDir, `${name}-origin.git`);
    const repoDir = path.join(tempBaseDir, name);
    fs.cpSync(stdTplOrigin, originBare, { recursive: true });
    fs.cpSync(stdTplRepo, repoDir, { recursive: true });
    const gitCfgPath = path.join(repoDir, '.git', 'config');
    fs.writeFileSync(gitCfgPath, fs.readFileSync(gitCfgPath, 'utf8').replaceAll(stdTplOrigin, originBare));
    return { repoDir, originBare };
  }

  function setupForkRepo(name = 'fork-repo'): {
    repoDir: string;
    originBare: string;
    upstreamBare: string;
  } {
    const originBare = path.join(tempBaseDir, `${name}-origin.git`);
    const upstreamBare = path.join(tempBaseDir, `${name}-upstream.git`);
    const repoDir = path.join(tempBaseDir, name);
    fs.cpSync(forkTplOrigin, originBare, { recursive: true });
    fs.cpSync(forkTplUpstream, upstreamBare, { recursive: true });
    fs.cpSync(forkTplRepo, repoDir, { recursive: true });
    const gitCfgPath = path.join(repoDir, '.git', 'config');
    fs.writeFileSync(
      gitCfgPath,
      fs.readFileSync(gitCfgPath, 'utf8')
        .replaceAll(forkTplOrigin, originBare)
        .replaceAll(forkTplUpstream, upstreamBare),
    );
    return { repoDir, originBare, upstreamBare };
  }

  function runCli(args: string[], cwd: string = tempBaseDir): {
    status: number | null;
    stdout: string;
    stderr: string;
  } {
    return executeInProcessCli(() => runNonInteractiveCli(args), { cwd });
  }

  function writeSnakemakeLayout(repoDir: string, resultsDir: string): void {
    fs.mkdirSync(path.join(repoDir, 'workflow'));
    fs.mkdirSync(path.join(repoDir, 'config'));
    fs.writeFileSync(path.join(repoDir, 'workflow', 'Snakefile'), 'configfile: "config/config.yaml"\n');
    fs.writeFileSync(path.join(repoDir, 'config', 'config.yaml'), [
      'processed_dir: processed',
      `results_dir: ${resultsDir}`,
      'logs_dir: logs/',
    ].join('\n'));
  }

  describe('findPrimaryCheckout and Worktree Anchoring', () => {
    it('anchors on primary checkout when resolving from linked worktree', () => {
      const { repoDir } = setupStandardRepo('primary-anchor');
      const linkedDir = path.join(tempBaseDir, 'linked-worktree');

      git(repoDir, 'worktree', 'add', linkedDir, '-b', 'feature-linked');

      const primaryFromSelf = findPrimaryCheckout(repoDir);
      const primaryFromLinked = findPrimaryCheckout(linkedDir);

      expect(primaryFromSelf).toBe(repoDir);
      expect(primaryFromLinked).toBe(repoDir);

      const configPath = getConfigFilePath(repoDir);
      const hygiene = { max_blob_bytes_by_path: { 'vendor/lib/pixi.lock': 1048576 } };
      atomicWriteJson(getConfigFilePath(linkedDir), { pr_hygiene: null });
      expect(loadPrHygieneConfig(linkedDir)).toBeUndefined();
      atomicWriteJson(configPath, {
        schema_version: SCHEMA_VERSION,
        delivery_target: 'acme/primary-anchor',
        pr_hygiene: hygiene,
        base_remote: 'origin',
        push_remote: 'origin',
        base_branch: 'main',
        worktree_container: '../project-worktrees',
      });

      const resolvedFromPrimary = resolveWorkspaceConfig({ repoDir });
      expect(resolvedFromPrimary.repo_checkout).toBe(repoDir);
      expect(resolvedFromPrimary.worktree_container_resolved).toBe(
        path.resolve(repoDir, '../project-worktrees'),
      );
      expect(resolvedFromPrimary.shared_paths).toEqual([]);
      expect(resolvedFromPrimary.output_paths).toEqual([]);

      const resolvedFromLinked = resolveWorkspaceConfig({ repoDir: linkedDir });
      expect(resolvedFromLinked.repo_checkout).toBe(repoDir);
      expect(resolvedFromLinked.worktree_container_resolved).toBe(
        path.resolve(repoDir, '../project-worktrees'),
      );
      expect(resolvedFromLinked.delivery_target).toBe('acme/primary-anchor');
      expect(resolvedFromLinked.pr_hygiene).toEqual(hygiene);
      expect(loadPrHygieneConfig(linkedDir)).toEqual(hygiene);
      expect(loadPrHygieneConfig(repoDir)).toEqual(hygiene);
      atomicWriteJson(configPath, { pr_hygiene: hygiene, compute: null });
      expect(loadPrHygieneConfig(linkedDir)).toEqual(hygiene);
      git(repoDir, 'add', '-f', configPath);
      expect(() => loadPrHygieneConfig(linkedDir)).toThrow(/untracked/);
      atomicWriteJson(configPath, { compute: null });
      expect(loadPrHygieneConfig(repoDir)).toBeUndefined();
      git(repoDir, 'reset', '--', configPath);
      fs.unlinkSync(configPath);
      atomicWriteJson(path.join(repoDir, 'policy.json'), { pr_hygiene: hygiene });
      fs.symlinkSync('../policy.json', configPath);
      expect(() => loadPrHygieneConfig(repoDir)).toThrow(/non-symlinked/);
    });

    it('fails clearly when directory is not a git repository', () => {
      const nonGitDir = path.join(tempBaseDir, 'not-a-git-repo');
      fs.mkdirSync(nonGitDir);

      expect(() => findPrimaryCheckout(nonGitDir)).toThrow(
        /not in a git repository or git command failed/,
      );
      expect(() => resolveWorkspaceConfig({ repoDir: nonGitDir })).toThrow(
        /not in a git repository or git command failed/,
      );
    });
  });

  describe('Explicit configPath and Default Resolution Rules', () => {
    it('uses explicit configPath when it exists', () => {
      const { repoDir } = setupStandardRepo('custom-config-repo');
      const customConfigPath = path.join(repoDir, 'custom-configs', 'workspaces.json');

      atomicWriteJson(customConfigPath, {
        schema_version: SCHEMA_VERSION,
        delivery_target: 'explicit/target',
        base_remote: 'origin',
        push_remote: 'origin',
        base_branch: 'main',
        worktree_container: '../custom-worktrees',
      });

      const resolvedRel = resolveWorkspaceConfig({
        repoDir,
        configPath: 'custom-configs/workspaces.json',
      });
      expect(resolvedRel.delivery_target).toBe('explicit/target');
      expect(resolvedRel.worktree_container).toBe('../custom-worktrees');

      const resolvedAbs = resolveWorkspaceConfig({
        repoDir,
        configPath: customConfigPath,
      });
      expect(resolvedAbs.delivery_target).toBe('explicit/target');
    });

    it('throws error when explicit configPath does not exist and does not silently fall back', () => {
      const { repoDir } = setupStandardRepo('missing-explicit-repo');
      const missingConfig = path.join(repoDir, 'missing.json');

      expect(() =>
        resolveWorkspaceConfig({
          repoDir,
          configPath: missingConfig,
        }),
      ).toThrow(/Specified workspace configuration file does not exist/);
    });

    it('handles default config missing according to requireFile flag', () => {
      const { repoDir } = setupStandardRepo('no-config-repo');

      expect(() =>
        resolveWorkspaceConfig({
          repoDir,
          requireFile: true,
        }),
      ).toThrow(/Workspace configuration missing at/);

      const resolved = resolveWorkspaceConfig({
        repoDir,
        requireFile: false,
        overrides: {
          delivery_target: 'org/repo',
        },
      });
      expect(resolved.delivery_target).toBe('org/repo');
      expect(resolved.base_remote).toBe('origin');
      expect(resolved.base_branch).toBe('main');
      expect(resolved.worktree_container).toBe(DEFAULT_WORKTREE_CONTAINER);
    });
  });

  describe('loadWorkspaceConfig contract', () => {
    it('returns null when default configuration file is absent in primary checkout', () => {
      const { repoDir } = setupStandardRepo('load-missing-default');
      const loaded = loadWorkspaceConfig({ repoDir });
      expect(loaded).toBeNull();
    });

    it('resolves primary checkout from linked worktree and returns saved data and paths', () => {
      const { repoDir } = setupStandardRepo('load-worktree');
      const linkedDir = path.join(tempBaseDir, 'linked-for-load');
      git(repoDir, 'worktree', 'add', linkedDir, '-b', 'feature-load');

      const configPath = getConfigFilePath(repoDir);
      const rawData = {
        schema_version: SCHEMA_VERSION,
        delivery_target: 'acme/load-worktree',
        base_remote: 'origin',
        push_remote: 'origin',
        base_branch: 'main',
        worktree_container: '../custom-worktrees',
      };
      atomicWriteJson(configPath, rawData);

      const loaded = loadWorkspaceConfig({ repoDir: linkedDir });
      expect(loaded).not.toBeNull();
      expect(loaded!.primaryCheckout).toBe(repoDir);
      expect(loaded!.configPath).toBe(configPath);
      expect(loaded!.data).toEqual(rawData);
    });

    it('uses explicit configPath relative to repoDir and returns raw data without inserting defaults', () => {
      const { repoDir } = setupStandardRepo('load-explicit');
      const customRelPath = 'custom/nested/config.json';
      const customAbsPath = path.join(repoDir, customRelPath);
      const partialData = {
        delivery_target: 'acme/partial-target',
        custom_key: 12345,
      };
      atomicWriteJson(customAbsPath, partialData);

      const loaded = loadWorkspaceConfig({ repoDir, configPath: customRelPath });
      expect(loaded).not.toBeNull();
      expect(loaded!.primaryCheckout).toBe(repoDir);
      expect(loaded!.configPath).toBe(customAbsPath);
      expect(loaded!.data).toEqual(partialData);
      expect(loaded!.data.workflow).toBeUndefined();
      expect(loaded!.data.worktree_container).toBeUndefined();
    });

    it('throws error identifying requested file when explicit configPath does not exist', () => {
      const { repoDir } = setupStandardRepo('load-missing-explicit');
      const missingRel = 'missing/workspace.json';
      const expectedAbs = path.resolve(repoDir, missingRel);

      expect(() => loadWorkspaceConfig({ repoDir, configPath: missingRel })).toThrow(
        new RegExp(`Specified workspace configuration file does not exist: ${expectedAbs}`),
      );
    });

    it('throws structural read error on corrupted JSON or non-object root', () => {
      const { repoDir } = setupStandardRepo('load-invalid-json');
      const configPath = getConfigFilePath(repoDir);
      fs.mkdirSync(path.dirname(configPath), { recursive: true });

      fs.writeFileSync(configPath, '{not valid json');
      expect(() => loadWorkspaceConfig({ repoDir })).toThrow(/Malformed JSON in workspace configuration/);

      fs.writeFileSync(configPath, JSON.stringify([1, 2, 3]));
      expect(() => loadWorkspaceConfig({ repoDir })).toThrow(/must be a JSON object/);

      fs.writeFileSync(configPath, JSON.stringify('just a string'));
      expect(() => loadWorkspaceConfig({ repoDir })).toThrow(/must be a JSON object/);
    });
  });

  describe('Invalid Configuration Handling', () => {
    it('rejects ambiguous PR paths, invalid limits and malformed settings before applying them', () => {
      const { repoDir } = setupStandardRepo();
      const draft = prepareWorkspaceConfigInitialization(repoDir).draft;
      const field = 'pr_hygiene.max_blob_bytes_by_path';
      const invalidPaths = ['', '/abs', 'C:/abs', '.git/config', '../file', './file', 'a//b',
        'a\\b', 'dir/', 'a/*', 'a?b', '[abc]', 'file ', 'a\0b', 'a\nb'];
      const invalidLimits = ['1', null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1];
      for (const pr_hygiene of [
        null, {}, { max_blob_bytes_by_path: [] }, { max_blob_bytes_by_path: {}, extra: true },
        ...invalidPaths.map((file) => ({ max_blob_bytes_by_path: { [file]: 1 } })),
        ...invalidLimits.map((bytes) => ({ max_blob_bytes_by_path: { file: bytes } })),
      ]) {
        expect(validateWorkspaceConfig({ ...draft, pr_hygiene })).toEqual([expect.stringContaining(field)]);
      }

      const configPath = getConfigFilePath(repoDir);
      atomicWriteJson(configPath, { ...draft, pr_hygiene: { max_blob_bytes_by_path: { 'file': 0 } } });
      expect(() => loadPrHygieneConfig(repoDir)).toThrow(field);
      fs.unlinkSync(configPath);
      fs.symlinkSync('missing.json', configPath);
      expect(() => loadPrHygieneConfig(repoDir)).toThrow(/Cannot read workspace configuration/);
    });

    it('throws on corrupted JSON in configuration file', () => {
      const { repoDir } = setupStandardRepo('corrupted-json-repo');
      const configPath = getConfigFilePath(repoDir);
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, '{not-valid-json');

      expect(() => resolveWorkspaceConfig({ repoDir })).toThrow(/Malformed JSON in workspace configuration/);
    });

    it('throws on invalid schema version and missing required fields', () => {
      const { repoDir } = setupStandardRepo('invalid-schema-repo');
      const configPath = getConfigFilePath(repoDir);
      atomicWriteJson(configPath, {
        schema_version: '999.0',
        delivery_target: '',
      });

      expect(() => resolveWorkspaceConfig({ repoDir })).toThrow(/Invalid schema_version/);
    });

    it('throws when config specifies a git remote that does not exist', () => {
      const { repoDir } = setupStandardRepo('nonexistent-remote-repo');
      const configPath = getConfigFilePath(repoDir);
      atomicWriteJson(configPath, {
        schema_version: SCHEMA_VERSION,
        delivery_target: 'acme/repo',
        base_remote: 'nonexistent-remote',
        push_remote: 'origin',
        base_branch: 'main',
        worktree_container: '../worktrees',
      });

      expect(() => resolveWorkspaceConfig({ repoDir })).toThrow(/does not exist in git remotes/);
    });

    it('explicit overrides do not mask an invalid configuration file', () => {
      const { repoDir } = setupStandardRepo('override-mask-repo');
      const configPath = getConfigFilePath(repoDir);
      atomicWriteJson(configPath, {
        schema_version: SCHEMA_VERSION,
      });

      expect(() =>
        resolveWorkspaceConfig({
          repoDir,
          overrides: {
            delivery_target: 'valid/target',
            base_remote: 'origin',
            push_remote: 'origin',
            base_branch: 'main',
            worktree_container: '../worktrees',
          },
        }),
      ).toThrow(/Workspace configuration at .* is invalid/);
    });
  });

  describe('Fork Scenario Resolution', () => {
    it('resolves base_remote as upstream and push_remote as origin in fork repo', () => {
      const { repoDir, upstreamBare } = setupForkRepo('fork-resolution-repo');

      const resolved = resolveWorkspaceConfig({
        repoDir,
        requireFile: false,
      });

      expect(resolved.base_remote).toBe('upstream');
      expect(resolved.push_remote).toBe('origin');
      expect(resolved.base_branch).toBe('main');
      expect(resolved.delivery_target).toBe(parseRepoFromUrl(upstreamBare));
    });

    it('allows overriding push_remote and delivery_target in fork repo', () => {
      const { repoDir, upstreamBare } = setupForkRepo('fork-override-repo');
      git(repoDir, 'remote', 'add', 'custom-push', upstreamBare);

      const resolved = resolveWorkspaceConfig({
        repoDir,
        requireFile: false,
        overrides: {
          delivery_target: 'custom-upstream/fork-target',
          push_remote: 'custom-push',
        },
      });

      expect(resolved.delivery_target).toBe('custom-upstream/fork-target');
      expect(resolved.push_remote).toBe('custom-push');
      expect(resolved.base_remote).toBe('upstream');
    });
  });

  describe('Critical Value Fallback Blocking', () => {
    it('blocks and refuses to guess base_remote when repo has no remotes', () => {
      const noRemoteDir = path.join(tempBaseDir, 'no-remotes');
      fs.mkdirSync(noRemoteDir);
      git(noRemoteDir, 'init', '--initial-branch=main');

      expect(() =>
        resolveWorkspaceConfig({
          repoDir: noRemoteDir,
          requireFile: false,
        }),
      ).toThrow(/Cannot determine base_remote/);
    });

    it('blocks and refuses to guess delivery_target when undetectable', () => {
      const bareLocal = path.join(tempBaseDir, 'empty.git');
      git(tempBaseDir, 'init', '--bare', 'empty.git');
      const localRepo = path.join(tempBaseDir, 'local-repo');
      fs.mkdirSync(localRepo);
      git(localRepo, 'init', '--initial-branch=main');
      git(localRepo, 'remote', 'add', 'origin', bareLocal);
      fs.writeFileSync(path.join(localRepo, 'file.txt'), 'hi');
      git(localRepo, 'add', 'file.txt');
      git(localRepo, 'config', 'user.name', 'Tester');
      git(localRepo, 'config', 'user.email', 'tester@example.com');
      git(localRepo, 'commit', '-m', 'init');

      const resolved = resolveWorkspaceConfig({
        repoDir: localRepo,
        overrides: {
          delivery_target: 'org/project',
        },
      });
      expect(resolved.delivery_target).toBe('org/project');
    });
  });

  describe('CLI Subcommands: init, show, validate, artifact-policy', () => {
    it('init --defaults initializes standard repo and writes config to primary checkout', () => {
      const { repoDir } = setupStandardRepo('cli-init-standard');
      writeSnakemakeLayout(repoDir, 'custom-results');
      fs.writeFileSync(path.join(repoDir, '.gitignore'), '/processed/\n/results/\n/logs/\n');

      const res = runCli(['init', '--repo-dir', repoDir, '--defaults']);
      expect(res.status).toBe(0);

      const configPath = getConfigFilePath(repoDir);
      expect(fs.existsSync(configPath)).toBe(true);

      const parsedStdout = JSON.parse(res.stdout);
      expect(parsedStdout.schema_version).toBe('1.0');
      expect(parsedStdout.base_remote).toBe('origin');
      expect(parsedStdout.push_remote).toBe('origin');
      expect(parsedStdout.base_branch).toBe('main');
      expect(parsedStdout.worktree_container).toBe(DEFAULT_WORKTREE_CONTAINER);
      expect(parsedStdout.workflow).toBe(DEFAULT_WORKFLOW);
      expect(parsedStdout.delivery_attempts_max).toBe(DEFAULT_DELIVERY_ATTEMPTS_MAX);
      expect(parsedStdout.replans_max).toBe(DEFAULT_REPLANS_MAX);
      expect(parsedStdout).not.toHaveProperty('cleanable_ignored');
    });

    it('strips blanket output deletion rules from cleanable_ignored and emits artifact-policy from output_paths', () => {
      const { repoDir } = setupStandardRepo('cli-init-snakemake');
      writeSnakemakeLayout(repoDir, './results/');

      const { configPath, draft } = prepareWorkspaceConfigInitialization(repoDir);
      expect(draft.cleanable_ignored).toBeUndefined();
      expect(fs.existsSync(configPath)).toBe(false);

      const validSaved: Record<string, unknown> = {
        ...draft,
        worktree_container: '../existing-worktrees',
        workflow: 'existing-workflow',
        delivery_attempts_max: 7,
        replans_max: 4,
        shared_paths: ['.venv'],
        output_paths: ['reports', 'results'],
        cleanable_ignored: ['local/smoke', './processed/*', 'reports/*', 'scratch/*', '_ignore/tmp', '.venv'],
      };
      atomicWriteJson(configPath, validSaved);

      const snapshot = runCli(['artifact-policy', '--repo-dir', repoDir]);
      expect(snapshot.status).toBe(0);
      const policy = JSON.parse(snapshot.stdout);
      expect(policy).toEqual({
        shared: ['.venv'],
        outputs: ['reports', 'results'],
        required: [],
        disposable: [
          ...DEFAULT_CLEANABLE_IGNORED,
          'local/smoke',
          'processed/*',
          'reports/*',
          'scratch/*',
          '_ignore/tmp',
          '.venv',
        ],
      });
      expect(new Set(policy.disposable).size).toBe(policy.disposable.length);

      const review = prepareSnakemakeCleanup(repoDir, validSaved);
      expect(review.removedCleanupRules).toEqual([
        './processed/*',
        'reports/*',
        'scratch/*',
        '_ignore/tmp',
        '.venv',
      ]);
      expect(prepareSnakemakeCleanup(repoDir, review.draft).removedCleanupRules).toEqual([]);
      expect(prepareSnakemakeCleanup(repoDir, { cleanable_ignored: ['results/*'] }).removedCleanupRules).toEqual(['results/*']);
      expect(loadWorkspaceConfig({ repoDir })?.data).toEqual(validSaved);

      // Add legacy unknown keys and verify --prune-unknown cleans them up during init --defaults
      atomicWriteJson(configPath, {
        ...validSaved,
        default_workflow: 'existing-workflow',
        preserve_paths: ['legacy-out'],
        protected_ignored: ['results/keep'],
      });
      const result = runCli([
        'init', '--repo-dir', repoDir, '--defaults', '--prune-unknown', '--replans-max', '6',
      ]);
      expect(result.status).toBe(0);
      expect(loadWorkspaceConfig({ repoDir })?.data).toEqual({
        ...validSaved,
        replans_max: 6,
        cleanable_ignored: ['local/smoke'],
      });
    });

    it('init with explicit arguments records custom configuration and routes via main workspace CLI', async () => {
      const { repoDir } = setupStandardRepo('cli-init-custom');

      const res = await executeInProcessCliAsync(
        () => workspaceCliMain([
          'init',
          '--repo-dir', repoDir,
          '--delivery-target', 'custom-org/custom-repo',
          '--worktree-container', '../custom-worktrees',
          '--workflow', 'custom-workflow',
          '--delivery-attempts-max', '5',
          '--replans-max', '4',
          '--defaults',
        ]),
        { cwd: repoDir },
      );
      expect(res.status).toBe(0);

      const config = JSON.parse(fs.readFileSync(getConfigFilePath(repoDir), 'utf8'));
      expect(config.delivery_target).toBe('custom-org/custom-repo');
      expect(config.worktree_container).toBe('../custom-worktrees');
      expect(config.workflow).toBe('custom-workflow');
      expect(config.delivery_attempts_max).toBe(5);
      expect(config.replans_max).toBe(4);
    });

    it('init from a linked worktree writes config to primary checkout', () => {
      const { repoDir } = setupStandardRepo('cli-init-linked');
      const linkedDir = path.join(tempBaseDir, 'linked-for-cli');
      git(repoDir, 'worktree', 'add', linkedDir, '-b', 'feature-cli');

      const res = runCli(['init', '--repo-dir', linkedDir, '--defaults']);
      expect(res.status).toBe(0);

      const primaryConfig = getConfigFilePath(repoDir);
      expect(fs.existsSync(primaryConfig)).toBe(true);

      const linkedConfig = getConfigFilePath(linkedDir);
      expect(fs.existsSync(linkedConfig)).toBe(false);
    });

    it('init fails when remote is undetectable and not explicitly provided', () => {
      const noRemoteDir = path.join(tempBaseDir, 'cli-no-remote');
      fs.mkdirSync(noRemoteDir);
      git(noRemoteDir, 'init', '--initial-branch=main');

      const res = runCli(['init', '--repo-dir', noRemoteDir, '--defaults']);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('No git remotes configured');
    });

    it('show displays config in JSON format and fails when missing', () => {
      const { repoDir } = setupStandardRepo('cli-show-repo');

      const resUnconfigured = runCli(['show', '--repo-dir', repoDir]);
      expect(resUnconfigured.status).toBe(1);
      expect(resUnconfigured.stderr).toContain('Workspace configuration missing');

      runCli(['init', '--repo-dir', repoDir, '--defaults']);

      const resConfigured = runCli(['show', '--repo-dir', repoDir]);
      expect(resConfigured.status).toBe(0);
      const data = JSON.parse(resConfigured.stdout);
      expect(data.schema_version).toBe('1.0');
      expect(data.base_remote).toBe('origin');
    });

    it('validate passes on valid config and fails on missing or invalid config', () => {
      const { repoDir } = setupStandardRepo('cli-validate-repo');

      const resMissing = runCli(['validate', '--repo-dir', repoDir]);
      expect(resMissing.status).toBe(1);
      expect(resMissing.stderr).toContain('Workspace configuration is missing');

      runCli(['init', '--repo-dir', repoDir, '--defaults']);

      const resValid = runCli(['validate', '--repo-dir', repoDir]);
      expect(resValid.status).toBe(0);
      expect(resValid.stdout).toContain('Workspace configuration is valid');

      const configPath = getConfigFilePath(repoDir);
      fs.writeFileSync(configPath, '{corrupted-json');
      const resCorrupt = runCli(['validate', '--repo-dir', repoDir]);
      expect(resCorrupt.status).toBe(1);
      expect(resCorrupt.stderr).toContain('invalid');
    });

    it('invocation without subcommand runs show if configured or exits 1 if missing', () => {
      const { repoDir } = setupStandardRepo('cli-no-subcommand-repo');

      const resMissing = runCli(['--repo-dir', repoDir]);
      expect(resMissing.status).toBe(1);
      expect(resMissing.stderr).toContain('Workspace configuration is missing');

      runCli(['init', '--repo-dir', repoDir, '--defaults']);

      const resPresent = runCli(['--repo-dir', repoDir]);
      expect(resPresent.status).toBe(0);
      const parsed = JSON.parse(resPresent.stdout);
      expect(parsed.schema_version).toBe('1.0');
    });

    it('rejects obsolete aliases (--show, --init, --validate) with exit code 1', () => {
      const { repoDir } = setupStandardRepo('cli-aliases-repo');

      const resShow = runCli(['--show', '--repo-dir', repoDir]);
      expect(resShow.status).toBe(1);
      expect(resShow.stderr).toContain('Unknown option');

      const resInit = runCli(['--init', '--repo-dir', repoDir]);
      expect(resInit.status).toBe(1);
      expect(resInit.stderr).toContain('Unknown option');

      const resValidate = runCli(['--validate', '--repo-dir', repoDir]);
      expect(resValidate.status).toBe(1);
      expect(resValidate.stderr).toContain('Unknown option');
    });
  });

  describe('atomicWriteJson', () => {
    it('atomically writes formatted JSON with parent directory creation', () => {
      const targetFile = path.join(tempBaseDir, 'nested', 'subdir', 'data.json');
      const testData = { name: 'paper-craft', active: true, count: 42 };

      atomicWriteJson(targetFile, testData);

      expect(fs.existsSync(targetFile)).toBe(true);
      const content = fs.readFileSync(targetFile, 'utf8');
      expect(JSON.parse(content)).toEqual(testData);
      expect(content.endsWith('\n')).toBe(true);

      const files = fs.readdirSync(path.dirname(targetFile));
      expect(files).toEqual(['data.json']);
    });
  });

  describe('Workspace Config Initialization (Programmatic API)', () => {
    it('prepareWorkspaceConfigInitialization derives configuration draft without writing files', () => {
      const { repoDir } = setupStandardRepo('init-api-standard');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      expect(prep.primaryCheckout).toBe(repoDir);
      expect(prep.configExists).toBe(false);
      expect(fs.existsSync(prep.configPath)).toBe(false);
      expect(prep.isFork).toBe(false);
      expect(prep.remotes).toEqual(['origin']);
      expect(prep.draft.schema_version).toBe(SCHEMA_VERSION);
      expect(prep.draft.delivery_target).toContain('init-api-standard-origin');
      expect(prep.draft.base_remote).toBe('origin');
      expect(prep.draft.push_remote).toBe('origin');
      expect(prep.draft.base_branch).toBe('main');
      expect(prep.draft.worktree_container).toBe(DEFAULT_WORKTREE_CONTAINER);
      expect(prep.draft.workflow).toBe(DEFAULT_WORKFLOW);
      expect(prep.draft.delivery_attempts_max).toBe(DEFAULT_DELIVERY_ATTEMPTS_MAX);
      expect(prep.draft.replans_max).toBe(DEFAULT_REPLANS_MAX);
      expect(fs.existsSync(getConfigFilePath(repoDir))).toBe(false);
    });

    it('prepareWorkspaceConfigInitialization handles fork repos and custom overrides', () => {
      const { repoDir } = setupForkRepo('init-api-fork');
      const prep = prepareWorkspaceConfigInitialization(repoDir, {
        'delivery-target': 'upstream-org/target-repo',
        workflow: 'custom-flow',
        'replans-max': 4,
      });

      expect(prep.isFork).toBe(true);
      expect(prep.remotes).toContain('upstream');
      expect(prep.remotes).toContain('origin');
      expect(prep.draft.base_remote).toBe('upstream');
      expect(prep.draft.push_remote).toBe('origin');
      expect(prep.draft.delivery_target).toBe('upstream-org/target-repo');
      expect(prep.draft.workflow).toBe('custom-flow');
      expect(prep.draft.replans_max).toBe(4);
    });

    it('prepareWorkspaceConfigInitialization fails fast without TTY when remotes are missing', () => {
      const noRemoteDir = path.join(tempBaseDir, 'init-api-no-remote');
      fs.mkdirSync(noRemoteDir);
      git(noRemoteDir, 'init', '--initial-branch=main');

      expect(() => prepareWorkspaceConfigInitialization(noRemoteDir)).toThrow(
        /No git remotes configured in repository/,
      );
    });

    it('saveWorkspaceConfigInitialization validates, atomically writes, and resolves config', () => {
      const { repoDir } = setupStandardRepo('save-api-standard');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      const result = saveWorkspaceConfigInitialization({
        primaryCheckout: prep.primaryCheckout,
        config: prep.draft,
      });

      expect(result.configPath).toBe(prep.configPath);
      expect(fs.existsSync(prep.configPath)).toBe(true);
      expect(result.config.delivery_target).toBe(prep.draft.delivery_target);
      expect(result.resolved.repo_checkout).toBe(prep.primaryCheckout);
      expect(result.resolved.schema_version).toBe(SCHEMA_VERSION);

      const onDisk = JSON.parse(fs.readFileSync(prep.configPath, 'utf8'));
      expect(onDisk).toEqual(prep.draft);
    });

    it('saveWorkspaceConfigInitialization enforces overwrite protection unless force is true', () => {
      const { repoDir } = setupStandardRepo('save-api-overwrite');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      saveWorkspaceConfigInitialization({
        primaryCheckout: prep.primaryCheckout,
        config: prep.draft,
      });

      expect(() =>
        saveWorkspaceConfigInitialization({
          primaryCheckout: prep.primaryCheckout,
          config: prep.draft,
          force: false,
        }),
      ).toThrow(/Configuration already exists at .* Use force to overwrite\./);

      const updatedDraft = { ...prep.draft, workflow: 'forced-workflow' };
      const resForced = saveWorkspaceConfigInitialization({
        primaryCheckout: prep.primaryCheckout,
        config: updatedDraft,
        force: true,
      });
      expect(resForced.config.workflow).toBe('forced-workflow');
      const onDisk = JSON.parse(fs.readFileSync(prep.configPath, 'utf8'));
      expect(onDisk.workflow).toBe('forced-workflow');
    });

    it('saveWorkspaceConfigInitialization rejects invalid config and leaves disk untouched', () => {
      const { repoDir } = setupStandardRepo('save-api-invalid');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      const invalidDraft = {
        ...prep.draft,
        schema_version: '999.0',
        delivery_target: '',
      };

      expect(() =>
        saveWorkspaceConfigInitialization({
          primaryCheckout: prep.primaryCheckout,
          config: invalidDraft,
        }),
      ).toThrow(/Validation failed during initialization/);

      expect(fs.existsSync(prep.configPath)).toBe(false);
    });
  });

  describe('Shared paths, output paths, strict unknown keys, & cleanup ignore policy fields', () => {
    it('normalizes valid shared_paths, output_paths, and cleanable_ignored and rejects unsafe patterns, unknowns, and overlaps', () => {
      const { repoDir } = setupStandardRepo('shared-policy');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      saveWorkspaceConfigInitialization({
        primaryCheckout: prep.primaryCheckout,
        config: {
          ...prep.draft,
          shared_paths: ['./.venv/', '.venv', 'tools/env/'],
          output_paths: ['./reports/', 'results'],
          cleanable_ignored: ['./.cache/', '*.tmp'],
        },
      });

      const resolved = resolveWorkspaceConfig({ repoDir, requireFile: true });
      expect(resolved.shared_paths).toEqual(['.venv', 'tools/env']);
      expect(resolved.output_paths).toEqual(['reports', 'results']);
      expect(resolved.cleanable_ignored).toEqual(['.cache', '*.tmp']);

      const badErrors = validateWorkspaceConfig({
        ...prep.draft,
        shared_paths: ['../outside', '/abs/path', '.git/hooks', '*.venv', 'data', '.pixi', '.pixi/envs'],
        output_paths: ['data/out', './.'],
        cleanable_ignored: ['../escape', '.pixi/*', '.pixi/**', '**/.pixi', '**/.pixi/**', '.pixi-notes', 'src/pixi_helper.py'],
        preserve_paths: ['legacy'],
        default_workflow: 'legacy',
      });
      expect(badErrors.join('\n')).toContain('shared_paths');
      expect(badErrors.join('\n')).toContain('output_paths');
      expect(badErrors.join('\n')).toContain('cleanable_ignored');
      expect(badErrors.join('\n')).toContain("must not include managed Pixi directory '.pixi'");
      expect(badErrors.join('\n')).not.toContain('.pixi-notes');
      expect(badErrors.join('\n')).not.toContain('src/pixi_helper.py');
      expect(badErrors.join('\n')).toContain("Unknown or unsupported field 'preserve_paths'");
      expect(badErrors.join('\n')).toContain("Unknown or unsupported field 'default_workflow'");
      expect(badErrors.join('\n')).toContain("overlaps with shared_paths entry 'data'");
    });

    it('validateSharedPathGitHygiene rejects trailing-slash-only ignores, tracked files under dirs, and repo escapes', () => {
      const { repoDir } = setupStandardRepo('shared-hygiene');
      fs.writeFileSync(path.join(repoDir, '.gitignore'), '.paper-craft/\n.venv/\n.good-env\n', 'utf-8');
      fs.mkdirSync(path.join(repoDir, '.venv', 'bin'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, '.good-env', 'bin'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, 'tracked-dir', 'sub'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'tracked-dir', 'sub', 'keep.txt'), 'tracked\n', 'utf-8');
      git(repoDir, 'add', '.gitignore', 'tracked-dir/sub/keep.txt');
      git(repoDir, 'commit', '-m', 'Add gitignore and tracked dir');

      const trailingRes = validateSharedPathGitHygiene(repoDir, repoDir, '.venv');
      expect(trailingRes.ok).toBe(false);
      if (!trailingRes.ok) {
        expect(trailingRes.code).toBe('TRAILING_SLASH_ONLY');
        expect(trailingRes.message).toContain('trailing slash');
      }

      const goodRes = validateSharedPathGitHygiene(repoDir, repoDir, '.good-env');
      expect(goodRes).toEqual({
        ok: true,
        relPath: '.good-env',
        targetExists: true,
        targetIsDirectory: true,
      });

      const trackedDirRes = validateSharedPathGitHygiene(repoDir, repoDir, 'tracked-dir');
      expect(trackedDirRes.ok).toBe(false);
      if (!trackedDirRes.ok) {
        expect(trackedDirRes.code).toBe('TRACKED');
      }

      const escapeRes = validateSharedPathGitHygiene(repoDir, repoDir, '../outside');
      expect(escapeRes.ok).toBe(false);
      if (!escapeRes.ok) {
        expect(escapeRes.code).toBe('OUTSIDE_REPO');
      }
    });
  });

  describe('Unknown Key Pruning, --config-json, and Project Audit', () => {
    it('init --config-json with --prune-unknown strips unknown keys and validates input', () => {
      const { repoDir } = setupStandardRepo('cli-config-json');
      const prep = prepareWorkspaceConfigInitialization(repoDir);

      const badJsonRes = runCli(['init', '--repo-dir', repoDir, '--config-json', '{invalid']);
      expect(badJsonRes.status).toBe(1);
      expect(badJsonRes.stderr).toContain('Invalid JSON');

      const nonObjRes = runCli(['init', '--repo-dir', repoDir, '--config-json', '["not-object"]']);
      expect(nonObjRes.status).toBe(1);
      expect(nonObjRes.stderr).toContain('must be a JSON object');

      const payload = {
        ...prep.draft,
        pr_hygiene: { max_blob_bytes_by_path: { 'pixi.lock': 1048576 } },
        default_workflow: 'legacy-flow',
        extra_note: 'should-be-pruned',
      };
      expect(findUnknownWorkspaceConfigKeys(payload)).toEqual(['default_workflow', 'extra_note']);

      const initRes = runCli([
        'init',
        '--repo-dir', repoDir,
        '--config-json', JSON.stringify(payload),
        '--prune-unknown',
      ]);
      expect(initRes.status).toBe(0);

      const saved = loadWorkspaceConfig({ repoDir })?.data;
      expect(saved).toBeDefined();
      expect(saved).not.toHaveProperty('default_workflow');
      expect(saved).not.toHaveProperty('extra_note');
      expect(saved?.pr_hygiene).toEqual(payload.pr_hygiene);
      for (const key of Object.keys(saved!)) {
        expect((ALLOWED_WORKSPACE_CONFIG_KEYS as readonly string[]).includes(key)).toBe(true);
      }
    });

    it('auditWorkspaceProject and cli audit report .paper-craft entries, sharedPaths, outputPaths, and rootEntries accurately', () => {
      const { repoDir } = setupStandardRepo('cli-audit');
      const prep = prepareWorkspaceConfigInitialization(repoDir);
      atomicWriteJson(getConfigFilePath(repoDir), {
        ...prep.draft,
        shared_paths: ['.venv'],
        output_paths: ['results', 'bad-output-file'],
        legacy_field: 'remove-me',
      });

      fs.writeFileSync(
        path.join(repoDir, '.git', 'info', 'exclude'),
        '.paper-craft/\n',
        'utf-8',
      );
      fs.writeFileSync(path.join(repoDir, '.gitignore'), '.venv/\nresults\nbad-output-file\n', 'utf-8');
      fs.mkdirSync(path.join(repoDir, '.venv'), { recursive: true });
      fs.mkdirSync(path.join(repoDir, 'results'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'bad-output-file'), 'not-a-dir\n', 'utf-8');
      fs.writeFileSync(path.join(repoDir, '.paper-craft', 'compute.md'), '# Compute\n', 'utf-8');
      fs.writeFileSync(
        path.join(repoDir, '.paper-craft', 'knowledge.json'),
        '{"domains":["test-domain"]}\n',
        'utf-8',
      );
      atomicWriteJson(path.join(repoDir, '.paper-craft', 'notebooks.json'), { version: 1, notebooks: [] });
      fs.writeFileSync(path.join(repoDir, '.paper-craft', 'unexpected.txt'), 'stray\n', 'utf-8');

      fs.mkdirSync(path.join(repoDir, 'research-state'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, 'research-state', 'RESEARCH-STATE.local.md'), '# State\n', 'utf-8');
      git(repoDir, 'add', '.gitignore', 'research-state/RESEARCH-STATE.local.md');
      git(repoDir, 'add', '-f', '.paper-craft/knowledge.json', '.paper-craft/notebooks.json');
      git(repoDir, 'commit', '-m', 'Add gitignore and tracked research-state entry');

      const audit = auditWorkspaceProject(repoDir);
      expect(audit.primaryCheckout).toBe(repoDir);
      expect(audit.sourceCheckout).toBe(repoDir);
      expect(audit.isLinkedWorktree).toBe(false);
      expect(audit.workspaceConfig.exists).toBe(true);
      expect(audit.workspaceConfig.parseError).toBeNull();
      expect(audit.workspaceConfig.unknownKeys).toEqual(['legacy_field']);

      expect(audit.paperCraftDir.exists).toBe(true);
      expect(audit.paperCraftDir.canonicalFiles).toEqual(ALLOWED_PAPER_CRAFT_FILES);
      expect(audit.paperCraftDir.canonicalFiles).toContain('knowledge.json');
      const knowledgeEntry = audit.paperCraftDir.entries.find((e) => e.name === 'knowledge.json');
      expect(knowledgeEntry).toEqual({
        name: 'knowledge.json',
        relPath: '.paper-craft/knowledge.json',
        kind: 'file',
        allowed: true,
        gitTracked: true,
        gitIgnored: false,
        ignoreSource: null,
      });
      expect(audit.paperCraftDir.entries.find((e) => e.name === 'notebooks.json')).toMatchObject({
        allowed: true, gitTracked: true, gitIgnored: false,
      });
      const strayEntry = audit.paperCraftDir.entries.find((e) => e.name === 'unexpected.txt');
      expect(strayEntry).toBeDefined();
      expect(strayEntry!.allowed).toBe(false);
      expect(strayEntry!.gitIgnored).toBe(true);
      expect(strayEntry!.ignoreSource).toContain('.git/info/exclude:');

      expect(audit.gitHygiene.workspaceConfigFile.ignoredViaExcludeOnly).toBe(true);
      expect(audit.gitHygiene.computePolicyFile.exists).toBe(true);
      expect(audit.gitHygiene.computePolicyFile.gitIgnored).toBe(true);
      expect(audit.gitHygiene.computePolicyFile.inSharedPaths).toBe(false);
      expect(audit.gitHygiene.computePolicyFile.worktreeBrokenIfIgnored).toBe(true);
      expect(audit.gitHygiene.projectKnowledgeFile).toEqual({
        exists: true,
        gitTracked: true,
        gitIgnored: false,
      });
      expect(audit.gitHygiene.researchStateDir.exists).toBe(true);
      expect(audit.gitHygiene.researchStateDir.entryExists).toBe(true);
      expect(audit.gitHygiene.researchStateDir.trackedFiles).toEqual(['research-state/RESEARCH-STATE.local.md']);
      expect(audit.gitHygiene.sharedPaths).toHaveLength(1);
      expect(audit.gitHygiene.sharedPaths[0].ok).toBe(false);
      if (!audit.gitHygiene.sharedPaths[0].ok) {
        expect(audit.gitHygiene.sharedPaths[0].code).toBe('TRAILING_SLASH_ONLY');
      }

      expect(audit.gitHygiene.outputPaths).toEqual([
        { ok: true, relPath: 'results', targetExists: true, targetIsDirectory: true },
        {
          ok: false,
          relPath: 'bad-output-file',
          code: 'NOT_A_DIRECTORY',
          message: "Output path 'bad-output-file' already exists in primary checkout as a non-directory entry.",
        },
      ]);

      const rootNames = audit.rootEntries.map((e) => e.name);
      expect(rootNames).not.toContain('.git');
      expect(rootNames).toContain('README.md');
      expect(rootNames).toContain('.venv');
      const venvRoot = audit.rootEntries.find((e) => e.name === '.venv');
      expect(venvRoot).toEqual({
        name: '.venv',
        kind: 'directory',
        gitTracked: false,
        gitIgnored: true,
      });

      const cliRes = runCli(['audit', '--repo-dir', repoDir]);
      expect(cliRes.status).toBe(0);
      expect(JSON.parse(cliRes.stdout)).toEqual(audit);
    });
  });
});
