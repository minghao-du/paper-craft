export function compileQuery(
  raw: string,
  tokenize: (segment: string, quoted: boolean) => string[],
  options?: { unquoted?: 'phrase' | 'terms' },
): string[][] {
  const conditions: string[][] = []
  const seen = new Set<string>()

  // Closed double quotes bind a phrase. An unmatched quote acts as a separator.
  for (const [segment, phrase] of raw.matchAll(/"([^"]*)"|[^\s"]+/g)) {
    const quoted = phrase !== undefined
    const terms = tokenize((phrase ?? segment).trim(), quoted)
    if (terms.length === 0) continue

    const parts = quoted || options?.unquoted === 'phrase' ? [terms] : terms.map((term) => [term])
    for (const part of parts) {
      const key = part.join('\u0000')
      if (seen.has(key)) continue
      seen.add(key)
      conditions.push(part)
    }
  }

  return conditions
}

export function formatFtsPhrase(terms: readonly string[]): string {
  return `"${terms.join(' ').replaceAll('"', '""')}"`
}

export function matchQuery<T>(
  conditionCount: number,
  run: (join: 'AND' | 'OR') => T[],
  options?: { reportEmptyFallback?: boolean },
): { matches: T[]; matchMode: 'all_terms' | 'partial_fallback' } {
  const all = run('AND')
  if (all.length > 0 || conditionCount < 2) return { matches: all, matchMode: 'all_terms' }

  const partial = run('OR')
  return {
    matches: partial,
    matchMode: partial.length > 0 || options?.reportEmptyFallback ? 'partial_fallback' : 'all_terms',
  }
}
