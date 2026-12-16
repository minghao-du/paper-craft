#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { AstaClient, AstaError } from './asta.js'
import { StaleIndexError } from './markdown.js'
import { sourceInputs } from './sources.js'
import { PaperLibrary } from './store.js'
import type { PaperInput, PaperMetadata, ReferenceView, SearchScope, SearchSort } from './types.js'

const RESPONSE_LIMIT = 128 * 1024

const HELP = `Usage:
  node --import tsx packages/papers/src/cli.ts <command> [options]

Commands:
  index       Synchronize the paper search index, or rebuild it with --rebuild
  import      Copy local documents, BibTeX, identifiers, manual metadata or Zotero entries into the library
  enrich      Fill missing data on one paper and report conflicts
  update      Explicitly replace metadata fields (null clears a field)
  merge       Merge duplicate papers into the first paper
  cite        Pin and return a project citation key
  check       Validate project .paper-craft/refs.jsonl
  list        List papers from global or project refs.jsonl
  get         Fetch a single paper record by stable ID, DOI, or markdown path
  inspect     Show indexed paper and Markdown coverage in the library or project
  outline     Show the current Markdown hierarchy, section IDs and version
  read        Read bounded Markdown line ranges or a section and its descendants
  write-note  Write or overwrite a paper summary note in files/<id>/notes.md
  search      Find papers or locate sections in primary Markdown
  asta        Discover papers and passages in the ASTA scientific corpus
  add         Add paper IDs from global refs.jsonl to the project refs.jsonl
  remove      Remove paper IDs from the project refs.jsonl
  export      Export records or BibTeX entries for global, project, or selected papers

Global options:
  --library <dir>           Paper library directory (default: $PC_PAPERS_DIR or ~/papers)
  --project <dir>           Project directory (resolves primary git checkout .paper-craft/refs.jsonl)
  --collection-file <path>  Explicit override path for project refs.jsonl
  -h, --help                Show this help message

Command options:
  import      [source...] [--zotero <dir>] [--metadata <JSON>] [--attachment <path>...]
  enrich      <id> [source] [--metadata <JSON>] [--attachment <path>...]
              Sources: local .pdf, .md, .bib or directory, doi:..., arxiv:...
              Metadata is a JSON object for a single input. Example: '{"title":"A study","published":{"year":2024}}'
  update      <id> --metadata <JSON>
  merge       <keep-id> <other-id>...
  cite        <id> --project <dir>
  check       (--project <dir> | --collection-file <path>)
  list        [--scope all|project] [--offset N] [--limit N]
  get         <idOrDoiOrMdPath> | --id <idOrDoiOrMdPath>
  inspect     [--project <dir> | --collection-file <path>]
  outline     <id> | --id <id> [--offset N]
  read        <id> | --id <id> [--notes | --section <id> --document-version <version>]
              [--expected-hash <hash>] [--start N] [--end N] [--start-line N] [--end-line N]
  write-note  <id> | --id <id> [--file <path>] [--overwrite]
  search      [query] (--all | --project <dir> | --collection-file <path> | --paper <id>... | --scope all|project|papers)
              [--unit paper|section] [--per-paper N] (section requires query, cap optional)
              --paper or --ids may also narrow a project search
              [--ids id1,id2] [--query text] [--title text] [--author name]... [--year YYYY|YYYY:YYYY|YYYY:|:YYYY]
              [--venue text] [--doi doi] [--sort relevance|date] [--limit N]
  asta search <query> [--year YYYY|YYYY:YYYY|YYYY:|:YYYY] [--venue venues] [--limit N] [--human]
  asta paper  <id> [--fields fields] [--human]
  asta snippet <query> [--papers ids] [--venue venues] [--limit N] [--human]
  add         <id...> [--ids id1,id2]
  remove      <id...> [--ids id1,id2]
  export      [--bibtex] (--all | --project <dir> | --collection-file <path> | <id>... | --scope all|project)
              [--ids id1,id2] [--output <file>]

Standard output is {ok:true,result} on success or {ok:false,error:{code,message}} on failure.
ASTA requires ASTA_API_KEY. Search and snippet limits default to 50 and 20.
Paper identifiers accept DOI:, ARXIV:, PMID:, PMCID:, CorpusId:, or a Semantic Scholar paper ID.
Pass comma-separated identifiers to --papers and comma-separated metadata names to --fields.
`

class CliError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function invalid(message: string): never {
  throw new CliError('invalid_input', message)
}

function expandTilde(inputPath: string): string {
  if (inputPath === '~') return homedir()
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homedir(), inputPath.slice(2))
  }
  return inputPath
}

function nonblank(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    invalid(`${name} must be a nonblank string`)
  }
  return value.trim()
}

function parseInteger(
  value: string | undefined,
  name: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number | undefined {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) {
    invalid(`${name} must be an integer between ${min} and ${max}`)
  }
  const num = Number(value)
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    invalid(`${name} must be an integer between ${min} and ${max}`)
  }
  return num
}

function parseYearSpec(spec: string | undefined): { yearFrom?: number; yearTo?: number } {
  if (spec === undefined) return {}
  const trimmed = spec.trim()
  if (!trimmed) invalid('--year must not be empty')
  if (/^\d{4}$/.test(trimmed)) {
    const year = Number(trimmed)
    return { yearFrom: year, yearTo: year }
  }
  const rangeMatch = /^(\d{4})?:(\d{4})?$/.exec(trimmed)
  if (!rangeMatch || (!rangeMatch[1] && !rangeMatch[2])) {
    invalid(`Invalid --year specification "${spec}". Expected YYYY, YYYY:YYYY, YYYY:, or :YYYY`)
  }
  const yearFrom = rangeMatch[1] ? Number(rangeMatch[1]) : undefined
  const yearTo = rangeMatch[2] ? Number(rangeMatch[2]) : undefined
  if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
    invalid(`Invalid --year range "${spec}": start year exceeds end year`)
  }
  return {
    ...(yearFrom !== undefined ? { yearFrom } : {}),
    ...(yearTo !== undefined ? { yearTo } : {}),
  }
}

function resolveProjectRefsFile(
  projectDirArg: string | undefined,
  collectionFileArg: string | undefined,
): string | undefined {
  if (collectionFileArg !== undefined) {
    return resolve(expandTilde(nonblank(collectionFileArg, '--collection-file')))
  }
  if (projectDirArg === undefined) return undefined

  const projectDir = resolve(expandTilde(nonblank(projectDirArg, '--project')))
  let isDir: boolean
  try {
    isDir = existsSync(projectDir) && statSync(projectDir).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    invalid(`Project directory does not exist: ${projectDir}`)
  }

  try {
    const commonDir = execFileSync(
      'git',
      ['-C', projectDir, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim()
    if (commonDir && basename(commonDir) === '.git') {
      return join(dirname(commonDir), '.paper-craft', 'refs.jsonl')
    }
  } catch {
    // Not a git checkout or git unavailable; fall back to projectDir directly.
  }

  return join(projectDir, '.paper-craft', 'refs.jsonl')
}

function collectIds(positionals: string[], idsFlag: string[] | undefined): string[] {
  const collected: string[] = []
  for (const pos of positionals) {
    collected.push(nonblank(pos, 'paper id'))
  }
  if (idsFlag) {
    for (const chunk of idsFlag) {
      for (const part of chunk.split(',')) {
        collected.push(nonblank(part, '--ids entry'))
      }
    }
  }
  return [...new Set(collected)]
}

function clipped(value: string, limit: number): string {
  if (value.length <= limit) return value
  return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

function displayTitle<T extends { title: string | null }>(item: T): T {
  return item.title ? { ...item, title: clipped(item.title, 300) } : item
}

function displayView(view: ReferenceView): ReferenceView {
  return displayTitle(view)
}

function responseSize(result: unknown): number {
  return Buffer.byteLength(JSON.stringify({ ok: true, result })) + 1
}

function commaList(value: string | undefined, name: string): string | undefined {
  return value
    ?.split(',')
    .map((entry) => nonblank(entry, name))
    .join(',')
}

function paperHeading(paper: { paperId: string; title?: unknown; year?: unknown; venue?: unknown }): string {
  const title = typeof paper.title === 'string' && paper.title ? paper.title : paper.paperId
  const details = [paper.year, paper.venue, paper.paperId].filter(Boolean)
  return `${title} (${details.join(' · ')})`
}

async function runAsta(argv: string[]): Promise<{ help: boolean; result?: unknown; human?: string }> {
  const [command, ...args] = argv
  if (command === undefined || command === '-h' || command === '--help') return { help: true }
  if (command !== 'search' && command !== 'paper' && command !== 'snippet') {
    return invalid(`Unrecognized ASTA command "${command}". See asta --help.`)
  }

  const string = { type: 'string' } as const
  const listOptions = { venue: string, limit: string }
  const options = {
    help: { type: 'boolean', short: 'h' },
    human: { type: 'boolean' },
    ...(command === 'search' ? { ...listOptions, year: string } : {}),
    ...(command === 'snippet' ? { ...listOptions, papers: string } : {}),
    ...(command === 'paper' ? { fields: string } : {}),
  } as const
  let parsed
  try {
    parsed = parseArgs({ args, options, strict: true, allowPositionals: true })
  } catch (error) {
    return invalid(error instanceof Error ? error.message : String(error))
  }
  const { values, positionals } = parsed
  if (values.help) return { help: true }
  const option = (name: keyof typeof values) => {
    const value = values[name]
    return typeof value === 'string' ? value : undefined
  }
  const label = command === 'paper' ? 'paper ID' : 'query'
  if (positionals.length !== 1) invalid(`Provide one ${label} for asta ${command}.`)
  const target = nonblank(positionals[0], label)

  if (command === 'paper') {
    const fields = commaList(option('fields'), '--fields')
    const result = await new AstaClient(process.env.ASTA_API_KEY).paper(target, fields)
    const human = values.human
      ? Object.entries(result)
          .map(([field, value]) => `${field}\n${typeof value === 'string' ? value : JSON.stringify(value)}`)
          .join('\n\n')
      : undefined
    return { help: false, result, human }
  }

  const limit = parseInteger(option('limit'), '--limit', 1)
  const venue = commaList(option('venue'), '--venue')
  if (command === 'search') {
    const year = option('year')?.trim()
    parseYearSpec(year)
    const result = await new AstaClient(process.env.ASTA_API_KEY).search(target, { limit, venue, year })
    const human = values.human ? result.papers.map(paperHeading).join('\n') || 'No papers found.' : undefined
    return { help: false, result, human }
  }

  const papers = commaList(option('papers'), '--papers')
  if (papers && papers.split(',').length > 100) invalid('--papers accepts up to 100 paper IDs.')
  const result = await new AstaClient(process.env.ASTA_API_KEY).snippet(target, { limit, venue, papers })
  const human = values.human
    ? result.snippets.map((entry) => `${paperHeading(entry.paper)}\n${entry.snippet}`).join('\n\n') ||
      'No snippets found.'
    : undefined
  return { help: false, result, human }
}

function parseCommandArgs(command: string, rawArgs: string[]) {
  const shared = {
    library: { type: 'string' },
    project: { type: 'string' },
    'collection-file': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } as const

  try {
    switch (command) {
      case 'index':
        return parseArgs({ args: rawArgs, options: { library: shared.library, rebuild: { type: 'boolean' } } })
      case 'import':
      case 'enrich':
      case 'update':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          options: {
            library: shared.library,
            metadata: { type: 'string' },
            ...(command === 'import' ? { zotero: { type: 'string' } } : {}),
            ...(command !== 'update' ? { attachment: { type: 'string', multiple: true } } : {}),
          },
        })
      case 'merge':
        return parseArgs({ args: rawArgs, allowPositionals: true, options: { library: shared.library } })
      case 'inspect':
      case 'cite':
      case 'check':
        return parseArgs({ args: rawArgs, allowPositionals: command === 'cite', options: shared })
      case 'list':
        return parseArgs({
          args: rawArgs,
          allowPositionals: false,
          strict: true,
          options: {
            ...shared,
            scope: { type: 'string' },
            offset: { type: 'string' },
            limit: { type: 'string' },
          },
        })
      case 'get':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: { ...shared, id: { type: 'string' } },
        })
      case 'outline':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          options: { ...shared, id: { type: 'string' }, offset: { type: 'string' } },
        })
      case 'read':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            id: { type: 'string' },
            notes: { type: 'boolean' },
            section: { type: 'string' },
            'document-version': { type: 'string' },
            'expected-hash': { type: 'string' },
            start: { type: 'string' },
            end: { type: 'string' },
            'start-line': { type: 'string' },
            'end-line': { type: 'string' },
          },
        })
      case 'write-note':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            id: { type: 'string' },
            file: { type: 'string' },
            overwrite: { type: 'boolean' },
          },
        })
      case 'search':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            all: { type: 'boolean' },
            paper: { type: 'string', multiple: true },
            scope: { type: 'string' },
            ids: { type: 'string', multiple: true },
            query: { type: 'string' },
            unit: { type: 'string' },
            'per-paper': { type: 'string' },
            title: { type: 'string' },
            author: { type: 'string', multiple: true },
            year: { type: 'string' },
            venue: { type: 'string' },
            doi: { type: 'string' },
            sort: { type: 'string' },
            limit: { type: 'string' },
          },
        })
      case 'add':
      case 'remove':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: { ...shared, ids: { type: 'string', multiple: true } },
        })
      case 'export':
        return parseArgs({
          args: rawArgs,
          allowPositionals: true,
          strict: true,
          options: {
            ...shared,
            bibtex: { type: 'boolean' },
            all: { type: 'boolean' },
            output: { type: 'string' },
            scope: { type: 'string' },
            ids: { type: 'string', multiple: true },
          },
        })
      default:
        return invalid(`Unrecognized command "${command}". See --help.`)
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    return invalid(error instanceof Error ? error.message : String(error))
  }
}

function run(
  argv: string[],
  io?: { stdinText?: string },
  zotero?: (dir: string) => PaperInput[],
): { help: boolean; result?: unknown } {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    return { help: true }
  }

  const [command, ...rest] = argv
  if (rest.includes('--help') || rest.includes('-h')) {
    return { help: true }
  }

  const parsed = parseCommandArgs(command, rest)
  const values = parsed.values as Record<string, unknown>
  const positionals = parsed.positionals

  const libraryDir =
    typeof values.library === 'string'
      ? resolve(expandTilde(nonblank(values.library, '--library')))
      : process.env.PC_PAPERS_DIR
        ? resolve(expandTilde(process.env.PC_PAPERS_DIR))
        : join(homedir(), 'papers')

  if (values.project !== undefined && values['collection-file'] !== undefined)
    invalid('Specify only one project or collection file')
  const projectRefsFile = resolveProjectRefsFile(
    typeof values.project === 'string' ? values.project : undefined,
    typeof values['collection-file'] === 'string' ? values['collection-file'] : undefined,
  )

  const library = new PaperLibrary({ libraryDir })
  const project = projectRefsFile ? library.forProject(projectRefsFile) : undefined
  const store = project ?? library
  if (values.scope === 'project' && !project) invalid('--scope project requires a project or collection file')
  if (values.scope === 'all' && project) invalid('--scope all cannot be combined with a project')

  switch (command) {
    case 'index':
      return { help: false, result: library.refreshIndex({ rebuild: Boolean(values.rebuild) }) }
    case 'import':
    case 'enrich':
    case 'update': {
      const id = command === 'import' ? undefined : nonblank(positionals.shift(), 'paper id')
      let metadata: Partial<PaperMetadata> | undefined
      if (typeof values.metadata === 'string') {
        metadata = JSON.parse(values.metadata)
        if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
          invalid('--metadata requires a JSON object')
      }
      if (command === 'update') {
        if (!metadata || positionals.length) invalid('Provide <id> --metadata <JSON>')
        return { help: false, result: library.update(id!, metadata) }
      }
      const { inputs, failures } = sourceInputs(positionals.map(expandTilde))
      if (values.zotero !== undefined) {
        if (!zotero) invalid('Use main() for the optional Zotero importer')
        const dir = nonblank(values.zotero, '--zotero')
        try {
          inputs.push(...zotero(dir))
        } catch (error) {
          if (!positionals.length) throw error
          failures.push({ status: 'failed', error: (error as Error).message })
        }
      }
      if (metadata || values.attachment) {
        if (inputs.length > 1 || failures.length) invalid('Metadata and attachments require one valid input')
        const input = inputs[0] ?? (inputs[0] = {})
        if (metadata) input.metadata = { ...input.metadata, ...metadata }
        for (const path of (values.attachment as string[] | undefined) ?? []) {
          ;(input.documents ??= []).push({ kind: 'attachment', path: resolve(expandTilde(path)) })
        }
      }
      if (command === 'enrich') {
        if (inputs.length !== 1 || failures.length) invalid(failures[0]?.error ?? 'Provide one source or metadata')
        return { help: false, result: library.enrich(id!, inputs[0]) }
      }
      if (!inputs.length && !failures.length && !positionals.length && !values.zotero)
        invalid('Provide an import source')
      const imported = library.import(inputs)
      const result = [...imported, ...failures]
      return {
        help: false,
        result:
          responseSize(result) <= RESPONSE_LIMIT
            ? result
            : {
                indexWarning: imported.find((r) => r.indexWarning)?.indexWarning,
                total: result.length,
                failed: result.filter((r) => r.status === 'failed').length,
                truncated: true,
              },
      }
    }
    case 'merge':
      return { help: false, result: library.merge(positionals) }
    case 'cite':
      if (!project || positionals.length !== 1) invalid('Provide one paper ID and a project')
      return { help: false, result: { citationKey: project.cite(positionals[0]) } }
    case 'check':
      if (!project) invalid('Check requires --project <dir> or --collection-file <path>')
      return { help: false, result: project.checkProject() }

    case 'list': {
      const scopeRaw =
        typeof values.scope === 'string' ? values.scope : projectRefsFile !== undefined ? 'project' : 'all'
      if (scopeRaw !== 'all' && scopeRaw !== 'project') {
        invalid('--scope must be all or project')
      }
      const result = store.list({
        scope: scopeRaw,
        offset: parseInteger(typeof values.offset === 'string' ? values.offset : undefined, '--offset', 0),
        limit: parseInteger(typeof values.limit === 'string' ? values.limit : undefined, '--limit', 1, 100),
      })
      return {
        help: false,
        result: { ...result, papers: result.papers.map(displayView) },
      }
    }

    case 'get': {
      if (positionals.length > 1 || (positionals.length === 1 && values.id !== undefined)) {
        invalid('Provide a single paper ID, DOI, or markdown path via positional argument or --id')
      }
      const target = nonblank(values.id ?? positionals[0], 'idOrDoiOrMdPath')
      return { help: false, result: displayView(store.get(target)) }
    }

    case 'inspect':
      return { help: false, result: store.inspect() }

    case 'outline':
    case 'read': {
      if (positionals.length > 1 || (positionals.length === 1 && values.id !== undefined)) {
        invalid('Provide a single paper ID via positional argument or --id')
      }
      const id = nonblank(values.id ?? positionals[0], 'id')
      if (command === 'outline') {
        const offset = parseInteger(values.offset as string | undefined, '--offset', 0) ?? 0
        const { sections, ...document } = store.outline(id)
        const page = sections.slice(offset, offset + 100)
        const result = { ...document, sections: page, nextOffset: null as number | null }
        if (offset + page.length < sections.length) result.nextOffset = offset + page.length
        while (page.length > 1 && responseSize(result) > RESPONSE_LIMIT) {
          page.pop()
          result.nextOffset = offset + page.length
        }
        return { help: false, result }
      }
      if (values.start !== undefined && values['start-line'] !== undefined) {
        invalid('Provide only one of --start or --start-line')
      }
      if (values.end !== undefined && values['end-line'] !== undefined) {
        invalid('Provide only one of --end or --end-line')
      }
      const startRaw =
        typeof values.start === 'string'
          ? values.start
          : typeof values['start-line'] === 'string'
            ? values['start-line']
            : undefined
      const endRaw =
        typeof values.end === 'string'
          ? values.end
          : typeof values['end-line'] === 'string'
            ? values['end-line']
            : undefined
      const startLine = parseInteger(startRaw, values.start !== undefined ? '--start' : '--start-line', 1)
      const endLine = parseInteger(endRaw, values.end !== undefined ? '--end' : '--end-line', 1)
      return {
        help: false,
        result: displayTitle(
          store.read(id, {
            startLine,
            endLine,
            notes: Boolean(values.notes),
            section: values.section as string | undefined,
            documentVersion: values['document-version'] as string | undefined,
            expectedHash: values['expected-hash'] as string | undefined,
          }),
        ),
      }
    }

    case 'write-note': {
      if (project) invalid('Notes are global, omit --project and --collection-file')
      if (positionals.length > 1 || (positionals.length === 1 && values.id !== undefined)) {
        invalid('Provide a single paper ID via positional argument or --id')
      }
      const id = nonblank(values.id ?? positionals[0], 'id')
      const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      let content: string
      if (values.file !== undefined) {
        const filePath = resolve(expandTilde(nonblank(values.file, '--file')))
        try {
          content = decoder.decode(readFileSync(filePath))
        } catch (error) {
          invalid(
            `Cannot read summary note file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
          )
        }
      } else if (io?.stdinText !== undefined) {
        content = io.stdinText
      } else {
        if (process.stdin.isTTY) {
          invalid('Provide summary note content via piped stdin or --file <path>')
        }
        try {
          content = decoder.decode(readFileSync(0))
        } catch (error) {
          invalid(`Cannot read summary note from stdin: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return {
        help: false,
        result: library.writeNote(id, content, { overwrite: Boolean(values.overwrite) }),
      }
    }

    case 'search': {
      if (positionals.length > 1 || (positionals.length === 1 && values.query !== undefined)) {
        invalid('Provide search query via positional argument or --query, not both')
      }
      const paperArgs = Array.isArray(values.paper) ? (values.paper as string[]) : undefined
      const rawIds = Array.isArray(values.ids) ? (values.ids as string[]) : undefined
      const ids =
        paperArgs !== undefined || rawIds !== undefined
          ? collectIds([], [...(paperArgs ?? []), ...(rawIds ?? [])])
          : undefined

      const scopeArg = values.scope
      if (scopeArg !== undefined && scopeArg !== 'all' && scopeArg !== 'project' && scopeArg !== 'papers') {
        invalid('--scope must be all, project, or papers')
      }
      if (scopeArg === 'papers' && !ids) invalid('--scope papers requires --paper or --ids')
      let scope: SearchScope
      if (values.all || scopeArg === 'all') {
        if (project || ids) invalid('Cannot combine a global search with a project or paper selection')
        scope = { kind: 'all' }
      } else if (ids) {
        // A project-bound store validates every selected paper against project membership.
        scope = { kind: 'papers', ids }
      } else if (project) {
        scope = { kind: 'project' }
      } else {
        invalid('Search requires an explicit scope (--all, --project, --collection-file, or --paper)')
      }

      const unit = values.unit ?? 'paper'
      if (unit !== 'paper' && unit !== 'section') invalid('--unit must be paper or section')
      const perPaper = parseInteger(values['per-paper'] as string | undefined, '--per-paper', 1, 50)
      const queryArg = typeof values.query === 'string' ? values.query : positionals[0]
      const query = queryArg !== undefined ? nonblank(queryArg, '--query') : undefined
      const title = typeof values.title === 'string' ? nonblank(values.title, '--title') : undefined
      const authors = Array.isArray(values.author)
        ? (values.author as string[]).map((a) => nonblank(a, '--author'))
        : undefined
      const { yearFrom, yearTo } = parseYearSpec(typeof values.year === 'string' ? values.year : undefined)
      const venue = typeof values.venue === 'string' ? nonblank(values.venue, '--venue') : undefined
      const doi = typeof values.doi === 'string' ? nonblank(values.doi, '--doi') : undefined
      let sort: SearchSort | undefined
      if (values.sort !== undefined) {
        if (values.sort !== 'relevance' && values.sort !== 'date') {
          invalid('--sort must be relevance or date')
        }
        sort = values.sort
      }
      const limit = parseInteger(typeof values.limit === 'string' ? values.limit : undefined, '--limit', 1, 50)

      const result = store.search({
        scope,
        unit,
        perPaper,
        ...(query !== undefined ? { query } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(authors !== undefined ? { authors } : {}),
        ...(yearFrom !== undefined ? { yearFrom } : {}),
        ...(yearTo !== undefined ? { yearTo } : {}),
        ...(venue !== undefined ? { venue } : {}),
        ...(doi !== undefined ? { doi } : {}),
        ...(sort !== undefined ? { sort } : {}),
        ...(limit !== undefined ? { limit } : {}),
      })
      let displayResult = {
        ...result,
        hits: result.hits.map((hit) => {
          const paper = displayView(hit.paper)
          if (unit === 'paper') return { ...hit, paper }
          const { id, title, doi, published } = paper
          return { ...hit, paper: { id, title, doi, published } }
        }),
      }
      while (displayResult.hits.length > 0 && responseSize(displayResult) > RESPONSE_LIMIT) {
        displayResult = {
          ...displayResult,
          hits: displayResult.hits.slice(0, -1),
          truncated: true,
        }
      }
      return {
        help: false,
        result: displayResult,
      }
    }

    case 'add':
    case 'remove': {
      if (!project) invalid('Provide a project or collection file')
      const ids = collectIds(positionals, Array.isArray(values.ids) ? (values.ids as string[]) : undefined)
      if (ids.length === 0) invalid(`Provide at least one paper ID to ${command}`)
      const includeIds = ids.length <= 100 && responseSize(ids) <= RESPONSE_LIMIT - 1024
      if (command === 'add') {
        const result = project.add(ids)
        return {
          help: false,
          result: includeIds ? result : { ...result, addedIds: [], alreadyPresentIds: [], truncated: true },
        }
      }
      const result = project.remove(ids)
      return {
        help: false,
        result: includeIds ? result : { ...result, removedIds: [], alreadyAbsentIds: [], truncated: true },
      }
    }

    case 'export': {
      const rawIds = Array.isArray(values.ids) ? (values.ids as string[]) : undefined
      const ids = positionals.length > 0 || rawIds !== undefined ? collectIds(positionals, rawIds) : undefined
      const hasAll = Boolean(values.all)
      const hasProject = projectRefsFile !== undefined
      const scopeArg = typeof values.scope === 'string' ? values.scope : undefined

      let scope: 'all' | 'project'
      if (scopeArg !== undefined) {
        if (scopeArg !== 'all' && scopeArg !== 'project') {
          invalid('--scope must be all or project')
        }
        if (scopeArg === 'all' && hasProject) {
          invalid('--project/--collection-file cannot be combined with --scope all')
        }
        if (scopeArg === 'project' && hasAll) {
          invalid('--all cannot be combined with --scope project')
        }
        scope = scopeArg
      } else {
        if (hasAll && hasProject) {
          invalid('Specify only one of --all or --project/--collection-file')
        }
        if (hasAll) {
          scope = 'all'
        } else if (hasProject) {
          scope = 'project'
        } else if (ids && ids.length > 0) {
          scope = 'all'
        } else {
          invalid('Export requires an explicit scope (--all, --project, --collection-file) or paper IDs')
        }
      }

      const outputPath =
        typeof values.output === 'string' ? resolve(expandTilde(nonblank(values.output, '--output'))) : undefined

      if (values.bibtex) {
        const bibtex = store.exportBibtex({
          scope,
          ...(ids !== undefined ? { ids } : {}),
        })
        if (outputPath !== undefined) {
          mkdirSync(dirname(outputPath), { recursive: true })
          writeFileSync(outputPath, bibtex, 'utf8')
          return { help: false, result: { output: outputPath, format: 'bibtex' } }
        }
        return { help: false, result: { bibtex } }
      }

      const allRecords: ReferenceView[] = []
      let offset: number | null = 0
      while (offset !== null) {
        const page = store.list({ scope, offset, limit: 100 })
        allRecords.push(...page.papers)
        offset = page.nextOffset
      }
      const byId = new Map(allRecords.flatMap((r) => [r.id, ...r.aliases].map((id) => [id, r] as const)))
      const selected =
        ids !== undefined
          ? ids.map((id) => {
              const ref = byId.get(id)
              if (!ref) throw new Error(`Unknown paper ID: ${id}`)
              return ref
            })
          : allRecords

      if (outputPath !== undefined) {
        mkdirSync(dirname(outputPath), { recursive: true })
        const content = selected.length > 0 ? selected.map((r) => JSON.stringify(r)).join('\n') + '\n' : ''
        writeFileSync(outputPath, content, 'utf8')
        return { help: false, result: { output: outputPath, format: 'jsonl', count: selected.length } }
      }
      return { help: false, result: { papers: selected.map(displayView) } }
    }

    default:
      return invalid(`Unrecognized command "${command}"`)
  }
}

function writeCliOutcome(outcome: { help: boolean; result?: unknown; human?: string }): number {
  if (outcome.help) {
    process.stdout.write(HELP)
    return 0
  }
  const human = 'human' in outcome && typeof outcome.human === 'string' ? outcome.human : undefined
  const output = (human ?? JSON.stringify({ ok: true, result: outcome.result })) + '\n'
  if (Buffer.byteLength(output) > RESPONSE_LIMIT) {
    throw new CliError('output_limit', 'Response exceeds 128 KiB. Request fewer entries or a smaller range.')
  }
  process.stdout.write(output)
  return 0
}

function writeCliError(error: unknown, humanAsta: boolean): number {
  const code =
    error instanceof CliError || error instanceof AstaError
      ? error.code
      : error instanceof StaleIndexError
        ? 'stale_index'
        : 'operation_failed'
  const message = clipped(error instanceof Error ? error.message : String(error), 500)
  if (humanAsta) {
    process.stderr.write(`ASTA error (${code})\n${message}\n`)
  } else {
    process.stdout.write(JSON.stringify({ ok: false, error: { code, message } }) + '\n')
  }
  return 1
}

export function runLocalCli(argv: string[] = process.argv.slice(2), io?: { stdinText?: string }): number {
  if (argv[0] === 'asta') {
    return writeCliError(new CliError('invalid_input', 'runLocalCli does not support async asta commands'), false)
  }
  try {
    return writeCliOutcome(run(argv, io))
  } catch (error) {
    return writeCliError(error, false)
  }
}

export async function main(argv: string[] = process.argv.slice(2), io?: { stdinText?: string }): Promise<number> {
  const isAsta = argv[0] === 'asta'
  if (argv[0] === 'import' && argv.some((arg) => arg === '--zotero' || arg.startsWith('--zotero='))) {
    try {
      const { zoteroInputs } = await import('./zotero.js')
      return writeCliOutcome(run(argv, io, zoteroInputs))
    } catch (error) {
      return writeCliError(error, false)
    }
  }
  if (!isAsta) {
    return runLocalCli(argv, io)
  }
  const astaArgs = argv.slice(1)
  if (astaArgs[0] === '--human' && astaArgs.length > 1) {
    ;[astaArgs[0], astaArgs[1]] = [astaArgs[1], astaArgs[0]]
  }
  const positionalSeparator = astaArgs.indexOf('--')
  const humanAsta = astaArgs.slice(0, positionalSeparator < 0 ? undefined : positionalSeparator).includes('--human')
  try {
    return writeCliOutcome(await runAsta(astaArgs))
  } catch (error) {
    return writeCliError(error, humanAsta)
  }
}

/* v8 ignore start -- direct CLI process bootstrap is covered by tests/e2e/built-cli-smoke.test.ts */
function isMainEntry(): boolean {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainEntry()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      process.stderr.write(String(err) + '\n')
      process.exitCode = 1
    })
}
/* v8 ignore stop */
