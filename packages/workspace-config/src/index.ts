/**
 * Workspace configuration package public API.
 *
 * Implements Section 4 & 5 of WORKSPACE_TYPESCRIPT_REFACTOR_PLAN.md
 * and Section 6.3 of DIRECTORY_STRUCTURE_REFACTOR_PLAN.md.
 */

export {
  SCHEMA_VERSION,
  CONFIG_REL_PATH,
  ALLOWED_PAPER_CRAFT_FILES,
  ALLOWED_WORKSPACE_CONFIG_KEYS,
  DEFAULT_WORKTREE_CONTAINER,
  DEFAULT_WORKFLOW,
  DEFAULT_PRESERVE_PATHS,
  DEFAULT_CLEANABLE_IGNORED,
  resolvePreservePaths,
  resolveCleanableIgnored,
  DEFAULT_DELIVERY_ATTEMPTS_MAX,
  DEFAULT_REPLANS_MAX,
  type ResolvedWorkspaceConfig,
  type WorkspaceConfigOverrides,
  type ResolveWorkspaceConfigOptions,
  type LoadWorkspaceConfigOptions,
  type SavedWorkspaceConfig,
  type SharedPathHygieneErrorCode,
  type SharedPathHygieneResult,
  findPrimaryCheckout,
  parseRepoFromUrl,
  normalizeRelativePathList,
  validateSharedPathGitHygiene,
  loadWorkspaceConfig,
  validateWorkspaceConfig,
  resolveWorkspaceConfig,
} from './config.js';

export {
  findUnknownWorkspaceConfigKeys,
  prepareWorkspaceConfigInitialization,
  saveWorkspaceConfigInitialization,
  type WorkspaceConfigDraft,
  type WorkspaceConfigInitOverrides,
  type WorkspaceConfigInitPreparation,
  type SaveWorkspaceConfigInitializationOptions,
  type SaveWorkspaceConfigResult,
} from './initialization.js';

export { prepareSnakemakeCleanup } from './snakemake-cleanup.js';

export {
  auditWorkspaceProject,
  type FilesystemEntryKind,
  type PaperCraftDirEntryAudit,
  type RootEntryAudit,
  type WorkspaceProjectAudit,
} from './audit.js';
