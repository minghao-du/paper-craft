import type { Reference, ReferenceAuthor } from './types.js'
export { canonicalPath } from './fs-utils.js'

const MONTH_BIB_NAMES = [
  '',
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const

function escapeBibtexChars(text: string): string {
  return text.replace(/(?<!\\)([&%_])/g, '\\$1')
}

function protectTitleSegment(segment: string): string {
  const escaped = escapeBibtexChars(segment)
  // Brace tokens containing an uppercase letter after index 0 (e.g. ESL-PSC, mRNA, DNA)
  // so BibTeX title-casing preserves their capitalization.
  return escaped.replace(
    /(\{[^{}]*\})|([A-Za-z0-9\\_-]+)/g,
    (full, braced: string | undefined, token: string | undefined) => {
      if (braced) return braced
      if (!token) return full
      const plain = token.replace(/\\_/g, '_')
      if (/^[A-Za-z0-9].*[A-Z]/.test(plain)) {
        return `{${token}}`
      }
      return token
    },
  )
}

function formatBibtexTitle(title: string): string {
  return title
    .split(/(\$[^$]+\$)/g)
    .map((part) => {
      if (part.startsWith('$') && part.endsWith('$') && part.length >= 2) {
        return `{${part}}`
      }
      return protectTitleSegment(part)
    })
    .join('')
}

function formatBibtexPerson(author: ReferenceAuthor): string {
  const last = escapeBibtexChars(author.last.trim())
  const first = escapeBibtexChars(author.first.trim())
  if (last && first) return `${last}, ${first}`
  return last || first
}

function bibtexEntryType(itemType: string): 'article' | 'book' | 'inproceedings' | 'misc' {
  switch (itemType) {
    case 'article':
    case 'journalArticle':
      return 'article'
    case 'book':
      return 'book'
    case 'inproceedings':
    case 'conferencePaper':
      return 'inproceedings'
    default:
      return 'misc'
  }
}

export function validateCitations(refs: Reference[]): void {
  const errors: string[] = []
  for (const ref of refs) {
    const missing = []
    if (!ref.title) missing.push('title')
    if (!ref.authors?.length) missing.push('authors')
    if (!ref.published?.year) missing.push('year')
    if (missing.length) errors.push(`${ref.id}: ${missing.join(', ')}`)
  }
  if (errors.length) throw new Error('Missing citation metadata: ' + errors.join('; '))
}

export function citationKey(ref: Reference, reserved: Set<string>): string {
  const stem =
    ref.citationKey ??
    [ref.authors![0].last || ref.authors![0].first, ref.published!.year, ref.title!.split(/\s+/)[0]]
      .join('')
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9]/g, '')
  let key = stem
  for (let i = 2; reserved.has(key); i++) key = stem + i
  return key
}

export function formatBibtex(refs: Reference[]): string {
  if (refs.length === 0) return ''

  validateCitations(refs)
  const reserved = new Set(refs.flatMap((r) => (r.citationKey ? [r.citationKey] : [])))
  const entries = refs.map((ref) => {
    const key = ref.citationKey ?? citationKey(ref, reserved)
    if (!ref.citationKey) reserved.add(key)
    const entryType = bibtexEntryType(ref.item_type ?? '')
    const fields: Array<[string, string]> = []

    const primaryAuthors = (ref.authors ?? []).filter((a) => a.role === 'author')
    const editors = (ref.authors ?? []).filter((a) => a.role === 'editor')
    const people = primaryAuthors.length > 0 ? primaryAuthors : editors.length > 0 ? [] : (ref.authors ?? [])
    if (people.length > 0) {
      fields.push(['author', people.map(formatBibtexPerson).filter(Boolean).join(' and ')])
    } else if (editors.length > 0) {
      fields.push(['editor', editors.map(formatBibtexPerson).filter(Boolean).join(' and ')])
    }

    if (ref.title) {
      fields.push(['title', formatBibtexTitle(ref.title)])
    }

    if (ref.venue) {
      if (entryType === 'article') {
        fields.push(['journal', escapeBibtexChars(ref.venue)])
      } else if (entryType === 'inproceedings') {
        fields.push(['booktitle', escapeBibtexChars(ref.venue)])
      } else {
        fields.push(['howpublished', escapeBibtexChars(ref.venue)])
      }
    }

    if (ref.published?.year) {
      fields.push(['year', String(ref.published.year)])
      if (ref.published.month !== undefined && ref.published.month >= 1 && ref.published.month <= 12) {
        fields.push(['month', MONTH_BIB_NAMES[ref.published.month]])
      }
    }

    if (ref.volume) fields.push(['volume', escapeBibtexChars(ref.volume)])
    if (ref.issue) fields.push(['number', escapeBibtexChars(ref.issue)])
    if (ref.pages) fields.push(['pages', escapeBibtexChars(ref.pages)])
    if (ref.publisher) fields.push(['publisher', escapeBibtexChars(ref.publisher)])
    if (ref.place) fields.push(['address', escapeBibtexChars(ref.place)])
    if (ref.edition) fields.push(['edition', escapeBibtexChars(ref.edition)])
    if (ref.series) fields.push(['series', escapeBibtexChars(ref.series)])
    if (ref.doi) fields.push(['doi', ref.doi])
    if (ref.isbn) fields.push(['isbn', ref.isbn])
    if (ref.issn) fields.push(['issn', ref.issn])
    if (ref.arxiv_id) fields.push(['eprint', ref.arxiv_id])
    if (ref.url) fields.push(['url', ref.url])

    const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(',\n')
    return `@${entryType}{${key},\n${body}\n}`
  })

  return entries.join('\n\n') + '\n'
}
