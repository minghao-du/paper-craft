import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveRoute,
  type ComputeRouteName,
  type ResolvedComputeBackend,
} from './compute-config.js';
import {
  buildArtifactDeclaration,
  requireComputeConfig,
  resolveWorkspaceConfig,
  type ArtifactDeclaration,
} from './config.js';
import { git, resolvePath } from './git.js';
import { matchesAnyPattern } from './ignored-policy.js';

export interface PlanRemoteRunOptions {
  repoDir: string;
  route: ComputeRouteName;
  checkout: string;
}

export interface RemoteRunPlan {
  backend: ResolvedComputeBackend;
  run_root: string;
  allocate_script: string;
  staging_manifest_path: string;
  artifact_declaration: ArtifactDeclaration;
  transfer_hint: string;
  deliver_command: string;
}

function shQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildAllocateScript(remoteWorkspace: string, runRoot: string): string {
  const qDurable = shQuote(remoteWorkspace);
  const qDotGit = shQuote(`${remoteWorkspace}/.git`);
  const qRunRoot = shQuote(runRoot);
  const qCode = shQuote(`${runRoot}/code`);
  const qOutput = shQuote(`${runRoot}/output`);
  const qControl = shQuote(`${runRoot}/control`);
  const qLogs = shQuote(`${runRoot}/control/logs`);

  return [
    '#!/bin/sh',
    'set -eu',
    `if [ ! -d ${qDurable} ]; then`,
    `  echo "Durable root does not exist: ${remoteWorkspace}" >&2`,
    '  exit 1',
    'fi',
    `if [ -e ${qDotGit} ] || [ -L ${qDotGit} ]; then`,
    `  echo "Durable root must not contain .git: ${remoteWorkspace}" >&2`,
    '  exit 1',
    'fi',
    `mkdir ${qRunRoot}`,
    `mkdir ${qCode} ${qOutput} ${qControl}`,
    `mkdir ${qLogs}`,
    '',
  ].join('\n');
}

function matchesRootPrefix(relPath: string, roots: readonly string[]): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return roots.some((root) => norm === root || norm.startsWith(`${root}/`));
}

function writeStagingManifest(
  checkout: string,
  sharedPaths: readonly string[],
  artifactDeclaration: ArtifactDeclaration,
): string {
  const rawList = git(
    checkout,
    '-c',
    'core.quotePath=false',
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
  );
  const candidates = rawList.split('\0').filter(Boolean);
  const patternExclusions = ['.git', '_ignore', ...artifactDeclaration.disposable];
  const rootExclusions = [...sharedPaths, ...artifactDeclaration.outputs];

  const included = candidates
    .filter(
      (relPath) =>
        matchesAnyPattern(relPath, patternExclusions) === null &&
        !matchesRootPrefix(relPath, rootExclusions),
    )
    .sort();

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-remote-plan-'));
  const manifestPath = path.join(tempDir, 'staging-manifest.txt');
  const content = included.length > 0 ? `${included.join('\n')}\n` : '';
  fs.writeFileSync(manifestPath, content, 'utf8');
  return manifestPath;
}

/**
 * Plan a remote SSH run workspace, staging manifest, and artifact delivery contract.
 */
export function planRemoteRun(options: PlanRemoteRunOptions): RemoteRunPlan {
  const resolvedConfig = resolveWorkspaceConfig({
    repoDir: options.repoDir,
    requireFile: true,
  });
  const compute = requireComputeConfig(resolvedConfig);
  const backend = resolveRoute(compute, options.route);

  if (backend.transport === 'platform') {
    throw new Error(
      `Remote plan is not supported for backend '${backend.name}' with transport 'platform'; remote workspace lifecycle is handled by the platform skill (${backend.platform_skill}).`,
    );
  }

  const resolvedCheckout = resolvePath(options.checkout);
  const runId = crypto.randomBytes(6).toString('hex');
  const runRoot = `${backend.remote_workspace}.run.${runId}`;
  const allocateScript = buildAllocateScript(backend.remote_workspace, runRoot);
  const artifactDeclaration = buildArtifactDeclaration(resolvedConfig);
  const stagingManifestPath = writeStagingManifest(
    resolvedCheckout,
    resolvedConfig.shared_paths,
    artifactDeclaration,
  );

  const transferHint = `rsync -a --files-from=${stagingManifestPath} ${resolvedCheckout}/ ${backend.connection}:${runRoot}/code/`;
  const deliverCommand = `python3 ${runRoot}/control/deliver-artifacts.py --scratch ${runRoot}/output --project ${backend.remote_workspace} --declaration ${runRoot}/control/artifacts.json`;

  return {
    backend,
    run_root: runRoot,
    allocate_script: allocateScript,
    staging_manifest_path: stagingManifestPath,
    artifact_declaration: artifactDeclaration,
    transfer_hint: transferHint,
    deliver_command: deliverCommand,
  };
}
