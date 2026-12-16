#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { KnowledgeStore } from './repository.js';
import { KnowledgeError, MutationBatch } from './types.js';

const HELP = `Usage:
  node --import tsx packages/knowledge/src/cli.ts <command> [options]

Commands:
  inspect   Inspect knowledge domains or a specific topic outline
  search    Search indexed knowledge topics (read-only)
  index     Refresh the knowledge index after external edits
  read      Read a topic or a specific heading section
  status    Check whether a source has already been assessed for a domain
  apply     Apply a JSON mutation batch atomically
  check     Validate knowledge library or project configuration integrity

Global options:
  --library <dir>   Knowledge library directory (default: $PC_KNOWLEDGE_DIR or ~/knowledge)
  -h, --help        Show this help message

Command options:
  inspect   [--domain <slug>...] [--topic <domain/path.md>] [--project <dir>] [--library <dir>]
  index     [--rebuild] [--library <dir>]
  search    [query] [--query <text>] [--domain <slug>...] [--project <dir>] [--all] [--limit <n>] [--library <dir>]
  read      [<domain/path.md>] [--topic <domain/path.md>] [--section <headingOrSlug>] [--library <dir>]
  status    --domain <slug> --source-key <key> --source-version <ver> [--scope domain|targeted] [--question <text>] [--library <dir>]
  apply     [--file <batch.json>] [--library <dir>]
  check     [--domain <slug>...] [--project <dir>] [--library <dir>]

Standard output is {ok:true,result} on success or {ok:false,error:{code,message,details?}} on failure.
`;

class CliError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function invalid(message: string): never {
  throw new CliError('invalid_input', message);
}

function expandTilde(inputPath: string): string {
  if (inputPath === '~') return homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function nonblank(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    invalid(`${name} must be a non-blank string`);
  }
  return value.trim();
}

function parsePositiveInt(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    invalid(`${name} must be a positive integer`);
  }
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 1) {
    invalid(`${name} must be a positive integer`);
  }
  return num;
}

function collectDomains(rawDomains: unknown): string[] | undefined {
  if (!Array.isArray(rawDomains) || rawDomains.length === 0) return undefined;
  const collected: string[] = [];
  for (const chunk of rawDomains) {
    if (typeof chunk !== 'string') continue;
    for (const part of chunk.split(',')) {
      collected.push(nonblank(part, '--domain'));
    }
  }
  return [...new Set(collected)];
}

function parseCommandArgs(command: string, rawArgs: string[]) {
  const shared = {
    library: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } as const;

  try {
    switch (command) {
      case 'inspect':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: {
            ...shared,
            domain: { type: 'string', multiple: true },
            topic: { type: 'string' },
            project: { type: 'string' },
          },
        });
      case 'index':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: { ...shared, rebuild: { type: 'boolean' } },
        });
      case 'search':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            query: { type: 'string' },
            domain: { type: 'string', multiple: true },
            project: { type: 'string' },
            all: { type: 'boolean' },
            limit: { type: 'string' },
          },
        });
      case 'read':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            topic: { type: 'string' },
            section: { type: 'string' },
          },
        });
      case 'status':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: {
            ...shared,
            domain: { type: 'string' },
            'source-key': { type: 'string' },
            'source-version': { type: 'string' },
            scope: { type: 'string' },
            question: { type: 'string' },
          },
        });
      case 'apply':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: {
            ...shared,
            file: { type: 'string' },
          },
        });
      case 'check':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: {
            ...shared,
            domain: { type: 'string', multiple: true },
            project: { type: 'string' },
          },
        });
      default:
        return invalid(`Unrecognized command "${command}". See --help.`);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    return invalid(error instanceof Error ? error.message : String(error));
  }
}

function run(argv: string[], io?: { stdinText?: string }): { help: boolean; result?: unknown } {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    return { help: true };
  }

  const [command, ...rest] = argv;
  if (rest.includes('--help') || rest.includes('-h')) {
    return { help: true };
  }

  const parsed = parseCommandArgs(command, rest);
  const values = parsed.values as Record<string, unknown>;
  const positionals = parsed.positionals;

  const libraryDir =
    typeof values.library === 'string'
      ? resolve(expandTilde(nonblank(values.library, '--library')))
      : process.env.PC_KNOWLEDGE_DIR
        ? resolve(expandTilde(process.env.PC_KNOWLEDGE_DIR))
        : join(homedir(), 'knowledge');

  const projectDir =
    typeof values.project === 'string'
      ? resolve(expandTilde(nonblank(values.project, '--project')))
      : undefined;

  const store = new KnowledgeStore({
    libraryDir,
    ...(projectDir !== undefined ? { projectDir } : {}),
  });

  switch (command) {
    case 'inspect': {
      const topic = typeof values.topic === 'string' ? nonblank(values.topic, '--topic') : undefined;
      const explicitDomains = collectDomains(values.domain);
      if (topic !== undefined) {
        if (explicitDomains !== undefined || projectDir !== undefined) {
          invalid('--topic cannot be combined with --domain or --project');
        }
        return { help: false, result: store.inspect({ topic }) };
      }
      const domains =
        explicitDomains !== undefined
          ? explicitDomains
          : projectDir !== undefined
            ? store.resolveProjectDomains(projectDir)
            : undefined;
      return {
        help: false,
        result: store.inspect(domains !== undefined ? { domains } : {}),
      };
    }

    case 'index':
      return { help: false, result: store.refreshIndex({ rebuild: Boolean(values.rebuild) }) };

    case 'search': {
      if (positionals.length > 0 && values.query !== undefined) {
        invalid('Provide search query via positional argument or --query, not both');
      }
      const queryRaw = typeof values.query === 'string' ? values.query : positionals.join(' ');
      const query = nonblank(queryRaw, 'query');
      const domains = collectDomains(values.domain);
      const limit = parsePositiveInt(typeof values.limit === 'string' ? values.limit : undefined, '--limit');
      return {
        help: false,
        result: store.search(query, {
          ...(domains !== undefined ? { domains } : {}),
          ...(values.all ? { all: true } : {}),
          ...(limit !== undefined ? { limit } : {}),
        }),
      };
    }

    case 'read': {
      if (positionals.length > 1 || (positionals.length === 1 && values.topic !== undefined)) {
        invalid('Provide a single topic path via positional argument or --topic');
      }
      const topicPath = nonblank(values.topic ?? positionals[0], 'topic');
      const section = typeof values.section === 'string' ? nonblank(values.section, '--section') : undefined;
      return {
        help: false,
        result: store.read(topicPath, section !== undefined ? { section } : {}),
      };
    }

    case 'status': {
      const domain = nonblank(values.domain, '--domain');
      const sourceKey = nonblank(values['source-key'], '--source-key');
      const sourceVersion = nonblank(values['source-version'], '--source-version');
      const scopeRaw = values.scope !== undefined ? nonblank(values.scope, '--scope') : 'domain';
      if (scopeRaw !== 'domain' && scopeRaw !== 'targeted') {
        invalid('--scope must be "domain" or "targeted"');
      }
      const question = typeof values.question === 'string' ? nonblank(values.question, '--question') : undefined;
      return {
        help: false,
        result: store.assessStatus({
          domain,
          sourceKey,
          sourceVersion,
          scope: scopeRaw,
          ...(question !== undefined ? { question } : {}),
        }),
      };
    }

    case 'apply': {
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
      let rawJson: string;
      if (values.file !== undefined) {
        const filePath = resolve(expandTilde(nonblank(values.file, '--file')));
        try {
          rawJson = decoder.decode(readFileSync(filePath));
        } catch (error) {
          invalid(`Cannot read mutation batch file ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (io?.stdinText !== undefined) {
        rawJson = io.stdinText;
      } else {
        if (process.stdin.isTTY) {
          invalid('Provide mutation batch JSON via --file <path> or piped stdin');
        }
        try {
          rawJson = decoder.decode(readFileSync(0));
        } catch (error) {
          invalid(`Cannot read mutation batch from stdin: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      let batch: MutationBatch;
      try {
        batch = JSON.parse(rawJson) as MutationBatch;
      } catch (error) {
        invalid(`Invalid JSON in mutation batch: ${error instanceof Error ? error.message : String(error)}`);
      }
      return {
        help: false,
        result: store.apply(batch),
      };
    }

    case 'check': {
      const explicitDomains = collectDomains(values.domain);
      if (projectDir !== undefined) {
        const projectResult = store.checkProject(projectDir);
        const domainsToCheck = explicitDomains
          ? [...new Set([...projectResult.domains, ...explicitDomains])].sort()
          : projectResult.domains;
        const integrity =
          domainsToCheck.length > 0
            ? store.check({ domains: domainsToCheck })
            : { valid: true, domainsChecked: [], topicFilesChecked: 0, issues: [] };
        return {
          help: false,
          result: {
            ...projectResult,
            valid: projectResult.valid && integrity.valid,
            integrity,
          },
        };
      }
      return {
        help: false,
        result: store.check(explicitDomains !== undefined ? { domains: explicitDomains } : {}),
      };
    }

    default:
      return invalid(`Unrecognized command "${command}"`);
  }
}

export function runCli(
  argv: string[] = process.argv.slice(2),
  io?: { stdinText?: string },
): number {
  try {
    const outcome = run(argv, io);
    if (outcome.help) {
      process.stdout.write(HELP);
    } else {
      process.stdout.write(JSON.stringify({ ok: true, result: outcome.result }) + '\n');
    }
    return 0;
  } catch (error) {
    const code = error instanceof KnowledgeError || error instanceof CliError ? error.code : 'operation_failed';
    const message = error instanceof Error ? error.message : String(error);
    const details = error instanceof KnowledgeError && error.details !== undefined ? error.details : undefined;
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: {
          code,
          message,
          ...(details !== undefined ? { details } : {}),
        },
      }) + '\n',
    );
    return 1;
  }
}

/* v8 ignore start -- direct CLI process bootstrap is covered by tests/e2e/built-cli-smoke.test.ts */
function isMainEntry(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  process.exitCode = runCli(process.argv.slice(2));
}
/* v8 ignore stop */
