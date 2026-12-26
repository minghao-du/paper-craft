import fs from 'node:fs';
import path from 'node:path';
import { isLegacyRawPixiCommand } from './compute-config.js';
import {
  ALLOWED_PAPER_CRAFT_FILES,
  ALLOWED_PAPER_CRAFT_RUNTIME_DIRS,
  CONFIG_REL_PATH,
  findPrimaryCheckout,
  findRepoRoot,
  getConfigFilePath,
  loadWorkspaceConfig,
  normalizeRelativePathList,
  runGit,
  validateSharedPathGitHygiene,
  validateWorkspaceConfig,
  type SharedPathHygieneResult,
} from './config.js';
import {
  findUnknownWorkspaceConfigKeys,
  prepareWorkspaceConfigInitialization,
  type WorkspaceConfigDraft,
} from './initialization.js';
import { inspectRuntimeReadiness } from './runtime.js';

export type FilesystemEntryKind = 'file' | 'directory' | 'symlink' | 'other';

export interface PaperCraftDirEntryAudit {
  name: string;
  relPath: string;
  kind: FilesystemEntryKind;
  allowed: boolean;
  gitTracked: boolean;
  gitIgnored: boolean;
  ignoreSource: string | null;
}

export interface RootEntryAudit {
  name: string;
  kind: FilesystemEntryKind;
  gitTracked: boolean;
  gitIgnored: boolean;
}

export interface WorkspaceProjectAudit {
  primaryCheckout: string;
  sourceCheckout: string;
  isLinkedWorktree: boolean;
  findings: string[];
  workspaceConfig: {
    exists: boolean;
    configPath: string;
    parseError: string | null;
    validationErrors: string[];
    unknownKeys: string[];
    draft: WorkspaceConfigDraft | null;
    removedCleanupRules: string[];
    addedCleanupRules: string[];
    savedConfig: Record<string, unknown> | null;
  };
  paperCraftDir: {
    exists: boolean;
    canonicalFiles: readonly string[];
    entries: PaperCraftDirEntryAudit[];
  };
  gitHygiene: {
    workspaceConfigFile: {
      gitTracked: boolean;
      gitIgnored: boolean;
      ignoreSource: string | null;
      ignoredViaExcludeOnly: boolean;
    };
    computePolicyFile: {
      exists: boolean;
      gitTracked: boolean;
      gitIgnored: boolean;
      inSharedPaths: boolean;
      worktreeBrokenIfIgnored: boolean;
    };
    projectRefsFile: {
      exists: boolean;
      gitTracked: boolean;
      gitIgnored: boolean;
    };
    projectKnowledgeFile: {
      exists: boolean;
      gitTracked: boolean;
      gitIgnored: boolean;
    };
    researchStateDir: {
      exists: boolean;
      entryExists: boolean;
      gitIgnored: boolean;
      trackedFiles: string[];
    };
    sharedPaths: SharedPathHygieneResult[];
    outputPaths: SharedPathHygieneResult[];
  };
  rootEntries: RootEntryAudit[];
}

function classifyDirent(entry: fs.Dirent): FilesystemEntryKind {
  if (entry.isSymbolicLink()) return 'symlink';
  if (entry.isDirectory()) return 'directory';
  if (entry.isFile()) return 'file';
  return 'other';
}

function isGitTracked(repoDir: string, relPath: string): boolean {
  const [unmatchCode] = runGit(repoDir, 'ls-files', '--error-unmatch', '--', relPath);
  if (unmatchCode === 0) return true;
  const [lsCode, lsStdout] = runGit(repoDir, 'ls-files', '--', relPath);
  return lsCode === 0 && lsStdout.length > 0;
}

function checkGitIgnore(
  repoDir: string,
  relPath: string,
  isDirectory = false,
): { gitIgnored: boolean; ignoreSource: string | null } {
  const candidates = isDirectory ? [relPath, `${relPath}/`] : [relPath];
  for (const candidate of candidates) {
    const [code, stdout] = runGit(repoDir, 'check-ignore', '-v', '--', candidate);
    if (code === 0) {
      const firstLine = stdout.split(/\r?\n/)[0] ?? '';
      const sourcePart = firstLine.split('\t')[0]?.trim() || null;
      return { gitIgnored: true, ignoreSource: sourcePart };
    }
  }
  return { gitIgnored: false, ignoreSource: null };
}

function isIgnoredViaExcludeOnly(gitIgnored: boolean, ignoreSource: string | null): boolean {
  if (!gitIgnored || !ignoreSource) return false;
  const match = /^(.+?):\d+:/.exec(ignoreSource);
  if (!match) return false;
  const sourceFile = match[1].replace(/\\/g, '/');
  const isRepoGitignore =
    sourceFile === '.gitignore' ||
    (!path.isAbsolute(sourceFile) && !sourceFile.startsWith('~/') && sourceFile.endsWith('/.gitignore'));
  return !isRepoGitignore;
}

function sortByName<T extends { name: string }>(entries: T[]): T[] {
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function readRawStringArray(data: Record<string, unknown> | null, key: string): string[] {
  const result: string[] = [];
  if (data && Array.isArray(data[key])) {
    for (const item of data[key]) {
      if (typeof item === 'string' && item.trim()) {
        result.push(item);
      }
    }
  }
  return result;
}

/**
 * Audit repository workspace configuration, `.paper-craft/` contents, Git ignore/tracking hygiene,
 * and top-level directory facts without heuristics or mutations.
 */
export function auditWorkspaceProject(repoDir: string): WorkspaceProjectAudit {
  const primaryCheckout = findPrimaryCheckout(repoDir);
  const sourceCheckout = findRepoRoot(repoDir);
  const isLinkedWorktree = sourceCheckout !== primaryCheckout;

  const configPath = getConfigFilePath(primaryCheckout);
  const configExists = fs.existsSync(configPath);
  let parseError: string | null = null;
  let savedConfig: Record<string, unknown> | null = null;
  let validationErrors: string[] = [];
  let unknownKeys: string[] = [];
  let draft: WorkspaceConfigDraft | null = null;
  let removedCleanupRules: string[] = [];

  try {
    const loaded = loadWorkspaceConfig({ repoDir: primaryCheckout });
    savedConfig = loaded?.data ?? null;
  } catch (err: unknown) {
    parseError = err instanceof Error ? err.message : String(err);
  }

  if (savedConfig !== null) {
    validationErrors = validateWorkspaceConfig(savedConfig, primaryCheckout);
    unknownKeys = findUnknownWorkspaceConfigKeys(savedConfig);
  }

  if (parseError === null) {
    try {
      const prep = prepareWorkspaceConfigInitialization(primaryCheckout);
      draft = prep.draft;
      removedCleanupRules = prep.removedCleanupRules;
    } catch {
      draft = null;
    }
  }

  const allowedFilesSet = new Set<string>(ALLOWED_PAPER_CRAFT_FILES);
  const paperCraftAbs = path.join(primaryCheckout, '.paper-craft');
  let paperCraftExists: boolean;
  try {
    paperCraftExists = fs.statSync(paperCraftAbs).isDirectory();
  } catch {
    paperCraftExists = false;
  }

  const paperCraftEntries: PaperCraftDirEntryAudit[] = [];
  if (paperCraftExists) {
    for (const dirent of fs.readdirSync(paperCraftAbs, { withFileTypes: true })) {
      const kind = classifyDirent(dirent);
      const relPath = `.paper-craft/${dirent.name}`;
      const ignoreInfo = checkGitIgnore(primaryCheckout, relPath, kind === 'directory');
      paperCraftEntries.push({
        name: dirent.name,
        relPath,
        kind,
        allowed: allowedFilesSet.has(dirent.name) || (kind === 'directory' &&
          ALLOWED_PAPER_CRAFT_RUNTIME_DIRS.some((name) => name === dirent.name)),
        gitTracked: isGitTracked(primaryCheckout, relPath),
        gitIgnored: ignoreInfo.gitIgnored,
        ignoreSource: ignoreInfo.ignoreSource,
      });
    }
    sortByName(paperCraftEntries);
  }

  const configTracked = isGitTracked(primaryCheckout, CONFIG_REL_PATH);
  const configIgnore = checkGitIgnore(primaryCheckout, CONFIG_REL_PATH);
  const configExcludeOnly = isIgnoredViaExcludeOnly(configIgnore.gitIgnored, configIgnore.ignoreSource);

  const configuredSharedPaths = readRawStringArray(savedConfig, 'shared_paths');
  const normalizedSharedPaths = normalizeRelativePathList(configuredSharedPaths, 'shared_paths', {
    allowGlobs: false,
  }).items;

  const configuredOutputPaths = readRawStringArray(savedConfig, 'output_paths');

  const computeRelPath = '.paper-craft/compute.md';
  const computeExists = fs.existsSync(path.join(primaryCheckout, '.paper-craft', 'compute.md'));
  const computeTracked = isGitTracked(primaryCheckout, computeRelPath);
  const computeIgnored = checkGitIgnore(primaryCheckout, computeRelPath).gitIgnored;
  const computeInSharedPaths = normalizedSharedPaths.includes(computeRelPath);

  const refsRelPath = '.paper-craft/refs.jsonl';
  const refsExists = fs.existsSync(path.join(primaryCheckout, '.paper-craft', 'refs.jsonl'));
  const refsTracked = isGitTracked(primaryCheckout, refsRelPath);
  const refsIgnored = checkGitIgnore(primaryCheckout, refsRelPath).gitIgnored;

  const knowledgeRelPath = '.paper-craft/knowledge.json';
  const knowledgeExists = fs.existsSync(path.join(primaryCheckout, '.paper-craft', 'knowledge.json'));
  const knowledgeTracked = isGitTracked(primaryCheckout, knowledgeRelPath);
  const knowledgeIgnored = checkGitIgnore(primaryCheckout, knowledgeRelPath).gitIgnored;

  const researchStateExists = fs.existsSync(path.join(primaryCheckout, 'research-state'));
  const researchStateEntryExists = fs.existsSync(
    path.join(primaryCheckout, 'research-state', 'RESEARCH-STATE.local.md'),
  );
  const researchStateIgnored = checkGitIgnore(primaryCheckout, 'research-state/', true).gitIgnored;
  const [lsResearchCode, lsResearchStdout] = runGit(primaryCheckout, 'ls-files', '--', 'research-state');
  const researchStateTrackedFiles =
    lsResearchCode === 0 && lsResearchStdout
      ? lsResearchStdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const sharedPathsAudit = configuredSharedPaths.map((relPath) =>
    validateSharedPathGitHygiene(sourceCheckout, primaryCheckout, relPath),
  );

  const outputPathsAudit: SharedPathHygieneResult[] = configuredOutputPaths.map((relPath) => {
    const hygiene = validateSharedPathGitHygiene(sourceCheckout, primaryCheckout, relPath);
    if (!hygiene.ok) return hygiene;
    const primaryTarget = path.join(primaryCheckout, ...hygiene.relPath.split('/'));
    const lstat = fs.lstatSync(primaryTarget, { throwIfNoEntry: false });
    if (lstat && !hygiene.targetIsDirectory) {
      return {
        ok: false,
        relPath: hygiene.relPath,
        code: 'NOT_A_DIRECTORY',
        message: `Output path '${hygiene.relPath}' already exists in primary checkout as a non-directory entry.`,
      };
    }
    return hygiene;
  });

  const rootEntries: RootEntryAudit[] = [];
  for (const dirent of fs.readdirSync(primaryCheckout, { withFileTypes: true })) {
    if (dirent.name === '.git' || dirent.name === '_ignore') continue;
    const kind = classifyDirent(dirent);
    rootEntries.push({
      name: dirent.name,
      kind,
      gitTracked: isGitTracked(primaryCheckout, dirent.name),
      gitIgnored: checkGitIgnore(primaryCheckout, dirent.name, kind === 'directory').gitIgnored,
    });
  }
  sortByName(rootEntries);

  const findings: string[] = [];
  if (parseError === null && (savedConfig === null || savedConfig.compute === undefined)) {
    findings.push('compute configuration missing; run /pc-config');
  }
  if (
    savedConfig !== null &&
    typeof savedConfig.compute === 'object' &&
    savedConfig.compute !== null &&
    !Array.isArray(savedConfig.compute) &&
    Array.isArray((savedConfig.compute as Record<string, unknown>).local_checks)
  ) {
    const localChecks = (savedConfig.compute as Record<string, unknown>).local_checks as unknown[];
    for (const entry of localChecks) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      if ('command' in record && typeof record.command === 'string' && isLegacyRawPixiCommand(record.command)) {
        findings.push(
          `Legacy raw pixi local_checks command '${record.command}' should migrate to { runtime: 'pixi', task, environment?, scope, loads_workflow }.`,
        );
      } else if (record.runtime === 'pixi' && typeof record.task === 'string') {
        const env = typeof record.environment === 'string' ? record.environment : 'default';
        const readiness = inspectRuntimeReadiness({ directory: primaryCheckout, environment: env });
        if (!readiness.ready) {
          findings.push(
            `Managed Pixi local_checks task '${record.task}' (environment '${env}') is not ready: ${readiness.reasons.join('; ')}`,
          );
        }
      }
    }
  }

  return {
    primaryCheckout,
    sourceCheckout,
    isLinkedWorktree,
    findings,
    workspaceConfig: {
      exists: configExists,
      configPath,
      parseError,
      validationErrors,
      unknownKeys,
      draft,
      addedCleanupRules: [],
      removedCleanupRules,
      savedConfig,
    },
    paperCraftDir: {
      exists: paperCraftExists,
      canonicalFiles: ALLOWED_PAPER_CRAFT_FILES,
      entries: paperCraftEntries,
    },
    gitHygiene: {
      workspaceConfigFile: {
        gitTracked: configTracked,
        gitIgnored: configIgnore.gitIgnored,
        ignoreSource: configIgnore.ignoreSource,
        ignoredViaExcludeOnly: configExcludeOnly,
      },
      computePolicyFile: {
        exists: computeExists,
        gitTracked: computeTracked,
        gitIgnored: computeIgnored,
        inSharedPaths: computeInSharedPaths,
        worktreeBrokenIfIgnored: computeExists && computeIgnored && !computeInSharedPaths,
      },
      projectRefsFile: {
        exists: refsExists,
        gitTracked: refsTracked,
        gitIgnored: refsIgnored,
      },
      projectKnowledgeFile: {
        exists: knowledgeExists,
        gitTracked: knowledgeTracked,
        gitIgnored: knowledgeIgnored,
      },
      researchStateDir: {
        exists: researchStateExists,
        entryExists: researchStateEntryExists,
        gitIgnored: researchStateIgnored,
        trackedFiles: researchStateTrackedFiles,
      },
      sharedPaths: sharedPathsAudit,
      outputPaths: outputPathsAudit,
    },
    rootEntries,
  };
}
