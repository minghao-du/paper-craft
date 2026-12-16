import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { initSync, parse } from '@retorquere/bibtex-parser'
import type { ImportResult, PaperInput } from './types.js'

let initialized = false

function bibtex(path: string, failures: ImportResult[]): PaperInput[] {
  if (!initialized) {
    const module = readFileSync(new URL(import.meta.resolve('@retorquere/bibtex-parser/bibtex_parser_bg.wasm')))
    initSync({ module })
    initialized = true
  }
  const { entries, errors } = parse(readFileSync(path, 'utf8'), { english: [], caseProtection: 'off' })
  for (const issue of errors) failures.push({ status: 'failed', error: path + ': ' + issue.error })
  const library = createHash('sha256').update(realpathSync(path)).digest('hex')
  return entries
    .filter((e) => e.input && !errors.some((error) => error.input === e.input))
    .map(({ key, type, fields }) => {
      const year = Number((fields.year || fields.date)?.slice(0, 4))
      return {
        source: { type: 'bibtex', library, id: key },
        metadata: {
          citationKey: key,
          title: fields.title ?? null,
          item_type: type === 'article' ? 'journalArticle' : type === 'inproceedings' ? 'conferencePaper' : type,
          authors:
            fields.author?.map((name) => ({
              first: name.firstName ?? '',
              last: name.lastName ?? name.name ?? '',
              role: 'author',
            })) ?? null,
          published: year ? { year } : null,
          doi: fields.doi ?? null,
          isbn: fields.isbn ?? null,
          issn: fields.issn ?? null,
          venue: fields.journal ?? fields.journaltitle ?? fields.booktitle ?? null,
          url: fields.url ?? null,
          abstract: fields.abstract ?? null,
          volume: fields.volume ?? null,
          issue: fields.number ?? null,
          pages: fields.pages ?? null,
          publisher: fields.publisher?.join('; ') ?? null,
          place: fields.address?.join('; ') ?? null,
          language: fields.language?.join('; ') ?? null,
          series: fields.series ?? null,
          edition: fields.edition ?? null,
          arxiv_id: /arxiv/i.test(fields.archiveprefix || fields.eprinttype) ? (fields.eprint ?? null) : null,
        },
      }
    })
}

export function sourceInputs(targets: string[]): { inputs: PaperInput[]; failures: ImportResult[] } {
  const inputs: PaperInput[] = []
  const failures: ImportResult[] = []
  function visit(target: string) {
    try {
      if (/^doi:|^https?:\/\/(dx\.)?doi\.org\//i.test(target)) {
        const doi = target.replace(/^doi:\s*|^https?:\/\/(dx\.)?doi\.org\//i, '')
        if (!/^10\.\d+\/\S+$/.test(doi)) throw new Error('Invalid DOI')
        inputs.push({ metadata: { doi } })
        return
      }
      if (/^arxiv:/i.test(target)) {
        const id = target.slice(6).trim()
        if (!/^(?:\d{4}\.\d{4,5}|[a-z.-]+\/\d{7})(?:v\d+)?$/i.test(id)) throw new Error('Invalid arXiv ID')
        inputs.push({ metadata: { arxiv_id: id }, source: { type: 'arxiv', id } })
        return
      }
      const path = resolve(target)
      const stat = lstatSync(path)
      if (stat.isDirectory()) {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.name === '_ignore' || entry.isSymbolicLink()) continue
          if (entry.isDirectory() || /\.(md|pdf|bib)$/i.test(entry.name)) visit(join(path, entry.name))
        }
        return
      }
      if (!stat.isFile()) throw new Error('Expected a regular file')
      const extension = extname(path).toLowerCase()
      if (extension === '.bib') {
        inputs.push(...bibtex(path, failures))
      } else if (extension === '.md' || extension === '.pdf') {
        inputs.push({ documents: [{ kind: extension === '.md' ? 'markdown' : 'pdf', path }] })
      } else {
        throw new Error('Expected .md, .pdf or .bib')
      }
    } catch (error) {
      failures.push({ status: 'failed', error: target + ': ' + (error as Error).message })
    }
  }
  for (const target of targets) visit(target)
  return { inputs, failures }
}
