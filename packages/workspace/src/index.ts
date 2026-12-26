/**
 * Workspace package public API.
 *
 * Implements Section 4, 5 & 6 of WORKSPACE_TYPESCRIPT_REFACTOR_PLAN.md.
 */

export * from './types.js';
export {
  inspectRuntimeReadiness,
  runRuntimeTask,
  runtime,
  type RuntimeReadiness,
  type RuntimeRequest,
  type RunRuntimeTaskRequest,
  type RunRuntimeTaskResult,
} from './runtime.js';
export { prepare } from './prepare.js';
export { cleanup } from './cleanup.js';
export { reconcilePrimaryCheckout } from './primary.js';
export { verifyAssignedEnvironment, type AssignedEnvironment, type VerifiedEnvironment } from './verify.js';
export {
  collectDiffSummary,
  getRemoteUrl,
  isValidCommitSha,
  type DiffSummary,
} from './git.js';
export { assertEnvironmentHygiene } from './env-hygiene.js';
export {
  classifyWorktreeEnvDir,
  isManagedPixiPath,
  isSymlinkShareableRuntimeEnv,
  type WorktreeEnvKind,
} from './env-policy.js';
export {
  SCHEMA_VERSION,
  CONFIG_REL_PATH,
  ALLOWED_PAPER_CRAFT_FILES,
  ALLOWED_PAPER_CRAFT_RUNTIME_DIRS,
  ALLOWED_WORKSPACE_CONFIG_KEYS,
  DEFAULT_WORKTREE_CONTAINER,
  DEFAULT_WORKFLOW,
  DEFAULT_CLEANABLE_IGNORED,
  resolveCleanableIgnored,
  DEFAULT_DELIVERY_ATTEMPTS_MAX,
  DEFAULT_REPLANS_MAX,
  type PrHygieneConfig,
  type ResolvedWorkspaceConfig,
  type WorkspaceConfigOverrides,
  type ResolveWorkspaceConfigOptions,
  type LoadWorkspaceConfigOptions,
  type SavedWorkspaceConfig,
  type SaveWorkspaceConfigOptions,
  type SaveWorkspaceConfigResult,
  type ArtifactDeclaration,
  type SharedPathHygieneErrorCode,
  type SharedPathHygieneResult,
  findPrimaryCheckout,
  parseRepoFromUrl,
  normalizeRelativePathList,
  validateSharedPathGitHygiene,
  loadPrHygieneConfig,
  loadWorkspaceConfig,
  validateWorkspaceConfig,
  resolveWorkspaceConfig,
  saveWorkspaceConfig,
  buildArtifactDeclaration,
  requireComputeConfig,
} from './config.js';
export {
  hasRemoteComputeRoutes,
  isLegacyRawPixiCommand,
  isLocalCheckAllowed,
  isLocalRuntimeTaskAllowed,
  resolveRoute,
  validateCompute,
  type ComputeBackendConfig,
  type ComputeConfig,
  type ComputeLocalCheck,
  type ComputeManagedPixiLocalCheck,
  type ComputeRouteName,
  type ComputeStandaloneLocalCheck,
  type ComputeTransport,
  type ResolvedComputeBackend,
  type ValidateComputeOptions,
} from './compute-config.js';
export {
  planRemoteRun,
  type PlanRemoteRunOptions,
  type RemoteRunPlan,
} from './remote-plan.js';
export {
  findUnknownWorkspaceConfigKeys,
  prepareWorkspaceConfigInitialization,
  saveWorkspaceConfigInitialization,
  type WorkspaceConfigDraft,
  type WorkspaceConfigInitOverrides,
  type WorkspaceConfigInitPreparation,
  type SaveWorkspaceConfigInitializationOptions,
} from './initialization.js';
export { prepareSnakemakeCleanup } from './snakemake-cleanup.js';
export {
  auditWorkspaceProject,
  type FilesystemEntryKind,
  type PaperCraftDirEntryAudit,
  type RootEntryAudit,
  type WorkspaceProjectAudit,
} from './audit.js';
export {
  suspendWork,
  inspectWork,
  resumeWork,
  finishWork,
  type HandoffContext,
  type HandoffResult,
} from './handoff.js';
export { issueWorkScope } from './task-io.js';
export { verifyLayoutGate } from './layout-gate.js';
