import type {
  DemandChargeRule,
  NetMeteringRule,
  RatePeriod,
  RatePlan,
  UsageBlockTier,
} from '../../types/models'

export const US_STATE_NAMES: Record<string, string> = {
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

export const ALL_US_STATE_CODES: string[] = Object.keys(US_STATE_NAMES)

const STATE_NAME_ENTRIES_SORTED = Object.entries(US_STATE_NAMES).sort(
  (a, b) => b[1].length - a[1].length,
)

const NON_US_COUNTRY_TOKENS = new Set([
  'canada',
  'united kingdom',
  'uk',
  'england',
  'scotland',
  'wales',
  'australia',
  'new zealand',
  'germany',
  'france',
  'spain',
  'italy',
  'mexico',
  'japan',
  'china',
  'india',
  'brazil',
  'ireland',
  'netherlands',
  'switzerland',
  'sweden',
  'norway',
])

/**
 * Extracts a 2-letter US state/DC code (e.g. "CA", "TX", "DC") from a formatted
 * address string (e.g. "Phoenix, AZ 85004", "Sample Site (Denver, CO)", or
 * "Austin, Travis County, Texas, United States").
 * Rejects clearly non-US country suffixes and street-name false positives
 * (e.g. "123 Washington Ave, Toronto, Canada").
 */
export function extractUsStateCodeFromAddress(addressLabel?: string | null): string | undefined {
  if (!addressLabel) return undefined
  const trimmed = addressLabel.trim()
  if (!trimmed) return undefined

  // 1. Direct exact 2-letter state code
  const upper = trimmed.toUpperCase()
  if (US_STATE_NAMES[upper]) return upper

  // Split on commas and strip wrapping parentheses on each segment so e.g.
  // "Sample Residential Site (Denver, CO)" yields clean segments ["Sample Residential Site (Denver", "CO"].
  const rawSegments = trimmed.split(',').map((s) => s.trim()).filter(Boolean)
  const lastLower = rawSegments[rawSegments.length - 1]?.replace(/[()]/g, '').trim().toLowerCase()
  if (lastLower && NON_US_COUNTRY_TOKENS.has(lastLower)) {
    return undefined
  }

  // 2. Check comma-separated tokens right-to-left (US addresses end in "City, ST ZIP, USA")
  for (let i = rawSegments.length - 1; i >= 0; i--) {
    const cleanSeg = rawSegments[i].replace(/^[(\s]+|[)\s]+$/g, '')
    if (!cleanSeg) continue
    // Match "CO", "CO 80210", "TX 78701-1234", "CO (Sample Site)"
    const codeMatch = cleanSeg.match(/^([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?|\s*\(.*\))?$/)
    if (codeMatch) {
      const code = codeMatch[1].toUpperCase()
      if (US_STATE_NAMES[code]) return code
    }
    // Match full state name on its own or followed by a ZIP code (e.g. "Texas", "Texas 78701")
    const lowerSeg = cleanSeg.replace(/\s+\d{5}(?:-\d{4})?$/, '').toLowerCase()
    for (const [code, name] of STATE_NAME_ENTRIES_SORTED) {
      if (lowerSeg === name.toLowerCase()) return code
    }
  }

  // 3. Fallback: 2-letter uppercase state code followed by a 5-digit US ZIP code anywhere
  const zipMatch = trimmed.match(/\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/)
  if (zipMatch && US_STATE_NAMES[zipMatch[1]]) {
    return zipMatch[1]
  }

  // 4. Fallback: full state name in locality portion only (never match street names before first comma)
  const localityPortion =
    rawSegments.length > 1 ? rawSegments.slice(1).join(', ') : trimmed
  // Avoid matching a bare street address like "123 Washington Ave" with no comma/state
  if (rawSegments.length > 1 || !/^\d+\s+/.test(localityPortion)) {
    for (const [code, name] of STATE_NAME_ENTRIES_SORTED) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(localityPortion)) {
        return code
      }
    }
  }

  return undefined
}

export interface StandardPlanOptions {
  id: string
  code: string
  name?: string
  base: number
  rate: number
  usageTiers?: UsageBlockTier[]
  exportRatePerKwh?: number
  netMeteringMode?: NetMeteringRule['mode']
  nonBypassableChargePerKwh?: number
  demandRate?: number
  demandStart?: number
  demandEnd?: number
  demandDays?: number[]
  demandAllHours?: boolean
  demandIntervalMinutes?: number
  holidayOffPeak?: boolean
  buyback?: number
  trueUpMonth?: number
  isDefault?: boolean
  summary?: string
  netMeteringDescription?: string
}

export interface SeasonalStandardPlanOptions {
  id: string
  code: string
  name?: string
  base: number
  summerMonths: number[]
  summerRate: number
  summerUsageTiers?: UsageBlockTier[]
  summerExportRate?: number
  winterRate: number
  winterUsageTiers?: UsageBlockTier[]
  winterExportRate?: number
  netMeteringMode?: NetMeteringRule['mode']
  nonBypassableChargePerKwh?: number
  demandRate?: number
  demandStart?: number
  demandEnd?: number
  demandDays?: number[]
  demandAllHours?: boolean
  demandIntervalMinutes?: number
  holidayOffPeak?: boolean
  buyback?: number
  trueUpMonth?: number
  isDefault?: boolean
  summary?: string
  netMeteringDescription?: string
}

export interface TouPlanOptions {
  id: string
  code: string
  name?: string
  base: number
  onPeak: number
  offPeak: number
  onPeakExportRate?: number
  offPeakExportRate?: number
  peakDays: number[]
  peakWindows: Array<{ startHour: number; endHour: number }>
  demandRate?: number
  demandStart?: number
  demandEnd?: number
  demandDays?: number[]
  demandAllHours?: boolean
  demandIntervalMinutes?: number
  holidayOffPeak?: boolean
  separateBanks?: boolean
  netMeteringMode?: RatePlan['netMetering']['mode']
  nonBypassableChargePerKwh?: number
  buyback?: number
  trueUpMonth?: number
  isDefault?: boolean
  summary?: string
  netMeteringDescription?: string
}

export interface SeasonalTouPlanOptions {
  id: string
  code: string
  name?: string
  base: number
  summerMonths: number[]
  summerOnPeak: number
  summerOffPeak: number
  summerOnPeakExportRate?: number
  summerOffPeakExportRate?: number
  summerPeakDays: number[]
  summerPeakWindows: Array<{ startHour: number; endHour: number }>
  winterOnPeak: number
  winterOffPeak: number
  winterOnPeakExportRate?: number
  winterOffPeakExportRate?: number
  winterPeakDays?: number[]
  winterPeakWindows?: Array<{ startHour: number; endHour: number }>
  demandRate?: number
  demandStart?: number
  demandEnd?: number
  demandDays?: number[]
  demandAllHours?: boolean
  demandIntervalMinutes?: number
  holidayOffPeak?: boolean
  separateBanks?: boolean
  netMeteringMode?: RatePlan['netMetering']['mode']
  nonBypassableChargePerKwh?: number
  buyback?: number
  trueUpMonth?: number
  isDefault?: boolean
  summary?: string
  netMeteringDescription?: string
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

function formatDaysShort(days: number[]): string {
  const uniq = Array.from(new Set(days)).sort((a, b) => a - b)
  if (uniq.length === 7) return 'daily'
  if (uniq.length === 5 && uniq[0] === 1 && uniq[4] === 5) return 'M–F'
  if (uniq.length === 6 && uniq[0] === 1 && uniq[5] === 6) return 'M–Sat'
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return uniq.map((d) => names[d] ?? '').filter(Boolean).join('/')
}

function formatHourShort(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '12 AM'
  if (h < 12) return `${h} AM`
  if (h === 12) return '12 PM'
  return `${h - 12} PM`
}

/**
 * Formats a concise, human-readable demand charge window label that distinguishes
 * true 24/7 anytime demand from weekday-only all-hours demand and evening peak windows.
 */
export function formatDemandWindowLabel(dc: DemandChargeRule): string {
  const isAllDay = dc.startHour === 0 && dc.endHour === 24
  const daysLabel = formatDaysShort(dc.daysOfWeek)
  if (isAllDay) {
    return daysLabel === 'daily' ? '24/7' : `All hours ${daysLabel}`
  }
  const timeRange = `${formatHourShort(dc.startHour)}–${formatHourShort(dc.endHour)}`
  return daysLabel === 'daily' ? `${timeRange} daily` : `${timeRange} ${daysLabel}`
}

function buildDemandCharge(opts: {
  demandRate?: number
  demandStart?: number
  demandEnd?: number
  demandDays?: number[]
  demandAllHours?: boolean
  demandIntervalMinutes?: number
  defaultStart: number
  defaultEnd: number
  windowedLabel: string
}): DemandChargeRule | undefined {
  if (!opts.demandRate) return undefined
  const daysOfWeek = opts.demandDays ?? ALL_DAYS
  const isAllHours = Boolean(opts.demandAllHours)
  const startHour = isAllHours ? 0 : (opts.demandStart ?? opts.defaultStart)
  const endHour = isAllHours ? 24 : (opts.demandEnd ?? opts.defaultEnd)
  const intervalMinutes = opts.demandIntervalMinutes ?? (isAllHours ? 15 : 60)
  const daysLabel = formatDaysShort(daysOfWeek)
  const intervalText = intervalMinutes === 60 ? '1-hour' : `${intervalMinutes}-minute`

  return {
    label: isAllHours
      ? daysLabel === 'daily'
        ? 'Peak Demand Charge (24/7)'
        : `Peak Demand Charge (${daysLabel})`
      : opts.windowedLabel,
    ratePerKw: opts.demandRate,
    daysOfWeek,
    startHour,
    endHour,
    intervalMinutes,
    description: isAllHours
      ? `Monthly demand charge billed on the highest ${intervalText} kW peak (${daysLabel === 'daily' ? 'any time of day' : `all hours ${daysLabel}`}) during the billing cycle.`
      : `Monthly demand charge billed on the single highest ${intervalText} kW draw between ${formatHourShort(startHour)} and ${formatHourShort(endHour)} (${daysLabel}).`,
  }
}

function buildNetMeteringRule(opts: {
  mode: NetMeteringRule['mode']
  buyback?: number
  trueUpMonth?: number
  nonBypassableChargePerKwh?: number
  onPeakExportRate?: number
  separateBanks?: boolean
  customDescription?: string
}): NetMeteringRule {
  const buyback = opts.buyback ?? 0.035
  const nbcNote = opts.nonBypassableChargePerKwh
    ? ` A $${opts.nonBypassableChargePerKwh.toFixed(3)}/kWh non-bypassable charge applies to grid imports.`
    : ''
  return {
    mode: opts.mode,
    trueUpMonth: opts.trueUpMonth ?? 3,
    avoidedCostRatePerKwh: buyback,
    nonBypassableChargePerKwh: opts.nonBypassableChargePerKwh,
    description:
      opts.customDescription ??
      (opts.mode === 'avoided-cost-instant'
        ? `Net Billing (instant avoided-cost export): grid exports earn ~$${buyback.toFixed(4)}/kWh${
            opts.onPeakExportRate ? ` ($${opts.onPeakExportRate.toFixed(3)}/kWh On-Peak)` : ''
          } credited against energy charges; unused credits reconcile at annual true-up.${nbcNote}`
        : opts.mode === 'dollar-bank'
          ? `Exports monetized at the prevailing retail rate into a rolling dollar credit bank; annual surplus reconciled at ~$${buyback.toFixed(4)}/kWh avoided cost.`
          : opts.separateBanks || opts.mode === 'separate-tou-banks'
            ? `Separate On-Peak and Off-Peak net metering kWh banks. Off-Peak exports cannot offset On-Peak consumption. Annual surplus credited at ~$${buyback.toFixed(4)}/kWh.`
            : `1:1 kWh net metering rollover against energy charges; annual surplus reconciled at ~$${buyback.toFixed(4)}/kWh avoided cost.`),
  }
}

function getComplementMonths(months: number[]): number[] {
  const set = new Set(months)
  return Array.from({ length: 12 }, (_, m) => m).filter((m) => !set.has(m))
}

/**
 * Helper to construct a standard flat (or block-tiered) residential utility rate plan cleanly
 * while keeping full tariff fidelity (base fee, optional demand charge, net metering / net billing).
 */
export function makeStandardPlan(opts: StandardPlanOptions): RatePlan {
  const mode = opts.netMeteringMode ?? 'single-bank'
  const baseEnergyRate =
    opts.usageTiers && opts.usageTiers.length > 0 ? opts.usageTiers[0].ratePerKwh : opts.rate
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? 'Residential Standard Service',
    summary:
      opts.summary ??
      (opts.demandRate
        ? `Flat energy rate ($${baseEnergyRate.toFixed(4)}/kWh) plus $${opts.demandRate.toFixed(2)}/kW monthly peak demand charge.`
        : `Flat energy rate ($${baseEnergyRate.toFixed(4)}/kWh) with monthly fixed service charge.`),
    effectiveDate: '2026-01-01',
    monthlyBaseChargeUsd: opts.base,
    holidayOffPeak: opts.holidayOffPeak,
    isDefault: opts.isDefault ?? true,
    periods: [
      {
        id: `${opts.id}-flat`,
        name: 'All Hours',
        tier: 'flat',
        energyRatePerKwh: baseEnergyRate,
        exportRatePerKwh: opts.exportRatePerKwh,
        usageTiers: opts.usageTiers,
        color: '#334155',
      },
    ],
    demandCharge: buildDemandCharge({
      demandRate: opts.demandRate,
      demandStart: opts.demandStart,
      demandEnd: opts.demandEnd,
      demandDays: opts.demandDays,
      demandAllHours: opts.demandAllHours,
      demandIntervalMinutes: opts.demandIntervalMinutes,
      defaultStart: 16,
      defaultEnd: 21,
      windowedLabel: 'Peak Power Demand Charge',
    }),
    netMetering: buildNetMeteringRule({
      mode,
      buyback: opts.buyback,
      trueUpMonth: opts.trueUpMonth,
      nonBypassableChargePerKwh: opts.nonBypassableChargePerKwh,
      customDescription: opts.netMeteringDescription,
    }),
  }
}

/**
 * Helper to construct a seasonal flat (or seasonal block-tiered) residential rate plan
 * with distinct summer and winter pricing periods.
 */
export function makeSeasonalStandardPlan(opts: SeasonalStandardPlanOptions): RatePlan {
  const winterMonths = getComplementMonths(opts.summerMonths)
  const mode = opts.netMeteringMode ?? 'single-bank'
  const summerBaseRate =
    opts.summerUsageTiers && opts.summerUsageTiers.length > 0
      ? opts.summerUsageTiers[0].ratePerKwh
      : opts.summerRate
  const winterBaseRate =
    opts.winterUsageTiers && opts.winterUsageTiers.length > 0
      ? opts.winterUsageTiers[0].ratePerKwh
      : opts.winterRate
  return {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? 'Residential Seasonal Standard Service',
    summary:
      opts.summary ??
      `Seasonal flat energy pricing: $${summerBaseRate.toFixed(4)}/kWh summer vs. $${winterBaseRate.toFixed(4)}/kWh winter.`,
    effectiveDate: '2026-01-01',
    monthlyBaseChargeUsd: opts.base,
    holidayOffPeak: opts.holidayOffPeak,
    isDefault: opts.isDefault ?? true,
    periods: [
      {
        id: `${opts.id}-summer`,
        name: 'Summer All Hours',
        tier: 'flat',
        energyRatePerKwh: summerBaseRate,
        exportRatePerKwh: opts.summerExportRate,
        usageTiers: opts.summerUsageTiers,
        months: opts.summerMonths,
        color: '#b45309',
      },
      {
        id: `${opts.id}-winter`,
        name: 'Winter All Hours',
        tier: 'flat',
        energyRatePerKwh: winterBaseRate,
        exportRatePerKwh: opts.winterExportRate,
        usageTiers: opts.winterUsageTiers,
        months: winterMonths,
        color: '#334155',
      },
    ],
    demandCharge: buildDemandCharge({
      demandRate: opts.demandRate,
      demandStart: opts.demandStart,
      demandEnd: opts.demandEnd,
      demandDays: opts.demandDays,
      demandAllHours: opts.demandAllHours,
      demandIntervalMinutes: opts.demandIntervalMinutes,
      defaultStart: 16,
      defaultEnd: 21,
      windowedLabel: 'Peak Power Demand Charge',
    }),
    netMetering: buildNetMeteringRule({
      mode,
      buyback: opts.buyback,
      trueUpMonth: opts.trueUpMonth,
      nonBypassableChargePerKwh: opts.nonBypassableChargePerKwh,
      customDescription: opts.netMeteringDescription,
    }),
  }
}

/**
 * Helper to construct a 2-tier Time-of-Use (TOU) residential utility rate plan cleanly
 * with configurable peak windows, optional demand charges, and net metering rollover mode.
 */
export function makeTouPlan(opts: TouPlanOptions): RatePlan {
  const netMeteringMode =
    opts.netMeteringMode ?? (opts.separateBanks ? 'separate-tou-banks' : 'single-bank')

  return {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? 'Residential Time-of-Use (TOU)',
    summary:
      opts.summary ??
      `Time-differentiated energy pricing: $${opts.onPeak.toFixed(4)}/kWh On-Peak vs. $${opts.offPeak.toFixed(4)}/kWh Off-Peak.`,
    effectiveDate: '2026-01-01',
    monthlyBaseChargeUsd: opts.base,
    // Only default holidayOffPeak to true when Sunday (0) is already Off-Peak;
    // 7-day/wk peak schedules bill every day on peak windows unless explicitly opted in.
    holidayOffPeak: opts.holidayOffPeak ?? !opts.peakDays.includes(0),
    isDefault: opts.isDefault,
    periods: [
      {
        id: `${opts.id}-peak`,
        name: 'On-Peak',
        tier: 'on-peak',
        energyRatePerKwh: opts.onPeak,
        exportRatePerKwh: opts.onPeakExportRate,
        windows: opts.peakWindows.map((w) => ({
          daysOfWeek: opts.peakDays,
          startHour: w.startHour,
          endHour: w.endHour,
        })),
        color: '#b91c1c',
      },
      {
        id: `${opts.id}-offpeak`,
        name: 'Off-Peak',
        tier: 'off-peak',
        energyRatePerKwh: opts.offPeak,
        exportRatePerKwh: opts.offPeakExportRate,
        color: '#1b5e3a',
      },
    ],
    demandCharge: buildDemandCharge({
      demandRate: opts.demandRate,
      demandStart: opts.demandStart,
      demandEnd: opts.demandEnd,
      demandDays: opts.demandDays,
      demandAllHours: opts.demandAllHours,
      demandIntervalMinutes: opts.demandIntervalMinutes,
      defaultStart: 16,
      defaultEnd: 20,
      windowedLabel: 'On-Peak Demand Charge',
    }),
    netMetering: buildNetMeteringRule({
      mode: netMeteringMode,
      buyback: opts.buyback,
      trueUpMonth: opts.trueUpMonth,
      nonBypassableChargePerKwh: opts.nonBypassableChargePerKwh,
      onPeakExportRate: opts.onPeakExportRate,
      separateBanks: opts.separateBanks,
      customDescription: opts.netMeteringDescription,
    }),
  }
}

/**
 * Helper to construct a seasonal Time-of-Use (TOU) residential plan with distinct
 * summer and winter peak rates, windows, and optional NEM 3.0 / Net Billing export rates.
 */
export function makeSeasonalTouPlan(opts: SeasonalTouPlanOptions): RatePlan {
  const winterMonths = getComplementMonths(opts.summerMonths)
  const netMeteringMode =
    opts.netMeteringMode ?? (opts.separateBanks ? 'separate-tou-banks' : 'dollar-bank')
  const winterPeakWindows = opts.winterPeakWindows ?? opts.summerPeakWindows
  const winterPeakDays = opts.winterPeakDays ?? opts.summerPeakDays

  const periods: RatePeriod[] = [
    {
      id: `${opts.id}-sum-peak`,
      name: 'Summer On-Peak',
      tier: 'on-peak',
      energyRatePerKwh: opts.summerOnPeak,
      exportRatePerKwh: opts.summerOnPeakExportRate,
      months: opts.summerMonths,
      windows: opts.summerPeakWindows.map((w) => ({
        daysOfWeek: opts.summerPeakDays,
        startHour: w.startHour,
        endHour: w.endHour,
      })),
      color: '#b91c1c',
    },
    {
      id: `${opts.id}-sum-off`,
      name: 'Summer Off-Peak',
      tier: 'off-peak',
      energyRatePerKwh: opts.summerOffPeak,
      exportRatePerKwh: opts.summerOffPeakExportRate,
      months: opts.summerMonths,
      color: '#1b5e3a',
    },
  ]

  if (winterPeakWindows.length > 0 && Math.abs(opts.winterOnPeak - opts.winterOffPeak) > 0.001) {
    periods.push({
      id: `${opts.id}-win-peak`,
      name: 'Winter On-Peak',
      tier: 'on-peak',
      energyRatePerKwh: opts.winterOnPeak,
      exportRatePerKwh: opts.winterOnPeakExportRate,
      months: winterMonths,
      windows: winterPeakWindows.map((w) => ({
        daysOfWeek: winterPeakDays,
        startHour: w.startHour,
        endHour: w.endHour,
      })),
      color: '#dc2626',
    })
  }

  periods.push({
    id: `${opts.id}-win-off`,
    name: winterPeakWindows.length > 0 && Math.abs(opts.winterOnPeak - opts.winterOffPeak) > 0.001
      ? 'Winter Off-Peak'
      : 'Winter All Hours',
    tier: 'off-peak',
    energyRatePerKwh: opts.winterOffPeak,
    exportRatePerKwh: opts.winterOffPeakExportRate,
    months: winterMonths,
    color: '#15803d',
  })

  return {
    id: opts.id,
    code: opts.code,
    name: opts.name ?? 'Seasonal Time-of-Use (TOU)',
    summary:
      opts.summary ??
      `Seasonal TOU: Summer $${opts.summerOnPeak.toFixed(3)} On-Peak / $${opts.summerOffPeak.toFixed(3)} Off-Peak; Winter $${opts.winterOnPeak.toFixed(3)} / $${opts.winterOffPeak.toFixed(3)}/kWh.`,
    effectiveDate: '2026-01-01',
    monthlyBaseChargeUsd: opts.base,
    holidayOffPeak:
      opts.holidayOffPeak ??
      (!opts.summerPeakDays.includes(0) &&
        !(
          winterPeakWindows.length > 0 &&
          Math.abs(opts.winterOnPeak - opts.winterOffPeak) > 0.001 &&
          winterPeakDays.includes(0)
        )),
    isDefault: opts.isDefault,
    periods,
    demandCharge: buildDemandCharge({
      demandRate: opts.demandRate,
      demandStart: opts.demandStart,
      demandEnd: opts.demandEnd,
      demandDays: opts.demandDays,
      demandAllHours: opts.demandAllHours,
      demandIntervalMinutes: opts.demandIntervalMinutes,
      defaultStart: 16,
      defaultEnd: 20,
      windowedLabel: 'On-Peak Demand Charge',
    }),
    netMetering: buildNetMeteringRule({
      mode: netMeteringMode,
      buyback: opts.buyback,
      trueUpMonth: opts.trueUpMonth,
      nonBypassableChargePerKwh: opts.nonBypassableChargePerKwh,
      onPeakExportRate: opts.summerOnPeakExportRate,
      separateBanks: opts.separateBanks,
      customDescription: opts.netMeteringDescription,
    }),
  }
}
