import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir, platform, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canonicalPath, cleanDoi, containsPath } from './fs-utils.js'
import type { PaperInput, PublicationDate, ReferenceAuthor } from './types.js'

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

const MONTH_PATTERN =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
const TEXTUAL_MONTH_YEAR_RE = new RegExp(
  `\\b(${MONTH_PATTERN})\\.?\\s+(?:(\\d{1,2})(?:st|nd|rd|th)?,?\\s+)?(\\d{4})\\b`,
  'i',
)
const TEXTUAL_DAY_MONTH_YEAR_RE = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?,?\\s+(\\d{4})\\b`,
  'i',
)

function expandTilde(inputPath: string): string {
  if (inputPath === '~') return homedir()
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homedir(), inputPath.slice(2))
  }
  return inputPath
}

function nonEmpty(value: string | undefined | null): string | undefined {
  if (value === undefined || value === null) return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  return undefined
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'bigint') return Number(value)
  return undefined
}

function buildPublicationDate(year: number, month?: number, day?: number): PublicationDate {
  if (!Number.isSafeInteger(year) || year <= 0) {
    return { year: 0 }
  }
  const result: PublicationDate = { year }
  if (month !== undefined && Number.isSafeInteger(month) && month >= 1 && month <= 12) {
    result.month = month
    if (day !== undefined && Number.isSafeInteger(day) && day >= 1 && day <= 31) {
      result.day = day
    }
  }
  return result
}

export function parseZoteroDate(raw?: string | null): PublicationDate {
  const trimmed = raw?.trim()
  if (!trimmed) return { year: 0 }

  // Zotero stores parsed dates as "YYYY-MM-DD <original>" with 00 for unknown month/day.
  const zoteroIso = /^(\d{4})-(\d{2})-(\d{2})(?:\s|$)/.exec(trimmed)
  if (zoteroIso) {
    return buildPublicationDate(Number(zoteroIso[1]), Number(zoteroIso[2]), Number(zoteroIso[3]))
  }

  const delimited = /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?:\b|$)/.exec(trimmed)
  if (delimited) {
    return buildPublicationDate(
      Number(delimited[1]),
      Number(delimited[2]),
      delimited[3] !== undefined ? Number(delimited[3]) : undefined,
    )
  }

  const monthYear = TEXTUAL_MONTH_YEAR_RE.exec(trimmed)
  if (monthYear) {
    const month = MONTH_MAP[monthYear[1].toLowerCase()]
    const day = monthYear[2] !== undefined ? Number(monthYear[2]) : undefined
    return buildPublicationDate(Number(monthYear[3]), month, day)
  }

  const dayMonthYear = TEXTUAL_DAY_MONTH_YEAR_RE.exec(trimmed)
  if (dayMonthYear) {
    const month = MONTH_MAP[dayMonthYear[2].toLowerCase()]
    return buildPublicationDate(Number(dayMonthYear[3]), month, Number(dayMonthYear[1]))
  }

  const yearMatch = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(trimmed)
  if (yearMatch) {
    return buildPublicationDate(Number(yearMatch[1]))
  }

  return { year: 0 }
}

function readSettingsFile(path: string): string | undefined {
  const info = statSync(path, { throwIfNoEntry: false })
  if (!info) return
  if (!info.isFile()) throw new Error('Expected a regular Zotero settings file')
  return readFileSync(path, 'utf8')
}

// Read only Zotero's own attachment and data directory settings. Keep an
// invalid explicit value distinct from an absent preference during fallback.
function readAttachmentPrefs(dir: string) {
  const prefs = new Map<string, string>()
  const content = readSettingsFile(join(dir, 'prefs.js')) ?? ''
  const key = /^\s*user_pref\(\s*["']extensions\.zotero\.(baseAttachmentPath|useDataDir|dataDir)["'](.*)$/
  for (const line of content.split(/\r?\n/)) {
    const match = key.exec(line)
    if (!match) continue
    const value = /^\s*,\s*(.*?)\s*\)\s*;?\s*$/.exec(match[2])
    if (!value) throw new Error('Invalid Zotero preference')
    prefs.set(match[1], value[1])
  }
  return prefs
}

function prefPath(literal?: string): string | undefined {
  if (!literal) return
  const value = literal.startsWith("'") && literal.endsWith("'")
    ? literal.slice(1, -1).replace(/\\(['"\\])/g, '$1')
    : JSON.parse(literal) as unknown
  if (typeof value !== 'string') return
  const path = expandTilde(value.trim())
  return isAbsolute(path) ? path : undefined
}

function macProfiles() {
  const root = join(homedir(), 'Library', 'Application Support', 'Zotero')
  const ini = readSettingsFile(join(root, 'profiles.ini'))
  if (ini === undefined) {
    const dir = join(root, 'Profiles')
    const entries = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    return entries.length === 1 ? [{ dir: join(dir, entries[0].name), isDefault: false }] : []
  }

  const profiles: { dir: string; isDefault: boolean }[] = []
  for (const section of ini.split(/^\s*\[/m)) {
    const [header, ...lines] = section.split(/\r?\n/)
    if (!/^Profile\d+\]\s*$/.test(header)) continue
    const settings = new Map<string, string>()
    for (const line of lines) {
      const entry = /^\s*(Path|IsRelative|Default)\s*=\s*(.*?)\s*$/.exec(line)
      if (!entry) continue
      if (settings.has(entry[1])) return []
      settings.set(entry[1], entry[2])
    }
    const path = settings.get('Path')
    const relative = settings.get('IsRelative')
    if (!path || relative !== (isAbsolute(path) ? '0' : '1')) return []
    const dir = resolve(root, path)
    if (relative === '1' && !containsPath(root, dir)) return []
    profiles.push({ dir, isDefault: settings.get('Default') === '1' })
  }
  return profiles
}

function resolveBaseAttachmentPath(root: string): string | undefined {
  try {
    const local = readAttachmentPrefs(root)
    if (local.has('baseAttachmentPath')) return prefPath(local.get('baseAttachmentPath'))
    if (platform() !== 'darwin') return

    // Match the data directory before considering Default=1. A profile's
    // explicit dataDir takes precedence over an inferred ~/Zotero match.
    const target = realpathSync(root)
    const matches: { explicit: boolean; isDefault: boolean; base?: string }[] = []
    for (const profile of macProfiles()) {
      const prefs = readAttachmentPrefs(profile.dir)
      const useDataDir = prefs.get('useDataDir') ?? 'false'
      if (useDataDir !== 'true' && useDataDir !== 'false') return
      const explicit = useDataDir === 'true'
      const dir = explicit ? prefPath(prefs.get('dataDir')) : join(homedir(), 'Zotero')
      if (!dir) return
      if (canonicalPath(dir) === target) {
        matches.push({ explicit, isDefault: profile.isDefault, base: prefs.get('baseAttachmentPath') })
      }
    }
    const explicit = matches.filter((entry) => entry.explicit)
    const candidates = explicit.length ? explicit : matches
    const selected = candidates.length === 1 ? candidates : candidates.filter((entry) => entry.isDefault)
    if (selected.length === 1) return prefPath(selected[0].base)
  } catch {
    // Unreadable or malformed settings leave linked PDFs unavailable.
    return undefined
  }
}

function copySqliteSnapshot(sourceDir: string, fileName: string, snapDir: string): string | undefined {
  const sourcePath = join(sourceDir, fileName)
  if (!existsSync(sourcePath)) return undefined
  try {
    if (!statSync(sourcePath).isFile()) return undefined
  } catch {
    return undefined
  }
  const destPath = join(snapDir, fileName)
  copyFileSync(sourcePath, destPath)
  for (const sidecar of ['-wal', '-shm']) {
    const sidecarSrc = `${sourcePath}${sidecar}`
    try {
      if (existsSync(sidecarSrc) && statSync(sidecarSrc).isFile()) {
        copyFileSync(sidecarSrc, `${destPath}${sidecar}`)
      }
    } catch {
      // Sidecar may disappear concurrently if Zotero checkpoints; sqlite file itself was copied.
    }
  }
  return destPath
}

function loadBbtCitekeys(
  zoteroDir: string,
  snapDir: string,
): { byItemKey: Map<string, string>; byItemId: Map<number, string> } {
  const byItemKey = new Map<string, string>()
  const byItemId = new Map<number, string>()

  for (const dbName of ['better-bibtex.sqlite', 'better-bibtex-search.sqlite']) {
    const snapPath = copySqliteSnapshot(zoteroDir, dbName, snapDir)
    if (!snapPath) continue
    let bbtDb: DatabaseSync | undefined
    try {
      bbtDb = new DatabaseSync(snapPath)
      const hasTable = bbtDb
        .prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = 'citekeys'")
        .get()
      if (!hasTable) continue

      const columns = bbtDb.prepare('PRAGMA table_info(citekeys)').all()
      const colNames = new Set(columns.map((row) => asString(row.name)?.toLowerCase()).filter(Boolean))
      const keyCol = colNames.has('citationkey') ? 'citationKey' : colNames.has('citekey') ? 'citekey' : undefined
      if (!keyCol) continue

      const hasItemKey = colNames.has('itemkey')
      const hasItemId = colNames.has('itemid')
      if (!hasItemKey && !hasItemId) continue

      const selectCols = [keyCol, ...(hasItemKey ? ['itemKey'] : []), ...(hasItemId ? ['itemID'] : [])]
      const rows = bbtDb.prepare(`SELECT ${selectCols.join(', ')} FROM citekeys`).all()
      for (const row of rows) {
        const citationKey = nonEmpty(asString(row[keyCol]))
        if (!citationKey) continue
        if (hasItemKey) {
          const itemKey = nonEmpty(asString(row.itemKey))
          if (itemKey && !byItemKey.has(itemKey)) byItemKey.set(itemKey, citationKey)
        }
        if (hasItemId) {
          const itemId = asNumber(row.itemID)
          if (itemId !== undefined && !byItemId.has(itemId)) byItemId.set(itemId, citationKey)
        }
      }
    } catch {
      // Fall back cleanly if an auxiliary BBT database is unreadable or has a different schema.
    } finally {
      bbtDb?.close()
    }
  }

  return { byItemKey, byItemId }
}

interface ExtraMetadata {
  citationKey?: string
  pmid?: string
  pmcid?: string
  arxivId?: string
  doi?: string
}

function parseExtraField(extra?: string): ExtraMetadata {
  if (!extra) return {}
  const citationKey = /^Citation Key\s*:\s*(\S+)/im.exec(extra)?.[1]
  const pmid = /^PMID\s*:\s*(\S+)/im.exec(extra)?.[1]
  const pmcid = /^PMCID\s*:\s*(PMC\d+)/im.exec(extra)?.[1]
  const arxivId = /^arXiv\s*:\s*(\S+)/im.exec(extra)?.[1]
  const doi = /^DOI\s*:\s*(\S+)/im.exec(extra)?.[1]
  return {
    citationKey: nonEmpty(citationKey),
    pmid: nonEmpty(pmid),
    pmcid: nonEmpty(pmcid),
    arxivId: nonEmpty(arxivId),
    doi: nonEmpty(doi),
  }
}

function extractArxivId(extraArxiv: string | undefined, doi: string, url: string | undefined): string | undefined {
  if (extraArxiv) return extraArxiv
  const doiMatch = /^10\.48550\/arXiv\.(.+)$/i.exec(doi)
  if (doiMatch) return nonEmpty(doiMatch[1])
  if (url) {
    const urlMatch = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+)/i.exec(url)
    if (urlMatch) {
      return nonEmpty(urlMatch[1].replace(/\.pdf$/i, ''))
    }
  }
  return undefined
}

function attachmentFile(root: string, relativePath: string): string | undefined {
  try {
    if (relativePath.split(/[\\/]/).some((part) => !part || part === '.' || part === '..')) return
    const path = join(root, relativePath)
    return statSync(path).isFile() && containsPath(realpathSync(root), realpathSync(path)) ? path : undefined
  } catch {
    return undefined
  }
}

interface ZoteroPdf {
  path: string
  key: string
  location: 'storage' | 'base'
  relativePath: string
}

function resolvePdf(raw: string, key: string, storageDir: string, baseDir?: string): ZoteroPdf | undefined {
  if (!/\.pdf$/i.test(raw)) return
  const stored = raw.startsWith('storage:')
  const root = stored ? storageDir : baseDir
  if (!root) return
  let relativePath: string
  if (isAbsolute(raw)) {
    relativePath = relative(root, raw)
  } else {
    if (!(stored || raw.startsWith('attachments:')) || !/^[a-zA-Z0-9_]+$/.test(key)) return
    relativePath = raw.slice(raw.indexOf(':') + 1)
  }
  relativePath = relativePath.replace(/\\/g, '/')
  const path = attachmentFile(root, stored ? key + '/' + relativePath : relativePath)
  if (path) return { path, key, location: stored ? 'storage' : 'base', relativePath }
}

export function zoteroInputs(dir: string): PaperInput[] {
  const zoteroDir = resolve(expandTilde(dir))
  const dbPath = join(zoteroDir, 'zotero.sqlite')
  let isRegularDb: boolean
  try {
    isRegularDb = statSync(dbPath).isFile()
  } catch {
    isRegularDb = false
  }
  if (!isRegularDb) {
    throw new Error(
      `Zotero database not found at ${dbPath}. Pass --zotero <dir> to a directory containing zotero.sqlite.`,
    )
  }

  const pdfBaseDir = resolveBaseAttachmentPath(zoteroDir)
  const library = createHash('sha256').update(realpathSync(zoteroDir)).digest('hex')
  const snapDir = mkdtempSync(join(tmpdir(), 'pc-zotero-snap-'))
  let db: DatabaseSync | undefined

  try {
    const snapDbPath = copySqliteSnapshot(zoteroDir, 'zotero.sqlite', snapDir)
    if (!snapDbPath) {
      throw new Error(`Could not snapshot Zotero database at ${dbPath}`)
    }
    db = new DatabaseSync(snapDbPath)

    const schemaNames = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
        .all()
        .map((row) => asString(row.name))
        .filter((name): name is string => Boolean(name)),
    )

    const fieldsTable = schemaNames.has('fieldsCombined') ? 'fieldsCombined' : 'fields'
    const itemTypesTable = schemaNames.has('itemTypesCombined') ? 'itemTypesCombined' : 'itemTypes'
    const hasDeletedItems = schemaNames.has('deletedItems')
    const deletedFilter = hasDeletedItems ? 'AND i.itemID NOT IN (SELECT itemID FROM deletedItems)' : ''

    const itemRows = db
      .prepare(
        `SELECT i.*, i.key AS itemKey, it.typeName AS itemType
         FROM items i
         JOIN ${itemTypesTable} it ON it.itemTypeID = i.itemTypeID
         WHERE it.typeName NOT IN ('attachment', 'note', 'annotation')
           ${deletedFilter}
         ORDER BY i.itemID ASC`,
      )
      .all()

    const fieldsByItemId = new Map<number, Map<string, string>>()
    const fieldRows = db
      .prepare(
        `SELECT id.itemID, f.fieldName, idv.value
         FROM itemData id
         JOIN ${fieldsTable} f ON f.fieldID = id.fieldID
         JOIN itemDataValues idv ON idv.valueID = id.valueID`,
      )
      .all()
    for (const row of fieldRows) {
      const itemId = asNumber(row.itemID)
      const fieldName = asString(row.fieldName)
      const value = asString(row.value)
      if (itemId === undefined || !fieldName || value === undefined) continue
      let itemFields = fieldsByItemId.get(itemId)
      if (!itemFields) {
        itemFields = new Map<string, string>()
        fieldsByItemId.set(itemId, itemFields)
      }
      itemFields.set(fieldName, value)
    }

    const authorsByItemId = new Map<number, ReferenceAuthor[]>()
    const creatorRows = db
      .prepare(
        `SELECT ic.itemID, c.firstName, c.lastName, ct.creatorType
         FROM itemCreators ic
         JOIN creators c ON c.creatorID = ic.creatorID
         JOIN creatorTypes ct ON ct.creatorTypeID = ic.creatorTypeID
         ORDER BY ic.itemID ASC, ic.orderIndex ASC`,
      )
      .all()
    for (const row of creatorRows) {
      const itemId = asNumber(row.itemID)
      if (itemId === undefined) continue
      let list = authorsByItemId.get(itemId)
      if (!list) {
        list = []
        authorsByItemId.set(itemId, list)
      }
      list.push({
        first: asString(row.firstName) ?? '',
        last: asString(row.lastName) ?? '',
        role: asString(row.creatorType) ?? 'author',
      })
    }

    const attachmentsByItemId = new Map<number, ZoteroPdf[]>()
    const attDeletedFilter = hasDeletedItems ? 'AND att.itemID NOT IN (SELECT itemID FROM deletedItems)' : ''
    const attRows = db
      .prepare(
        `SELECT ia.parentItemID, att.key AS attKey, ia.path, ia.contentType
         FROM itemAttachments ia
         JOIN items att ON att.itemID = ia.itemID
         WHERE ia.parentItemID IS NOT NULL
           AND ia.path IS NOT NULL
           ${attDeletedFilter}
           AND (ia.contentType = 'application/pdf' OR LOWER(ia.path) LIKE '%.pdf')
         ORDER BY ia.itemID ASC`,
      )
      .all()
    for (const row of attRows) {
      const parentId = asNumber(row.parentItemID)
      const attKey = asString(row.attKey)
      const rawPath = asString(row.path)
      if (parentId === undefined || !attKey || !rawPath) continue
      let list = attachmentsByItemId.get(parentId)
      if (!list) {
        list = []
        attachmentsByItemId.set(parentId, list)
      }
      const pdf = resolvePdf(rawPath, attKey, join(zoteroDir, 'storage'), pdfBaseDir)
      if (pdf) list.push(pdf)
    }

    const bbt = loadBbtCitekeys(zoteroDir, snapDir)

    const items: PaperInput[] = []
    for (const row of itemRows) {
      const itemId = asNumber(row.itemID)
      const itemKey = asString(row.itemKey)
      const itemType = asString(row.itemType)
      if (itemId === undefined || !itemKey || !itemType) continue

      const fields = fieldsByItemId.get(itemId) ?? new Map<string, string>()
      const extraMeta = parseExtraField(fields.get('extra'))
      const citationKey =
        nonEmpty(fields.get('citationKey')) ??
        extraMeta.citationKey ??
        bbt.byItemKey.get(itemKey) ??
        bbt.byItemId.get(itemId)

      const doi = cleanDoi(fields.get('DOI') ?? extraMeta.doi)
      const url = nonEmpty(fields.get('url'))
      const venue =
        nonEmpty(fields.get('publicationTitle')) ??
        nonEmpty(fields.get('proceedingsTitle')) ??
        nonEmpty(fields.get('conferenceName')) ??
        nonEmpty(fields.get('bookTitle')) ??
        ''

      const paths = attachmentsByItemId.get(itemId) ?? []
      const published = parseZoteroDate(fields.get('date'))
      items.push({
        source: { type: 'zotero', library: library + ':' + String(row.libraryID ?? 1), id: itemKey },
        metadata: {
          citationKey: citationKey ?? null,
          item_type: itemType,
          title: nonEmpty(fields.get('title')) ?? null,
          authors: authorsByItemId.get(itemId) ?? null,
          published: published.year ? published : null,
          venue: venue || null,
          journal_abbreviation: nonEmpty(fields.get('journalAbbreviation')) ?? null,
          publisher: nonEmpty(fields.get('publisher')) ?? null,
          place: nonEmpty(fields.get('place')) ?? null,
          volume: nonEmpty(fields.get('volume')) ?? null,
          issue: nonEmpty(fields.get('issue')) ?? null,
          pages: nonEmpty(fields.get('pages')) ?? null,
          edition: nonEmpty(fields.get('edition')) ?? null,
          series: nonEmpty(fields.get('series')) ?? null,
          language: nonEmpty(fields.get('language')) ?? null,
          abstract: nonEmpty(fields.get('abstractNote')) ?? null,
          doi: doi || null,
          isbn: nonEmpty(fields.get('ISBN')) ?? null,
          issn: nonEmpty(fields.get('ISSN')) ?? null,
          pmid: extraMeta.pmid ?? null,
          pmcid: extraMeta.pmcid ?? null,
          arxiv_id: extractArxivId(extraMeta.arxivId, doi, url) ?? null,
          url: url ?? null,
        },
        documents: paths.map((entry) => ({
          kind: 'pdf' as const,
          path: entry.path,
          external: {
            provider: 'zotero' as const,
            profile: 'default',
            library: library + ':' + String(row.libraryID ?? 1),
            itemKey,
            attachmentKey: entry.key,
            location: entry.location,
            relativePath: entry.relativePath,
          },
        })),
      })
    }
    return items
  } finally {
    db?.close()
    rmSync(snapDir, { recursive: true, force: true })
  }
}

export function resolveExternalPdf(ref: {
  provider: 'zotero'
  profile: string
  location: 'storage' | 'base'
  relativePath: string
}): string | undefined {
  if (ref.provider !== 'zotero') return undefined
  let dir: string | undefined
  if (ref.profile === 'default') dir = process.env.PC_PAPERS_ZOTERO_DIR
  if (!dir && process.env.PC_PAPERS_ZOTERO_PROFILES) {
    try {
      const profiles = JSON.parse(process.env.PC_PAPERS_ZOTERO_PROFILES) as Record<string, unknown>
      const configured = profiles[ref.profile]
      if (typeof configured === 'string') dir = configured
    } catch {
      return undefined
    }
  }
  if (!dir) return undefined
  const root = resolve(expandTilde(dir))
  const base = ref.location === 'storage' ? join(root, 'storage') : resolveBaseAttachmentPath(root)
  return base && attachmentFile(base, ref.relativePath)
}
