import { setTimeout as delay } from 'node:timers/promises'

const ENDPOINT = 'https://asta-tools.allen.ai/mcp/v1'
const PAPER_FIELDS = 'title,abstract,authors,year,venue,publicationDate,url,citationCount,referenceCount,isOpenAccess,fieldsOfStudy,externalIds'
const DEADLINE_MS = 180_000
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

type ObjectValue = Record<string, unknown>
type Paper = ObjectValue & { paperId: string }
type Snippet = { snippet: string; score?: number; snippetMetadata?: ObjectValue; paper: Paper }

export class AstaError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

function malformed(detail: string): never {
  throw new AstaError('invalid_response', `ASTA returned ${detail}.`)
}

function object(value: unknown): ObjectValue | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as ObjectValue
  return undefined
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function parseJson(input: string): unknown {
  try {
    return JSON.parse(input)
  } catch {
    return malformed('invalid JSON')
  }
}

function failure(message: string, status: unknown, lookup: boolean): AstaError {
  if (status === 401 || status === 403) {
    return new AstaError('auth_error', 'ASTA rejected the API key. Check ASTA_API_KEY.')
  }
  if (status === 429) return new AstaError('rate_limited', 'ASTA rate limit exceeded. Try again later.')
  if (lookup && (status === 404 || /^Error executing tool get_paper: Paper with id .+ not found\.?$/i.test(message))) {
    return new AstaError('not_found', 'Paper not found in ASTA.')
  }
  return new AstaError('api_error', message)
}

async function readResponse(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        malformed('a response exceeding 8 MiB')
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function parseResponse(response: Response, body: string, apiKey: string, lookup: boolean): unknown[] {
  // A stream can carry pings, notifications, and more than one content block.
  const messages =
    response.headers.get('content-type')?.includes('text/event-stream')
      ? body.replace(/\r\n?/g, '\n').split('\n\n').flatMap((event) => {
          const data = event.split('\n').filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, '')).join('\n')
          return data ? [parseJson(data)] : []
        })
      : [parseJson(body)]

  const payloads: unknown[] = []
  for (const message of messages) {
    const response = object(message)
    if (!response || response.jsonrpc !== '2.0') malformed('an invalid JSON-RPC envelope')
    if (response.id !== 1) continue

    const rpcError = object(response.error)
    if (rpcError) {
      const message = nonempty(rpcError.message) ? rpcError.message.replaceAll(apiKey, '[redacted]') : 'ASTA MCP request failed.'
      throw failure(message, rpcError.code, lookup)
    }
    const result = object(response.result)
    if (!result) malformed('a missing MCP tool result')

    const text = Array.isArray(result.content)
      ? result.content.flatMap((block) => {
          const item = object(block)
          return item?.type === 'text' && nonempty(item.text) ? [item.text] : []
        })
      : []
    if (result.isError === true) {
      const message = text.join('\n').replaceAll(apiKey, '[redacted]') || 'ASTA tool reported an error.'
      throw failure(message, undefined, lookup)
    }
    if (result.structuredContent !== undefined) {
      payloads.push(result.structuredContent)
    } else if (!lookup && Array.isArray(result.content) && result.content.length === 0) {
      // MCP can serialize an empty list as a successful result with zero content blocks.
      payloads.push([])
    } else {
      payloads.push(...text.map(parseJson))
    }
  }
  if (!payloads.length) malformed('no MCP tool content')
  return payloads
}

function retryDelay(value: string | null): number {
  if (value === null) return 250
  const milliseconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(milliseconds) ? Math.max(250, milliseconds) : 250
}

function list(payload: unknown, key: 'result' | 'data'): unknown[] {
  const wrapper = object(payload)
  const result = wrapper && 'result' in wrapper ? wrapper.result : payload
  if (Array.isArray(result)) return result
  const data = key === 'data' ? object(result)?.data : undefined
  return Array.isArray(data) ? data : [result]
}

function paperRecord(value: unknown): Paper {
  const item = object(value)
  if (!item || !nonempty(item.paperId)) malformed('an invalid paper record')
  return { ...item, paperId: item.paperId }
}

function snippetRecord(value: unknown): Snippet {
  const item = object(value)
  const paper = object(item?.paper)
  const id = paper?.corpusId
  const corpusId = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id
  const snippet = object(item?.snippet)
  if (!paper || typeof corpusId !== 'string' || !/^[1-9]\d*$/.test(corpusId) || !nonempty(snippet?.text)) {
    return malformed('an invalid snippet record')
  }
  const { text, ...snippetMetadata } = snippet
  return {
    snippet: text,
    ...(typeof item?.score === 'number' ? { score: item.score } : {}),
    ...(Object.keys(snippetMetadata).length ? { snippetMetadata } : {}),
    paper: { ...paper, corpusId, paperId: `CorpusId:${corpusId}` },
  }
}

export class AstaClient {
  private readonly apiKey: string

  constructor(apiKey: string | undefined) {
    this.apiKey = apiKey?.trim() ?? ''
    if (!this.apiKey) throw new AstaError('missing_credentials', 'Set ASTA_API_KEY to use ASTA.')
  }

  async search(query: string, options: { year?: string; venue?: string; limit?: number }) {
    const payloads = await this.call('search_papers_by_relevance', {
      keyword: query,
      fields: PAPER_FIELDS,
      limit: options.limit ?? 50,
      ...(options.year === undefined ? {} : { publication_date_range: options.year }),
      ...(options.venue === undefined ? {} : { venues: options.venue }),
    })
    const papers = payloads.flatMap((payload) => list(payload, 'result')).map(paperRecord)
    return { total: papers.length, papers }
  }

  async paper(paperId: string, fields = PAPER_FIELDS) {
    const [payload, ...extra] = await this.call('get_paper', { paper_id: paperId, fields })
    if (extra.length) malformed('more than one paper lookup result')
    const wrapper = object(payload)
    const paper = wrapper && 'result' in wrapper ? wrapper.result : payload
    if (paper === null) throw new AstaError('not_found', 'Paper not found in ASTA.')
    return paperRecord(paper)
  }

  async snippet(query: string, options: { papers?: string; venue?: string; limit?: number }) {
    const payloads = await this.call('snippet_search', {
      query,
      limit: options.limit ?? 20,
      ...(options.papers === undefined ? {} : { paper_ids: options.papers }),
      ...(options.venue === undefined ? {} : { venues: options.venue }),
    })
    return { snippets: payloads.flatMap((payload) => list(payload, 'data')).map(snippetRecord) }
  }

  private async call(name: string, args: ObjectValue): Promise<unknown[]> {
    const signal = AbortSignal.timeout(DEADLINE_MS)
    const request: RequestInit = {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'x-api-key': this.apiKey,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal,
    }

    try {
      let response = await fetch(ENDPOINT, request)
      for (let retry = 0; retry < 2 && [429, 502, 503, 504].includes(response.status); retry++) {
        const wait = retryDelay(response.headers.get('retry-after'))
        if (wait > 5000) break
        await response.body?.cancel()
        await delay(wait, undefined, { signal })
        response = await fetch(ENDPOINT, request)
      }
      const lookup = name === 'get_paper'
      if (!response.ok) {
        await response.body?.cancel()
        throw failure(`ASTA returned HTTP ${response.status}.`, response.status, lookup)
      }
      return parseResponse(response, await readResponse(response), this.apiKey, lookup)
    } catch (error) {
      if (error instanceof AstaError) throw error
      if (signal.aborted) throw new AstaError('timeout', 'ASTA did not respond before the request deadline.')
      throw new AstaError('network_error', 'Could not complete the request to ASTA.')
    }
  }
}
