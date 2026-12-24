import { DEG_TO_RAD, EARTH_MEAN_RADIUS_M } from '../config/constants'
import type { LatLng } from '../types/models'

export interface GeocodeResult {
  displayName: string
  location: LatLng
  /** Whether the match resolved to a specific street/house rather than a broad town/county center */
  isStreetLevel?: boolean
}

export interface ParsedAddressQuery {
  raw: string
  isStreetAddress: boolean
  street?: string
  expandedStreet?: string
  houseNumber?: string
  streetNameTokens: string[]
  city?: string
  stateCode?: string
  stateName?: string
  zipCode?: string
  isUsQuery: boolean
  isRuralRoad: boolean
}

interface BoundingBox {
  minLon: number
  minLat: number
  maxLon: number
  maxLat: number
}

interface CandidateResult extends GeocodeResult {
  state?: string
  isoStateCode?: string
  postcode?: string
  county?: string
  city?: string
  houseNumber?: string
  road?: string
  countryCode?: string
  source: 'nominatim-direct' | 'nominatim-bounded' | 'photon-bounded' | 'locality-fallback'
}

interface NominatimItem {
  display_name: string
  lat: string
  lon: string
  class?: string
  type?: string
  address?: {
    house_number?: string
    road?: string
    city?: string
    town?: string
    village?: string
    hamlet?: string
    suburb?: string
    county?: string
    state?: string
    'ISO3166-2-lvl4'?: string
    postcode?: string
    country_code?: string
  }
}

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] }
  properties?: {
    type?: string
    name?: string
    housenumber?: string
    street?: string
    city?: string
    district?: string
    locality?: string
    county?: string
    state?: string
    postcode?: string
    country?: string
    countrycode?: string
  }
}

const US_STATES: Record<string, string> = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  PR: 'Puerto Rico',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
}

const US_STATE_NAME_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(US_STATES).map(([code, name]) => [name.toLowerCase(), code]),
)

// Sort multi-word state names first so e.g. "West Virginia" matches before "Virginia"
const US_STATE_NAMES_SORTED = Object.values(US_STATES).sort((a, b) => b.length - a.length)

const STREET_SUFFIX_CANONICAL: Record<string, string> = {
  st: 'street',
  street: 'street',
  ave: 'avenue',
  avenue: 'avenue',
  rd: 'road',
  road: 'road',
  ln: 'lane',
  lane: 'lane',
  dr: 'drive',
  drive: 'drive',
  ct: 'court',
  court: 'court',
  cir: 'circle',
  circle: 'circle',
  pl: 'place',
  place: 'place',
  way: 'way',
  blvd: 'boulevard',
  boulevard: 'boulevard',
  pkwy: 'parkway',
  parkway: 'parkway',
  trl: 'trail',
  trail: 'trail',
  ter: 'terrace',
  terr: 'terrace',
  terrace: 'terrace',
  loop: 'loop',
  pass: 'pass',
  run: 'run',
  hwy: 'highway',
  highway: 'highway',
  sq: 'square',
  square: 'square',
  aly: 'alley',
  alley: 'alley',
  xing: 'crossing',
  crossing: 'crossing',
  pt: 'point',
  point: 'point',
  vw: 'view',
  view: 'view',
  cv: 'cove',
  cove: 'cove',
  hl: 'hill',
  hill: 'hill',
  rdg: 'ridge',
  ridge: 'ridge',
  pk: 'pike',
  pike: 'pike',
  path: 'path',
  walk: 'walk',
  row: 'row',
  bend: 'bend',
  glen: 'glen',
  trace: 'trace',
  trce: 'trace',
}

const STREET_SUFFIXES = new Set(Object.keys(STREET_SUFFIX_CANONICAL))

const DIRECTIONALS = new Set([
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
  'north',
  'south',
  'east',
  'west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
])

const STREET_SUFFIX_REGEX_PART = Array.from(STREET_SUFFIXES)
  .sort((a, b) => b.length - a.length)
  .join('|')

/**
 * Expands common rural US road abbreviations (`CR 250` -> `County Road 250`, `Hwy 160` -> `Highway 160`)
 * so OpenStreetMap / Nominatim tokenizers match rural county road names reliably.
 */
export function expandRuralStreetAbbreviations(street: string): string {
  return street
    .replace(/\b(?:co\.?\s*rd\.?|c\.?\s*r\.?|cr)\s*(?=[0-9a-z])/gi, 'County Road ')
    .replace(/\b(?:st\.?\s*hwy\.?|sh|sr)\s*(?=[0-9])/gi, 'State Highway ')
    .replace(/\b(?:us\s*hwy\.?)\s*(?=[0-9])/gi, 'US Highway ')
    .replace(/\bhwy\.?\s*(?=[0-9])/gi, 'Highway ')
    .replace(/\b(?:fs\s*rd\.?|fsr|fr)\s*(?=[0-9])/gi, 'Forest Road ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isLikelyStreetAddress(query: string): boolean {
  return /^\s*\d+[a-z]?(?:-\d+)?\s+\S+/i.test(query)
}

function normalizeUsStateToCode(value?: string): string | undefined {
  if (!value) return undefined
  const cleaned = value.trim().replace(/\.$/, '')
  const upper = cleaned.toUpperCase()
  if (US_STATES[upper]) return upper
  const fromName = US_STATE_NAME_TO_CODE[cleaned.toLowerCase()]
  if (fromName) return fromName
  return undefined
}

function extractIsoUsStateCode(iso?: string): string | undefined {
  if (!iso) return undefined
  const m = iso.trim().toUpperCase().match(/^US-([A-Z]{2})$/)
  return m && US_STATES[m[1]] ? m[1] : undefined
}

function extractCoreStreetTokens(streetText: string): string[] {
  const expanded = expandRuralStreetAbbreviations(streetText)
  // Drop leading house number (e.g. "10607" or "10607A")
  const withoutHouse = expanded.replace(/^\s*\d+[a-z]?(?:-\d+)?\s+/i, '')
  const rawTokens = withoutHouse
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)

  if (rawTokens.length === 0) return []

  const tokens = [...rawTokens]

  // Strip a trailing directional (e.g., "Main St SW") if other tokens remain
  if (tokens.length > 1 && DIRECTIONALS.has(tokens[tokens.length - 1])) {
    tokens.pop()
  }
  // Strip a trailing street suffix (e.g., "Oak Ln" -> "Oak") if other tokens remain
  if (tokens.length > 1 && STREET_SUFFIXES.has(tokens[tokens.length - 1])) {
    tokens.pop()
  }
  // Strip a leading directional (e.g., "W Oak" -> "Oak") if other tokens remain
  if (tokens.length > 1 && DIRECTIONALS.has(tokens[0])) {
    tokens.shift()
  }
  // For "County Road 250" / "State Highway 160", remove generic road word when numeric route remains
  if (tokens.length > 1) {
    const filtered = tokens.filter((t) => t !== 'road' && t !== 'highway')
    if (filtered.length > 0) return filtered
  }
  return tokens
}

function stripTrailingCountry(text: string): { text: string; isUs: boolean } {
  const m = text.match(/^(.*?)(?:,|\s)+(?:u\.?s\.?a\.?|united\s+states(?:\s+of\s+america)?)\s*$/i)
  if (m && m[1].trim()) {
    return { text: m[1].trim().replace(/,\s*$/, ''), isUs: true }
  }
  return { text, isUs: false }
}

function extractTrailingZip(text: string): { text: string; zipCode?: string } {
  const m = text.match(/^(.*?)(?:,|\s)+(\d{5})(?:-\d{4})?\s*$/)
  if (m && m[1].trim()) {
    return { text: m[1].trim().replace(/,\s*$/, ''), zipCode: m[2] }
  }
  const exactZip = text.match(/^(\d{5})(?:-\d{4})?$/)
  if (exactZip) {
    return { text: '', zipCode: exactZip[1] }
  }
  return { text }
}

function extractTrailingUsState(
  text: string,
  allowBareTwoLetter: boolean,
): { text: string; stateCode?: string } {
  const trimmed = text.trim().replace(/,\s*$/, '')
  if (!trimmed) return { text: '' }

  // 1. Check exact full state name or 2-letter code on its own (e.g. comma segment "OH" or "Ohio")
  const exactCode = normalizeUsStateToCode(trimmed)
  if (exactCode) {
    if (trimmed.length > 2 || allowBareTwoLetter) {
      return { text: '', stateCode: exactCode }
    }
  }

  // 2. Match trailing full state name (handles two-word states like "North Carolina" / "New York")
  for (const stateName of US_STATE_NAMES_SORTED) {
    const escaped = stateName.replace(/\s+/g, '\\s+')
    const re = new RegExp(`^(.*?)(?:,|\\s)+(${escaped})\\s*$`, 'i')
    const m = trimmed.match(re)
    if (m && m[1].trim()) {
      return {
        text: m[1].trim().replace(/,\s*$/, ''),
        stateCode: US_STATE_NAME_TO_CODE[stateName.toLowerCase()],
      }
    }
  }

  // 3. Match trailing 2-letter US state code (e.g. "Springfield, IL" or "Springfield IL")
  const twoLetter = trimmed.match(/^(.*?)(?:,|\s)+([A-Za-z]{2})\.?\s*$/)
  if (twoLetter && twoLetter[1].trim()) {
    const candidateCode = twoLetter[2].toUpperCase()
    const hasCommaBefore = trimmed.slice(twoLetter[1].length).trimStart().startsWith(',')
    // Avoid mistaking a trailing street suffix like "100 Oak Ct" for Connecticut when there's no comma or ZIP
    if (US_STATES[candidateCode] && (hasCommaBefore || allowBareTwoLetter)) {
      return {
        text: twoLetter[1].trim().replace(/,\s*$/, ''),
        stateCode: candidateCode,
      }
    }
  }

  return { text: trimmed }
}

function splitCommaLessStreetAndCity(text: string): { street: string; city?: string } {
  // 1. Rural numbered road pattern: "1234 CR 250 Anytown" or "500 Hwy 40 Smallville"
  const ruralMatch = text.match(
    /^(\d+[a-z]?(?:-\d+)?\s+(?:(?:co\.?\s*rd\.?|c\.?\s*r\.?|cr|county\s+road|st\.?\s*hwy\.?|state\s+highway|us\s*hwy\.?|us\s+highway|hwy\.?|highway|fs\s*rd\.?|fsr|fr|forest\s+road|sh|sr)\s*[0-9]+[a-z]?))\s+([a-z][a-z.\s'-]+)$/i,
  )
  if (ruralMatch) {
    return { street: ruralMatch[1].trim(), city: ruralMatch[2].trim() }
  }

  // 2. Standard street suffix boundary: "123 Oak Ln Austin" -> street="123 Oak Ln", city="Austin"
  const suffixRe = new RegExp(
    `^(\\d+[a-z]?(?:-\\d+)?\\s+.+?\\b(?:${STREET_SUFFIX_REGEX_PART})\\.?(?:\\s+(?:N|S|E|W|NE|NW|SE|SW))?)\\s+([a-z][a-z.\\s'-]+)$`,
    'i',
  )
  const suffixMatch = text.match(suffixRe)
  if (suffixMatch) {
    return { street: suffixMatch[1].trim(), city: suffixMatch[2].trim() }
  }

  return { street: text }
}

/**
 * Parses a free-form address or place search string into structured components
 * (street, house number, city, US state, postal code) for accurate state-constrained geocoding.
 */
export function parseAddressQuery(query: string): ParsedAddressQuery {
  const raw = query.trim()
  const isStreetAddress = isLikelyStreetAddress(raw)

  const { text: withoutCountry, isUs: explicitUs } = stripTrailingCountry(raw)
  const parts = withoutCountry
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)

  let street: string | undefined
  let city: string | undefined
  let stateCode: string | undefined
  let zipCode: string | undefined

  if (parts.length >= 2) {
    // Comma-separated query: extract trailing ZIP & US state from the right-most locality segments
    const localityParts = isStreetAddress ? parts.slice(1) : [...parts]
    if (isStreetAddress) {
      street = parts[0]
    }

    let localityJoined = localityParts.join(', ')
    const zipExtracted = extractTrailingZip(localityJoined)
    zipCode = zipExtracted.zipCode
    localityJoined = zipExtracted.text

    const stateExtracted = extractTrailingUsState(localityJoined, true)
    stateCode = stateExtracted.stateCode
    localityJoined = stateExtracted.text

    if (localityJoined) {
      city = localityJoined.split(',')[0]?.trim() || undefined
    }
  } else {
    // Single-segment (comma-less) query
    const zipExtracted = extractTrailingZip(withoutCountry)
    zipCode = zipExtracted.zipCode
    let remainder = zipExtracted.text

    const wordCount = remainder.split(/\s+/).filter(Boolean).length
    const allowTwoLetterState =
      Boolean(zipCode) ||
      explicitUs ||
      (!isStreetAddress && wordCount >= 2) ||
      (isStreetAddress && wordCount >= 4)

    const stateExtracted = extractTrailingUsState(remainder, allowTwoLetterState)
    stateCode = stateExtracted.stateCode
    remainder = stateExtracted.text

    if (isStreetAddress) {
      if (stateCode || zipCode) {
        const split = splitCommaLessStreetAndCity(remainder)
        street = split.street || undefined
        city = split.city || undefined
      } else {
        street = remainder || undefined
      }
    } else {
      city = remainder || undefined
    }
  }

  const expandedStreet = street ? expandRuralStreetAbbreviations(street) : undefined
  const houseNumber = street?.match(/^\s*(\d+[a-z]?(?:-\d+)?)\b/i)?.[1]
  const streetNameTokens = street ? extractCoreStreetTokens(street) : []
  const stateName = stateCode ? US_STATES[stateCode] : undefined
  const isUsQuery = Boolean(explicitUs || stateCode)
  const isRuralRoad = Boolean(
    street &&
      /\b(?:co\.?\s*rd\.?|c\.?\s*r\.?|cr|county\s+road|st\.?\s*hwy\.?|us\s*hwy\.?|hwy\.?|fs\s*rd\.?|fsr|fr|forest\s+road|sh|sr)\s*[0-9]/i.test(
        street,
      ),
  )

  return {
    raw,
    isStreetAddress,
    street,
    expandedStreet,
    houseNumber,
    streetNameTokens,
    city,
    stateCode,
    stateName,
    zipCode,
    isUsQuery,
    isRuralRoad,
  }
}

function isNominatimStreetMatch(item: NominatimItem): boolean {
  if (item.address?.house_number || item.address?.road) return true
  if (item.class === 'building' || item.class === 'highway' || item.type === 'house') return true
  return false
}

function nominatimToCandidate(
  item: NominatimItem,
  source: CandidateResult['source'],
): CandidateResult {
  const addr = item.address
  const state = addr?.state
  const isoStateCode = extractIsoUsStateCode(addr?.['ISO3166-2-lvl4']) ?? normalizeUsStateToCode(state)
  return {
    displayName: item.display_name,
    location: { lat: Number(item.lat), lng: Number(item.lon) },
    isStreetLevel: isNominatimStreetMatch(item),
    state,
    isoStateCode,
    postcode: addr?.postcode,
    county: addr?.county,
    city: addr?.city ?? addr?.town ?? addr?.village ?? addr?.hamlet ?? addr?.suburb,
    houseNumber: addr?.house_number,
    road: addr?.road,
    countryCode: addr?.country_code?.toLowerCase(),
    source,
  }
}

function makeBoundingBox(center: LatLng, radiusDegLat: number): BoundingBox {
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180))
  const radiusDegLng = radiusDegLat / cosLat
  return {
    minLon: center.lng - radiusDegLng,
    minLat: center.lat - radiusDegLat,
    maxLon: center.lng + radiusDegLng,
    maxLat: center.lat + radiusDegLat,
  }
}

async function fetchNominatim(opts: {
  q?: string
  street?: string
  city?: string
  county?: string
  state?: string
  postalcode?: string
  countrycodes?: string
  limit?: number
  viewbox?: BoundingBox
  bounded?: boolean
}): Promise<NominatimItem[]> {
  const params = new URLSearchParams({
    format: 'json',
    limit: String(opts.limit ?? 5),
    addressdetails: '1',
  })

  if (opts.q) {
    params.set('q', opts.q)
  } else {
    if (opts.street) params.set('street', opts.street)
    if (opts.city) params.set('city', opts.city)
    if (opts.county) params.set('county', opts.county)
    if (opts.state) params.set('state', opts.state)
    if (opts.postalcode) params.set('postalcode', opts.postalcode)
  }

  if (opts.countrycodes) {
    params.set('countrycodes', opts.countrycodes)
  }
  if (opts.viewbox) {
    // Nominatim viewbox format: left(minLon),top(maxLat),right(maxLon),bottom(minLat)
    params.set(
      'viewbox',
      [
        opts.viewbox.minLon.toFixed(4),
        opts.viewbox.maxLat.toFixed(4),
        opts.viewbox.maxLon.toFixed(4),
        opts.viewbox.minLat.toFixed(4),
      ].join(','),
    )
    if (opts.bounded) {
      params.set('bounded', '1')
    }
  }

  const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`
  let response = await fetch(url, {
    headers: { Accept: 'application/json' },
  })
  // Respect Nominatim's 1 req/sec burst limit with a single polite retry on 429/503
  if (response.status === 429 || response.status === 503) {
    await new Promise((resolve) => globalThis.setTimeout(resolve, 1100))
    response = await fetch(url, {
      headers: { Accept: 'application/json' },
    })
  }
  if (!response.ok) {
    throw new Error(`Address lookup failed (${response.status})`)
  }
  return (await response.json()) as NominatimItem[]
}

async function fetchPhoton(
  query: string,
  opts?: { bias?: LatLng; bbox?: BoundingBox; limit?: number },
): Promise<CandidateResult[]> {
  try {
    const params = new URLSearchParams({
      q: query,
      limit: String(opts?.limit ?? 6),
    })
    if (opts?.bias) {
      params.set('lat', opts.bias.lat.toFixed(4))
      params.set('lon', opts.bias.lng.toFixed(4))
    }
    if (opts?.bbox) {
      // Photon bbox format: minLon,minLat,maxLon,maxLat
      params.set(
        'bbox',
        [
          opts.bbox.minLon.toFixed(4),
          opts.bbox.minLat.toFixed(4),
          opts.bbox.maxLon.toFixed(4),
          opts.bbox.maxLat.toFixed(4),
        ].join(','),
      )
    }

    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), 5000)
    const response = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    globalThis.clearTimeout(timeout)
    if (!response.ok) return []
    const data = (await response.json()) as { features?: PhotonFeature[] }
    if (!Array.isArray(data.features)) return []

    const results: CandidateResult[] = []
    for (const f of data.features) {
      const coords = f.geometry?.coordinates
      const p = f.properties
      if (!coords || coords.length < 2 || !p) continue
      const streetPart = [p.housenumber, p.street ?? p.name].filter(Boolean).join(' ')
      const city = p.city ?? p.locality ?? p.district
      const localityParts = [city, p.county, p.state, p.postcode].filter(Boolean)
      const displayName = [streetPart, ...localityParts].filter(Boolean).join(', ')
      if (!displayName) continue
      results.push({
        displayName,
        location: { lat: Number(coords[1]), lng: Number(coords[0]) },
        isStreetLevel: Boolean(
          p.housenumber || p.street || p.type === 'street' || p.type === 'house',
        ),
        state: p.state,
        isoStateCode: normalizeUsStateToCode(p.state),
        postcode: p.postcode,
        county: p.county,
        city,
        houseNumber: p.housenumber,
        road: p.street ?? p.name,
        countryCode: p.countrycode?.toLowerCase(),
        source: 'photon-bounded',
      })
    }
    return results
  } catch {
    return []
  }
}

/**
 * Verifies that a geocode candidate belongs to the US state explicitly requested by the user.
 * Prevents cross-state false positives (e.g., matching an out-of-state street with the same name).
 */
export function matchesRequestedState(
  candidate: Pick<CandidateResult, 'state' | 'isoStateCode' | 'countryCode' | 'displayName'>,
  requestedStateCode?: string,
): boolean {
  if (!requestedStateCode) return true
  const targetCode = requestedStateCode.toUpperCase()
  const targetName = US_STATES[targetCode]?.toLowerCase()

  if (candidate.countryCode && candidate.countryCode !== 'us') {
    return false
  }

  const candidateCode = candidate.isoStateCode ?? normalizeUsStateToCode(candidate.state)
  if (candidateCode) {
    return candidateCode === targetCode
  }

  // Fallback check against comma-separated displayName segments when structured state is absent
  const segments = candidate.displayName
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  if (targetName && segments.some((seg) => seg === targetName || seg.startsWith(`${targetName} `))) {
    return true
  }
  if (
    segments.some(
      (seg) => seg === targetCode.toLowerCase() || seg.startsWith(`${targetCode.toLowerCase()} `),
    )
  ) {
    return true
  }

  // Reject if displayName clearly names a different US state
  for (const seg of segments) {
    const segCode = normalizeUsStateToCode(seg.split(/\s+/)[0]) ?? normalizeUsStateToCode(seg)
    if (segCode && segCode !== targetCode) return false
  }

  return false
}

function streetNameMatchRatio(candidate: CandidateResult, requiredTokens: string[]): number {
  if (requiredTokens.length === 0) return 1
  const haystack = `${candidate.road ?? ''} ${candidate.displayName}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
  const words = new Set(haystack.split(/\s+/).filter(Boolean))
  let hits = 0
  for (const token of requiredTokens) {
    if (words.has(token)) {
      hits += 1
    } else if (token.length >= 4 && haystack.includes(token)) {
      hits += 0.85
    }
  }
  return hits / requiredTokens.length
}

function postcodeMatches(candidatePostcode: string | undefined, requestedZip: string | undefined): boolean {
  if (!candidatePostcode || !requestedZip) return false
  return candidatePostcode.trim().startsWith(requestedZip)
}

function isValidCandidate(
  candidate: CandidateResult,
  parsed: ParsedAddressQuery,
  localityCenter?: LatLng,
  hasLocalAnchor?: boolean,
): boolean {
  if (!Number.isFinite(candidate.location.lat) || !Number.isFinite(candidate.location.lng)) {
    return false
  }
  if (!matchesRequestedState(candidate, parsed.stateCode)) {
    return false
  }
  if (localityCenter && hasLocalAnchor) {
    const maxMeters = parsed.isRuralRoad ? 110_000 : 75_000
    if (haversineDistanceMeters(candidate.location, localityCenter) > maxMeters) {
      return false
    }
  }
  // When searching for a street address, reject unrelated street-level hits inside the bounding box
  if (
    parsed.isStreetAddress &&
    candidate.isStreetLevel &&
    parsed.streetNameTokens.length > 0 &&
    streetNameMatchRatio(candidate, parsed.streetNameTokens) < 0.5
  ) {
    return false
  }
  return true
}

function extractCanonicalStreetSuffix(streetText?: string): string | undefined {
  if (!streetText) return undefined
  const tokens = streetText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length < 2) return undefined
  let last = tokens[tokens.length - 1]
  if (DIRECTIONALS.has(last) && tokens.length >= 3) {
    last = tokens[tokens.length - 2]
  }
  return STREET_SUFFIX_CANONICAL[last]
}

function scoreCandidate(
  candidate: CandidateResult,
  parsed: ParsedAddressQuery,
  localityCenter?: LatLng,
): number {
  let score = 0

  if (candidate.isStreetLevel) {
    score += 25
  }

  if (parsed.isStreetAddress && candidate.isStreetLevel) {
    const tokenRatio = streetNameMatchRatio(candidate, parsed.streetNameTokens)
    score += tokenRatio * 40

    const targetSuffix = extractCanonicalStreetSuffix(parsed.street)
    const candSuffix = extractCanonicalStreetSuffix(candidate.road)
    if (targetSuffix && candSuffix && targetSuffix === candSuffix) {
      score += 8
    }

    if (parsed.houseNumber) {
      const targetNum = parsed.houseNumber.toLowerCase()
      const candNum = candidate.houseNumber?.trim().toLowerCase()
      if (candNum === targetNum) {
        score += 50
      } else if (
        candidate.displayName.toLowerCase().startsWith(`${targetNum} `) ||
        candidate.displayName.toLowerCase().includes(`, ${targetNum} `)
      ) {
        score += 45
      }
    }
  }

  if (postcodeMatches(candidate.postcode, parsed.zipCode)) {
    score += 20
  }

  if (parsed.city) {
    const targetCity = parsed.city.toLowerCase()
    const candCity = candidate.city?.toLowerCase() ?? ''
    if (candCity === targetCity || candidate.displayName.toLowerCase().includes(targetCity)) {
      score += 5
    }
  }

  if (localityCenter) {
    const distKm = haversineDistanceMeters(candidate.location, localityCenter) / 1000
    score += Math.max(0, 15 * (1 - distKm / 60))
  }

  return score
}

function dedupeAndRankResults(
  candidates: CandidateResult[],
  parsed: ParsedAddressQuery,
  localityCenter?: LatLng,
  hasLocalAnchor?: boolean,
): GeocodeResult[] {
  const valid = candidates.filter((c) => isValidCandidate(c, parsed, localityCenter, hasLocalAnchor))

  // Sort highest-scoring candidates first so deduplication preserves the richest match
  const sorted = [...valid].sort(
    (a, b) => scoreCandidate(b, parsed, localityCenter) - scoreCandidate(a, parsed, localityCenter),
  )

  const unique: CandidateResult[] = []
  for (const r of sorted) {
    const dup = unique.some(
      (u) =>
        Math.abs(u.location.lat - r.location.lat) < 0.00025 &&
        Math.abs(u.location.lng - r.location.lng) < 0.00025,
    )
    if (!dup) unique.push(r)
  }

  // If we found genuine street-level matches for a street query, hide low-value broad locality fallbacks
  const hasStreetMatch = unique.some((r) => r.isStreetLevel)
  const finalList =
    parsed.isStreetAddress && hasStreetMatch
      ? unique.filter((r) => r.isStreetLevel)
      : unique

  return finalList.slice(0, 6).map(({ displayName, location, isStreetLevel }) => ({
    displayName,
    location,
    isStreetLevel,
  }))
}

async function resolveLocality(parsed: ParsedAddressQuery): Promise<{
  county?: string
  state?: string
  city?: string
  countryCode?: string
  center?: LatLng
  box?: BoundingBox
  hasLocalAnchor: boolean
  fallbackCandidate?: CandidateResult
}> {
  const countrycodes = parsed.isUsQuery ? 'us' : undefined
  let bestLoc: CandidateResult | undefined

  const pickBestInState = (items: NominatimItem[]): CandidateResult | undefined => {
    const mapped = items
      .map((item) => nominatimToCandidate(item, 'locality-fallback'))
      .filter(
        (c) =>
          Number.isFinite(c.location.lat) &&
          Number.isFinite(c.location.lng) &&
          matchesRequestedState(c, parsed.stateCode),
      )
    if (mapped.length === 0) return undefined
    if (parsed.zipCode) {
      const zipHit = mapped.find((c) => postcodeMatches(c.postcode, parsed.zipCode))
      if (zipHit) return zipHit
    }
    return mapped[0]
  }

  // 1. Resolve ZIP first! Unincorporated suburbs (which often use a neighboring city's
  //    USPS mailing address) resolve to the exact true county & centroid via ZIP.
  //    Note: Nominatim structured `postalcode` works best without combining `state` in the
  //    query params; we validate the returned state via `pickBestInState` instead.
  if (parsed.zipCode) {
    try {
      const items = await fetchNominatim({
        postalcode: parsed.zipCode,
        countrycodes,
        limit: 5,
      })
      bestLoc = pickBestInState(items)
    } catch {
      // Try next locality strategy
    }
  }

  // 2. Structured City + State lookup
  if (!bestLoc && parsed.city && parsed.stateName) {
    try {
      const items = await fetchNominatim({
        city: parsed.city,
        state: parsed.stateName,
        countrycodes,
        limit: 3,
      })
      bestLoc = pickBestInState(items)
    } catch {
      // Try next locality strategy
    }
  }

  // 3. Free-form locality lookup (covers international towns, unincorporated CDPs, and villages)
  if (!bestLoc) {
    const locQuery = [parsed.city, parsed.stateName ?? parsed.stateCode, parsed.zipCode]
      .filter(Boolean)
      .join(', ')
    if (locQuery) {
      try {
        const items = await fetchNominatim({ q: locQuery, countrycodes, limit: 3 })
        bestLoc = pickBestInState(items)
      } catch {
        // Ignore
      }
    }
    // Retry without ZIP if city + ZIP conflicted (e.g. USPS city vs CDP ZIP)
    if (!bestLoc && parsed.city && parsed.zipCode) {
      const cityStateQuery = [parsed.city, parsed.stateName ?? parsed.stateCode]
        .filter(Boolean)
        .join(', ')
      if (cityStateQuery) {
        try {
          const items = await fetchNominatim({ q: cityStateQuery, countrycodes, limit: 3 })
          bestLoc = pickBestInState(items)
        } catch {
          // Ignore
        }
      }
    }
  }

  if (!bestLoc) {
    return {
      state: parsed.stateName,
      hasLocalAnchor: false,
    }
  }

  const hasLocalAnchor = Boolean(parsed.zipCode || parsed.city)
  const radiusDegLat = parsed.isRuralRoad ? 0.55 : 0.35
  return {
    county: bestLoc.county,
    state: bestLoc.state ?? parsed.stateName,
    city: bestLoc.city ?? parsed.city,
    countryCode: bestLoc.countryCode,
    center: bestLoc.location,
    box: hasLocalAnchor ? makeBoundingBox(bestLoc.location, radiusDegLat) : undefined,
    hasLocalAnchor,
    fallbackCandidate: { ...bestLoc, isStreetLevel: false },
  }
}

/**
 * Searches for a street address or place using OpenStreetMap Nominatim with state validation,
 * ZIP-first locality resolution, and strictly bounded Nominatim + Photon fallbacks (no API key).
 *
 * Handles USPS mailing-city vs. OSM boundary mismatches (e.g. unincorporated suburbs
 * using a neighboring city's USPS mailing address, or rural county roads outside incorporated
 * towns) without drifting into other states.
 */
export async function searchAddressNominatim(query: string): Promise<GeocodeResult[]> {
  const parsed = parseAddressQuery(query)
  if (!parsed.raw) return []

  const countrycodes = parsed.isUsQuery ? 'us' : undefined

  const directItems = await fetchNominatim({
    q: parsed.raw,
    countrycodes,
    limit: 5,
  })
  const directCandidates = directItems
    .map((item) => nominatimToCandidate(item, 'nominatim-direct'))
    .filter((c) => matchesRequestedState(c, parsed.stateCode))

  if (!parsed.isStreetAddress) {
    if (directCandidates.length > 0) {
      return dedupeAndRankResults(directCandidates, parsed)
    }
    // Fall back to structured locality lookup (e.g., "Springfield, IL 62701")
    const locality = await resolveLocality(parsed)
    return locality.fallbackCandidate
      ? dedupeAndRankResults([locality.fallbackCandidate], parsed, locality.center, locality.hasLocalAnchor)
      : []
  }

  // Only short-circuit direct results if we have an unambiguous in-state street match
  // consistent with the requested ZIP or city (prevents wrong-city hits in the same state).
  const hasConfidentDirectMatch = directCandidates.some((c) => {
    if (!c.isStreetLevel) return false
    if (parsed.streetNameTokens.length > 0 && streetNameMatchRatio(c, parsed.streetNameTokens) < 0.5) {
      return false
    }
    if (parsed.zipCode && c.postcode && !postcodeMatches(c.postcode, parsed.zipCode)) {
      const cityMatches =
        Boolean(parsed.city) && c.displayName.toLowerCase().includes(parsed.city!.toLowerCase())
      if (!cityMatches) return false
    }
    return true
  })

  if (hasConfidentDirectMatch) {
    return dedupeAndRankResults(directCandidates, parsed)
  }

  // Resolve the true ZIP/town center & county within the requested state before bounded lookups
  const locality = await resolveLocality(parsed)
  const resolvedState = locality.state ?? parsed.stateName
  const effectiveCountryCodes = countrycodes ?? locality.countryCode
  const expandedStreet = parsed.expandedStreet ?? parsed.street ?? parsed.raw

  // Stage A: Strictly bounded Nominatim + Photon queries omitting the potentially misleading USPS city
  const stageA: Array<Promise<CandidateResult[]>> = []

  const streetStateQuery = [expandedStreet, resolvedState].filter(Boolean).join(', ')
  stageA.push(
    fetchNominatim({
      q: streetStateQuery,
      countrycodes: effectiveCountryCodes,
      limit: 5,
      viewbox: locality.box,
      bounded: Boolean(locality.box),
    })
      .then((items) => items.map((item) => nominatimToCandidate(item, 'nominatim-bounded')))
      .catch(() => []),
  )

  if (locality.box) {
    stageA.push(
      fetchPhoton(expandedStreet, {
        bias: locality.center,
        bbox: locality.box,
        limit: 6,
      }),
    )
  } else {
    const photonQuery = [expandedStreet, parsed.city, resolvedState, parsed.zipCode]
      .filter(Boolean)
      .join(', ')
    stageA.push(fetchPhoton(photonQuery, { bias: locality.center, limit: 6 }))
  }

  const stageACandidates = (await Promise.all(stageA)).flat()
  const allCandidates: CandidateResult[] = [...stageACandidates, ...directCandidates]

  let ranked = dedupeAndRankResults(allCandidates, parsed, locality.center, locality.hasLocalAnchor)
  if (ranked.some((r) => r.isStreetLevel)) {
    return ranked
  }

  // Stage B1: County + expanded street (for rural county roads & unincorporated parcels)
  if (locality.county) {
    try {
      const countyQuery = [expandedStreet, locality.county, resolvedState].filter(Boolean).join(', ')
      const countyItems = await fetchNominatim({
        q: countyQuery,
        countrycodes: effectiveCountryCodes,
        limit: 5,
        viewbox: locality.box,
        bounded: Boolean(locality.box),
      })
      allCandidates.push(...countyItems.map((item) => nominatimToCandidate(item, 'nominatim-bounded')))
      ranked = dedupeAndRankResults(allCandidates, parsed, locality.center, locality.hasLocalAnchor)
      if (ranked.some((r) => r.isStreetLevel)) {
        return ranked
      }
    } catch {
      // Continue to street-without-house-number fallback
    }
  }

  // Stage B2: Drop house number to land directly on the right street inside the local bounding box
  // when a newer building/house number isn't mapped in OpenStreetMap yet
  if (parsed.houseNumber && locality.box) {
    const streetOnly = expandedStreet.replace(/^\s*\d+[a-z]?(?:-\d+)?\s+/i, '').trim()
    if (streetOnly) {
      const streetOnlyQuery = [streetOnly, resolvedState].filter(Boolean).join(', ')
      const [nomStreetOnly, photonStreetOnly] = await Promise.all([
        fetchNominatim({
          q: streetOnlyQuery,
          countrycodes: effectiveCountryCodes,
          limit: 5,
          viewbox: locality.box,
          bounded: true,
        })
          .then((items) => items.map((item) => nominatimToCandidate(item, 'nominatim-bounded')))
          .catch(() => [] as CandidateResult[]),
        fetchPhoton(streetOnly, {
          bias: locality.center,
          bbox: locality.box,
          limit: 6,
        }),
      ])
      allCandidates.push(...nomStreetOnly, ...photonStreetOnly)
      ranked = dedupeAndRankResults(allCandidates, parsed, locality.center, locality.hasLocalAnchor)
      if (ranked.some((r) => r.isStreetLevel)) {
        return ranked
      }
    }
  }

  // Final graceful fallback: center on the verified ZIP / town rather than jumping to another state
  if (locality.fallbackCandidate) {
    allCandidates.push(locality.fallbackCandidate)
  }

  return dedupeAndRankResults(allCandidates, parsed, locality.center, locality.hasLocalAnchor)
}

/**
 * Reverse-geocodes coordinates into a readable address/locality via Nominatim.
 */
export async function reverseGeocodeNominatim(location: LatLng): Promise<string> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&lat=${location.lat.toFixed(
      6,
    )}&lon=${location.lng.toFixed(6)}`
    const response = await fetch(url, { headers: { Accept: 'application/json' } })
    if (!response.ok) throw new Error('Reverse geocode failed')
    const data = (await response.json()) as { display_name?: string }
    if (data.display_name) return data.display_name
  } catch {
    // Fall back to coordinate label
  }
  return `${Math.abs(location.lat).toFixed(4)}°${location.lat >= 0 ? 'N' : 'S'}, ${Math.abs(location.lng).toFixed(4)}°${location.lng < 0 ? 'W' : 'E'}`
}

/**
 * Computes great-circle Haversine distance in meters between two LatLng coordinates.
 */
export function haversineDistanceMeters(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD
  const dLng = (b.lng - a.lng) * DEG_TO_RAD
  const lat1 = a.lat * DEG_TO_RAD
  const lat2 = b.lat * DEG_TO_RAD
  const sinDLat = Math.sin(dLat / 2)
  const sinDLng = Math.sin(dLng / 2)
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng
  return 2 * EARTH_MEAN_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Requests the user's current position using the browser Geolocation API.
 */
export function requestBrowserLocation(): Promise<LatLng> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Browser geolocation is not supported in this environment.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        })
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('Location permission was denied. You can search for your address instead.'))
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          reject(new Error('Current location could not be determined. Try searching your address.'))
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('Location request timed out. Please try again or enter your address.'))
        } else {
          reject(new Error('Unable to access browser location.'))
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000,
      },
    )
  })
}

/**
 * Dynamically loads the Google Maps JavaScript API script if the user has supplied an API key.
 */
let googleMapsPromise: Promise<typeof google> | null = null
let loadedKey = ''

export function loadGoogleMapsApi(apiKey: string): Promise<typeof google> {
  if (!apiKey) return Promise.reject(new Error('No Google Maps API key provided'))
  if (
    typeof window !== 'undefined' &&
    (window as unknown as { google?: typeof google }).google?.maps &&
    loadedKey === apiKey
  ) {
    return Promise.resolve((window as unknown as { google: typeof google }).google)
  }
  if (googleMapsPromise && loadedKey === apiKey) return googleMapsPromise

  loadedKey = apiKey
  googleMapsPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById('google-maps-js-sdk')
    if (existing) existing.remove()

    const script = document.createElement('script')
    script.id = 'google-maps-js-sdk'
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      apiKey,
    )}&libraries=places,geometry`
    script.async = true
    script.defer = true
    script.onload = () => {
      const g = (window as unknown as { google?: typeof google }).google
      if (g?.maps) resolve(g)
      else reject(new Error('Google Maps loaded without maps namespace'))
    }
    script.onerror = () => reject(new Error('Failed to load Google Maps JS API — verify your key'))
    document.head.appendChild(script)
  })

  return googleMapsPromise
}
