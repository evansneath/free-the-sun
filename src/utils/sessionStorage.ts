import { STORAGE_KEYS } from '../config/app'
import {
  DEFAULT_BATTERY_BACKUP_HOURS,
  DEFAULT_BATTERY_BACKUP_KWH,
  DEFAULT_BATTERY_INSTALL_LOCATION,
  DEFAULT_BATTERY_LRA_AMPS,
  DEFAULT_BATTERY_RESERVE_PCT,
  DEFAULT_BATTERY_STANDBY_W,
  DEFAULT_TAX_CREDIT_PCT,
  DEFAULT_UTILITY_ESCALATION_PCT,
  EV_BOUNDS,
  EV_DEFAULTS,
  HOURS_PER_DAY,
  HOURS_PER_YEAR,
  MAX_ANNUAL_VPP_CREDIT_USD,
  MAX_BATTERY_BACKUP_HOURS,
  MAX_BATTERY_BACKUP_KWH,
  MAX_BATTERY_LRA_AMPS,
  MAX_BATTERY_STANDBY_W,
  MAX_EV_VEHICLES,
  MAX_TAX_CREDIT_PCT,
  MAX_USER_RESERVE_PCT,
  MAX_UTILITY_ESCALATION_PCT,
  MIN_BATTERY_BACKUP_HOURS,
  MIN_BATTERY_BACKUP_KWH,
  MIN_BATTERY_LRA_AMPS,
  MIN_BATTERY_STANDBY_W,
  MIN_UTILITY_ESCALATION_PCT,
  MONTHS_PER_YEAR,
} from '../config/constants'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../data/equipment'
import { DEFAULT_HOUSEHOLD_PROFILE, getDefaultEvStartHour } from '../engine/loadProfile'
import { DEFAULT_FINANCING_OPTIONS } from '../engine/recommender'
import type {
  BatteryInstallLocation,
  BatterySpec,
  EvVehicleClass,
  EvVehicleProfile,
  FinancingOptions,
  GridConnectionMode,
  HomeEnvelopeEfficiency,
  HouseholdProfile,
  ImportedLoadSourceType,
  ImportedLoadTelemetry,
  LatLng,
  MonthlyClimateData,
  RoofPlane,
  SolarPanelSpec,
} from '../types/models'

export const SESSION_STORAGE_KEY = STORAGE_KEYS.session
export const CACHE_PREF_STORAGE_KEY = STORAGE_KEYS.cacheEnabled

export function loadCachePreference(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true
    const raw = window.localStorage.getItem(CACHE_PREF_STORAGE_KEY)
    if (raw === 'false') return false
    return true
  } catch {
    return true
  }
}

export function saveCachePreference(enabled: boolean): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false
    window.localStorage.setItem(CACHE_PREF_STORAGE_KEY, enabled ? 'true' : 'false')
    if (!enabled) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY)
    }
    return true
  } catch {
    return false
  }
}

export interface PersistedSessionV1 {
  schemaVersion: 1
  savedAtIso: string
  location: LatLng
  addressLabel: string
  elevationM: number
  planes: RoofPlane[]
  activeProviderId: string
  userManuallyPickedProvider: boolean
  currentRatePlanId: string
  gridConnectionMode?: GridConnectionMode
  householdProfile: HouseholdProfile
  importedLoad?: ImportedLoadTelemetry | null
  monthlyUsageKwh: number[]
  usageCustomized: boolean
  customMonthlyOverridesByMonth?: Array<number | null> | null
  customClimate?: MonthlyClimateData[] | null
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  taxCreditPct: number
  solarFlatRebateUsd: number
  batteryFlatRebateUsd: number
  annualBatteryVppCreditUsd?: number
  utilityEscalationPct: number
  financingOptions?: FinancingOptions
  overridePanelCount: number | null
  overrideBatteryUnits: number | null
  overrideRatePlanId: string | null
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (!isFiniteNum(v)) return fallback
  return Math.max(min, Math.min(max, v))
}

function sanitizePanelSpec(raw: Record<string, unknown>): SolarPanelSpec {
  const def = SOLAR_PANEL_PRESETS[0]
  return {
    ...def,
    id: typeof raw.id === 'string' && raw.id ? raw.id : def.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : def.name,
    wattageW: Math.round(clampNum(raw.wattageW, 50, 2000, def.wattageW)),
    widthMm: Math.round(clampNum(raw.widthMm, 300, 3000, def.widthMm)),
    heightMm: Math.round(clampNum(raw.heightMm, 300, 4000, def.heightMm)),
    tempCoeffPctPerC: clampNum(raw.tempCoeffPctPerC, -1.5, 0, def.tempCoeffPctPerC),
    installedCostPerWatt: clampNum(raw.installedCostPerWatt, 0.2, 25, def.installedCostPerWatt),
    annualDegradationPct: clampNum(raw.annualDegradationPct, 0, 5, def.annualDegradationPct),
  }
}

function sanitizeBatterySpec(raw: Record<string, unknown>): BatterySpec {
  const def = BATTERY_CATALOG[0]
  const maxChargeKw = clampNum(raw.maxChargeKw, 0.5, 100, def.maxChargeKw)
  return {
    ...def,
    id: typeof raw.id === 'string' && raw.id ? raw.id : def.id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : def.name,
    manufacturer:
      typeof raw.manufacturer === 'string' && raw.manufacturer ? raw.manufacturer : def.manufacturer,
    usableCapacityKwh: clampNum(raw.usableCapacityKwh, 1, 500, def.usableCapacityKwh),
    maxDischargeKw: clampNum(raw.maxDischargeKw, 0.5, 200, def.maxDischargeKw),
    maxChargeKw,
    maxChargeWithExpansionKw: Math.max(
      maxChargeKw,
      clampNum(raw.maxChargeWithExpansionKw, 0.5, 250, def.maxChargeWithExpansionKw),
    ),
    roundTripEfficiency: clampNum(raw.roundTripEfficiency, 0.5, 1, def.roundTripEfficiency),
    inverterEfficiency: clampNum(raw.inverterEfficiency, 0.5, 1, def.inverterEfficiency),
    maxSolarDcKw: clampNum(raw.maxSolarDcKw, 1, 500, def.maxSolarDcKw),
    mpptChannels: Math.round(clampNum(raw.mpptChannels, 1, 16, def.mpptChannels)),
    warrantyYears: Math.round(clampNum(raw.warrantyYears, 1, 30, def.warrantyYears)),
    notes: typeof raw.notes === 'string' ? raw.notes : def.notes,
    baseUnitCostUsd: Math.round(clampNum(raw.baseUnitCostUsd, 500, 500000, def.baseUnitCostUsd)),
    expansionUnitCostUsd: Math.round(
      clampNum(raw.expansionUnitCostUsd, 500, 500000, def.expansionUnitCostUsd),
    ),
    maxUnits: Math.round(clampNum(raw.maxUnits, 1, 12, def.maxUnits)),
    expansionArchitecture:
      raw.expansionArchitecture === 'stacked-inverters' ? 'stacked-inverters' : 'dc-expansion',
    expectedLifespanYears: Math.round(
      clampNum(raw.expectedLifespanYears, 5, 30, def.expectedLifespanYears),
    ),
    annualDegradationPct: clampNum(raw.annualDegradationPct, 0, 5, def.annualDegradationPct),
    standbyPowerW: Math.round(
      clampNum(
        raw.standbyPowerW,
        MIN_BATTERY_STANDBY_W,
        MAX_BATTERY_STANDBY_W,
        def.standbyPowerW ?? DEFAULT_BATTERY_STANDBY_W,
      ),
    ),
    installationLocation: ((): BatteryInstallLocation => {
      if (
        raw.installationLocation === 'indoor-conditioned' ||
        raw.installationLocation === 'unconditioned-garage' ||
        raw.installationLocation === 'outdoor'
      ) {
        return raw.installationLocation
      }
      return def.installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION
    })(),
    lraRatingAmps: Math.round(
      clampNum(
        raw.lraRatingAmps,
        MIN_BATTERY_LRA_AMPS,
        MAX_BATTERY_LRA_AMPS,
        def.lraRatingAmps ?? DEFAULT_BATTERY_LRA_AMPS,
      ),
    ),
  }
}

const VALID_EV_CLASSES = new Set<EvVehicleClass>(['sedan', 'suv', 'truck', 'phev', 'custom'])

function sanitizeEvVehicles(raw: unknown): EvVehicleProfile[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: EvVehicleProfile[] = []
  for (let i = 0; i < Math.min(MAX_EV_VEHICLES, raw.length); i++) {
    const item = raw[i]
    if (!isObjectRecord(item)) continue
    const schedule =
      item.schedule === 'midday-solar' || item.schedule === 'evening-peak'
        ? item.schedule
        : 'overnight'
    const vehicleClass: EvVehicleClass = VALID_EV_CLASSES.has(item.vehicleClass as EvVehicleClass)
      ? (item.vehicleClass as EvVehicleClass)
      : 'suv'
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `ev-${i + 1}`,
      name: typeof item.name === 'string' && item.name.trim() ? item.name : `EV ${i + 1}`,
      vehicleClass,
      commuteMilesPerDay: Math.round(
        clampNum(
          item.commuteMilesPerDay,
          EV_BOUNDS.commuteMiles.min,
          EV_BOUNDS.commuteMiles.max,
          EV_DEFAULTS.commuteMilesPerDay,
        ),
      ),
      commuteDaysPerWeek: Math.round(
        clampNum(
          item.commuteDaysPerWeek,
          EV_BOUNDS.commuteDays.min,
          EV_BOUNDS.commuteDays.max,
          EV_DEFAULTS.commuteDaysPerWeek,
        ),
      ),
      extraMilesPerWeek: Math.round(
        clampNum(
          item.extraMilesPerWeek,
          EV_BOUNDS.extraMiles.min,
          EV_BOUNDS.extraMiles.max,
          EV_DEFAULTS.extraMilesPerWeek,
        ),
      ),
      efficiencyMiPerKwh:
        Math.round(
          clampNum(
            item.efficiencyMiPerKwh,
            EV_BOUNDS.efficiency.min,
            EV_BOUNDS.efficiency.max,
            EV_DEFAULTS.efficiencyMiPerKwh,
          ) * 10,
        ) / 10,
      homeChargingSharePct: Math.round(
        clampNum(
          item.homeChargingSharePct,
          EV_BOUNDS.homeSharePct.min,
          EV_BOUNDS.homeSharePct.max,
          EV_DEFAULTS.homeChargingSharePct,
        ),
      ),
      chargingOverheadPct: Math.round(
        clampNum(
          item.chargingOverheadPct,
          EV_BOUNDS.overheadPct.min,
          EV_BOUNDS.overheadPct.max,
          EV_DEFAULTS.chargingOverheadPct,
        ),
      ),
      chargerPowerKw:
        Math.round(
          clampNum(
            item.chargerPowerKw,
            EV_BOUNDS.chargerKw.min,
            EV_BOUNDS.chargerKw.max,
            EV_DEFAULTS.chargerPowerKw,
          ) * 10,
        ) / 10,
      schedule,
      startHour: Math.round(clampNum(item.startHour, 0, 23, getDefaultEvStartHour(schedule))),
    })
  }
  return out
}

function sanitizeFinancingOptions(raw: unknown): FinancingOptions | undefined {
  if (!isObjectRecord(raw)) return undefined
  return {
    mode: raw.mode === 'loan' ? 'loan' : 'cash',
    loanAprPct: Math.round(clampNum(raw.loanAprPct, 0, 25, DEFAULT_FINANCING_OPTIONS.loanAprPct) * 100) / 100,
    loanTermYears: Math.round(clampNum(raw.loanTermYears, 5, 30, DEFAULT_FINANCING_OPTIONS.loanTermYears)),
    downPaymentUsd: Math.round(clampNum(raw.downPaymentUsd, 0, 1000000, DEFAULT_FINANCING_OPTIONS.downPaymentUsd)),
    dealerFeePct: Math.round(clampNum(raw.dealerFeePct, 0, 35, DEFAULT_FINANCING_OPTIONS.dealerFeePct) * 10) / 10,
    applyIncentivesToLoan:
      typeof raw.applyIncentivesToLoan === 'boolean'
        ? raw.applyIncentivesToLoan
        : DEFAULT_FINANCING_OPTIONS.applyIncentivesToLoan,
    investmentReturnPct:
      Math.round(
        clampNum(raw.investmentReturnPct, 0, 15, DEFAULT_FINANCING_OPTIONS.investmentReturnPct) * 10,
      ) / 10,
  }
}

const VALID_HOME_ENVELOPES = new Set<HomeEnvelopeEfficiency>([
  'drafty-older',
  'average',
  'well-insulated',
  'high-performance',
])

const VALID_IMPORTED_SOURCE_TYPES = new Set<ImportedLoadSourceType>([
  'green-button-xml',
  'utility-csv',
  'inverter-csv',
  'custom-csv',
])

function sanitizeImportedLoadTelemetry(raw: unknown): ImportedLoadTelemetry | null {
  if (!isObjectRecord(raw)) return null
  const sourceType: ImportedLoadSourceType = VALID_IMPORTED_SOURCE_TYPES.has(
    raw.sourceType as ImportedLoadSourceType,
  )
    ? (raw.sourceType as ImportedLoadSourceType)
    : 'utility-csv'

  if (!Array.isArray(raw.measuredMonths) || raw.measuredMonths.length !== MONTHS_PER_YEAR) {
    return null
  }
  const measuredMonths = raw.measuredMonths.map((v) => Boolean(v))
  if (!measuredMonths.some(Boolean)) return null

  if (!Array.isArray(raw.hourlyLoadKw8760) || raw.hourlyLoadKw8760.length !== HOURS_PER_YEAR) {
    return null
  }
  const hourlyLoadKw8760 = new Array<number>(HOURS_PER_YEAR)
  for (let i = 0; i < HOURS_PER_YEAR; i++) {
    const val = raw.hourlyLoadKw8760[i]
    if (!isFiniteNum(val) || val < 0) return null
    hourlyLoadKw8760[i] = Math.round(Math.min(500, val) * 1000) / 1000
  }

  let dayOfWeekByDay365: number[] | undefined
  if (Array.isArray(raw.dayOfWeekByDay365) && raw.dayOfWeekByDay365.length === 365) {
    const validDow = raw.dayOfWeekByDay365.every(
      (d) => isFiniteNum(d) && d >= 0 && d <= 6 && Math.round(d) === d,
    )
    if (validDow) {
      dayOfWeekByDay365 = raw.dayOfWeekByDay365.map((d) => Math.round(d as number))
    }
  }

  const measuredDaysByMonth =
    Array.isArray(raw.measuredDaysByMonth) && raw.measuredDaysByMonth.length === MONTHS_PER_YEAR
      ? raw.measuredDaysByMonth.map((v) => Math.round(clampNum(v, 0, 31, 0)))
      : measuredMonths.map((m) => (m ? 30 : 0))

  const monthlyMeasuredKwh: Array<number | null> =
    Array.isArray(raw.monthlyMeasuredKwh) && raw.monthlyMeasuredKwh.length === MONTHS_PER_YEAR
      ? raw.monthlyMeasuredKwh.map((v, idx) =>
          measuredMonths[idx] && isFiniteNum(v) && v >= 0 ? Math.round(v) : null,
        )
      : new Array<number | null>(MONTHS_PER_YEAR).fill(null)

  const sanitizeProfileArray = (arr: unknown): Array<number[] | null> => {
    if (!Array.isArray(arr) || arr.length !== MONTHS_PER_YEAR) {
      return new Array<number[] | null>(MONTHS_PER_YEAR).fill(null)
    }
    return arr.map((item, idx) => {
      if (!measuredMonths[idx] || !Array.isArray(item) || item.length !== HOURS_PER_DAY) {
        return null
      }
      if (!item.every((v) => isFiniteNum(v) && v >= 0)) return null
      return item.map((v) => Math.round(Math.min(500, v as number) * 1000) / 1000)
    })
  }

  const weekdayProfileByMonth = sanitizeProfileArray(raw.weekdayProfileByMonth)
  const weekendProfileByMonth = sanitizeProfileArray(raw.weekendProfileByMonth)

  const measuredPeakKwByMonth: Array<number | null> =
    Array.isArray(raw.measuredPeakKwByMonth) && raw.measuredPeakKwByMonth.length === MONTHS_PER_YEAR
      ? raw.measuredPeakKwByMonth.map((v, idx) =>
          measuredMonths[idx] && isFiniteNum(v) && v >= 0
            ? Math.round(Math.min(500, v) * 1000) / 1000
            : null,
        )
      : new Array<number | null>(MONTHS_PER_YEAR).fill(null)

  const burstRatio15MinByMonth =
    Array.isArray(raw.burstRatio15MinByMonth) &&
    raw.burstRatio15MinByMonth.length === MONTHS_PER_YEAR
      ? raw.burstRatio15MinByMonth.map((v) => Math.round(clampNum(v, 1.0, 2.2, 1.18) * 1000) / 1000)
      : new Array<number>(MONTHS_PER_YEAR).fill(1.18)

  const burstRatio30MinByMonth =
    Array.isArray(raw.burstRatio30MinByMonth) &&
    raw.burstRatio30MinByMonth.length === MONTHS_PER_YEAR
      ? raw.burstRatio30MinByMonth.map((v) => Math.round(clampNum(v, 1.0, 1.8, 1.08) * 1000) / 1000)
      : new Array<number>(MONTHS_PER_YEAR).fill(1.08)

  const fileNames = Array.isArray(raw.fileNames)
    ? raw.fileNames.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 48)
    : ['imported-interval-data']

  return {
    sourceType,
    sourceLabel:
      typeof raw.sourceLabel === 'string' && raw.sourceLabel.trim()
        ? raw.sourceLabel.trim().slice(0, 80)
        : 'Imported Interval Data',
    fileNames: fileNames.length > 0 ? fileNames : ['imported-interval-data'],
    intervalMinutes: Math.round(clampNum(raw.intervalMinutes, 1, 60, 60)),
    readingCount: Math.round(clampNum(raw.readingCount, 0, 2_000_000, 0)),
    dateRangeStartIso:
      typeof raw.dateRangeStartIso === 'string' && raw.dateRangeStartIso.length >= 8
        ? raw.dateRangeStartIso.slice(0, 10)
        : '2026-01-01',
    dateRangeEndIso:
      typeof raw.dateRangeEndIso === 'string' && raw.dateRangeEndIso.length >= 8
        ? raw.dateRangeEndIso.slice(0, 10)
        : '2026-12-31',
    measuredMonths,
    measuredDaysByMonth,
    monthlyMeasuredKwh,
    hourlyLoadKw8760,
    ...(dayOfWeekByDay365 ? { dayOfWeekByDay365 } : {}),
    weekdayProfileByMonth,
    weekendProfileByMonth,
    measuredPeakKwByMonth,
    burstRatio15MinByMonth,
    burstRatio30MinByMonth,
    overnightBaseloadKw: Math.round(clampNum(raw.overnightBaseloadKw, 0.15, 10.0, 0.5) * 1000) / 1000,
    hasSolarExportsDetected: Boolean(raw.hasSolarExportsDetected),
    clampedExportIntervals: Math.round(clampNum(raw.clampedExportIntervals, 0, 2_000_000, 0)),
    exportedKwhDetected: Math.round(clampNum(raw.exportedKwhDetected, 0, 1_000_000, 0) * 10) / 10,
  }
}

function sanitizeMonthlyOverridesByMonth(raw: unknown): Array<number | null> | null {
  if (!Array.isArray(raw) || raw.length !== MONTHS_PER_YEAR) return null
  const out = raw.map((v) => (isFiniteNum(v) && v >= 0 ? Math.round(v) : null))
  return out.some((v) => v !== null) ? out : null
}

function parseCustomClimate(raw: unknown): MonthlyClimateData[] | null {
  if (!Array.isArray(raw) || raw.length !== MONTHS_PER_YEAR) return null
  const out: MonthlyClimateData[] = []
  for (let i = 0; i < MONTHS_PER_YEAR; i++) {
    const item = raw[i]
    if (!isObjectRecord(item) || typeof item.monthName !== 'string') return null
    if (!isFiniteNum(item.cloudCoverPct) || !isFiniteNum(item.avgTempC)) return null
    out.push({
      month: i,
      monthName: item.monthName,
      cloudCoverPct: Math.round(clampNum(item.cloudCoverPct, 0, 100, 25)),
      avgTempC: clampNum(item.avgTempC, -50, 60, 10),
      avgHighTempC: isFiniteNum(item.avgHighTempC)
        ? clampNum(item.avgHighTempC, -45, 65, item.avgTempC + 7.5)
        : undefined,
      avgLowTempC: isFiniteNum(item.avgLowTempC)
        ? clampNum(item.avgLowTempC, -60, 55, item.avgTempC - 7.5)
        : undefined,
      avgWindMs: isFiniteNum(item.avgWindMs) ? clampNum(item.avgWindMs, 0, 30, 2.5) : undefined,
      avgRelativeHumidityPct: isFiniteNum(item.avgRelativeHumidityPct)
        ? Math.round(clampNum(item.avgRelativeHumidityPct, 0, 100, 50))
        : undefined,
      snowfallCm: isFiniteNum(item.snowfallCm) ? clampNum(item.snowfallCm, 0, 500, 0) : undefined,
      source:
        item.source === 'custom' || item.source === 'open-meteo'
          ? item.source
          : 'regional-default',
    })
  }
  return out
}

function isObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isValidLatLng(v: unknown): v is LatLng {
  if (!isObjectRecord(v)) return false
  return (
    isFiniteNum(v.lat) &&
    isFiniteNum(v.lng) &&
    v.lat >= -90 &&
    v.lat <= 90 &&
    v.lng >= -180 &&
    v.lng <= 180
  )
}

function isValidRoofPlane(v: unknown): v is RoofPlane {
  if (!isObjectRecord(v)) return false
  if (typeof v.id !== 'string' || typeof v.name !== 'string') return false
  if (!Array.isArray(v.points) || v.points.length < 3 || !v.points.every(isValidLatLng)) return false
  if (!isFiniteNum(v.tiltDeg) || !isFiniteNum(v.azimuthDeg) || !isFiniteNum(v.setbackM)) {
    return false
  }
  if (!isObjectRecord(v.shade)) return false
  if (
    !isFiniteNum(v.shade.overallPct) ||
    !isFiniteNum(v.shade.morningEastPct) ||
    !isFiniteNum(v.shade.middaySouthPct) ||
    !isFiniteNum(v.shade.afternoonWestPct)
  ) {
    return false
  }
  return typeof v.color === 'string' && typeof v.enabled === 'boolean'
}

export function serializeSession(
  session: Omit<PersistedSessionV1, 'schemaVersion' | 'savedAtIso'>,
  compact = false,
): string {
  const payload: PersistedSessionV1 = {
    schemaVersion: 1,
    savedAtIso: new Date().toISOString(),
    ...session,
  }
  return compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2)
}

/**
 * Safely parses and validates an exported JSON session file or `localStorage` payload.
 * Returns `null` if the payload is malformed or incompatible.
 */
export function parseSessionJson(raw: string): PersistedSessionV1 | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isObjectRecord(parsed)) return null
    if (parsed.schemaVersion !== 1) return null
    if (!isValidLatLng(parsed.location)) return null
    if (!Array.isArray(parsed.planes) || !parsed.planes.every(isValidRoofPlane)) return null
    if (
      !Array.isArray(parsed.monthlyUsageKwh) ||
      parsed.monthlyUsageKwh.length !== 12 ||
      !parsed.monthlyUsageKwh.every((n) => isFiniteNum(n) && n >= 0)
    ) {
      return null
    }
    if (!isObjectRecord(parsed.householdProfile)) return null
    if (!isObjectRecord(parsed.panelSpec) || !isFiniteNum(parsed.panelSpec.wattageW)) return null
    if (!isObjectRecord(parsed.batterySpec) || !isFiniteNum(parsed.batterySpec.usableCapacityKwh)) {
      return null
    }

    return {
      schemaVersion: 1,
      savedAtIso:
        typeof parsed.savedAtIso === 'string' ? parsed.savedAtIso : new Date().toISOString(),
      location: { lat: parsed.location.lat, lng: parsed.location.lng },
      addressLabel: typeof parsed.addressLabel === 'string' ? parsed.addressLabel : '',
      elevationM: isFiniteNum(parsed.elevationM) ? parsed.elevationM : 500,
      planes: parsed.planes,
      activeProviderId:
        typeof parsed.activeProviderId === 'string' ? parsed.activeProviderId : '',
      userManuallyPickedProvider: Boolean(parsed.userManuallyPickedProvider),
      currentRatePlanId:
        typeof parsed.currentRatePlanId === 'string' ? parsed.currentRatePlanId : '',
      gridConnectionMode:
        parsed.gridConnectionMode === 'net-billing' ||
        parsed.gridConnectionMode === 'zero-export' ||
        parsed.gridConnectionMode === 'off-grid'
          ? parsed.gridConnectionMode
          : 'grid-tied',
      householdProfile: (() => {
        const rawHp = parsed.householdProfile
        const evVehicles = sanitizeEvVehicles(rawHp.evVehicles)
        const hasExplicitBackupMode =
          rawHp.batteryBackupMode === 'hours' || rawHp.batteryBackupMode === 'kwh'
        const merged: HouseholdProfile = {
          ...DEFAULT_HOUSEHOLD_PROFILE,
          ...(rawHp as Partial<HouseholdProfile>),
          homeEnvelope: VALID_HOME_ENVELOPES.has(rawHp.homeEnvelope as HomeEnvelopeEfficiency)
            ? (rawHp.homeEnvelope as HomeEnvelopeEfficiency)
            : 'average',
          wholeHouseHumidifier:
            rawHp.wholeHouseHumidifier === 'evaporative' || rawHp.wholeHouseHumidifier === 'steam'
              ? rawHp.wholeHouseHumidifier
              : 'none',
          hasWholeHouseDehumidifier: Boolean(rawHp.hasWholeHouseDehumidifier),
          batteryBackupMode: hasExplicitBackupMode
            ? (rawHp.batteryBackupMode as 'hours' | 'kwh')
            : rawHp.wantsBatteryBackup === true && isFiniteNum(rawHp.batteryReservePct)
              ? undefined
              : DEFAULT_HOUSEHOLD_PROFILE.batteryBackupMode,
          batteryBackupHours: isFiniteNum(rawHp.batteryBackupHours)
            ? Math.round(
                clampNum(
                  rawHp.batteryBackupHours,
                  MIN_BATTERY_BACKUP_HOURS,
                  MAX_BATTERY_BACKUP_HOURS,
                  DEFAULT_BATTERY_BACKUP_HOURS,
                ) * 2,
              ) / 2
            : DEFAULT_HOUSEHOLD_PROFILE.batteryBackupHours,
          batteryBackupKwh: isFiniteNum(rawHp.batteryBackupKwh)
            ? Math.round(
                clampNum(
                  rawHp.batteryBackupKwh,
                  MIN_BATTERY_BACKUP_KWH,
                  MAX_BATTERY_BACKUP_KWH,
                  DEFAULT_BATTERY_BACKUP_KWH,
                ) * 10,
              ) / 10
            : DEFAULT_HOUSEHOLD_PROFILE.batteryBackupKwh,
          batteryReservePct: isFiniteNum(rawHp.batteryReservePct)
            ? Math.round(
                clampNum(
                  rawHp.batteryReservePct,
                  0,
                  MAX_USER_RESERVE_PCT,
                  DEFAULT_BATTERY_RESERVE_PCT,
                ),
              )
            : DEFAULT_HOUSEHOLD_PROFILE.batteryReservePct,
        }
        if (evVehicles !== undefined) {
          merged.evVehicles = evVehicles
          merged.evCount = evVehicles.length
          merged.evCharging = evVehicles[0]?.schedule ?? 'none'
        } else {
          delete merged.evVehicles
        }
        return merged
      })(),
      importedLoad: sanitizeImportedLoadTelemetry(parsed.importedLoad),
      monthlyUsageKwh: parsed.monthlyUsageKwh.map((v) => Math.round(v)),
      usageCustomized: Boolean(parsed.usageCustomized),
      customMonthlyOverridesByMonth: sanitizeMonthlyOverridesByMonth(
        parsed.customMonthlyOverridesByMonth,
      ),
      customClimate: parseCustomClimate(parsed.customClimate),
      panelSpec: sanitizePanelSpec(parsed.panelSpec),
      batterySpec: sanitizeBatterySpec(parsed.batterySpec),
      taxCreditPct: isFiniteNum(parsed.taxCreditPct)
        ? Math.max(0, Math.min(MAX_TAX_CREDIT_PCT, parsed.taxCreditPct))
        : DEFAULT_TAX_CREDIT_PCT,
      solarFlatRebateUsd: isFiniteNum(parsed.solarFlatRebateUsd)
        ? Math.max(0, parsed.solarFlatRebateUsd)
        : 0,
      batteryFlatRebateUsd: isFiniteNum(parsed.batteryFlatRebateUsd)
        ? Math.max(0, parsed.batteryFlatRebateUsd)
        : 0,
      annualBatteryVppCreditUsd: isFiniteNum(parsed.annualBatteryVppCreditUsd)
        ? Math.max(0, Math.min(MAX_ANNUAL_VPP_CREDIT_USD, parsed.annualBatteryVppCreditUsd))
        : 0,
      utilityEscalationPct: isFiniteNum(parsed.utilityEscalationPct)
        ? Math.max(
            MIN_UTILITY_ESCALATION_PCT,
            Math.min(MAX_UTILITY_ESCALATION_PCT, parsed.utilityEscalationPct),
          )
        : DEFAULT_UTILITY_ESCALATION_PCT,
      financingOptions: sanitizeFinancingOptions(parsed.financingOptions),
      overridePanelCount:
        parsed.overridePanelCount === null
          ? null
          : isFiniteNum(parsed.overridePanelCount)
            ? Math.max(0, Math.round(parsed.overridePanelCount))
            : null,
      overrideBatteryUnits:
        parsed.overrideBatteryUnits === null
          ? null
          : isFiniteNum(parsed.overrideBatteryUnits)
            ? Math.max(0, Math.round(parsed.overrideBatteryUnits))
            : null,
      overrideRatePlanId:
        typeof parsed.overrideRatePlanId === 'string' ? parsed.overrideRatePlanId : null,
    }
  } catch {
    return null
  }
}

export function loadSessionFromLocalStorage(): PersistedSessionV1 | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    return parseSessionJson(raw)
  } catch {
    return null
  }
}

export function saveSessionToLocalStorage(
  session: Omit<PersistedSessionV1, 'schemaVersion' | 'savedAtIso'>,
): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false
    window.localStorage.setItem(SESSION_STORAGE_KEY, serializeSession(session, true))
    return true
  } catch {
    return false
  }
}

export function clearSessionFromLocalStorage(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // ignore storage errors in private browsing modes
  }
}
