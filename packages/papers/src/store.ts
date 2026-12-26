import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { cleanDoi, validCitationKey } from './fs-utils.js'
import { PaperQueries } from './queries.js'
import { digest, emptyMetadata, mutate, resolveId, sourceKey, validateMetadata } from './storage.js'
import type { DocumentInput, ImportResult, PaperInput, PaperMetadata, Reference } from './types.js'

function requirePaper(refs: Reference[], id: string) {
  const paper = resolveId(refs, id)
  if (!paper) throw new Error('Unknown paper ID: ' + id)
  return paper
}

function newPaper(): Reference {
  return {
    ...emptyMetadata,
    id: randomUUID(),
    aliases: [],
    sources: [],
    attachments: [],
    md_path: null,
    pdf_path: null,
    external_pdf: null,
    external_pdfs: [],
  }
}

function metadataOf(input: Partial<PaperMetadata>): Partial<PaperMetadata> {
  validateMetadata(input)
  const patch = { ...input }
  if (patch.arxiv_id)
    patch.arxiv_id = patch.arxiv_id
      .trim()
      .replace(/^arxiv:\s*/i, '')
      .toLowerCase()
  if (patch.doi) patch.doi = cleanDoi(patch.doi).toLowerCase()
  return patch
}

function contradictory(first: Reference, second: Partial<PaperMetadata>): boolean {
  return Boolean(
    (first.doi && second.doi && cleanDoi(first.doi).toLowerCase() !== second.doi) ||
    (first.arxiv_id && second.arxiv_id && first.arxiv_id !== second.arxiv_id),
  )
}

function sameExternalPdf(left: Reference['external_pdf'], right: DocumentInput['external']): boolean {
  return Boolean(
    left &&
      right &&
      left.provider === right.provider &&
      left.profile === right.profile &&
      left.library === right.library &&
      left.itemKey === right.itemKey &&
      left.attachmentKey === right.attachmentKey,
  )
}

function fillMissing(target: Reference, fields: Partial<PaperMetadata>, refs: Reference[]): string[] {
  const conflicts: string[] = []
  for (const key of Object.keys(emptyMetadata) as (keyof PaperMetadata)[]) {
    const value = fields[key]
    if (value == null || isDeepStrictEqual(target[key], value)) continue
    if (
      target[key] !== null ||
      (key === 'citationKey' &&
        (!validCitationKey(value as string) || refs.some((other) => other.citationKey === value)))
    ) {
      conflicts.push(key)
    } else {
      Object.assign(target, { [key]: value })
    }
  }
  return conflicts
}

// Cache content hashes only during this library instance's lifetime. User edits
// invalidate the entry, without treating the file path as a paper identity.
export class PaperLibrary extends PaperQueries {
  private readonly hashes = new Map<string, { stamp: string; hash: string }>()

  private hash(relativePath: string) {
    const path = join(this.context.libraryDir, relativePath)
    const stat = statSync(path, { bigint: true })
    const stamp = `${stat.ino}:${stat.ctimeNs}:${stat.size}`
    const cached = this.hashes.get(path)
    if (cached?.stamp === stamp) return cached.hash
    const hash = digest(path)
    this.hashes.set(path, { stamp, hash })
    return hash
  }

  import(inputs: PaperInput[]): ImportResult[] {
    return inputs.map((input) => {
      try {
        return this.ingest(input)
      } catch (error) {
        return { status: 'failed', error: (error as Error).message }
      }
    })
  }

  enrich(id: string, input: PaperInput): ImportResult {
    return this.ingest(input, id)
  }

  private ingest(input: PaperInput, id?: string): ImportResult {
    const fields = metadataOf(input.metadata ?? {})
    const source = input.source
    const key = source && sourceKey(source)
    const docs = (input.documents ?? []).map((doc) => {
      if (!['pdf', 'markdown', 'attachment'].includes(doc.kind)) throw new Error('Unknown document kind')
      return { doc, hash: doc.external ? undefined : digest(doc.path) }
    })
    if (!docs.length && !source && !Object.values(fields).some((v) => v != null)) throw new Error('Empty paper input')
    return mutate(this.context.libraryDir, (refs, copy) => {
      const matches = new Set<Reference>()
      if (id !== undefined) matches.add(requirePaper(refs, id))
      const possibleDuplicates: string[] = []
      for (const ref of refs) {
        if (
          (key && ref.sources.some((s) => sourceKey(s) === key)) ||
          (fields.arxiv_id && fields.arxiv_id === ref.arxiv_id) ||
          (fields.doi && cleanDoi(ref.doi).toLowerCase() === fields.doi) ||
          docs.some(({ doc, hash }) => {
            if (doc.external) return doc.kind === 'pdf' && sameExternalPdf(ref.external_pdf, doc.external)
            if (doc.kind === 'attachment') return false
            const path = doc.kind === 'pdf' ? ref.pdf_path : ref.md_path
            return path && existsSync(join(this.context.libraryDir, path)) && this.hash(path) === hash
          })
        )
          matches.add(ref)
        else if (fields.title && fields.title.trim().toLowerCase() === ref.title?.trim().toLowerCase()) {
          possibleDuplicates.push(ref.id)
        }
      }
      const [existing] = matches
      if (matches.size > 1 || (existing && contradictory(existing, fields))) {
        throw new Error('Contradictory identities, review before merging: ' + [...matches].map((r) => r.id).join(', '))
      }
      const target = existing ?? newPaper()
      const before = JSON.stringify(target)
      const conflicts = fillMissing(target, fields, refs)
      if (source && !target.sources.some((s) => sourceKey(s) === key)) target.sources.push(source)
      if (!existing) refs.push(target)
      target.external_pdfs ??= []
      const dir = 'files/' + target.id
      for (const { doc, hash } of docs) {
        if (doc.external) {
          if (doc.kind !== 'pdf') throw new Error('Only external PDF documents are supported')
          if (!target.external_pdf) target.external_pdf = doc.external
          if (!target.external_pdfs.some((item) => sameExternalPdf(item, doc.external))) target.external_pdfs.push(doc.external)
          continue
        }
        const slot = doc.kind === 'pdf' ? 'pdf_path' : 'md_path'
        if (doc.kind === 'attachment') {
          if (target.attachments.some((path) => this.hash(path) === hash)) continue
          const destination = dir + '/attachments/' + randomUUID() + '/' + basename(doc.path)
          copy(doc, destination)
          target.attachments.push(destination)
        } else if (target[slot]) {
          if (this.hash(target[slot]) !== hash) conflicts.push(slot)
        } else {
          const destination = dir + (doc.kind === 'pdf' ? '/paper.pdf' : '/paper.md')
          copy(doc, destination)
          target[slot] = destination
        }
      }
      return {
        status: !existing ? 'added' : JSON.stringify(target) === before ? 'unchanged' : 'updated',
        id: target.id,
        conflicts,
        possibleDuplicates,
      }
    })
  }

  update(id: string, metadata: Partial<PaperMetadata>): Reference & { indexWarning?: string } {
    return mutate(this.context.libraryDir, (refs) => Object.assign(requirePaper(refs, id), metadataOf(metadata)))
  }

  // Explicit merge keeps the first record's values. Preserve old relative paths
  // so historical evidence, attachments and aliases remain resolvable.
  merge(ids: string[]): Reference & { indexWarning?: string } {
    if (ids.length < 2) throw new Error('Merge requires at least two IDs')
    return mutate(this.context.libraryDir, (refs, copy) => {
      const [primary, ...others] = new Set(ids.map((id) => requirePaper(refs, id)))
      for (const other of others) {
        if (contradictory(primary, other)) {
          throw new Error('Cannot merge distinct DOIs or arXiv IDs')
        }
        refs.splice(refs.indexOf(other), 1)
        fillMissing(primary, other, refs)
        primary.aliases.push(other.id, ...other.aliases)
        primary.sources.push(...other.sources)
        primary.attachments.push(...other.attachments)
        for (const slot of ['md_path', 'pdf_path'] as const) {
          if (primary[slot] && other[slot]) primary.attachments.push(other[slot])
          else primary[slot] ??= other[slot]
        }
        if (!primary.external_pdf) primary.external_pdf = other.external_pdf ?? null
        for (const external of other.external_pdfs ?? []) {
          if (!primary.external_pdfs.some((item) => sameExternalPdf(item, external))) primary.external_pdfs.push(external)
        }
        const notes = 'files/' + other.id + '/notes.md'
        const path = join(this.context.libraryDir, notes)
        if (existsSync(path)) {
          const dest = 'files/' + primary.id + '/notes.md'
          if (existsSync(join(this.context.libraryDir, dest))) primary.attachments.push(notes)
          else copy({ kind: 'attachment', path }, dest)
        }
      }
      return primary
    })
  }
}
