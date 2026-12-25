import { DAYS_IN_MONTH, HOURS_PER_DAY, HOURS_PER_YEAR, MONTHS_PER_YEAR } from '../config/constants'
import type {
  CsvColumnMapping,
  ImportedLoadSourceType,
  ImportedLoadTelemetry,
} from '../types/models'

const MIN_DAYS_FOR_MEASURED_MONTH = 14
const DEFAULT_BURST_RATIO_15M = 1.18
const DEFAULT_BURST_RATIO_30M = 1.08

const MONTH_START_DAY = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334] as const

export interface ParsedIntervalReading {
  year: number
  month: number // 0..11
  day: number // 1..31
  hour: number // 0..23
  minute: number // 0..59
  /** Interval length in minutes (0 if inferred later from spacing) */
  durationMinutes: number
  /** Positive consumption energy in kWh during this interval (0 if exported/clamped) */
  kwh: number
  /** Average load power (kW) during this interval (if duration known; else inferred) */
  kw: number | null
  /** Whether this interval was originally negative / net export and clamped to 0 */
  wasExportClamped: boolean
  /** Exported kWh recorded in this interval (from negative values or Received channel) */
  exportKwh: number
}

export interface ParsedFileResult {
  status: 'ok'
  fileName: string
  sourceType: ImportedLoadSourceType
  sourceLabel: string
  readings: ParsedIntervalReading[]
  extraExportedKwh: number
  hasSolarExportsDetected: boolean
}

export interface CsvNeedsMappingResult {
  status: 'needs-mapping'
  fileName: string
  rawText: string
  headerRowIndex: number
  headers: string[]
  previewRows: string[][]
  suggestedMapping: CsvColumnMapping
}

export interface ParseErrorResult {
  status: 'error'
  fileName: string
  message: string
}

export type FileParseOutcome = ParsedFileResult | CsvNeedsMappingResult | ParseErrorResult

// ============================================================================
// RFC 4180 CSV Tokenizer
// ============================================================================

export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field.trim())
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field.trim())
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row)
      }
      row = []
      field = ''
    } else {
      field += ch
    }
  }
  row.push(field.trim())
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row)
  }
  return rows
}

// ============================================================================
// Timestamp Parsing (Local Civil Wall-Clock Preserving)
// ============================================================================

interface CivilDateTime {
  year: number
  month: number // 0..11
  day: number // 1..31
  hour: number // 0..23
  minute: number // 0..59
}

function parseTimeOfDay(
  raw: string,
): { hour: number; minute: number; nextDay: boolean } | null {
  const s = raw.trim().toUpperCase()
  if (!s) return null
  // Handle "14:15", "2:15 PM", "12:00:00 AM", "00:00", "24:00"
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2}(?:\.\d+)?)?\s*(AM|PM)?$/)
  if (!m) return null
  let hour = Number(m[1])
  const minute = m[2] ? Number(m[2]) : 0
  const ampm = m[3]
  if (minute < 0 || minute > 59) return null
  let nextDay = false
  if (ampm) {
    if (hour < 1 || hour > 12) return null
    if (ampm === 'AM') hour = hour === 12 ? 0 : hour
    else hour = hour === 12 ? 12 : hour + 12
  } else {
    if (hour === 24 && minute === 0) {
      hour = 0
      nextDay = true
    }
    if (hour < 0 || hour > 23) return null
  }
  return { hour, minute, nextDay }
}

function advanceCalendarDay(year: number, month: number, day: number): {
  year: number
  month: number
  day: number
} {
  const next = new Date(Date.UTC(year, month, day + 1))
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth(),
    day: next.getUTCDate(),
  }
}

function parseDateOnly(raw: string): { year: number; month: number; day: number } | null {
  const s = raw.trim()
  if (!s) return null
  // YYYY-MM-DD or YYYY/MM/DD
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (iso) {
    const year = Number(iso[1])
    const month = Number(iso[2]) - 1
    const day = Number(iso[3])
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) return { year, month, day }
  }
  // MM/DD/YYYY or M/D/YY
  const us = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/)
  if (us) {
    let year = Number(us[3])
    if (year < 100) year += year >= 70 ? 1900 : 2000
    const month = Number(us[1]) - 1
    const day = Number(us[2])
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) return { year, month, day }
  }
  return null
}

/**
 * Parses combined date-time strings or separate date + time cells into civil wall-clock
 * `{ year, month, day, hour, minute }`, preserving local clock hours on ISO strings with
 * explicit timezone offsets (e.g. `2026-07-01T14:15:00-06:00`).
 */
export function parseCivilDateTime(dateRaw: string, timeRaw?: string | null): CivilDateTime | null {
  const dStr = dateRaw.trim()
  if (!dStr) return null

  if (timeRaw && timeRaw.trim()) {
    const d = parseDateOnly(dStr)
    const t = parseTimeOfDay(timeRaw)
    if (d && t) {
      const base = t.nextDay ? advanceCalendarDay(d.year, d.month, d.day) : d
      return { ...base, hour: t.hour, minute: t.minute }
    }
  }

  // ISO-8601 with explicit offset or no suffix: keep wall-clock components directly
  const isoWall = dStr.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[T\s]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:\s*([+-]\d{2}:?\d{2}|Z))?$/i,
  )
  if (isoWall) {
    const tz = isoWall[6]
    if (tz && tz.toUpperCase() === 'Z') {
      const dt = new Date(dStr)
      if (!Number.isNaN(dt.getTime())) {
        return {
          year: dt.getFullYear(),
          month: dt.getMonth(),
          day: dt.getDate(),
          hour: dt.getHours(),
          minute: dt.getMinutes(),
        }
      }
    }
    let year = Number(isoWall[1])
    let month = Number(isoWall[2]) - 1
    let day = Number(isoWall[3])
    let hour = Number(isoWall[4])
    const minute = Number(isoWall[5])
    if (hour === 24 && minute === 0) {
      hour = 0
      const advanced = advanceCalendarDay(year, month, day)
      year = advanced.year
      month = advanced.month
      day = advanced.day
    }
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31 && hour >= 0 && hour <= 23) {
      return { year, month, day, hour, minute }
    }
  }

  // US date + time in a single cell: "07/01/2026 02:15 PM" or "7/1/2026 14:15"
  const usCombined = dStr.match(
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})[T\s]+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)$/i,
  )
  if (usCombined) {
    const d = parseDateOnly(`${usCombined[1]}/${usCombined[2]}/${usCombined[3]}`)
    const t = parseTimeOfDay(usCombined[4])
    if (d && t) {
      const base = t.nextDay ? advanceCalendarDay(d.year, d.month, d.day) : d
      return { ...base, hour: t.hour, minute: t.minute }
    }
  }

  // Fallback to native Date parsing for text dates like "Jul 1, 2026 2:00 PM"
  const parsed = new Date(dStr)
  if (!Number.isNaN(parsed.getTime())) {
    return {
      year: parsed.getFullYear(),
      month: parsed.getMonth(),
      day: parsed.getDate(),
      hour: parsed.getHours(),
      minute: parsed.getMinutes(),
    }
  }
  return null
}

function parseNumericCell(raw: string | undefined): number | null {
  if (!raw) return null
  const cleaned = raw.replace(/[$,\s]/g, '')
  if (!cleaned || cleaned === '-' || /^n\/?a$/i.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

// ============================================================================
// Green Button ESPI Atom XML Parser (Zero-Dependency, Works in Browser & Node)
// ============================================================================

function extractTagContent(xml: string, tag: string): string | null {
  const re = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tag}>`,
    'i',
  )
  const m = xml.match(re)
  return m ? m[1].trim() : null
}

function extractAllBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${tag}>`,
    'gi',
  )
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    out.push(m[1])
  }
  return out
}

interface EspiReadingTypeMeta {
  commodity: number // 1 = electricity, 7 = natural gas
  flowDirection: number // 1 = forward/delivered, 19 = reverse/received
  powerOfTenMultiplier: number // e.g. -3 = mWh, 0 = Wh, 3 = kWh
  uom: number // 72 = Wh, 38 = W
  intervalLengthSec: number
}

function parseEspiReadingType(block: string): EspiReadingTypeMeta {
  const numTag = (t: string, fallback: number) => {
    const raw = extractTagContent(block, t)
    const n = raw !== null ? Number(raw) : NaN
    return Number.isFinite(n) ? n : fallback
  }
  return {
    commodity: numTag('commodity', 1),
    flowDirection: numTag('flowDirection', 1),
    powerOfTenMultiplier: numTag('powerOfTenMultiplier', 0),
    uom: numTag('uom', 72),
    intervalLengthSec: numTag('intervalLength', 3600),
  }
}

/**
 * Extracts `href` from any `<link ...>` tag in an Atom entry matching `rel`,
 * independent of attribute order (`rel` before `href` OR `href` before `rel`).
 */
function extractLinkHref(entryXml: string, rel: string, hrefSubstring?: string): string | null {
  const linkRe = /<(?:[a-zA-Z0-9_-]+:)?link\b([^>]*)\/?>/gi
  let m: RegExpExecArray | null
  const relLower = rel.toLowerCase()
  const subLower = hrefSubstring?.toLowerCase()
  while ((m = linkRe.exec(entryXml)) !== null) {
    const attrs = m[1]
    const relVal = attrs.match(/\brel=["']([^"']+)["']/i)?.[1]?.toLowerCase()
    if (relVal !== relLower) continue
    const hrefVal = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1]
    if (!hrefVal) continue
    if (!subLower || hrefVal.toLowerCase().includes(subLower)) {
      return hrefVal
    }
  }
  return null
}

/**
 * Checks whether a local standard-time timestamp falls inside US Daylight Saving Time
 * (2nd Sunday of March 02:00 standard time through 1st Sunday of November 01:00 standard time).
 */
function isInUsDstStandardTime(stdDate: Date): boolean {
  const y = stdDate.getUTCFullYear()
  const m = stdDate.getUTCMonth()
  if (m < 2 || m > 10) return false
  if (m > 2 && m < 10) return true

  if (m === 2) {
    // 2nd Sunday of March
    const mar1Dow = new Date(Date.UTC(y, 2, 1)).getUTCDay()
    const secondSunDay = 1 + ((7 - mar1Dow) % 7) + 7
    const startMs = Date.UTC(y, 2, secondSunDay, 2, 0, 0)
    return stdDate.getTime() >= startMs
  }

  // November: 1st Sunday at 01:00 standard time (= 02:00 DST)
  const nov1Dow = new Date(Date.UTC(y, 10, 1)).getUTCDay()
  const firstSunDay = 1 + ((7 - nov1Dow) % 7)
  const endMs = Date.UTC(y, 10, firstSunDay, 1, 0, 0)
  return stdDate.getTime() < endMs
}

function epochToCivilDateTime(
  epochSec: number,
  tzOffsetSec: number | null,
  dstOffsetSec = 0,
): CivilDateTime {
  if (tzOffsetSec !== null && Number.isFinite(tzOffsetSec)) {
    const stdDate = new Date((epochSec + tzOffsetSec) * 1000)
    const applyDst = dstOffsetSec !== 0 && isInUsDstStandardTime(stdDate)
    const dt = applyDst ? new Date((epochSec + tzOffsetSec + dstOffsetSec) * 1000) : stdDate
    return {
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth(),
      day: dt.getUTCDate(),
      hour: dt.getUTCHours(),
      minute: dt.getUTCMinutes(),
    }
  }
  const dt = new Date(epochSec * 1000)
  return {
    year: dt.getFullYear(),
    month: dt.getMonth(),
    day: dt.getDate(),
    hour: dt.getHours(),
    minute: dt.getMinutes(),
  }
}

export function parseGreenButtonXml(rawXml: string, fileName: string): FileParseOutcome {
  // Extract optional LocalTimeParameters tzOffset & dstOffset (seconds east of UTC)
  const ltpBlock = extractTagContent(rawXml, 'LocalTimeParameters')
  const tzOffsetRaw = ltpBlock ? extractTagContent(ltpBlock, 'tzOffset') : null
  const tzOffsetSec = tzOffsetRaw !== null && Number.isFinite(Number(tzOffsetRaw))
    ? Number(tzOffsetRaw)
    : null
  const dstOffsetRaw = ltpBlock ? extractTagContent(ltpBlock, 'dstOffset') : null
  const dstOffsetSec = dstOffsetRaw !== null && Number.isFinite(Number(dstOffsetRaw))
    ? Number(dstOffsetRaw)
    : 0

  // Map ReadingType metadata by entry/href if multiple streams exist
  const entries = extractAllBlocks(rawXml, 'entry')
  const readingTypesByHref = new Map<string, EspiReadingTypeMeta>()
  let defaultReadingType: EspiReadingTypeMeta = {
    commodity: 1,
    flowDirection: 1,
    powerOfTenMultiplier: 0,
    uom: 72,
    intervalLengthSec: 3600,
  }
  let foundAnyReadingType = false

  for (const entry of entries) {
    const rtBlock = extractTagContent(entry, 'ReadingType')
    if (!rtBlock) continue
    const meta = parseEspiReadingType(rtBlock)
    if (!foundAnyReadingType || (meta.commodity === 1 && meta.flowDirection === 1)) {
      defaultReadingType = meta
      foundAnyReadingType = true
    }
    const selfHref = extractLinkHref(entry, 'self')
    if (selfHref) readingTypesByHref.set(selfHref, meta)
    const upHref = extractLinkHref(entry, 'up')
    if (upHref) readingTypesByHref.set(upHref, meta)
  }

  // Fallback if ReadingType is outside <entry>
  if (!foundAnyReadingType) {
    const rtBlock = extractTagContent(rawXml, 'ReadingType')
    if (rtBlock) defaultReadingType = parseEspiReadingType(rtBlock)
  }

  // Map MeterReading -> ReadingType link so IntervalBlocks inherit their channel metadata
  const meterReadingToRt = new Map<string, EspiReadingTypeMeta>()
  for (const entry of entries) {
    if (!/<(?:[a-zA-Z0-9_-]+:)?MeterReading\b/i.test(entry)) continue
    const selfHref = extractLinkHref(entry, 'self')
    const rtHref = extractLinkHref(entry, 'related', 'ReadingType')
    if (selfHref && rtHref && readingTypesByHref.has(rtHref)) {
      meterReadingToRt.set(selfHref, readingTypesByHref.get(rtHref)!)
    }
  }

  const readings: ParsedIntervalReading[] = []
  let extraExportedKwh = 0
  let hasSolarExportsDetected = false

  const processIntervalBlock = (blockXml: string, meta: EspiReadingTypeMeta) => {
    // Ignore natural gas or water meters (ESPI commodity 1 = electricity)
    if (meta.commodity !== 1) return

    const mult = Math.pow(10, meta.powerOfTenMultiplier)
    const irBlocks = extractAllBlocks(blockXml, 'IntervalReading')
    for (const ir of irBlocks) {
      const tpBlock = extractTagContent(ir, 'timePeriod')
      const startRaw = tpBlock ? extractTagContent(tpBlock, 'start') : null
      const durRaw = tpBlock ? extractTagContent(tpBlock, 'duration') : null
      const valRaw = extractTagContent(ir, 'value')
      if (startRaw === null || valRaw === null) continue

      const startSec = Number(startRaw)
      const val = Number(valRaw)
      // Reject non-finite values or implausible epoch timestamps (outside 1990–2100)
      if (!Number.isFinite(startSec) || !Number.isFinite(val)) continue
      if (startSec < 631_152_000 || startSec > 4_102_444_800) continue

      let durSec: number
      if (durRaw !== null) {
        const parsedDur = Number(durRaw)
        if (!Number.isFinite(parsedDur) || parsedDur <= 0 || parsedDur > 86_400) continue
        durSec = parsedDur
      } else {
        durSec = meta.intervalLengthSec
      }
      const durMin = Math.max(1, Math.round(durSec / 60))

      // uom 72 = Watt-hours (Wh), uom 38 = Watts (W)
      const rawKwh =
        meta.uom === 38 ? ((val * mult) / 1000) * (durSec / 3600) : (val * mult) / 1000

      // Reverse channel (flowDirection === 19 = energy exported back to grid)
      if (meta.flowDirection === 19) {
        if (rawKwh > 0.0001) {
          hasSolarExportsDetected = true
          extraExportedKwh += rawKwh
        }
        continue
      }

      const civil = epochToCivilDateTime(startSec, tzOffsetSec, dstOffsetSec)
      const isNegativeExport = rawKwh < -0.0001
      if (isNegativeExport) hasSolarExportsDetected = true
      const clampedKwh = isNegativeExport ? 0 : Math.max(0, rawKwh)
      const exportKwh = isNegativeExport ? Math.abs(rawKwh) : 0

      readings.push({
        year: civil.year,
        month: civil.month,
        day: civil.day,
        hour: civil.hour,
        minute: civil.minute,
        durationMinutes: durMin,
        kwh: clampedKwh,
        kw: clampedKwh / (durMin / 60),
        wasExportClamped: isNegativeExport,
        exportKwh,
      })
    }
  }

  if (entries.length > 0) {
    let processedAnyEntryBlock = false
    for (const entry of entries) {
      const blocks = extractAllBlocks(entry, 'IntervalBlock')
      if (blocks.length === 0) continue
      processedAnyEntryBlock = true
      // Match MeterReading parent via rel="up" href prefix (order-independent)
      const upHref = extractLinkHref(entry, 'up')
      let meta = defaultReadingType
      if (upHref) {
        for (const [mrHref, rtMeta] of meterReadingToRt.entries()) {
          if (upHref.startsWith(mrHref) || mrHref.startsWith(upHref.replace(/\/IntervalBlock\/?$/, ''))) {
            meta = rtMeta
            break
          }
        }
      }
      for (const b of blocks) processIntervalBlock(b, meta)
    }
    if (!processedAnyEntryBlock) {
      for (const b of extractAllBlocks(rawXml, 'IntervalBlock')) {
        processIntervalBlock(b, defaultReadingType)
      }
    }
  } else {
    for (const b of extractAllBlocks(rawXml, 'IntervalBlock')) {
      processIntervalBlock(b, defaultReadingType)
    }
  }

  if (readings.length === 0) {
    return {
      status: 'error',
      fileName,
      message:
        'No electric Green Button <IntervalReading> entries were found in this XML file. Make sure you exported electric interval usage (ESPI XML).',
    }
  }

  return {
    status: 'ok',
    fileName,
    sourceType: 'green-button-xml',
    sourceLabel: 'Green Button ESPI XML',
    readings,
    extraExportedKwh,
    hasSolarExportsDetected,
  }
}

// ============================================================================
// Auto-Detecting Utility & Inverter/Battery Interval CSV Parser
// ============================================================================

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/\s+/g, ' ')
}

function inferUnitsFromHeader(header: string): 'kwh' | 'wh' | 'kw' | 'w' {
  const h = normalizeHeader(header)
  if (/\bkwh\b|\(kwh\)|_kwh\b|kilowatt[- ]?hour/.test(h)) return 'kwh'
  if (/\bwh\b|\(wh\)|_wh\b|watt[- ]?hour/.test(h)) return 'wh'
  if (/\bkw\b|\(kw\)|_kw\b|kilowatt/.test(h)) return 'kw'
  if (/\(w\)|\bwatts?\b/.test(h)) return 'w'
  return 'kwh'
}

interface DetectedCsvSchema {
  headerRowIndex: number
  headers: string[]
  dateCol: number
  timeCol: number | null
  valueCol: number
  units: 'kwh' | 'wh' | 'kw' | 'w'
  unitsCol: number | null
  typeCol: number | null
  exportCol: number | null
  sourceType: ImportedLoadSourceType
  sourceLabel: string
}

function detectCsvSchema(rows: string[][]): {
  detected: DetectedCsvSchema | null
  bestHeaderRowIndex: number
  bestHeaders: string[]
} {
  const maxScan = Math.min(rows.length, 30)
  let bestHeaderRowIndex = 0
  let bestScore = -1

  for (let r = 0; r < maxScan; r++) {
    const cells = rows[r]
    if (cells.length < 2) continue
    const norms = cells.map(normalizeHeader)
    let score = 0
    if (norms.some((h) => /\b(date|time|timestamp|interval)\b/.test(h))) score += 3
    if (
      norms.some((h) =>
        /(usage|consumption|consumed|home|load|kwh|wh|kw|delivered|import|energy)/.test(h),
      )
    ) {
      score += 3
    }
    if (cells.length >= 3) score += 1
    // Penalize rows that look like data (mostly numbers/timestamps)
    const numericCells = cells.filter((c) => parseNumericCell(c) !== null).length
    if (numericCells > cells.length / 2) score -= 4

    if (score > bestScore) {
      bestScore = score
      bestHeaderRowIndex = r
    }
  }

  const headers = rows[bestHeaderRowIndex] ?? []
  const norms = headers.map(normalizeHeader)

  // 1. Detect Date / Timestamp column & optional Start Time column
  let dateCol = norms.findIndex((h) =>
    /^(date\s*\/?\s*time|datetime|timestamp|start\s*date\s*\/?\s*time|interval\s*start|date\s+time)$/.test(h),
  )
  let timeCol: number | null = null

  if (dateCol < 0) {
    dateCol = norms.findIndex((h) =>
      /\b(date|usage_date|read\s*date|day|timestamp)\b/.test(h) && !/end\s*date/.test(h),
    )
    const candidateTimeCol = norms.findIndex(
      (h, idx) =>
        idx !== dateCol &&
        /\b(start\s*time|usage_start_time|interval\s*start|time|start)\b/.test(h) &&
        !/end\s*time/.test(h),
    )
    if (candidateTimeCol >= 0) timeCol = candidateTimeCol
  }

  if (dateCol < 0) {
    // Fallback: pick first column whose next-row sample parses as a date/timestamp
    const sampleRow = rows[bestHeaderRowIndex + 1] ?? []
    dateCol = sampleRow.findIndex((cell) => parseCivilDateTime(cell) !== null || parseDateOnly(cell) !== null)
  }

  const unitsColIdx = norms.findIndex((h) => /^(units?|uom)$/.test(h))
  const typeColIdx = norms.findIndex((h) => /^(type|service\s*type|commodity)$/.test(h))

  // 2. Check for Inverter / Battery gross home-load telemetry FIRST (Tesla Powerwall, Enphase, etc.)
  const homeLoadCol = norms.findIndex((h) =>
    /^(home\s*\(kw\)|home\s*\(kwh\)|home\s*load|house\s*load|home\s*consumption|energy\s*consumed|consumption\s*\(wh\)|consumption\s*\(kwh\)|consumed\s*\(wh\)|load\s*\(kw\))/.test(
      h,
    ),
  )

  const hasSolarOrBatteryCols = norms.some((h) => /\b(solar|battery|powerwall|produced)\b/.test(h))

  if (dateCol >= 0 && homeLoadCol >= 0) {
    const isTesla = norms.some((h) => /\bpowerwall\b/.test(h)) ||
      (norms.some((h) => /^home\s*\(kw\)/.test(h)) && norms.some((h) => /\bsolar\b|\bgrid\b/.test(h)))
    const isEnphase = norms.some((h) => /energy\s*(consumed|produced)/.test(h))
    return {
      detected: {
        headerRowIndex: bestHeaderRowIndex,
        headers,
        dateCol,
        timeCol,
        valueCol: homeLoadCol,
        units: inferUnitsFromHeader(headers[homeLoadCol]),
        unitsCol: unitsColIdx >= 0 ? unitsColIdx : null,
        typeCol: typeColIdx >= 0 ? typeColIdx : null,
        exportCol: null, // Gross home load column already excludes solar exports
        sourceType: 'inverter-csv',
        sourceLabel: isTesla
          ? 'Tesla Powerwall Home Load CSV'
          : isEnphase
            ? 'Enphase Consumption CSV'
            : 'Inverter / Battery Load CSV',
      },
      bestHeaderRowIndex,
      bestHeaders: headers,
    }
  }

  // 3. Utility Interval CSV value column detection (prefer explicit energy/usage over generic kW/value,
  //    and strictly exclude Demand / Peak / Power Factor / Cost / Export columns)
  const excludeUtilityCol = (h: string) =>
    /cost|\$|price|rate|received|export|surplus|returned|generation|solar|temp|weather|notes|status|estimate|demand|peak|max\s*kw|power\s*factor|\bpf\b|volt|amp/.test(
      h,
    )
  let utilityValueCol = norms.findIndex(
    (h, idx) =>
      idx !== dateCol &&
      idx !== timeCol &&
      !excludeUtilityCol(h) &&
      /(usage|consumption|consumed|delivered|import|kwh|wh|energy|net\s*usage|net\s*\(kwh\))/.test(
        h,
      ),
  )
  if (utilityValueCol < 0) {
    utilityValueCol = norms.findIndex(
      (h, idx) =>
        idx !== dateCol &&
        idx !== timeCol &&
        !excludeUtilityCol(h) &&
        /\b(kw|value)\b|\(kw\)/.test(h),
    )
  }

  const exportColIdx = norms.findIndex(
    (h, idx) =>
      idx !== dateCol &&
      idx !== timeCol &&
      idx !== utilityValueCol &&
      /(received|export|surplus|returned|generation|backfeed)/.test(h) &&
      !/cost|\$/.test(h),
  )

  if (dateCol >= 0 && utilityValueCol >= 0) {
    return {
      detected: {
        headerRowIndex: bestHeaderRowIndex,
        headers,
        dateCol,
        timeCol,
        valueCol: utilityValueCol,
        units: inferUnitsFromHeader(headers[utilityValueCol]),
        unitsCol: unitsColIdx >= 0 ? unitsColIdx : null,
        typeCol: typeColIdx >= 0 ? typeColIdx : null,
        exportCol: exportColIdx >= 0 ? exportColIdx : null,
        sourceType: 'utility-csv',
        sourceLabel: 'Utility Interval CSV',
      },
      bestHeaderRowIndex,
      bestHeaders: headers,
    }
  }

  // Also check if an inverter CSV has a plain "Home" or "Load" column alongside Solar/Grid
  if (dateCol >= 0 && hasSolarOrBatteryCols) {
    const looseHome = norms.findIndex(
      (h, idx) => idx !== dateCol && idx !== timeCol && /\b(home|load)\b/.test(h) && !/grid|solar|battery/.test(h),
    )
    if (looseHome >= 0) {
      return {
        detected: {
          headerRowIndex: bestHeaderRowIndex,
          headers,
          dateCol,
          timeCol,
          valueCol: looseHome,
          units: inferUnitsFromHeader(headers[looseHome]),
          unitsCol: unitsColIdx >= 0 ? unitsColIdx : null,
          typeCol: typeColIdx >= 0 ? typeColIdx : null,
          exportCol: null,
          sourceType: 'inverter-csv',
          sourceLabel: 'Inverter / Battery Load CSV',
        },
        bestHeaderRowIndex,
        bestHeaders: headers,
      }
    }
  }

  return {
    detected: null,
    bestHeaderRowIndex,
    bestHeaders: headers,
  }
}

export function parseIntervalCsv(
  rawText: string,
  fileName: string,
  customMapping?: CsvColumnMapping,
): FileParseOutcome {
  const rows = parseCsvRows(rawText)
  if (rows.length < 2) {
    return {
      status: 'error',
      fileName,
      message: 'CSV file is empty or contains fewer than 2 rows.',
    }
  }

  let schema: DetectedCsvSchema | null = null
  if (customMapping) {
    if (
      customMapping.headerRowIndex < 0 ||
      customMapping.headerRowIndex >= rows.length
    ) {
      return {
        status: 'error',
        fileName,
        message: 'Custom CSV header row index is out of range for this file.',
      }
    }
    const headers = rows[customMapping.headerRowIndex]
    const colCount = headers.length
    if (
      customMapping.dateColumnIndex < 0 ||
      customMapping.dateColumnIndex >= colCount ||
      customMapping.valueColumnIndex < 0 ||
      customMapping.valueColumnIndex >= colCount ||
      (customMapping.timeColumnIndex !== null &&
        (customMapping.timeColumnIndex < 0 || customMapping.timeColumnIndex >= colCount))
    ) {
      return {
        status: 'error',
        fileName,
        message: 'One or more custom CSV column indices are out of range.',
      }
    }
    schema = {
      headerRowIndex: customMapping.headerRowIndex,
      headers,
      dateCol: customMapping.dateColumnIndex,
      timeCol: customMapping.timeColumnIndex,
      valueCol: customMapping.valueColumnIndex,
      units: customMapping.units,
      unitsCol: null,
      typeCol: null,
      exportCol: null,
      sourceType: 'custom-csv',
      sourceLabel: 'Custom Interval CSV',
    }
  } else {
    const { detected, bestHeaderRowIndex, bestHeaders } = detectCsvSchema(rows)
    if (!detected) {
      const previewRows = rows.slice(bestHeaderRowIndex + 1, bestHeaderRowIndex + 4)
      const fallbackDateIdx = Math.max(
        0,
        previewRows[0]?.findIndex(
          (c) => parseCivilDateTime(c) !== null || parseDateOnly(c) !== null,
        ) ?? 0,
      )
      const fallbackValIdx = Math.max(
        fallbackDateIdx === 0 ? 1 : 0,
        previewRows[0]?.findIndex((c, idx) => idx !== fallbackDateIdx && parseNumericCell(c) !== null) ??
          1,
      )
      return {
        status: 'needs-mapping',
        fileName,
        rawText,
        headerRowIndex: bestHeaderRowIndex,
        headers: bestHeaders,
        previewRows,
        suggestedMapping: {
          dateColumnIndex: fallbackDateIdx,
          timeColumnIndex: null,
          valueColumnIndex: Math.min(Math.max(0, bestHeaders.length - 1), fallbackValIdx),
          units: inferUnitsFromHeader(bestHeaders[fallbackValIdx] ?? ''),
          headerRowIndex: bestHeaderRowIndex,
        },
      }
    }
    schema = detected
  }

  const readings: ParsedIntervalReading[] = []
  let extraExportedKwh = 0
  let hasSolarExportsDetected = false

  // First pass: extract timestamps and raw values so we can infer intervalMinutes if units are power (kW/W)
  const rawEntries: Array<{
    civil: CivilDateTime
    rawVal: number
    rowUnits: 'kwh' | 'wh' | 'kw' | 'w'
    exportVal: number
  }> = []

  for (let r = schema.headerRowIndex + 1; r < rows.length; r++) {
    const cells = rows[r]
    if (!cells || cells.length <= Math.max(schema.dateCol, schema.valueCol)) continue

    // Skip non-electric rows (e.g. PG&E combined Electric + Natural Gas CSVs)
    if (schema.typeCol !== null) {
      const tVal = (cells[schema.typeCol] ?? '').toLowerCase()
      if (/\b(gas|therm|ccf|water)\b/.test(tVal)) continue
    }

    const dateCell = cells[schema.dateCol] ?? ''
    const timeCell = schema.timeCol !== null ? (cells[schema.timeCol] ?? '') : null
    const civil = parseCivilDateTime(dateCell, timeCell)
    if (!civil) continue

    const rawVal = parseNumericCell(cells[schema.valueCol])
    if (rawVal === null) continue

    let rowUnits = schema.units
    if (schema.unitsCol !== null && cells[schema.unitsCol]) {
      const uText = cells[schema.unitsCol].toLowerCase()
      if (/\b(therm|ccf)\b/.test(uText)) continue
      rowUnits = inferUnitsFromHeader(uText)
    }

    let exportVal = 0
    if (schema.exportCol !== null) {
      const exp = parseNumericCell(cells[schema.exportCol])
      if (exp !== null && Math.abs(exp) > 0.0001) {
        exportVal = Math.abs(exp)
      }
    }

    rawEntries.push({ civil, rawVal, rowUnits, exportVal })
  }

  if (rawEntries.length === 0) {
    return {
      status: 'error',
      fileName,
      message:
        'Could not parse any valid timestamped numeric usage rows from this CSV. Check column mapping and date format.',
    }
  }

  // Infer interval spacing in minutes from consecutive timestamps
  const inferredMin = inferIntervalMinutesFromCivils(rawEntries.map((e) => e.civil))

  for (const entry of rawEntries) {
    const isPower = entry.rowUnits === 'kw' || entry.rowUnits === 'w'
    const rawKwh =
      entry.rowUnits === 'kwh'
        ? entry.rawVal
        : entry.rowUnits === 'wh'
          ? entry.rawVal / 1000
          : entry.rowUnits === 'kw'
            ? entry.rawVal * (inferredMin / 60)
            : (entry.rawVal / 1000) * (inferredMin / 60)

    const rowExportFromColKwh =
      entry.exportVal > 0
        ? entry.rowUnits === 'wh'
          ? entry.exportVal / 1000
          : isPower
            ? entry.exportVal * (inferredMin / 60)
            : entry.exportVal
        : 0

    if (rowExportFromColKwh > 0.0001) {
      hasSolarExportsDetected = true
      extraExportedKwh += rowExportFromColKwh
    }

    const isNegativeExport = rawKwh < -0.0001
    if (isNegativeExport && schema.sourceType !== 'inverter-csv') {
      hasSolarExportsDetected = true
    }

    const clampedKwh = isNegativeExport ? 0 : Math.max(0, rawKwh)
    const exportKwh = isNegativeExport && schema.sourceType !== 'inverter-csv' ? Math.abs(rawKwh) : 0

    readings.push({
      year: entry.civil.year,
      month: entry.civil.month,
      day: entry.civil.day,
      hour: entry.civil.hour,
      minute: entry.civil.minute,
      durationMinutes: inferredMin,
      kwh: clampedKwh,
      kw: clampedKwh / (inferredMin / 60),
      wasExportClamped: isNegativeExport && schema.sourceType !== 'inverter-csv',
      exportKwh,
    })
  }

  return {
    status: 'ok',
    fileName,
    sourceType: schema.sourceType,
    sourceLabel: schema.sourceLabel,
    readings,
    extraExportedKwh,
    hasSolarExportsDetected,
  }
}

export function parseIntervalFile(
  rawText: string,
  fileName: string,
  customMapping?: CsvColumnMapping,
): FileParseOutcome {
  const lower = fileName.toLowerCase()
  const trimmed = rawText.replace(/^\uFEFF/, '').trimStart()
  const looksLikeXml =
    !customMapping &&
    (lower.endsWith('.xml') ||
      trimmed.startsWith('<?xml') ||
      trimmed.startsWith('<feed') ||
      /<(?:[a-zA-Z0-9_-]+:)?IntervalReading\b/i.test(trimmed.slice(0, 4000)))

  if (looksLikeXml) {
    return parseGreenButtonXml(rawText, fileName)
  }
  return parseIntervalCsv(rawText, fileName, customMapping)
}

// ============================================================================
// Calendar Normalization, Multi-File Merging & Sub-Hourly Burst Aggregation
// ============================================================================

function civilToSortMinutes(c: CivilDateTime): number {
  return Math.floor(Date.UTC(c.year, c.month, c.day, c.hour, c.minute) / 60000)
}

function inferIntervalMinutesFromCivils(civils: CivilDateTime[]): number {
  if (civils.length < 2) return 60
  const sample = civils.slice(0, 500).map(civilToSortMinutes).sort((a, b) => a - b)
  const diffs: number[] = []
  for (let i = 1; i < sample.length; i++) {
    const d = sample[i] - sample[i - 1]
    if (d >= 1 && d <= 120) diffs.push(d)
  }
  if (diffs.length === 0) return 60
  diffs.sort((a, b) => a - b)
  const med = diffs[Math.floor(diffs.length / 2)]
  if (med <= 7) return 5
  if (med <= 20) return 15
  if (med <= 45) return 30
  return 60
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

function formatIsoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * Aggregates one or more parsed interval files into a compact, 8,760-hour
 * calendar-aligned `ImportedLoadTelemetry` object with exact sub-hourly burst ratios.
 */
export function aggregateParsedFiles(files: ParsedFileResult[]): ImportedLoadTelemetry {
  // Deduplicate exact intervals by (year, month, day, hour, minute) so overlapping multi-file exports never double-count
  const deduped = new Map<string, ParsedIntervalReading>()
  let totalExtraExportedKwh = 0
  let anySolarExports = false

  for (const f of files) {
    if (f.hasSolarExportsDetected) anySolarExports = true
    totalExtraExportedKwh += f.extraExportedKwh
    for (const r of f.readings) {
      const key = `${r.year}-${r.month}-${r.day}-${r.hour}-${r.minute}`
      deduped.set(key, r)
    }
  }

  const allReadings = Array.from(deduped.values())
  const durationCounts = new Map<number, number>()
  let minSort = Infinity
  let maxSort = -Infinity
  let minDateStr = ''
  let maxDateStr = ''
  let clampedExportIntervals = 0
  let exportedKwhDetected = totalExtraExportedKwh

  for (const r of allReadings) {
    if (r.durationMinutes > 0) {
      durationCounts.set(r.durationMinutes, (durationCounts.get(r.durationMinutes) ?? 0) + 1)
    }
    const s = civilToSortMinutes(r)
    if (s < minSort) {
      minSort = s
      minDateStr = formatIsoDate(r.year, r.month, r.day)
    }
    if (s > maxSort) {
      maxSort = s
      maxDateStr = formatIsoDate(r.year, r.month, r.day)
    }
    if (r.wasExportClamped) clampedExportIntervals++
    exportedKwhDetected += r.exportKwh
  }

  let intervalMinutes = 60
  let topDurCount = 0
  for (const [dur, cnt] of durationCounts.entries()) {
    if (cnt > topDurCount) {
      topDurCount = cnt
      intervalMinutes = dur
    }
  }

  // Group readings by calendar hour: (year, month, day, hour)
  interface HourBucket {
    year: number
    month: number
    day: number
    hour: number
    sumKwh: number
    readings: Array<{ minute: number; kw: number; kwh: number }>
  }

  const hourBuckets = new Map<string, HourBucket>()
  for (const r of allReadings) {
    // Skip Feb 29 when mapping into the 365-day non-leap simulation calendar
    if (r.month === 1 && r.day > 28) continue
    if (r.day < 1 || r.day > DAYS_IN_MONTH[r.month]) continue

    const hKey = `${r.year}-${r.month}-${r.day}-${r.hour}`
    let bucket = hourBuckets.get(hKey)
    if (!bucket) {
      bucket = { year: r.year, month: r.month, day: r.day, hour: r.hour, sumKwh: 0, readings: [] }
      hourBuckets.set(hKey, bucket)
    }
    const kw = r.kw ?? r.kwh / (intervalMinutes / 60)
    bucket.sumKwh += r.kwh
    bucket.readings.push({ minute: r.minute, kw, kwh: r.kwh })
  }

  // Group into calendar days: (year, month, day) -> 24 hourly kW + sub-hourly peaks + hourSeen mask
  interface DayRecord {
    year: number
    month: number
    day: number
    dayOfWeek: number
    hoursPresent: number
    hourSeen: Uint8Array
    hourlyKw: Float64Array
    hourMax15mKw: Float64Array
    hourMax30mKw: Float64Array
  }

  const dayRecords = new Map<string, DayRecord>()
  for (const b of hourBuckets.values()) {
    const dKey = `${b.year}-${b.month}-${b.day}`
    let rec = dayRecords.get(dKey)
    if (!rec) {
      const dow = new Date(Date.UTC(b.year, b.month, b.day)).getUTCDay()
      rec = {
        year: b.year,
        month: b.month,
        day: b.day,
        dayOfWeek: dow,
        hoursPresent: 0,
        hourSeen: new Uint8Array(HOURS_PER_DAY),
        hourlyKw: new Float64Array(HOURS_PER_DAY),
        hourMax15mKw: new Float64Array(HOURS_PER_DAY),
        hourMax30mKw: new Float64Array(HOURS_PER_DAY),
      }
      dayRecords.set(dKey, rec)
    }
    rec.hoursPresent++
    rec.hourSeen[b.hour] = 1
    const hourKw = b.sumKwh // 1-hour energy (kWh) === average power (kW)
    rec.hourlyKw[b.hour] = hourKw

    // Compute exact 15-min and 30-min rolling window peaks inside this hour
    if (intervalMinutes <= 15 && b.readings.length > 0) {
      b.readings.sort((a, c) => a.minute - c.minute)
      // Quarter-hour (15-min) bins: 0, 15, 30, 45
      const qBins = [0, 0, 0, 0]
      const qCounts = [0, 0, 0, 0]
      for (const rd of b.readings) {
        const q = Math.min(3, Math.floor(rd.minute / 15))
        qBins[q] += rd.kw
        qCounts[q]++
      }
      const qKw = qBins.map((sum, idx) => (qCounts[idx] > 0 ? sum / qCounts[idx] : 0))
      rec.hourMax15mKw[b.hour] = Math.max(hourKw, ...qKw)
      const h1 = qCounts[0] + qCounts[1] > 0 ? (qKw[0] + qKw[1]) / (qCounts[0] > 0 && qCounts[1] > 0 ? 2 : 1) : 0
      const h2 = qCounts[2] + qCounts[3] > 0 ? (qKw[2] + qKw[3]) / (qCounts[2] > 0 && qCounts[3] > 0 ? 2 : 1) : 0
      rec.hourMax30mKw[b.hour] = Math.max(hourKw, h1, h2)
    } else if (intervalMinutes <= 30 && b.readings.length > 0) {
      const max30 = Math.max(hourKw, ...b.readings.map((rd) => rd.kw))
      rec.hourMax30mKw[b.hour] = max30
      rec.hourMax15mKw[b.hour] = max30
    } else {
      rec.hourMax15mKw[b.hour] = hourKw
      rec.hourMax30mKw[b.hour] = hourKw
    }
  }

  // Keep valid days (>= 12 hours present), preferring the most recent year for duplicate calendar dates
  const bestDayByMonthDate: Array<Map<number, DayRecord>> = Array.from(
    { length: MONTHS_PER_YEAR },
    () => new Map(),
  )
  for (const rec of dayRecords.values()) {
    if (rec.hoursPresent < 12) continue
    const map = bestDayByMonthDate[rec.month]
    const prev = map.get(rec.day)
    if (!prev || rec.year > prev.year || (rec.year === prev.year && rec.hoursPresent > prev.hoursPresent)) {
      map.set(rec.day, rec)
    }
  }

  const measuredMonths: boolean[] = new Array(MONTHS_PER_YEAR).fill(false)
  const measuredDaysByMonth: number[] = new Array(MONTHS_PER_YEAR).fill(0)
  const monthlyMeasuredKwh: Array<number | null> = new Array(MONTHS_PER_YEAR).fill(null)
  const weekdayProfileByMonth: Array<number[] | null> = new Array(MONTHS_PER_YEAR).fill(null)
  const weekendProfileByMonth: Array<number[] | null> = new Array(MONTHS_PER_YEAR).fill(null)
  const measuredPeakKwByMonth: Array<number | null> = new Array(MONTHS_PER_YEAR).fill(null)
  const burstRatio15MinByMonth: number[] = new Array(MONTHS_PER_YEAR).fill(DEFAULT_BURST_RATIO_15M)
  const burstRatio30MinByMonth: number[] = new Array(MONTHS_PER_YEAR).fill(DEFAULT_BURST_RATIO_30M)
  const hourlyLoadKw8760: number[] = new Array(HOURS_PER_YEAR).fill(0)
  const dayOfWeekByDay365: number[] = Array.from({ length: 365 }, (_, doy) => (doy + 1) % 7)

  const overnightSamples: number[] = []

  for (let m = 0; m < MONTHS_PER_YEAR; m++) {
    const dayMap = bestDayByMonthDate[m]
    const measuredDays = Array.from(dayMap.values())
    measuredDaysByMonth[m] = measuredDays.length

    if (measuredDays.length < MIN_DAYS_FOR_MEASURED_MONTH) continue

    measuredMonths[m] = true

    const wdSums = new Float64Array(HOURS_PER_DAY)
    const wdCounts = new Uint16Array(HOURS_PER_DAY)
    const weSums = new Float64Array(HOURS_PER_DAY)
    const weCounts = new Uint16Array(HOURS_PER_DAY)

    // Collect top peak hours to estimate accurate demand-hour sub-hourly burst ratios
    const highLoadHourBurstSamples: Array<{ hourKw: number; r15: number; r30: number }> = []
    let monthPeakKw = 0

    for (const d of measuredDays) {
      const isWeekend = d.dayOfWeek === 0 || d.dayOfWeek === 6

      for (let h = 0; h < HOURS_PER_DAY; h++) {
        if (d.hourSeen[h] === 0) continue
        const kw = d.hourlyKw[h]
        if (isWeekend) {
          weSums[h] += kw
          weCounts[h]++
        } else {
          wdSums[h] += kw
          wdCounts[h]++
        }

        if (h >= 1 && h <= 5 && kw > 0) {
          overnightSamples.push(kw)
        }
        const subPeak = intervalMinutes <= 15 ? d.hourMax15mKw[h] : d.hourMax30mKw[h]
        if (subPeak > monthPeakKw) monthPeakKw = subPeak

        if (kw >= 0.5) {
          highLoadHourBurstSamples.push({
            hourKw: kw,
            r15: d.hourMax15mKw[h] / kw,
            r30: d.hourMax30mKw[h] / kw,
          })
        }
      }
    }

    const wdProfile = Array.from({ length: HOURS_PER_DAY }, (_, h) => {
      const totalC = wdCounts[h] + weCounts[h]
      return round3(
        wdCounts[h] > 0
          ? wdSums[h] / wdCounts[h]
          : totalC > 0
            ? (wdSums[h] + weSums[h]) / totalC
            : 0,
      )
    })
    const weProfile = Array.from({ length: HOURS_PER_DAY }, (_, h) =>
      round3(weCounts[h] > 0 ? weSums[h] / weCounts[h] : wdProfile[h]),
    )
    weekdayProfileByMonth[m] = wdProfile
    weekendProfileByMonth[m] = weProfile
    measuredPeakKwByMonth[m] = round3(monthPeakKw)

    // Compute burst ratios across the top 15% highest-load hours in the month (where demand peaks occur)
    if (intervalMinutes <= 15 && highLoadHourBurstSamples.length > 0) {
      highLoadHourBurstSamples.sort((a, b) => b.hourKw - a.hourKw)
      const topN = Math.max(5, Math.ceil(highLoadHourBurstSamples.length * 0.15))
      const slice = highLoadHourBurstSamples.slice(0, topN)
      const avgR15 = slice.reduce((s, x) => s + x.r15, 0) / slice.length
      const avgR30 = slice.reduce((s, x) => s + x.r30, 0) / slice.length
      burstRatio15MinByMonth[m] = round3(clamp(avgR15, 1.0, 2.2))
      burstRatio30MinByMonth[m] = round3(clamp(avgR30, 1.0, 1.8))
    } else if (intervalMinutes <= 30 && highLoadHourBurstSamples.length > 0) {
      highLoadHourBurstSamples.sort((a, b) => b.hourKw - a.hourKw)
      const topN = Math.max(5, Math.ceil(highLoadHourBurstSamples.length * 0.15))
      const slice = highLoadHourBurstSamples.slice(0, topN)
      const avgR30 = slice.reduce((s, x) => s + x.r30, 0) / slice.length
      burstRatio30MinByMonth[m] = round3(clamp(avgR30, 1.0, 1.8))
      burstRatio15MinByMonth[m] = round3(clamp(avgR30 * 1.08, 1.0, 2.2))
    }

    // Populate the 8,760-hour calendar array for all DAYS_IN_MONTH[m] days of month m
    const daysInM = DAYS_IN_MONTH[m]
    const monthStart = MONTH_START_DAY[m]
    let monthTotalKwh = 0

    for (let day = 1; day <= daysInM; day++) {
      const doy = monthStart + (day - 1)
      const offset = doy * HOURS_PER_DAY
      const measuredDay = dayMap.get(day)
      if (measuredDay) {
        dayOfWeekByDay365[doy] = measuredDay.dayOfWeek
        const fallbackProf =
          measuredDay.dayOfWeek === 0 || measuredDay.dayOfWeek === 6 ? weProfile : wdProfile
        for (let h = 0; h < HOURS_PER_DAY; h++) {
          const val = measuredDay.hourSeen[h] ? round3(measuredDay.hourlyKw[h]) : fallbackProf[h]
          hourlyLoadKw8760[offset + h] = val
          monthTotalKwh += val
        }
      } else {
        // Fill missing gap day inside a >=14-day measured month using same-day-type profile
        const refDow = (doy + 1) % 7
        dayOfWeekByDay365[doy] = refDow
        const fallback = refDow === 0 || refDow === 6 ? weProfile : wdProfile
        for (let h = 0; h < HOURS_PER_DAY; h++) {
          const val = fallback[h]
          hourlyLoadKw8760[offset + h] = val
          monthTotalKwh += val
        }
      }
    }

    monthlyMeasuredKwh[m] = Math.round(monthTotalKwh)
  }

  // Compute overnight baseload (25th percentile of 1–5 AM hourly loads) for Outage Backup calibration
  let overnightBaseloadKw = 0.5
  if (overnightSamples.length > 0) {
    overnightSamples.sort((a, b) => a - b)
    const p25 = overnightSamples[Math.floor(overnightSamples.length * 0.25)]
    overnightBaseloadKw = round3(clamp(p25, 0.15, 10.0))
  }

  const uniqueFileNames = Array.from(new Set(files.map((f) => f.fileName)))
  const primaryFile = files[0]
  const sourceLabel =
    files.length > 1 && new Set(files.map((f) => f.sourceLabel)).size > 1
      ? 'Combined Interval Telemetry'
      : primaryFile.sourceLabel

  return {
    sourceType: primaryFile.sourceType,
    sourceLabel,
    fileNames: uniqueFileNames,
    intervalMinutes,
    readingCount: allReadings.length,
    dateRangeStartIso: minDateStr || '2026-01-01',
    dateRangeEndIso: maxDateStr || '2026-12-31',
    measuredMonths,
    measuredDaysByMonth,
    monthlyMeasuredKwh,
    hourlyLoadKw8760,
    dayOfWeekByDay365,
    weekdayProfileByMonth,
    weekendProfileByMonth,
    measuredPeakKwByMonth,
    burstRatio15MinByMonth,
    burstRatio30MinByMonth,
    overnightBaseloadKw,
    hasSolarExportsDetected: anySolarExports || clampedExportIntervals > 0 || exportedKwhDetected > 0.5,
    clampedExportIntervals,
    exportedKwhDetected: Math.round(exportedKwhDetected * 10) / 10,
  }
}

/**
 * Merges newly imported interval telemetry into an existing `ImportedLoadTelemetry`
 * month-by-month (e.g. when the user adds extra monthly CSV files incrementally).
 */
export function mergeImportedLoadTelemetry(
  existing: ImportedLoadTelemetry,
  incoming: ImportedLoadTelemetry,
): ImportedLoadTelemetry {
  const measuredMonths = [...existing.measuredMonths]
  const measuredDaysByMonth = [...existing.measuredDaysByMonth]
  const monthlyMeasuredKwh = [...existing.monthlyMeasuredKwh]
  const weekdayProfileByMonth = [...existing.weekdayProfileByMonth]
  const weekendProfileByMonth = [...existing.weekendProfileByMonth]
  const measuredPeakKwByMonth = [...existing.measuredPeakKwByMonth]
  const burstRatio15MinByMonth = [...existing.burstRatio15MinByMonth]
  const burstRatio30MinByMonth = [...existing.burstRatio30MinByMonth]
  const hourlyLoadKw8760 = [...existing.hourlyLoadKw8760]
  const dayOfWeekByDay365 =
    existing.dayOfWeekByDay365 && existing.dayOfWeekByDay365.length === 365
      ? [...existing.dayOfWeekByDay365]
      : Array.from({ length: 365 }, (_, doy) => (doy + 1) % 7)

  for (let m = 0; m < MONTHS_PER_YEAR; m++) {
    // Prefer incoming month if existing wasn't measured OR incoming has >= as many measured days
    if (
      incoming.measuredMonths[m] &&
      (!existing.measuredMonths[m] || incoming.measuredDaysByMonth[m] >= existing.measuredDaysByMonth[m])
    ) {
      measuredMonths[m] = true
      measuredDaysByMonth[m] = incoming.measuredDaysByMonth[m]
      monthlyMeasuredKwh[m] = incoming.monthlyMeasuredKwh[m]
      weekdayProfileByMonth[m] = incoming.weekdayProfileByMonth[m]
      weekendProfileByMonth[m] = incoming.weekendProfileByMonth[m]
      measuredPeakKwByMonth[m] = incoming.measuredPeakKwByMonth[m]
      burstRatio15MinByMonth[m] = incoming.burstRatio15MinByMonth[m]
      burstRatio30MinByMonth[m] = incoming.burstRatio30MinByMonth[m]

      const startDay = MONTH_START_DAY[m]
      const daysCount = DAYS_IN_MONTH[m]
      const startHour = startDay * HOURS_PER_DAY
      const hourCount = daysCount * HOURS_PER_DAY
      for (let i = 0; i < hourCount; i++) {
        hourlyLoadKw8760[startHour + i] = incoming.hourlyLoadKw8760[startHour + i]
      }
      if (incoming.dayOfWeekByDay365 && incoming.dayOfWeekByDay365.length === 365) {
        for (let d = 0; d < daysCount; d++) {
          dayOfWeekByDay365[startDay + d] = incoming.dayOfWeekByDay365[startDay + d]
        }
      }
    }
  }

  // Compute exact overnight baseload (P25 of 1–5 AM hourly loads across all measured months)
  // directly from the merged 8,760-hr array so repeated merges are strictly idempotent.
  const mergedOvernightSamples: number[] = []
  for (let m = 0; m < MONTHS_PER_YEAR; m++) {
    if (!measuredMonths[m]) continue
    const startDay = MONTH_START_DAY[m]
    const daysCount = DAYS_IN_MONTH[m]
    for (let d = 0; d < daysCount; d++) {
      const baseHour = (startDay + d) * HOURS_PER_DAY
      for (let h = 1; h <= 5; h++) {
        const kw = hourlyLoadKw8760[baseHour + h]
        if (kw > 0) mergedOvernightSamples.push(kw)
      }
    }
  }
  let mergedOvernightBaseloadKw = existing.overnightBaseloadKw
  if (mergedOvernightSamples.length > 0) {
    mergedOvernightSamples.sort((a, b) => a - b)
    const p25 = mergedOvernightSamples[Math.floor(mergedOvernightSamples.length * 0.25)]
    mergedOvernightBaseloadKw = round3(clamp(p25, 0.15, 10.0))
  }

  const allIncomingFilesAlreadyPresent = incoming.fileNames.every((fn) =>
    existing.fileNames.includes(fn),
  )

  return {
    sourceType: existing.sourceType === incoming.sourceType ? existing.sourceType : 'utility-csv',
    sourceLabel:
      existing.sourceLabel === incoming.sourceLabel
        ? existing.sourceLabel
        : 'Combined Interval Telemetry',
    fileNames: Array.from(new Set([...existing.fileNames, ...incoming.fileNames])),
    intervalMinutes: Math.min(existing.intervalMinutes, incoming.intervalMinutes),
    readingCount: allIncomingFilesAlreadyPresent
      ? Math.max(existing.readingCount, incoming.readingCount)
      : existing.readingCount + incoming.readingCount,
    dateRangeStartIso:
      existing.dateRangeStartIso < incoming.dateRangeStartIso
        ? existing.dateRangeStartIso
        : incoming.dateRangeStartIso,
    dateRangeEndIso:
      existing.dateRangeEndIso > incoming.dateRangeEndIso
        ? existing.dateRangeEndIso
        : incoming.dateRangeEndIso,
    measuredMonths,
    measuredDaysByMonth,
    monthlyMeasuredKwh,
    hourlyLoadKw8760,
    dayOfWeekByDay365,
    weekdayProfileByMonth,
    weekendProfileByMonth,
    measuredPeakKwByMonth,
    burstRatio15MinByMonth,
    burstRatio30MinByMonth,
    overnightBaseloadKw: mergedOvernightBaseloadKw,
    hasSolarExportsDetected: existing.hasSolarExportsDetected || incoming.hasSolarExportsDetected,
    clampedExportIntervals: existing.clampedExportIntervals + incoming.clampedExportIntervals,
    exportedKwhDetected:
      Math.round((existing.exportedKwhDetected + incoming.exportedKwhDetected) * 10) / 10,
  }
}
