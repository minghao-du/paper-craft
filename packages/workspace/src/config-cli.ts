#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { auditWorkspaceProject } from './audit.js';
import {
  hasRemoteComputeRoutes,
  isLocalCheckAllowed,
  isLocalRuntimeTaskAllowed,
  resolveRoute,
  validateCompute,
  type ComputeRouteName,
} from './compute-config.js';
import {
  buildArtifactDeclaration,
  findPrimaryCheckout,
  loadWorkspaceConfig,
  requireComputeConfig,
  resolveWorkspaceConfig,
  saveWorkspaceConfig,
  validateWorkspaceConfig,
  type SavedWorkspaceConfig,
} from './config.js';
import {
  prepareWorkspaceConfigInitialization,
  saveWorkspaceConfigInitialization,
  type WorkspaceConfigInitPreparation,
} from './initialization.js';
import { planRemoteRun } from './remote-plan.js';
import { runRuntimeTask } from './runtime.js';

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
  route: { type: 'string' as const },
  command: { type: 'string' as const },
  runtime: { type: 'string' as const },
  task: { type: 'string' as const },
  environment: { type: 'string' as const },
  pixi: { type: 'string' as const },
  file: { type: 'string' as const },
  checkout: { type: 'string' as const },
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
  init                              Initialize workspace configuration (.paper-craft/workspace-config.json)
  show                              Show current workspace configuration
  artifact-policy                   Export effective output and disposable paths for an HPC handoff declaration
  validate                          Validate workspace configuration against repository and schema
  audit                             Audit repository config, .paper-craft/ contents, and Git hygiene as JSON
  compute resolve [--route cpu|gpu] Resolve compute configuration or a specific route backend
  compute local-check --command <c> | --runtime pixi --task <t> [--environment <e>]
                                    Check whether a command or managed Pixi task matches compute.local_checks
  compute run-local --runtime pixi --task <t> [--environment <e>] [--pixi <abs-path>]
                                    Run an authorized managed Pixi task via the primary manifest
  compute set --file <json>         Replace the compute section atomically after full validation
  remote-plan --route <r> --checkout <path>
                                    Generate a remote run-workspace plan and staging manifest as JSON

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
  --route <cpu|gpu>             Compute route ('cpu' or 'gpu')
  --command <cmd>               Command string for compute local-check
  --runtime <pixi>              Managed runtime name for compute local-check / run-local
  --task <name>                 Managed runtime task name for compute local-check / run-local
  --environment <name>          Managed runtime environment name (default: 'default')
  --pixi <abs-path>             Absolute path to pixi executable for compute run-local
  --file <path>                 JSON file path for compute set
  --checkout <path>             Local checkout path for remote-plan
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

function parseComputeRoute(value: string): ComputeRouteName {
  if (value !== 'cpu' && value !== 'gpu') {
    throw new Error(`Invalid --route '${value}'. Expected 'cpu' or 'gpu'.`);
  }
  return value;
}

function cmdCompute(
  action: string | undefined,
  values: Record<string, unknown>,
  repoDir: string,
): number {
  try {
    switch (action) {
      case 'resolve': {
        const config = resolveWorkspaceConfig({ repoDir, requireFile: true });
        const compute = requireComputeConfig(config);
        if (typeof values.route === 'string') {
          const route = parseComputeRoute(values.route);
          console.log(JSON.stringify(resolveRoute(compute, route), null, 2));
        } else {
          console.log(JSON.stringify(compute, null, 2));
        }
        return 0;
      }
      case 'local-check': {
        const hasCommand = typeof values.command === 'string';
        const hasManaged =
          values.runtime !== undefined || values.task !== undefined || values.environment !== undefined;
        if (hasCommand === hasManaged) {
          throw new Error(
            'compute local-check requires either --command "<cmd>" or --runtime pixi --task <name> [--environment <env>].',
          );
        }
        const config = resolveWorkspaceConfig({ repoDir, requireFile: true });
        const compute = requireComputeConfig(config);
        let allowed: boolean;
        if (hasCommand) {
          allowed = isLocalCheckAllowed(compute, values.command as string);
        } else {
          if (values.runtime !== 'pixi' || typeof values.task !== 'string' || !values.task.trim()) {
            throw new Error(
              'compute local-check with managed runtime requires --runtime pixi --task <name> [--environment <env>].',
            );
          }
          allowed = isLocalRuntimeTaskAllowed(compute, {
            runtime: 'pixi',
            task: values.task,
            environment: typeof values.environment === 'string' ? values.environment : undefined,
          });
        }
        console.log(JSON.stringify({ allowed }, null, 2));
        return 0;
      }
      case 'run-local': {
        if (values.runtime !== 'pixi' || typeof values.task !== 'string' || !values.task.trim()) {
          throw new Error(
            'compute run-local requires --runtime pixi --task <name> [--environment <env>] [--pixi <abs-path>].',
          );
        }
        if (values.pixi !== undefined && (typeof values.pixi !== 'string' || !path.isAbsolute(values.pixi))) {
          throw new Error('--pixi must be absolute.');
        }
        const environment = typeof values.environment === 'string' ? values.environment : undefined;
        const config = resolveWorkspaceConfig({ repoDir, requireFile: true });
        const compute = requireComputeConfig(config);
        if (
          hasRemoteComputeRoutes(compute) &&
          !isLocalRuntimeTaskAllowed(compute, { runtime: 'pixi', task: values.task, environment })
        ) {
          throw new Error(
            `Local Pixi task '${values.task}' (environment '${environment ?? 'default'}') is not authorized in compute.local_checks.`,
          );
        }
        return runRuntimeTask({
          directory: repoDir,
          environment,
          task: values.task,
          pixi: values.pixi,
        }).exitCode;
      }
      case 'set': {
        if (typeof values.file !== 'string' || !values.file.trim()) {
          throw new Error('compute set requires --file <json>.');
        }
        const filePath = path.resolve(values.file);
        const rawText = fs.readFileSync(filePath, 'utf8');
        const parsedCompute: unknown = JSON.parse(rawText);
        const computeErrors = validateCompute(parsedCompute, { rejectLegacyPixiCommands: true });
        if (computeErrors.length) {
          throw new Error(`Invalid compute configuration:\n  - ${computeErrors.join('\n  - ')}`);
        }
        const saved = loadWorkspaceConfig({ repoDir });
        if (!saved) {
          throw new Error(
            `Workspace configuration is missing for repository at ${repoDir}. Please run '/pc-config' to initialize.`,
          );
        }
        const updated = {
          ...saved.data,
          compute: parsedCompute,
        };
        const result = saveWorkspaceConfig({
          primaryCheckout: saved.primaryCheckout,
          config: updated,
          force: true,
          configPath: saved.configPath,
        });
        console.log(JSON.stringify(result.config.compute, null, 2));
        return 0;
      }
      case undefined:
        process.stderr.write(
          "Error: Missing compute subcommand. Expected 'resolve', 'local-check', 'run-local', or 'set'.\n",
        );
        return 1;
      default:
        process.stderr.write(
          `Error: Unknown compute subcommand '${action}'. Expected 'resolve', 'local-check', 'run-local', or 'set'.\n`,
        );
        return 1;
    }
  } catch (err: unknown) {
    process.stderr.write(`Error: ${errorMessage(err)}\n`);
    return 1;
  }
}

function cmdRemotePlan(values: Record<string, unknown>, repoDir: string): number {
  try {
    if (typeof values.route !== 'string') {
      throw new Error('remote-plan requires --route <cpu|gpu>.');
    }
    const route = parseComputeRoute(values.route);
    if (typeof values.checkout !== 'string' || !values.checkout.trim()) {
      throw new Error('remote-plan requires --checkout <path>.');
    }
    const plan = planRemoteRun({
      repoDir,
      route,
      checkout: path.resolve(values.checkout),
    });
    console.log(JSON.stringify(plan, null, 2));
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

  const subcommand = parsed.positionals[0];
  const maxPositionals = subcommand === 'compute' ? 2 : 1;
  if (parsed.positionals.length > maxPositionals) {
    process.stderr.write(
      `Error: Unexpected extra argument(s): ${parsed.positionals.slice(maxPositionals).join(' ')}\n`,
    );
    return 1;
  }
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
        console.log(JSON.stringify(buildArtifactDeclaration(config), null, 2));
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
    case 'compute':
      return cmdCompute(parsed.positionals[1], parsed.values, repoDir);
    case 'remote-plan':
      return cmdRemotePlan(parsed.values, repoDir);
    default:
      process.stderr.write(
        `Error: Unknown subcommand '${subcommand}'. Expected 'init', 'show', 'artifact-policy', 'validate', 'audit', 'compute', or 'remote-plan'.\n`,
      );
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
