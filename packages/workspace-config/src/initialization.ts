import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_WORKSPACE_CONFIG_KEYS,
  DEFAULT_DELIVERY_ATTEMPTS_MAX,
  DEFAULT_REPLANS_MAX,
  DEFAULT_WORKFLOW,
  DEFAULT_WORKTREE_CONTAINER,
  SCHEMA_VERSION,
  atomicWriteJson,
  findPrimaryCheckout,
  getConfigFilePath,
  loadWorkspaceConfig,
  parseRepoFromUrl,
  probeDefaultBranch,
  probeGitRemotes,
  resolveWorkspaceConfig,
  runGit,
  validateWorkspaceConfig,
  type ResolvedWorkspaceConfig,
} from './config.js';
import { migrateOutputDeletionRules } from './snakemake-cleanup.js';

const ALLOWED_KEY_SET = new Set<string>(ALLOWED_WORKSPACE_CONFIG_KEYS);

/**
 * Return configuration keys that are not in the canonical `ALLOWED_WORKSPACE_CONFIG_KEYS` schema.
 */
export function findUnknownWorkspaceConfigKeys(data: Record<string, unknown>): string[] {
  return Object.keys(data).filter((key) => !ALLOWED_KEY_SET.has(key));
}

export interface WorkspaceConfigDraft {
  schema_version: string;
  delivery_target: string;
  base_remote: string;
  push_remote: string;
  base_branch: string;
  worktree_container: string;
  workflow: string;
  delivery_attempts_max: number;
  replans_max: number;
  [key: string]: unknown;
}

export interface WorkspaceConfigInitOverrides {
  delivery_target?: string;
  deliveryTarget?: string;
  'delivery-target'?: string;
  base_remote?: string;
  baseRemote?: string;
  'base-remote'?: string;
  push_remote?: string;
  pushRemote?: string;
  'push-remote'?: string;
  base_branch?: string;
  baseBranch?: string;
  'base-branch'?: string;
  worktree_container?: string;
  worktreeContainer?: string;
  'worktree-container'?: string;
  workflow?: string;
  delivery_attempts_max?: number | string;
  deliveryAttemptsMax?: number | string;
  'delivery-attempts-max'?: number | string;
  replans_max?: number | string;
  replansMax?: number | string;
  'replans-max'?: number | string;
  [key: string]: unknown;
}

export interface WorkspaceConfigInitPreparation {
  primaryCheckout: string;
  configPath: string;
  configExists: boolean;
  remotes: string[];
  isFork: boolean;
  draft: WorkspaceConfigDraft;
  addedCleanupRules: string[];
  removedCleanupRules: string[];
  unknownKeys: string[];
  savedConfig: Record<string, unknown> | null;
}

export interface SaveWorkspaceConfigInitializationOptions {
  primaryCheckout: string;
  config: unknown;
  force?: boolean;
  configPath?: string;
  pruneUnknownKeys?: boolean;
}

export interface SaveWorkspaceConfigResult {
  configPath: string;
  config: WorkspaceConfigDraft;
  resolved: ResolvedWorkspaceConfig;
}

function getOverride<T = unknown>(overrides: Record<string, unknown>, ...keys: string[]): T | undefined {
  for (const key of keys) {
    if (key in overrides && overrides[key] !== undefined && overrides[key] !== null) {
      return overrides[key] as T;
    }
  }
  return undefined;
}

/**
 * Prepares a workspace configuration draft from saved values, project facts, and overrides.
 * Pure business logic: does not write files or interact with terminal I/O.
 */
export function prepareWorkspaceConfigInitialization(
  repoDir: string = '.',
  overrides: Record<string, unknown> = {},
): WorkspaceConfigInitPreparation {
  const primaryCheckout = findPrimaryCheckout(repoDir);
  const configPath = getConfigFilePath(primaryCheckout);
  const savedConfig = fs.existsSync(configPath)
    ? loadWorkspaceConfig({ repoDir: primaryCheckout })?.data ?? null
    : null;
  const setting = <T>(field: string, ...aliases: string[]): T | undefined =>
    getOverride<T>(overrides, field, ...aliases) ?? getOverride<T>(savedConfig ?? {}, field);

  const remotes = probeGitRemotes(primaryCheckout);

  let baseRemote: string;
  const rawBaseRemote = setting<string>('base_remote', 'base-remote', 'baseRemote');
  if (rawBaseRemote !== undefined && String(rawBaseRemote).trim()) {
    baseRemote = String(rawBaseRemote).trim();
    if (remotes.length && !remotes.includes(baseRemote)) {
      throw new Error(
        `Specified base_remote '${baseRemote}' does not exist in git remotes: ${JSON.stringify(remotes)}`,
      );
    }
  } else {
    if (remotes.includes('upstream')) {
      baseRemote = 'upstream';
    } else if (remotes.includes('origin')) {
      baseRemote = 'origin';
    } else if (remotes.length === 1) {
      baseRemote = remotes[0];
    } else if (remotes.length === 0) {
      throw new Error(
        'No git remotes configured in repository. Cannot determine remote without explicit --base-remote.',
      );
    } else {
      throw new Error(
        `Multiple remotes configured (${JSON.stringify(remotes)}) without origin or upstream. Please specify --base-remote explicitly.`,
      );
    }
  }

  let pushRemote: string;
  const rawPushRemote = setting<string>('push_remote', 'push-remote', 'pushRemote');
  if (rawPushRemote !== undefined && String(rawPushRemote).trim()) {
    pushRemote = String(rawPushRemote).trim();
    if (remotes.length && !remotes.includes(pushRemote)) {
      throw new Error(
        `Specified push_remote '${pushRemote}' does not exist in git remotes: ${JSON.stringify(remotes)}`,
      );
    }
  } else {
    if (remotes.includes('upstream') && remotes.includes('origin')) {
      pushRemote = 'origin';
    } else {
      pushRemote = baseRemote;
    }
  }

  let deliveryTarget: string;
  const rawDeliveryTarget = setting<string>('delivery_target', 'delivery-target', 'deliveryTarget');
  if (rawDeliveryTarget !== undefined && String(rawDeliveryTarget).trim()) {
    deliveryTarget = String(rawDeliveryTarget).trim();
  } else {
    let probedTarget: string | null = null;
    const [code, remoteUrl] = runGit(primaryCheckout, 'remote', 'get-url', baseRemote);
    if (code === 0 && remoteUrl) {
      probedTarget = parseRepoFromUrl(remoteUrl);
    }
    if (!probedTarget && remotes.includes('origin') && baseRemote !== 'origin') {
      const [originCode, originUrl] = runGit(primaryCheckout, 'remote', 'get-url', 'origin');
      if (originCode === 0 && originUrl) {
        probedTarget = parseRepoFromUrl(originUrl);
      }
    }
    if (!probedTarget) {
      throw new Error(
        `Cannot determine delivery_target from remote '${baseRemote}'. Facts cannot be confirmed. Please specify --delivery-target explicitly.`,
      );
    }
    deliveryTarget = probedTarget;
  }

  let baseBranch: string;
  const rawBaseBranch = setting<string>('base_branch', 'base-branch', 'baseBranch');
  if (rawBaseBranch !== undefined && String(rawBaseBranch).trim()) {
    baseBranch = String(rawBaseBranch).trim();
  } else {
    const probedBranch = probeDefaultBranch(primaryCheckout, baseRemote);
    if (!probedBranch) {
      throw new Error(
        `Cannot determine base_branch from remote '${baseRemote}'. Facts cannot be confirmed. Please specify --base-branch explicitly.`,
      );
    }
    baseBranch = probedBranch;
  }

  const rawWorktreeContainer = setting<string>(
    'worktree_container',
    'worktree-container',
    'worktreeContainer',
  );
  const worktreeContainer =
    rawWorktreeContainer !== undefined && String(rawWorktreeContainer).trim()
      ? String(rawWorktreeContainer).trim()
      : DEFAULT_WORKTREE_CONTAINER;

  const rawWorkflow = setting<string>('workflow') ?? getOverride<string>(savedConfig ?? {}, 'default_workflow');
  const workflow =
    rawWorkflow !== undefined && String(rawWorkflow).trim()
      ? String(rawWorkflow).trim()
      : DEFAULT_WORKFLOW;

  let deliveryAttemptsMax = DEFAULT_DELIVERY_ATTEMPTS_MAX;
  const rawAttempts = setting<number | string>(
    'delivery_attempts_max',
    'delivery-attempts-max',
    'deliveryAttemptsMax',
  );
  if (rawAttempts !== undefined) {
    deliveryAttemptsMax = typeof rawAttempts === 'number' ? rawAttempts : Number(rawAttempts);
    if (!Number.isInteger(deliveryAttemptsMax) || deliveryAttemptsMax < 0) {
      throw new Error("Field 'delivery_attempts_max' must be an integer >= 0");
    }
  }

  let replansMax = DEFAULT_REPLANS_MAX;
  const rawReplans = setting<number | string>(
    'replans_max',
    'replans-max',
    'replansMax',
  );
  if (rawReplans !== undefined) {
    replansMax = typeof rawReplans === 'number' ? rawReplans : Number(rawReplans);
    if (!Number.isInteger(replansMax) || replansMax < 0) {
      throw new Error("Field 'replans_max' must be an integer >= 0");
    }
  }

  const isFork = baseRemote !== pushRemote;

  const draft: WorkspaceConfigDraft = {
    ...savedConfig,
    schema_version: SCHEMA_VERSION,
    delivery_target: deliveryTarget,
    base_remote: baseRemote,
    push_remote: pushRemote,
    base_branch: baseBranch,
    worktree_container: worktreeContainer,
    workflow,
    delivery_attempts_max: deliveryAttemptsMax,
    replans_max: replansMax,
  };

  const cleanup = migrateOutputDeletionRules(draft);

  return {
    primaryCheckout,
    configPath,
    configExists: savedConfig !== null,
    savedConfig,
    remotes,
    isFork,
    unknownKeys: findUnknownWorkspaceConfigKeys(cleanup.draft),
    ...cleanup,
  };
}

/**
 * Validates, writes atomically, and resolves workspace configuration.
 * Pure business logic: does not produce terminal output.
 */
export function saveWorkspaceConfigInitialization(
  options: SaveWorkspaceConfigInitializationOptions,
): SaveWorkspaceConfigResult {
  if (!options || typeof options !== 'object') {
    throw new Error('saveWorkspaceConfigInitialization requires an options object');
  }
  const { primaryCheckout, config, force = false, configPath, pruneUnknownKeys = false } = options;
  if (!primaryCheckout || typeof primaryCheckout !== 'string') {
    throw new Error('primaryCheckout is required and must be a string');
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
  if (
    pruneUnknownKeys &&
    config !== null &&
    typeof config === 'object' &&
    !Array.isArray(config)
  ) {
    const pruned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
      if (ALLOWED_KEY_SET.has(key)) {
        pruned[key] = value;
      }
    }
    configToSave = pruned;
  }

  const errors = validateWorkspaceConfig(configToSave, primaryCheckout);
  if (errors.length) {
    throw new Error(`Validation failed during initialization:\n  - ${errors.join('\n  - ')}`);
  }

  atomicWriteJson(targetPath, configToSave);

  const resolved = resolveWorkspaceConfig({
    repoDir: primaryCheckout,
    configPath: targetPath,
    requireFile: true,
  });

  return {
    configPath: targetPath,
    config: configToSave as WorkspaceConfigDraft,
    resolved,
  };
}
