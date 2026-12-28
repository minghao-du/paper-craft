import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isManagedPixiPath } from './env-policy.js';
import { git, isParentDir, listRemotes, resolvePath, runGit as gitRunGit } from './git.js';
import { validateCompute, type ComputeConfig } from './compute-config.js';

export const SCHEMA_VERSION = '1.0';
export const CONFIG_REL_PATH = '.paper-craft/workspace-config.json';
export const ALLOWED_PAPER_CRAFT_FILES = [
  'workspace-config.json', 'compute.md', 'refs.jsonl', 'knowledge.json', 'notebooks.json',
] as const;
export const ALLOWED_PAPER_CRAFT_RUNTIME_DIRS = ['issues', 'pipeline-refactor'] as const;
export const ALLOWED_WORKSPACE_CONFIG_KEYS = [
  'schema_version',
  'delivery_target',
  'base_remote',
  'push_remote',
  'base_branch',
  'worktree_container',
  'workflow',
  'delivery_attempts_max',
  'replans_max',
  'shared_paths',
  'output_paths',
  'cleanable_ignored',
  'pr_hygiene',
  'compute',
] as const;
const ALLOWED_KEY_SET = new Set<string>(ALLOWED_WORKSPACE_CONFIG_KEYS);

export const DEFAULT_WORKTREE_CONTAINER = '../project-worktrees';
export const DEFAULT_WORKFLOW = 'default';
export const DEFAULT_DELIVERY_ATTEMPTS_MAX = 3;
export const DEFAULT_REPLANS_MAX = 2;

/**
 * Regenerable runtime/tool caches and OS metadata that verified worktree cleanup
 * may remove and remote delivery may skip.
 */
export const DEFAULT_CLEANABLE_IGNORED: readonly string[] = [
  '.pytest_cache',
  '__pycache__',
  '*.pyc',
  '*.pyo',
  '.ruff_cache',
  '.mypy_cache',
  '.snakemake',
  '.coverage',
  '.coverage.*',
  '.hypothesis',
  '.nox',
  '.tox',
  '.tsbuildinfo',
  '*.tsbuildinfo',
  '.eslintcache',
  '.vite',
  '.turbo',
  'coverage',
  'node_modules',
  '.DS_Store',
];

/** Project-specific cleanable ignored patterns extend the standard regenerable cache defaults. */
export function resolveCleanableIgnored(additional: readonly string[]): string[] {
  return [...new Set([...DEFAULT_CLEANABLE_IGNORED, ...additional])];
}

export type SharedPathHygieneErrorCode =
  | 'OUTSIDE_REPO'
  | 'PRIVATE_PATH'
  | 'TRACKED'
  | 'NOT_IGNORED'
  | 'TRAILING_SLASH_ONLY'
  | 'NOT_A_DIRECTORY';

export type SharedPathHygieneResult =
  | {
      ok: true;
      relPath: string;
      targetExists: boolean;
      targetIsDirectory: boolean;
    }
  | {
      ok: false;
      relPath: string;
      code: SharedPathHygieneErrorCode;
      message: string;
    };

export interface PrHygieneConfig {
  max_blob_bytes_by_path: Record<string, number>;
}

export interface ResolvedWorkspaceConfig {
  schema_version: string;
  delivery_target: string;
  base_remote: string;
  push_remote: string;
  base_branch: string;
  worktree_container: string;
  workflow: string;
  delivery_attempts_max: number;
  replans_max: number;
  repo_checkout: string;
  worktree_container_resolved: string;
  shared_paths: string[];
  output_paths: string[];
  cleanable_ignored: string[];
  pr_hygiene?: PrHygieneConfig;
  compute?: ComputeConfig;
}

export interface ArtifactDeclaration {
  shared: string[];
  outputs: string[];
  required: string[];
  disposable: string[];
}

/** Build the effective artifact handoff declaration shared by `artifact-policy` and `remote-plan`. */
export function buildArtifactDeclaration(
  config: Pick<ResolvedWorkspaceConfig, 'output_paths' | 'cleanable_ignored' | 'shared_paths'>,
): ArtifactDeclaration {
  return {
    shared: config.shared_paths,
    outputs: config.output_paths,
    required: [],
    disposable: resolveCleanableIgnored(config.cleanable_ignored),
  };
}

/** Require configured `compute` section on a resolved workspace configuration. */
export function requireComputeConfig(config: ResolvedWorkspaceConfig): ComputeConfig {
  if (!config.compute) {
    throw new Error('compute configuration missing; run /pc-config');
  }
  return config.compute;
}

export interface WorkspaceConfigOverrides {
  delivery_target?: string;
  base_remote?: string;
  push_remote?: string;
  base_branch?: string;
  worktree_container?: string;
  workflow?: string;
  delivery_attempts_max?: number;
  replans_max?: number;
  shared_paths?: string[];
  output_paths?: string[];
  cleanable_ignored?: string[];
}

export interface ResolveWorkspaceConfigOptions {
  repoDir: string;
  configPath?: string;
  requireFile?: boolean;
  overrides?: WorkspaceConfigOverrides;
}

export interface LoadWorkspaceConfigOptions {
  repoDir: string;
  configPath?: string;
}

export interface SavedWorkspaceConfig {
  primaryCheckout: string;
  configPath: string;
  data: Record<string, unknown>;
}

export interface SaveWorkspaceConfigOptions {
  primaryCheckout: string;
  config: unknown;
  force?: boolean;
  configPath?: string;
  pruneUnknownKeys?: boolean;
  validationErrorHeading?: string;
}

export interface SaveWorkspaceConfigResult<T extends Record<string, unknown> = Record<string, unknown>> {
  configPath: string;
  config: T;
  resolved: ResolvedWorkspaceConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate and normalize a list of repository-relative paths or patterns.
 */
export function normalizeRelativePathList(
  value: unknown,
  fieldName: string,
  options: { allowGlobs?: boolean } = {},
): { items: string[]; errors: string[] } {
  const allowGlobs = options.allowGlobs ?? false;
  if (!Array.isArray(value)) {
    return { items: [], errors: [`Field '${fieldName}' must be an array of strings`] };
  }
  const items: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < value.length; i += 1) {
    const raw = value[i];
    if (typeof raw !== 'string' || !raw.trim()) {
      errors.push(`Field '${fieldName}[${i}]' must be a non-empty string`);
      continue;
    }
    const posix = raw.trim().replace(/\\/g, '/');
    if (posix.startsWith('/') || /^[a-zA-Z]:\//.test(posix)) {
      errors.push(`Field '${fieldName}[${i}]' must be a relative path, received '${raw}'`);
      continue;
    }
    let normalized = posix;
    while (normalized.startsWith('./')) {
      normalized = normalized.slice(2);
    }
    normalized = normalized.replace(/\/+$/, '');
    if (!normalized || normalized === '.') {
      errors.push(`Field '${fieldName}[${i}]' must point inside the repository, received '${raw}'`);
      continue;
    }
    const segments = normalized.split('/');
    if (segments.some((s) => s === '' || s === '.' || s === '..')) {
      errors.push(`Field '${fieldName}[${i}]' contains invalid or traversal path segment '${raw}'`);
      continue;
    }
    if (normalized === '.git' || normalized.startsWith('.git/')) {
      errors.push(`Field '${fieldName}[${i}]' cannot target '.git' metadata ('${raw}')`);
      continue;
    }
    if (!allowGlobs && /[*?[\]]/.test(normalized)) {
      errors.push(`Field '${fieldName}[${i}]' must be a literal relative path without wildcards, received '${raw}'`);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      items.push(normalized);
    }
  }
  return { items, errors };
}

function isStrictParentDir(parent: string, child: string): boolean {
  const p = resolvePath(parent);
  const c = resolvePath(child);
  if (p === c) return false;
  const rel = path.relative(p, c);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSymlinkTargetIfLink(targetPath: string): string | null {
  try {
    const lstat = fs.lstatSync(targetPath);
    if (!lstat.isSymbolicLink()) return null;
    const rawTarget = fs.readlinkSync(targetPath);
    const absTarget = path.isAbsolute(rawTarget)
      ? rawTarget
      : path.resolve(path.dirname(targetPath), rawTarget);
    return resolvePath(absTarget);
  } catch {
    return null;
  }
}

/**
 * Check whether `relPath` is matched by Git ignore rules when treated as a non-directory
 * (e.g., a symlink), even if `relPath` currently exists as a real directory in `checkoutDir`.
 */
function checkExactNonDirIgnored(resolvedCheckout: string, checkoutTarget: string, normalized: string): boolean {
  let isRealDir: boolean;
  try {
    isRealDir = fs.lstatSync(checkoutTarget).isDirectory();
  } catch {
    isRealDir = false;
  }

  if (!isRealDir) {
    const [exactCode] = runGit(resolvedCheckout, 'check-ignore', '-q', '--', normalized);
    return exactCode === 0;
  }

  const [gitDirCode, rawGitDir] = runGit(resolvedCheckout, 'rev-parse', '--absolute-git-dir');
  if (gitDirCode !== 0 || !rawGitDir) {
    const [exactCode] = runGit(resolvedCheckout, 'check-ignore', '-q', '--', normalized);
    return exactCode === 0;
  }

  const tmpWorkTree = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-ignore-check-'));
  try {
    const segments = normalized.split('/');
    const copyGitignoreIfPresent = (relParts: string[]): void => {
      const src = path.join(resolvedCheckout, ...relParts, '.gitignore');
      const dstDir = path.join(tmpWorkTree, ...relParts);
      if (relParts.length > 0) {
        fs.mkdirSync(dstDir, { recursive: true });
      }
      try {
        if (fs.statSync(src).isFile()) {
          fs.copyFileSync(src, path.join(dstDir, '.gitignore'));
        }
      } catch {
        // ignore missing .gitignore
      }
    };

    copyGitignoreIfPresent([]);
    for (let i = 1; i < segments.length; i += 1) {
      copyGitignoreIfPresent(segments.slice(0, i));
    }

    const [exactCode] = runGit(
      tmpWorkTree,
      '--git-dir',
      rawGitDir,
      '--work-tree',
      tmpWorkTree,
      'check-ignore',
      '-q',
      '--',
      normalized,
    );
    return exactCode === 0;
  } finally {
    fs.rmSync(tmpWorkTree, { recursive: true, force: true });
  }
}

/**
 * Validate repository containment and Git ignore/tracking hygiene for a configured shared_paths or output_paths entry.
 */
export function validateSharedPathGitHygiene(
  checkoutDir: string,
  primaryCheckout: string,
  relPath: string,
): SharedPathHygieneResult {
  const trimmed = relPath.trim().replace(/\\/g, '/');
  let normalized = trimmed;
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  normalized = normalized.replace(/\/+$/, '');
  const segments = normalized ? normalized.split('/') : [];
  if (segments.some((segment) => segment.toLowerCase() === '_ignore')) {
    return {
      ok: false,
      relPath: normalized,
      code: 'PRIVATE_PATH',
      message: 'Shared paths cannot use the user-private _ignore directory.',
    };
  }

  if (
    !normalized ||
    normalized === '.' ||
    trimmed.startsWith('/') ||
    /^[a-zA-Z]:\//.test(trimmed) ||
    segments.some((s) => s === '' || s === '.' || s === '..') ||
    normalized === '.git' ||
    normalized.startsWith('.git/')
  ) {
    return {
      ok: false,
      relPath: normalized || relPath,
      code: 'OUTSIDE_REPO',
      message: `Shared path '${relPath}' resolves outside the repository boundary.`,
    };
  }

  const resolvedPrimary = resolvePath(primaryCheckout);
  const resolvedCheckout = resolvePath(checkoutDir);
  const primaryTarget = path.join(resolvedPrimary, ...segments);
  const checkoutTarget = path.join(resolvedCheckout, ...segments);

  const primaryLinkTarget = resolveSymlinkTargetIfLink(primaryTarget);
  const primaryTargetOk =
    isParentDir(resolvedPrimary, path.dirname(primaryTarget)) &&
    isStrictParentDir(resolvedPrimary, primaryLinkTarget ?? primaryTarget);
  if (!primaryTargetOk) {
    return {
      ok: false,
      relPath: normalized,
      code: 'OUTSIDE_REPO',
      message: `Shared path '${normalized}' resolves outside the repository boundary.`,
    };
  }

  const checkoutParentOk = isParentDir(resolvedCheckout, path.dirname(checkoutTarget));
  const checkoutLinkTarget = resolveSymlinkTargetIfLink(checkoutTarget);
  const effectiveCheckoutTarget = checkoutLinkTarget ?? checkoutTarget;
  const checkoutTargetOk =
    isStrictParentDir(resolvedCheckout, effectiveCheckoutTarget) ||
    (checkoutLinkTarget !== null && checkoutLinkTarget === (primaryLinkTarget ?? resolvePath(primaryTarget)));

  if (!checkoutParentOk || !checkoutTargetOk) {
    return {
      ok: false,
      relPath: normalized,
      code: 'OUTSIDE_REPO',
      message: `Shared path '${normalized}' resolves outside the repository boundary.`,
    };
  }

  const [unmatchCode] = runGit(resolvedCheckout, 'ls-files', '--error-unmatch', '--', normalized);
  const [lsCode, lsStdout] = runGit(resolvedCheckout, 'ls-files', '--', normalized);
  if (unmatchCode === 0 || (lsCode === 0 && lsStdout.length > 0)) {
    return {
      ok: false,
      relPath: normalized,
      code: 'TRACKED',
      message: `Shared path '${normalized}' is tracked by Git and cannot be symlinked.`,
    };
  }

  const exactIgnored = checkExactNonDirIgnored(resolvedCheckout, checkoutTarget, normalized);
  const [dirCode] = runGit(resolvedCheckout, 'check-ignore', '-q', '--', `${normalized}/`);
  const dirIgnored = dirCode === 0;

  if (!exactIgnored && !dirIgnored) {
    return {
      ok: false,
      relPath: normalized,
      code: 'NOT_IGNORED',
      message: `Shared path '${normalized}' is not ignored by Git. Add '${normalized}' (without trailing slash) to .gitignore.`,
    };
  }

  let targetExists: boolean;
  let targetIsDirectory: boolean;
  try {
    const stat = fs.statSync(primaryTarget);
    targetExists = true;
    targetIsDirectory = stat.isDirectory();
  } catch {
    targetExists = false;
    targetIsDirectory = false;
  }

  if ((targetIsDirectory && !exactIgnored) || (!targetExists && !exactIgnored && dirIgnored)) {
    return {
      ok: false,
      relPath: normalized,
      code: 'TRAILING_SLASH_ONLY',
      message: `Shared path '${normalized}' is ignored only with a trailing slash ('${normalized}/'), which Git does not apply to symlinks. Add '${normalized}' without a trailing slash to .gitignore.`,
    };
  }

  if (targetExists && !targetIsDirectory && !exactIgnored) {
    return {
      ok: false,
      relPath: normalized,
      code: 'NOT_IGNORED',
      message: `Shared path '${normalized}' is not ignored by Git. Add '${normalized}' (without trailing slash) to .gitignore.`,
    };
  }

  return {
    ok: true,
    relPath: normalized,
    targetExists,
    targetIsDirectory,
  };
}

/** Write dictionary or object to file atomically with flush, fsync, and rename. */
export function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempFile = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempFile, 'w');
    fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempFile, filePath);
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(tempFile)) {
      try {
        fs.unlinkSync(tempFile);
      } catch {
        // ignore
      }
    }
  }
}

export function runGit(directory: string, ...args: string[]): [number, string, string] {
  const res = gitRunGit(directory, ...args);
  return [res.code, res.stdout, res.stderr];
}

export function findRepoRoot(directory: string): string {
  const [code, output] = runGit(directory, 'rev-parse', '--show-toplevel');
  return resolvePath(code === 0 && output ? output : directory);
}

/**
 * Find the primary checkout of a Git repository via `git worktree list --porcelain`.
 * The first worktree entry is guaranteed by Git to be the main worktree.
 */
export function findPrimaryCheckout(directory: string): string {
  const resolvedDir = resolvePath(directory);
  if (!fs.existsSync(resolvedDir)) {
    throw new Error(`Cannot find primary checkout: directory does not exist: '${resolvedDir}'`);
  }
  const [code, output, stderr] = runGit(resolvedDir, 'worktree', 'list', '--porcelain');
  if (code !== 0 || !output) {
    throw new Error(
      `Cannot find primary checkout for '${resolvedDir}': not in a git repository or git command failed (${stderr || 'exit code ' + code}).`,
    );
  }
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      const candidate = line.slice('worktree '.length).trim();
      if (candidate) {
        return resolvePath(candidate);
      }
    }
  }
  throw new Error(`Cannot find primary checkout for '${resolvedDir}': no worktree entry found in git worktree list.`);
}

export function getConfigFilePath(repoRoot: string): string {
  return path.join(repoRoot, CONFIG_REL_PATH);
}

export function parseRepoFromUrl(url: string): string | null {
  if (!url) return null;
  const cleanUrl = url.trim().replace(/\/+$/, '');
  const match = /[:/]([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(cleanUrl);
  if (match) {
    const owner = match[1];
    const repo = match[2];
    if (owner === 'git' && cleanUrl.includes('/')) {
      const parts = cleanUrl.split('/');
      if (parts.length >= 2) {
        let repoPart = parts[parts.length - 1];
        if (repoPart.endsWith('.git')) repoPart = repoPart.slice(0, -4);
        return `${parts[parts.length - 2]}/${repoPart}`;
      }
    }
    return `${owner}/${repo}`;
  }
  const parentPath = path.dirname(cleanUrl);
  const parent = parentPath === '.' ? '' : path.basename(parentPath);
  const stem = path.parse(cleanUrl).name;
  return parent && stem ? `${parent}/${stem}` : null;
}

export function probeGitRemotes(repoRoot: string): string[] {
  return listRemotes(repoRoot);
}

export function probeDefaultBranch(repoRoot: string, remote = 'origin'): string | null {
  const [refCode, ref] = runGit(repoRoot, 'symbolic-ref', `refs/remotes/${remote}/HEAD`);
  if (refCode === 0 && ref) return ref.split('/').at(-1)!;
  const [urlCode, url] = runGit(repoRoot, 'remote', 'get-url', remote);
  if (urlCode === 0 && url) {
    const result = spawnSync('gh', ['repo', 'view', url, '--json', 'defaultBranchRef'], {
      cwd: repoRoot, encoding: 'utf8', timeout: 5000,
    });
    if (result.status === 0) {
      try {
        const metadata: unknown = JSON.parse(result.stdout);
        if (isRecord(metadata) && isRecord(metadata.defaultBranchRef) && typeof metadata.defaultBranchRef.name === 'string' && metadata.defaultBranchRef.name) {
          return metadata.defaultBranchRef.name;
        }
      } catch { /* Continue probing local repository facts. */ }
    }
  }
  const [headCode, head] = runGit(repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (headCode === 0 && head && head !== 'HEAD') return head;
  const [branchesCode, output] = runGit(repoRoot, 'branch', '--format=%(refname:short)');
  if (branchesCode === 0 && output) {
    const branches = output.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (branches.length === 1) return branches[0];
    if (branches.includes('main') && !branches.includes('master')) return 'main';
    if (branches.includes('master') && !branches.includes('main')) return 'master';
  }
  return null;
}

interface InternalLoadedConfig {
  primaryCheckout: string;
  configPath: string;
  data: Record<string, unknown> | null;
}

function loadWorkspaceConfigHelper(
  options: LoadWorkspaceConfigOptions,
): InternalLoadedConfig {
  if (!options || typeof options !== 'object' || typeof options.repoDir !== 'string') {
    throw new Error('loadWorkspaceConfig requires an options object with repoDir');
  }
  const sourceCheckout = resolvePath(options.repoDir);
  const primaryCheckout = findPrimaryCheckout(sourceCheckout);

  let resolvedConfigPath: string;

  if (options.configPath !== undefined) {
    resolvedConfigPath = path.isAbsolute(options.configPath)
      ? resolvePath(options.configPath)
      : resolvePath(path.resolve(sourceCheckout, options.configPath));
    if (!fs.existsSync(resolvedConfigPath)) {
      throw new Error(`Specified workspace configuration file does not exist: ${resolvedConfigPath}`);
    }
  } else {
    resolvedConfigPath = getConfigFilePath(primaryCheckout);
    if (!fs.lstatSync(resolvedConfigPath, { throwIfNoEntry: false })) {
      return {
        primaryCheckout,
        configPath: resolvedConfigPath,
        data: null,
      };
    }
  }

  let rawContent: string;
  try {
    rawContent = fs.readFileSync(resolvedConfigPath, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot read workspace configuration at ${resolvedConfigPath}: ${String(error)}. Please run '/pc-config' to reconfigure.`,
      { cause: error },
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(rawContent);
  } catch (error) {
    throw new Error(
      `Malformed JSON in workspace configuration at ${resolvedConfigPath}: ${String(error)}. Please run '/pc-config' to reconfigure.`,
      { cause: error },
    );
  }

  if (!isRecord(data)) {
    throw new Error(
      `Workspace configuration at ${resolvedConfigPath} must be a JSON object. Please run '/pc-config' to reconfigure.`,
    );
  }

  return {
    primaryCheckout,
    configPath: resolvedConfigPath,
    data,
  };
}

export function loadWorkspaceConfig(
  options: LoadWorkspaceConfigOptions,
): SavedWorkspaceConfig | null {
  const result = loadWorkspaceConfigHelper(options);
  if (!result.data) {
    return null;
  }
  return {
    primaryCheckout: result.primaryCheckout,
    configPath: result.configPath,
    data: result.data,
  };
}

function validatePrHygiene(value: unknown): string[] {
  if (value === undefined) return [];
  const field = 'pr_hygiene.max_blob_bytes_by_path';
  if (!isRecord(value) || !isRecord(value.max_blob_bytes_by_path) || Object.keys(value).length !== 1) {
    return [`Expected '${field}' to be an object and the only field in 'pr_hygiene'`];
  }

  const errors: string[] = [];
  for (const [file, bytes] of Object.entries(value.max_blob_bytes_by_path)) {
    const { items } = normalizeRelativePathList([file], field);
    if (items[0] !== file || /[\0\r\n]/.test(file)) {
      errors.push(`Field '${field}' requires an exact repository-relative path, received ${JSON.stringify(file)}`);
    }
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
      errors.push(`Field '${field}' requires a positive safe integer byte limit for ${JSON.stringify(file)}`);
    }
  }
  return errors;
}

/** Read the primary checkout's optional PR settings independently of compute and delivery setup. */
export function loadPrHygieneConfig(repoDir: string): PrHygieneConfig | undefined {
  const saved = loadWorkspaceConfig({ repoDir });
  if (saved?.data.pr_hygiene === undefined) return undefined;
  // A PR checked out in the primary worktree must not grant itself a higher limit.
  if (fs.realpathSync(saved.configPath) !== saved.configPath ||
      git(saved.primaryCheckout, 'ls-files', '--', `:(literal,icase)${CONFIG_REL_PATH}`)) {
    throw new Error(`PR hygiene requires an untracked, non-symlinked configuration at ${saved.configPath}`);
  }
  const errors = validatePrHygiene(saved.data.pr_hygiene);
  if (errors.length) {
    throw new Error(`Invalid PR hygiene configuration at ${saved.configPath}: ${errors.join('; ')}`);
  }
  return saved.data.pr_hygiene as PrHygieneConfig;
}

function pathsOverlapOrNest(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function validateWorkspaceConfig(data: unknown, repoRoot?: string): string[] {
  if (!isRecord(data)) return ['Workspace configuration must be a JSON object'];
  const errors: string[] = [];

  for (const key of Object.keys(data)) {
    if (!ALLOWED_KEY_SET.has(key)) {
      errors.push(`Unknown or unsupported field '${key}' in workspace configuration`);
    }
  }

  if (data.schema_version !== SCHEMA_VERSION) {
    errors.push(`Invalid schema_version '${String(data.schema_version)}'. Expected '${SCHEMA_VERSION}'`);
  }
  const fields: Record<string, string> = {
    delivery_target: "Target repository (e.g. 'owner/repo')",
    base_remote: "Mainline base git remote (e.g. 'origin')",
    push_remote: "Feature push git remote (e.g. 'origin')",
    base_branch: "Mainline base branch (e.g. 'main')",
    worktree_container: "Worktree container directory (e.g. '../project-worktrees')",
  };
  for (const [key, description] of Object.entries(fields)) {
    if (typeof data[key] !== 'string' || !data[key].trim()) {
      errors.push(`Missing or empty required field '${key}' (${description})`);
    }
  }
  if ('workflow' in data && (typeof data.workflow !== 'string' || !data.workflow.trim())) {
    errors.push("Field 'workflow' must be a non-empty string");
  }
  for (const field of ['delivery_attempts_max', 'replans_max']) {
    if (field in data && (!Number.isInteger(data[field]) || (data[field] as number) < 0)) {
      errors.push(`Field '${field}' must be an integer >= 0`);
    }
  }
  const sharedRes =
    'shared_paths' in data && data.shared_paths !== undefined
      ? normalizeRelativePathList(data.shared_paths, 'shared_paths', { allowGlobs: false })
      : { items: [], errors: [] };
  const outputRes =
    'output_paths' in data && data.output_paths !== undefined
      ? normalizeRelativePathList(data.output_paths, 'output_paths', { allowGlobs: false })
      : { items: [], errors: [] };
  const cleanableRes =
    'cleanable_ignored' in data && data.cleanable_ignored !== undefined
      ? normalizeRelativePathList(data.cleanable_ignored, 'cleanable_ignored', { allowGlobs: true })
      : { items: [], errors: [] };

  errors.push(...sharedRes.errors, ...outputRes.errors, ...cleanableRes.errors);

  for (const [field, items] of [
    ['shared_paths', sharedRes.items],
    ['cleanable_ignored', cleanableRes.items],
  ] as const) {
    for (const entry of items) {
      if (isManagedPixiPath(entry)) {
        errors.push(
          `Configured ${field} entry '${entry}' must not include managed Pixi directory '.pixi'; keep '/.pixi' git-ignored and managed solely in the primary checkout via 'pc-workspace runtime'`,
        );
      }
    }
  }

  for (const shared of sharedRes.items) {
    for (const output of outputRes.items) {
      if (pathsOverlapOrNest(shared, output)) {
        errors.push(`Configured output_paths entry '${output}' overlaps with shared_paths entry '${shared}'`);
      }
    }
  }

  errors.push(...validatePrHygiene(data.pr_hygiene));
  if ('compute' in data && data.compute !== undefined) {
    errors.push(...validateCompute(data.compute));
  }

  if (repoRoot && fs.existsSync(repoRoot)) {
    const remotes = probeGitRemotes(repoRoot);
    for (const field of ['base_remote', 'push_remote']) {
      const value = typeof data[field] === 'string' ? data[field].trim() : '';
      if (remotes.length && value && !remotes.includes(value)) {
        errors.push(`Configured ${field} '${value}' does not exist in git remotes: ${JSON.stringify(remotes)}`);
      }
    }
  }
  return errors;
}

/** Resolve a snapshot using explicit values, validated project configuration, then Git facts. */
export function resolveWorkspaceConfig(options: ResolveWorkspaceConfigOptions): ResolvedWorkspaceConfig {
  if (!options || typeof options !== 'object') {
    throw new Error('resolveWorkspaceConfig requires an options object');
  }
  const loaded = loadWorkspaceConfigHelper({
    repoDir: options.repoDir,
    configPath: options.configPath,
  });

  const primaryCheckout = loaded.primaryCheckout;

  let configData: Record<string, unknown> = {};
  if (loaded.data) {
    configData = loaded.data;
    const errors = validateWorkspaceConfig(configData, primaryCheckout);
    if (errors.length) {
      throw new Error(
        `Workspace configuration at ${loaded.configPath} is invalid:\n  - ${errors.join('\n  - ')}\nPlease run '/pc-config' to reconfigure.`,
      );
    }
  } else if (options.requireFile) {
    throw new Error(
      `Workspace configuration missing at ${loaded.configPath}. Please run '/pc-config' to initialize.`,
    );
  }

  const overrides = options.overrides ?? {};
  const remotes = probeGitRemotes(primaryCheckout);

  const explicitOrFile = (key: keyof WorkspaceConfigOverrides): string | undefined => {
    const overrideVal = overrides[key];
    if (typeof overrideVal === 'string' && overrideVal.trim() !== '') {
      return overrideVal.trim();
    }
    const fileVal = configData[key];
    if (typeof fileVal === 'string' && fileVal.trim() !== '') {
      return fileVal.trim();
    }
    return undefined;
  };

  const baseRemote = explicitOrFile('base_remote') ?? (
    remotes.includes('upstream')
      ? 'upstream'
      : remotes.includes('origin')
      ? 'origin'
      : remotes.length === 1
      ? remotes[0]
      : undefined
  );
  if (!baseRemote) {
    throw new Error(
      "Cannot determine base_remote: configuration missing or undetectable from repository remotes. Do not guess fallback defaults. Please run '/pc-config' or specify --base-remote explicitly.",
    );
  }

  const pushRemote = explicitOrFile('push_remote') ?? (
    remotes.includes('upstream') && remotes.includes('origin')
      ? 'origin'
      : baseRemote
  );

  let deliveryTarget = explicitOrFile('delivery_target');
  if (!deliveryTarget) {
    const [code, url] = runGit(primaryCheckout, 'remote', 'get-url', baseRemote);
    deliveryTarget = code === 0 ? parseRepoFromUrl(url) ?? undefined : undefined;
    if (!deliveryTarget && remotes.includes('origin') && baseRemote !== 'origin') {
      const [originCode, originUrl] = runGit(primaryCheckout, 'remote', 'get-url', 'origin');
      deliveryTarget = originCode === 0 ? parseRepoFromUrl(originUrl) ?? undefined : undefined;
    }
  }
  if (!deliveryTarget) {
    throw new Error(
      `Cannot determine delivery_target: configuration missing or undetectable from remote '${baseRemote}'. Do not guess fallback defaults like 'local/repo'. Please run '/pc-config' or specify --delivery-target explicitly.`,
    );
  }

  const baseBranch = explicitOrFile('base_branch') ?? probeDefaultBranch(primaryCheckout, baseRemote);
  if (!baseBranch) {
    throw new Error(
      `Cannot determine base_branch from remote '${baseRemote}'. Do not guess fallback defaults like 'main'. Please run '/pc-config' or specify --base-branch explicitly.`,
    );
  }

  const container = explicitOrFile('worktree_container') ?? DEFAULT_WORKTREE_CONTAINER;
  const worktreeContainerResolved = path.isAbsolute(container)
    ? resolvePath(container)
    : resolvePath(path.resolve(primaryCheckout, container));

  const resolvePathList = (
    key: 'shared_paths' | 'output_paths' | 'cleanable_ignored',
    allowGlobs: boolean,
  ): string[] => {
    const raw = overrides[key] !== undefined ? overrides[key] : configData[key];
    if (raw === undefined) return [];
    const { items, errors } = normalizeRelativePathList(raw, key, { allowGlobs });
    if (errors.length) {
      throw new Error(`Invalid workspace configuration:\n  - ${errors.join('\n  - ')}`);
    }
    return items;
  };

  const resolvedPayload = {
    schema_version: SCHEMA_VERSION,
    delivery_target: deliveryTarget,
    base_remote: baseRemote,
    push_remote: pushRemote,
    base_branch: baseBranch,
    worktree_container: container,
    workflow: explicitOrFile('workflow') ?? DEFAULT_WORKFLOW,
    delivery_attempts_max: Number(
      overrides.delivery_attempts_max ?? configData.delivery_attempts_max ?? DEFAULT_DELIVERY_ATTEMPTS_MAX,
    ),
    replans_max: Number(
      overrides.replans_max ?? configData.replans_max ?? DEFAULT_REPLANS_MAX,
    ),
    shared_paths: resolvePathList('shared_paths', false),
    output_paths: resolvePathList('output_paths', false),
    cleanable_ignored: resolvePathList('cleanable_ignored', true),
    ...(configData.pr_hygiene !== undefined ? { pr_hygiene: configData.pr_hygiene as PrHygieneConfig } : {}),
    ...(configData.compute !== undefined ? { compute: configData.compute as ComputeConfig } : {}),
  };

  const errors = validateWorkspaceConfig(resolvedPayload, primaryCheckout);
  if (errors.length) {
    throw new Error(`Resolved workspace configuration is invalid:\n  - ${errors.join('\n  - ')}`);
  }

  return {
    ...resolvedPayload,
    repo_checkout: primaryCheckout,
    worktree_container_resolved: worktreeContainerResolved,
  };
}

/**
 * Single validated atomic save path for `.paper-craft/workspace-config.json`.
 * Used by both `init` and `compute set`.
 */
export function saveWorkspaceConfig<T extends Record<string, unknown> = Record<string, unknown>>(
  options: SaveWorkspaceConfigOptions,
): SaveWorkspaceConfigResult<T> {
  const {
    primaryCheckout,
    config,
    force = false,
    configPath,
    pruneUnknownKeys = false,
    validationErrorHeading = 'Workspace configuration validation failed',
  } = options;
  if (!primaryCheckout) {
    throw new Error('primaryCheckout is required');
  }

  const targetPath =
    configPath !== undefined
      ? path.isAbsolute(configPath)
        ? configPath
        : path.resolve(primaryCheckout, configPath)
      : getConfigFilePath(primaryCheckout);

  if (!force && fs.existsSync(targetPath)) {
    throw new Error(`Configuration already exists at ${targetPath}. Use force to overwrite.`);
  }

  let configToSave: unknown = config;
  if (pruneUnknownKeys && isRecord(config)) {
    const pruned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(config)) {
      if (ALLOWED_KEY_SET.has(key)) {
        pruned[key] = value;
      }
    }
    configToSave = pruned;
  }

  const errors = validateWorkspaceConfig(configToSave, primaryCheckout);
  if (errors.length) {
    throw new Error(`${validationErrorHeading}:\n  - ${errors.join('\n  - ')}`);
  }

  atomicWriteJson(targetPath, configToSave);

  const resolved = resolveWorkspaceConfig({
    repoDir: primaryCheckout,
    configPath: targetPath,
    requireFile: true,
  });

  return {
    configPath: targetPath,
    config: configToSave as T,
    resolved,
  };
}
