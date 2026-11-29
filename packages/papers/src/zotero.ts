import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, posix, resolve, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { MetadataSource, PublicationDate, ReferenceAuthor, ZoteroSnapshot, ZoteroSourceItem } from './types.js'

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

export function cleanDoi(raw?: string | null): string {
  if (!raw) return ''
  let cleaned = raw.trim()
  cleaned = cleaned.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
  cleaned = cleaned.replace(/^doi:\s*/i, '')
  return cleaned.trim()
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

function unquotePrefString(literal: string): string {
  if (literal.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(literal)
      return typeof parsed === 'string' ? parsed : ''
    } catch {
      return literal.slice(1, -1)
    }
  }
  return literal
    .slice(1, -1)
    .replace(/\\(['"\\])/g, '$1')
}

function parseBaseAttachmentPathFromPrefs(prefsPath: string): string | undefined {
  let content: string
  try {
    if (!statSync(prefsPath).isFile()) return undefined
    content = readFileSync(prefsPath, 'utf8')
  } catch {
    return undefined
  }
  const match = /user_pref\(\s*["']extensions\.zotero\.baseAttachmentPath["']\s*,\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\)/.exec(content)
  if (!match) return undefined
  const raw = nonEmpty(unquotePrefString(match[1]))
  if (!raw) return undefined
  return expandTilde(raw)
}

function listPrefsCandidates(zoteroDir: string): string[] {
  const candidates: string[] = [join(zoteroDir, 'prefs.js')]
  const profileRoots = [
    join(homedir(), 'Library', 'Application Support', 'Zotero', 'Profiles'),
    join(homedir(), '.zotero', 'zotero'),
  ]
  if (process.env.APPDATA) {
    profileRoots.push(join(process.env.APPDATA, 'Zotero', 'Zotero', 'Profiles'))
  }
  for (const root of profileRoots) {
    try {
      if (!existsSync(root) || !statSync(root).isDirectory()) continue
      const entries = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
      for (const name of entries) {
        candidates.push(join(root, name, 'prefs.js'))
      }
    } catch {
      // Ignore unreadable profile directories.
    }
  }
  return candidates
}

function discoverPdfBaseDir(zoteroDir: string): string | undefined {
  for (const prefsPath of listPrefsCandidates(zoteroDir)) {
    const found = parseBaseAttachmentPathFromPrefs(prefsPath)
    if (found) return found
  }
  return undefined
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
      const keyCol = colNames.has('citationkey')
        ? 'citationKey'
        : colNames.has('citekey')
          ? 'citekey'
          : undefined
      if (!keyCol) continue

      const hasItemKey = colNames.has('itemkey')
      const hasItemId = colNames.has('itemid')
      if (!hasItemKey && !hasItemId) continue

      const selectCols = [
        keyCol,
        ...(hasItemKey ? ['itemKey'] : []),
        ...(hasItemId ? ['itemID'] : []),
      ]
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

function normalizePosixSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

function isAnyAbsolute(p: string): boolean {
  return isAbsolute(p) || p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p)
}

function relativeInsideBase(baseDir: string, targetPath: string): string | undefined {
  const isWin = /^[a-zA-Z]:[\\/]/.test(baseDir) || /^[a-zA-Z]:[\\/]/.test(targetPath)
  const rel = isWin
    ? win32.relative(baseDir, targetPath).replace(/\\/g, '/')
    : posix.relative(normalizePosixSlashes(baseDir), normalizePosixSlashes(targetPath))
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || isAnyAbsolute(rel)) {
    return undefined
  }
  return rel
}

function resolveAttachment(
  rawPath: string,
  attKey: string,
  pdfBaseDir: string | undefined,
): { filename: string; pdfPath?: string } {
  if (rawPath.startsWith('attachments:')) {
    const rel = normalizePosixSlashes(rawPath.slice('attachments:'.length)).replace(/^\/+/, '')
    const filename = posix.basename(rel)
    const safeRel =
      rel.length > 0 && rel.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
        ? rel
        : undefined
    return { filename, ...(safeRel ? { pdfPath: safeRel } : {}) }
  }
  if (rawPath.startsWith('storage:')) {
    const file = normalizePosixSlashes(rawPath.slice('storage:'.length)).replace(/^\/+/, '')
    const filename = posix.basename(file)
    const safeStorage =
      file.length > 0 && file.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..')
        ? `storage:${attKey}/${file}`
        : undefined
    return { filename, ...(safeStorage ? { pdfPath: safeStorage } : {}) }
  }
  const normalized = normalizePosixSlashes(rawPath)
  const filename = posix.basename(normalized)
  if (isAnyAbsolute(rawPath) && pdfBaseDir) {
    const rel = relativeInsideBase(pdfBaseDir, rawPath)
    return { filename, ...(rel ? { pdfPath: rel } : {}) }
  }
  return { filename }
}

export class ZoteroSqliteSource implements MetadataSource {
  readonly zoteroDir: string

  constructor(zoteroDir: string) {
    this.zoteroDir = resolve(expandTilde(zoteroDir))
  }

  load(): ZoteroSnapshot {
    const dbPath = join(this.zoteroDir, 'zotero.sqlite')
    let isRegularDb: boolean
    try {
      isRegularDb = statSync(dbPath).isFile()
    } catch {
      isRegularDb = false
    }
    if (!isRegularDb) {
      throw new Error(
        `Zotero database not found at ${dbPath}. Pass --zotero <dir> or set ZOTERO_PATH to a directory containing zotero.sqlite.`,
      )
    }

    const pdfBaseDir = discoverPdfBaseDir(this.zoteroDir)
    const snapDir = mkdtempSync(join(tmpdir(), 'pc-zotero-snap-'))
    let db: DatabaseSync | undefined

    try {
      const snapDbPath = copySqliteSnapshot(this.zoteroDir, 'zotero.sqlite', snapDir)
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
      const deletedFilter = hasDeletedItems
        ? 'AND i.itemID NOT IN (SELECT itemID FROM deletedItems)'
        : ''

      const itemRows = db
        .prepare(
          `SELECT i.itemID, i.key AS itemKey, it.typeName AS itemType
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

      const attachmentsByItemId = new Map<number, Array<{ filename: string; pdfPath?: string }>>()
      const attDeletedFilter = hasDeletedItems
        ? 'AND att.itemID NOT IN (SELECT itemID FROM deletedItems)'
        : ''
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
        list.push(resolveAttachment(rawPath, attKey, pdfBaseDir))
      }

      const bbt = loadBbtCitekeys(this.zoteroDir, snapDir)

      const items: ZoteroSourceItem[] = []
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

        const item: ZoteroSourceItem = {
          itemKey,
          ...(citationKey ? { citationKey } : {}),
          itemType,
          title: fields.get('title') ?? '',
          authors: authorsByItemId.get(itemId) ?? [],
          published: parseZoteroDate(fields.get('date')),
          venue,
          ...(nonEmpty(fields.get('journalAbbreviation'))
            ? { journalAbbreviation: nonEmpty(fields.get('journalAbbreviation')) }
            : {}),
          ...(nonEmpty(fields.get('publisher')) ? { publisher: nonEmpty(fields.get('publisher')) } : {}),
          ...(nonEmpty(fields.get('place')) ? { place: nonEmpty(fields.get('place')) } : {}),
          ...(nonEmpty(fields.get('volume')) ? { volume: nonEmpty(fields.get('volume')) } : {}),
          ...(nonEmpty(fields.get('issue')) ? { issue: nonEmpty(fields.get('issue')) } : {}),
          ...(nonEmpty(fields.get('pages')) ? { pages: nonEmpty(fields.get('pages')) } : {}),
          ...(nonEmpty(fields.get('edition')) ? { edition: nonEmpty(fields.get('edition')) } : {}),
          ...(nonEmpty(fields.get('series')) ? { series: nonEmpty(fields.get('series')) } : {}),
          ...(nonEmpty(fields.get('language')) ? { language: nonEmpty(fields.get('language')) } : {}),
          abstract: fields.get('abstractNote') ?? '',
          doi,
          ...(nonEmpty(fields.get('ISBN')) ? { isbn: nonEmpty(fields.get('ISBN')) } : {}),
          ...(nonEmpty(fields.get('ISSN')) ? { issn: nonEmpty(fields.get('ISSN')) } : {}),
          ...(extraMeta.pmid ? { pmid: extraMeta.pmid } : {}),
          ...(extraMeta.pmcid ? { pmcid: extraMeta.pmcid } : {}),
          ...(extractArxivId(extraMeta.arxivId, doi, url)
            ? { arxivId: extractArxivId(extraMeta.arxivId, doi, url) }
            : {}),
          ...(url ? { url } : {}),
          pdfAttachments: attachmentsByItemId.get(itemId) ?? [],
        }
        items.push(item)
      }

      return {
        items,
        ...(pdfBaseDir ? { pdfBaseDir } : {}),
        zoteroDir: this.zoteroDir,
      }
    } finally {
      db?.close()
      rmSync(snapDir, { recursive: true, force: true })
    }
  }
}
