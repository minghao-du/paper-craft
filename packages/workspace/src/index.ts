/**
 * Workspace package public API.
 *
 * Implements Section 4 & 6 of WORKSPACE_TYPESCRIPT_REFACTOR_PLAN.md.
 */

export * from './types.js';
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
