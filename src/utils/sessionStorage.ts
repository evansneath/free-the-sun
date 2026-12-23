import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../data/equipment'
import { DEFAULT_HOUSEHOLD_PROFILE, getDefaultEvStartHour } from '../engine/loadProfile'
import { DEFAULT_FINANCING_OPTIONS } from '../engine/recommender'
import type {
  BatterySpec,
  EvVehicleClass,
  EvVehicleProfile,
  FinancingOptions,
  GridConnectionMode,
  HouseholdProfile,
  LatLng,
  MonthlyClimateData,
  RoofPlane,
  SolarPanelSpec,
} from '../types/models'

export const SESSION_STORAGE_KEY = 'free-the-sun:session:v1'
export const CACHE_PREF_STORAGE_KEY = 'free-the-sun:cache-enabled:v1'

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
  monthlyUsageKwh: number[]
  usageCustomized: boolean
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
  }
}

const VALID_EV_CLASSES = new Set<EvVehicleClass>(['sedan', 'suv', 'truck', 'phev', 'custom'])

function sanitizeEvVehicles(raw: unknown): EvVehicleProfile[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: EvVehicleProfile[] = []
  for (let i = 0; i < Math.min(6, raw.length); i++) {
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
      commuteMilesPerDay: Math.round(clampNum(item.commuteMilesPerDay, 0, 1000, 30)),
      commuteDaysPerWeek: Math.round(clampNum(item.commuteDaysPerWeek, 0, 7, 5)),
      extraMilesPerWeek: Math.round(clampNum(item.extraMilesPerWeek, 0, 5000, 60)),
      efficiencyMiPerKwh: Math.round(clampNum(item.efficiencyMiPerKwh, 1.2, 6.0, 3.3) * 10) / 10,
      homeChargingSharePct: Math.round(clampNum(item.homeChargingSharePct, 10, 100, 90)),
      chargingOverheadPct: Math.round(clampNum(item.chargingOverheadPct, 0, 40, 12)),
      chargerPowerKw: Math.round(clampNum(item.chargerPowerKw, 1.0, 19.2, 7.2) * 10) / 10,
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

function parseCustomClimate(raw: unknown): MonthlyClimateData[] | null {
  if (!Array.isArray(raw) || raw.length !== 12) return null
  const out: MonthlyClimateData[] = []
  for (let i = 0; i < 12; i++) {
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

export function serializeSession(session: Omit<PersistedSessionV1, 'schemaVersion' | 'savedAtIso'>): string {
  const payload: PersistedSessionV1 = {
    schemaVersion: 1,
    savedAtIso: new Date().toISOString(),
    ...session,
  }
  return JSON.stringify(payload, null, 2)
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
            ? Math.round(clampNum(rawHp.batteryBackupHours, 1, 1000, 8) * 2) / 2
            : DEFAULT_HOUSEHOLD_PROFILE.batteryBackupHours,
          batteryBackupKwh: isFiniteNum(rawHp.batteryBackupKwh)
            ? Math.round(clampNum(rawHp.batteryBackupKwh, 0.5, 5000, 5) * 10) / 10
            : DEFAULT_HOUSEHOLD_PROFILE.batteryBackupKwh,
          batteryReservePct: isFiniteNum(rawHp.batteryReservePct)
            ? Math.round(clampNum(rawHp.batteryReservePct, 0, 80, 20))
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
      monthlyUsageKwh: parsed.monthlyUsageKwh.map((v) => Math.round(v)),
      usageCustomized: Boolean(parsed.usageCustomized),
      customClimate: parseCustomClimate(parsed.customClimate),
      panelSpec: sanitizePanelSpec(parsed.panelSpec),
      batterySpec: sanitizeBatterySpec(parsed.batterySpec),
      taxCreditPct: isFiniteNum(parsed.taxCreditPct)
        ? Math.max(0, Math.min(60, parsed.taxCreditPct))
        : 0,
      solarFlatRebateUsd: isFiniteNum(parsed.solarFlatRebateUsd)
        ? Math.max(0, parsed.solarFlatRebateUsd)
        : 0,
      batteryFlatRebateUsd: isFiniteNum(parsed.batteryFlatRebateUsd)
        ? Math.max(0, parsed.batteryFlatRebateUsd)
        : 0,
      annualBatteryVppCreditUsd: isFiniteNum(parsed.annualBatteryVppCreditUsd)
        ? Math.max(0, Math.min(50000, parsed.annualBatteryVppCreditUsd))
        : 0,
      utilityEscalationPct: isFiniteNum(parsed.utilityEscalationPct)
        ? Math.max(0, Math.min(12, parsed.utilityEscalationPct))
        : 2.5,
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
    window.localStorage.setItem(SESSION_STORAGE_KEY, serializeSession(session))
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
