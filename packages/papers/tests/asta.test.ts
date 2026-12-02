import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'vitest'

const runFile = promisify(execFile)
const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
const runtimeImport =
  process.env.PAPERS_TEST_IMPORT ??
  fileURLToPath(new URL('../../../node_modules/tsx/dist/loader.mjs', import.meta.url))
const redirectToFakeService = 'data:text/javascript,' + encodeURIComponent(
  'const request = fetch; globalThis.fetch = (url, options) => request(process.env.ASTA_TEST_URL, options)',
)

type Call = { key: string | undefined; body: unknown }
type Reply = { status?: number; headers?: Record<string, string>; body?: string }

function toolResult(payload: unknown, isError = false) {
  return {
    jsonrpc: '2.0',
    id: 1,
    result: {
      content: [{ type: 'text', text: isError ? payload : JSON.stringify(payload) }],
      isError,
    },
  }
}

function sse(...messages: unknown[]): Reply {
  return {
    headers: { 'content-type': 'text/event-stream' },
    body: ': ping\r\n\r\n' + messages.map((message) => `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`).join(''),
  }
}

async function withFakeService(
  replies: Reply[],
  work: (
    run: (args: string[], apiKey?: string) => Promise<{ stdout: string; stderr: string; status: number }>,
    calls: Call[],
  ) => Promise<void>,
) {
  const calls: Call[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    calls.push({ key: request.headers['x-api-key']?.toString(), body: JSON.parse(Buffer.concat(chunks).toString()) })
    const reply = replies[calls.length - 1] ?? { status: 500 }
    response.writeHead(reply.status ?? 200, reply.headers)
    response.end(reply.body)
  })
  const cwd = mkdtempSync(join(tmpdir(), 'papers-asta-test-'))
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address === 'object')
    await work(async (args, apiKey = 'fixture-key') => {
      try {
        const result = await runFile(
          process.execPath,
          ['--import', runtimeImport, '--import', redirectToFakeService, cliPath, 'asta', ...args],
          {
            cwd,
            env: {
              ...process.env,
              ASTA_API_KEY: apiKey,
              ASTA_TEST_URL: `http://127.0.0.1:${address.port}/mcp/v1`,
              PC_PAPERS_DIR: join(cwd, 'papers'),
              ZOTERO_PATH: join(cwd, 'zotero'),
            },
            timeout: 5_000,
          },
        )
        return { ...result, status: 0 }
      } catch (error) {
        const failure = error as { code?: unknown; stdout?: string; stderr?: string }
        if (typeof failure.code !== 'number') throw error
        return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', status: failure.code }
      }
    }, calls)
    assert.deepEqual(readdirSync(cwd), [])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(cwd, { recursive: true, force: true })
  }
}

function call(name: string, args: Record<string, unknown>) {
  return { key: 'fixture-key', body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } }
}

test('ASTA keeps streamed papers and resolves a snippet CorpusId through the paper CLI', async () => {
  const first = { paperId: 'sha-one', title: 'A measure of the noise', externalIds: { DOI: '10.1000/one' } }
  const second = { paperId: 'sha-two', title: 'Another measure' }
  const passage = {
    snippet: { text: 'The original passage.', section: 'Results' },
    score: 0.5,
    paper: { corpusId: 12345, title: first.title, authors: ['Alex Smith'] },
  }
  const structured = {
    ...toolResult(second),
    result: { ...toolResult(second).result, structuredContent: { result: [second] } },
  }
  await withFakeService([
    { status: 503, headers: { 'retry-after': '0' } },
    sse({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }, toolResult(first), structured),
    { headers: { 'content-type': 'application/json' }, body: JSON.stringify(toolResult({ result: { data: [passage] } })) },
    sse(toolResult(first)),
  ], async (run, calls) => {
    const search = await run(['search', 'mesoscopic noise', '--year', '2020:2024', '--venue', 'Nature, Science'])
    assert.equal(search.status, 0)
    assert.deepEqual(JSON.parse(search.stdout), { ok: true, result: { total: 2, papers: [first, second] } })

    const snippets = await run(['snippet', 'noise', '--papers', 'DOI:10.1000/one, CorpusId:12345', '--venue', 'Nature'])
    assert.equal(snippets.status, 0)
    const output = JSON.parse(snippets.stdout)
    assert.deepEqual(output, {
      ok: true,
      result: { snippets: [{
        snippet: 'The original passage.',
        snippetMetadata: { section: 'Results' },
        score: 0.5,
        paper: { ...passage.paper, corpusId: '12345', paperId: 'CorpusId:12345' },
      }] },
    })

    const lookup = await run(['paper', output.result.snippets[0].paper.paperId, '--fields', 'title, externalIds', '--human'])
    assert.equal(lookup.status, 0)
    assert.match(lookup.stdout, /A measure of the noise/)
    assert.match(lookup.stdout, /10\.1000\/one/)

    const searchArgs = {
      keyword: 'mesoscopic noise',
      fields: 'title,abstract,authors,year,venue,publicationDate,url,citationCount,referenceCount,isOpenAccess,fieldsOfStudy,externalIds',
      limit: 50,
      publication_date_range: '2020:2024',
      venues: 'Nature,Science',
    }
    assert.deepEqual(calls, [
      call('search_papers_by_relevance', searchArgs),
      call('search_papers_by_relevance', searchArgs),
      call('snippet_search', { query: 'noise', limit: 20, paper_ids: 'DOI:10.1000/one,CorpusId:12345', venues: 'Nature' }),
      call('get_paper', { paper_id: 'CorpusId:12345', fields: 'title,externalIds' }),
    ])
  })
})

test('ASTA distinguishes empty discovery from missing credentials, missing papers, and failed responses', async () => {
  await withFakeService([
    sse({ jsonrpc: '2.0', id: 1, result: { content: [], isError: false } }),
    sse(toolResult({ unexpected: 'shape' })),
    sse(toolResult('Error executing tool get_paper: Paper with id CorpusId:99999 not found', true)),
    { status: 403 },
    { status: 429, headers: { 'retry-after': '60' } },
  ], async (run, calls) => {
    async function checkError(args: string[], code: string, key?: string) {
      const response = await run(args, key)
      assert.equal(response.status, 1)
      const result = JSON.parse(response.stdout)
      assert.equal(result.ok, false)
      assert.equal(result.error.code, code)
      assert.equal(typeof result.error.message, 'string')
    }

    const help = await run(['paper', '--help'], '')
    assert.equal(help.status, 0)
    assert.match(help.stdout, /asta paper/)
    await checkError(['search', 'noise'], 'missing_credentials', '')
    await checkError(['snippet', 'noise', '--limit', '0'], 'invalid_input')
    assert.equal(calls.length, 0)

    const empty = await run(['search', 'noise', '--limit', '1'])
    assert.equal(empty.status, 0)
    assert.deepEqual(JSON.parse(empty.stdout), { ok: true, result: { total: 0, papers: [] } })
    await checkError(['snippet', 'noise'], 'invalid_response')
    await checkError(['paper', 'CorpusId:99999'], 'not_found')
    await checkError(['paper', 'DOI:10.1000/one'], 'auth_error')
    await checkError(['search', 'noise'], 'rate_limited')
    assert.equal(calls.length, 5)
  })
})
