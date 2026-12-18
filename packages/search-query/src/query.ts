type Tokenize = (segment: string, quoted: boolean) => string[]
type QueryOptions = { supportsCharacter: (character: string) => boolean }

// Every distinct clause is required. Preserve the source for backends that
// tokenize MATCH expressions themselves, and use normalized terms for equality.
function clauses(raw: string, tokenize: Tokenize, unquoted: 'phrase' | 'terms', options: QueryOptions) {
  const conditions: { text: string; terms: string[] }[] = []
  const seen = new Set<string>()
  for (const character of new Set(raw.match(/[\p{L}\p{N}]/gu))) {
    if (!options.supportsCharacter(character)) throw new Error(`Unsupported search character: ${character}`)
  }

  for (const [segment, phrase] of raw.matchAll(/"([^"]*)"|[^\s"]+|"/g)) {
    if (segment === '"') throw new Error('Unclosed double quote in search query')
    const quoted = phrase !== undefined
    const text = (phrase ?? segment).trim()
    const terms = tokenize(text, quoted)
    if (terms.length === 0) {
      if (quoted) throw new Error('Quoted phrase must contain at least one searchable word')
      continue
    }

    const parts = quoted || unquoted === 'phrase' ? [terms] : terms.map((term) => [term])
    for (const part of parts) {
      const key = part.join('\u0000')
      if (seen.has(key)) continue
      seen.add(key)
      conditions.push({ text, terms: part })
    }
  }
  return conditions
}

export function compileQuery(raw: string, tokenize: Tokenize, options: QueryOptions): string[][] {
  return clauses(raw, tokenize, 'terms', options).map(({ terms }) => terms)
}

export function formatFtsPhrase(terms: readonly string[]): string {
  return `"${terms.join(' ').replaceAll('"', '""')}"`
}

export function compileFtsQuery(raw: string, tokenize: Tokenize, options: QueryOptions) {
  const required = clauses(raw, tokenize, 'phrase', options)
  return {
    expression: required.map(({ text }) => formatFtsPhrase([text])).join(' AND '),
    terms: required.map(({ terms }) => terms),
  }
}
