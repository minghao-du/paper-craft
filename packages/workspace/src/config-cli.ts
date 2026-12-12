#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { auditWorkspaceProject } from './audit.js';
import {
  findPrimaryCheckout,
  loadWorkspaceConfig,
  resolveCleanableIgnored,
  resolveWorkspaceConfig,
  validateWorkspaceConfig,
  type SavedWorkspaceConfig,
} from './config.js';
import {
  prepareWorkspaceConfigInitialization,
  saveWorkspaceConfigInitialization,
  type WorkspaceConfigInitPreparation,
} from './initialization.js';

const options = {
  'repo-dir': { type: 'string' as const },
  'delivery-target': { type: 'string' as const },
  'base-remote': { type: 'string' as const },
  'push-remote': { type: 'string' as const },
  'base-branch': { type: 'string' as const },
  'worktree-container': { type: 'string' as const },
  workflow: { type: 'string' as const },
  'delivery-attempts-max': { type: 'string' as const },
  'replans-max': { type: 'string' as const },
  'config-json': { type: 'string' as const },
  'prune-unknown': { type: 'boolean' as const },
  defaults: { type: 'boolean' as const },
  yes: { type: 'boolean' as const },
  force: { type: 'boolean' as const },
  help: { type: 'boolean' as const, short: 'h' },
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function printHelp(): void {
  console.log(`Usage: /pc-config [options] [command]

Commands:
  init      Initialize workspace configuration (.paper-craft/workspace-config.json)
  show      Show current workspace configuration
  artifact-policy  Export effective output and disposable paths for an HPC handoff declaration
  validate  Validate workspace configuration against repository and schema
  audit     Audit repository config, .paper-craft/ contents, and Git hygiene as JSON

Options:
  --repo-dir <path>             Path to Git repository checkout (defaults to '.')
  --delivery-target <owner/repo> Upstream delivery target repository
  --base-remote <remote>        Remote to fetch mainline from (e.g. origin, upstream)
  --push-remote <remote>        Remote to push feature branches to (e.g. origin)
  --base-branch <branch>        Mainline base branch (e.g. main)
  --worktree-container <path>   Container directory for disposable worktrees
  --workflow <name>             Workflow name (default: 'default')
  --delivery-attempts-max <n>   Max delivery attempts (default: 3)
  --replans-max <n>             Max replans (default: 2)
  --config-json <json>          Explicit configuration JSON object for init
  --prune-unknown               Strip keys outside the canonical config schema on init
  --defaults, --yes             Accept defaults non-interactively
  --force                       Overwrite existing configuration
  -h, --help                    Show this help message
`);
}

function cmdInitFromJson(values: Record<string, unknown>, repoDir: string): number {
  const pruneUnknownKeys = Boolean(values['prune-unknown']);
  if (typeof values['config-json'] !== 'string') {
    process.stderr.write('Error: --config-json must be a JSON string.\n');
    return 1;
  }
  let parsedConfig: unknown;
  try {
    parsedConfig = JSON.parse(values['config-json']);
  } catch (err: unknown) {
    process.stderr.write(`Error: Invalid JSON passed to --config-json: ${errorMessage(err)}\n`);
    return 1;
  }

  if (parsedConfig === null || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
    process.stderr.write('Error: --config-json must be a JSON object.\n');
    return 1;
  }

  let primaryCheckout: string;
  try {
    primaryCheckout = findPrimaryCheckout(repoDir);
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }

  try {
    const result = saveWorkspaceConfigInitialization({
      primaryCheckout,
      config: parsedConfig,
      force: Boolean(values.force),
      pruneUnknownKeys,
    });
    console.log(JSON.stringify(result.config, null, 2));
    return 0;
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }
}

function cmdInitNonInteractive(values: Record<string, unknown>, repoDir: string): number {
  if (values['config-json'] !== undefined) {
    return cmdInitFromJson(values, repoDir);
  }
  const pruneUnknownKeys = Boolean(values['prune-unknown']);
  let preparation: WorkspaceConfigInitPreparation;
  try {
    preparation = prepareWorkspaceConfigInitialization(repoDir, values);
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }

  const isDefaults = Boolean(values.defaults || values.yes);
  if (preparation.removedCleanupRules.length && !isDefaults) {
    process.stderr.write('Review the removal of legacy output-deletion rules with /pc-config or pass --defaults to accept them.\n');
    return 1;
  }

  try {
    const result = saveWorkspaceConfigInitialization({
      primaryCheckout: preparation.primaryCheckout,
      config: preparation.draft,
      force: true,
      pruneUnknownKeys,
    });
    console.log(JSON.stringify(result.config, null, 2));
    return 0;
  } catch (err: unknown) {
    process.stderr.write(`${errorMessage(err)}\n`);
    return 1;
  }
}

async function cmdInit(values: Record<string, unknown>, repoDir: string): Promise<number> {
  const pruneUnknownKeys = Boolean(values['prune-unknown']);

  if (values['config-json'] !== undefined) {
    return cmdInitFromJson(values, repoDir);
  }

  if (!process.stdin.isTTY) {
    return cmdInitNonInteractive(values, repoDir);
  }

  let preparation: WorkspaceConfigInitPreparation;
  try {
    preparation = prepareWorkspaceConfigInitialization(repoDir, values);
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }

  const isDefaults = Boolean(values.defaults || values.yes);

  if (preparation.configExists && !values.force && !isDefaults) {
    process.stderr.write(`Configuration already exists at ${preparation.configPath}. Use --force to overwrite.\n`);
    return 1;
  }

  let { draft } = preparation;
  const { primaryCheckout, isFork, removedCleanupRules } = preparation;

  const isInteractive = !isDefaults;
  if (isInteractive) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log('=== Paper-craft Workspace Configuration Wizard ===');
      console.log(`Repository Root:    ${primaryCheckout}`);
      if (isFork) {
        console.log('\nFork repository setup detected (distinct upstream and origin remotes):');
        console.log('  - delivery_target: Upstream repository for Issues, PRs, and landing (e.g. upstream-owner/repo)');
        console.log('  - base_remote:     Remote to fetch latest mainline code from (e.g. upstream)');
        console.log('  - push_remote:     Remote to push personal feature branches to (e.g. origin)');
        console.log('  - base_branch:     Mainline base branch on base_remote (e.g. main)');
        console.log('  - worktree_container: Directory container for disposable git worktrees\n');
      } else {
        console.log('\nStandard repository setup detected (origin is canonical base and push remote).\n');
      }

      console.log('delivery_target: Upstream repository for Issues, PRs, and landing (e.g. owner/repo)');
      const ansTarget = (await rl.question(`  Delivery Target [${draft.delivery_target}]: `)).trim();
      const deliveryTarget = ansTarget || draft.delivery_target;

      console.log('base_remote: Remote to fetch latest mainline code from (e.g. upstream or origin)');
      const ansBaseRemote = (await rl.question(`  Base Remote [${draft.base_remote}]: `)).trim();
      const baseRemote = ansBaseRemote || draft.base_remote;

      console.log('push_remote: Remote to push personal feature branches to (e.g. origin)');
      const ansPushRemote = (await rl.question(`  Push Remote [${draft.push_remote}]: `)).trim();
      const pushRemote = ansPushRemote || draft.push_remote;

      console.log('base_branch: Mainline base branch on base_remote (e.g. main)');
      const ansBaseBranch = (await rl.question(`  Base Branch [${draft.base_branch}]: `)).trim();
      const baseBranch = ansBaseBranch || draft.base_branch;

      console.log('worktree_container: Directory container for disposable git worktrees');
      const ansContainer = (await rl.question(`  Worktree Container [${draft.worktree_container}]: `)).trim();
      const worktreeContainer = ansContainer || draft.worktree_container;

      draft = {
        ...draft,
        delivery_target: deliveryTarget,
        base_remote: baseRemote,
        push_remote: pushRemote,
        base_branch: baseBranch,
        worktree_container: worktreeContainer,
      };

      if (removedCleanupRules.length) {
        console.log('Remove these legacy deletion rules for preserved paths:');
        for (const rule of removedCleanupRules) console.log(`  - ${rule}`);
        const answer = (await rl.question('  Save this migration? [y/N] ')).trim();
        if (!/^y(es)?$/i.test(answer)) return 1;
      }
    } catch {
      process.stderr.write('\nConfiguration wizard aborted.\n');
      rl.close();
      return 1;
    } finally {
      rl.close();
    }
  }

  const force = Boolean(values.force || isDefaults || !process.stdin.isTTY);

  try {
    if (isInteractive) {
      const savedConfig = loadWorkspaceConfig({ repoDir: primaryCheckout })?.data ?? null;
      if (!isDeepStrictEqual(savedConfig, preparation.savedConfig)) {
        throw new Error('Workspace configuration changed during initialization. Reopen the draft for review.');
      }
    }
    const result = saveWorkspaceConfigInitialization({
      primaryCheckout,
      config: draft,
      force,
      pruneUnknownKeys,
    });
    console.log(JSON.stringify(result.config, null, 2));
    return 0;
  } catch (err: unknown) {
    process.stderr.write(`${errorMessage(err)}\n`);
    return 1;
  }
}

function cmdShow(repoDir: string): number {
  let saved: SavedWorkspaceConfig | null;
  try {
    saved = loadWorkspaceConfig({ repoDir });
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }

  if (!saved) {
    process.stderr.write(
      `Error: Workspace configuration missing for repository at ${repoDir}.\nPlease run '/pc-config' to initialize configuration.\n`,
    );
    return 1;
  }

  console.log(JSON.stringify(saved.data, null, 2));
  return 0;
}

function cmdValidate(repoDir: string): number {
  let saved: SavedWorkspaceConfig | null;
  try {
    saved = loadWorkspaceConfig({ repoDir });
  } catch (err: unknown) {
    process.stderr.write(`Error: Workspace configuration is invalid: ${errorMessage(err)}\n`);
    return 1;
  }

  if (!saved) {
    process.stderr.write(
      `Error: Workspace configuration is missing for repository at ${repoDir}.\nPlease run '/pc-config' to initialize.\n`,
    );
    return 1;
  }

  const errors = validateWorkspaceConfig(saved.data, saved.primaryCheckout);
  if (errors.length) {
    process.stderr.write(
      `Error: Workspace configuration at ${saved.configPath} is invalid:\n  - ${errors.join('\n  - ')}\nPlease run '/pc-config' to reconfigure.\n`,
    );
    return 1;
  }

  console.log(`Workspace configuration is valid: ${saved.configPath}`);
  return 0;
}

function cmdAudit(repoDir: string): number {
  try {
    const report = auditWorkspaceProject(repoDir);
    console.log(JSON.stringify(report, null, 2));
    return 0;
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }
}

function parseCliArgs(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options,
      allowPositionals: true,
      strict: true,
    });
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return undefined;
  }
}

function runCommonCommands(
  parsed: NonNullable<ReturnType<typeof parseCliArgs>>,
  initHandler: (values: Record<string, unknown>, repoDir: string) => number,
): number {
  if (parsed.values.help) {
    printHelp();
    return 0;
  }

  const repoDir = parsed.values['repo-dir'] ? String(parsed.values['repo-dir']) : '.';

  if (parsed.positionals.length > 1) {
    process.stderr.write(`Error: Unexpected extra argument(s): ${parsed.positionals.slice(1).join(' ')}\n`);
    return 1;
  }

  const subcommand = parsed.positionals[0];
  if (!subcommand) {
    let saved: SavedWorkspaceConfig | null;
    try {
      saved = loadWorkspaceConfig({ repoDir });
    } catch (err: unknown) {
      process.stderr.write(`Error: ${errorMessage(err)}\n`);
      return 1;
    }
    if (!saved) {
      process.stderr.write(
        `Error: Workspace configuration is missing for repository at ${repoDir}.\nPlease run '/pc-config' to initialize.\n`,
      );
      return 1;
    }
    console.log(JSON.stringify(saved.data, null, 2));
    return 0;
  }

  switch (subcommand) {
    case 'init':
      return initHandler(parsed.values, repoDir);
    case 'show':
      return cmdShow(repoDir);
    case 'artifact-policy': {
      try {
        const config = resolveWorkspaceConfig({ repoDir });
        console.log(
          JSON.stringify(
            {
              outputs: config.output_paths,
              required: [],
              disposable: resolveCleanableIgnored(config.cleanable_ignored),
            },
            null,
            2,
          ),
        );
        return 0;
      } catch (err) {
        process.stderr.write(`Error: ${errorMessage(err)}\n`);
        return 1;
      }
    }
    case 'validate':
      return cmdValidate(repoDir);
    case 'audit':
      return cmdAudit(repoDir);
    default:
      process.stderr.write(`Error: Unknown subcommand '${subcommand}'. Expected 'init', 'show', 'artifact-policy', 'validate', or 'audit'.\n`);
      return 1;
  }
}

export function runNonInteractiveCli(argv: string[] = process.argv.slice(2)): number {
  const parsed = parseCliArgs(argv);
  if (!parsed) return 1;
  return runCommonCommands(parsed, cmdInitNonInteractive);
}

/* v8 ignore start -- interactive TTY wizard and direct CLI process bootstrap are covered by built-cli-smoke */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const parsed = parseCliArgs(argv);
  if (!parsed) return 1;
  if (parsed.positionals[0] === 'init' && !parsed.values.help && parsed.positionals.length <= 1) {
    const repoDir = parsed.values['repo-dir'] ? String(parsed.values['repo-dir']) : '.';
    return cmdInit(parsed.values, repoDir);
  }
  return runCommonCommands(parsed, cmdInitNonInteractive);
}

function isMainEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  main(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    process.stderr.write(String(err) + '\n');
    process.exit(1);
  });
}
/* v8 ignore stop */
