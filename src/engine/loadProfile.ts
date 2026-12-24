import {
  DAYS_PER_YEAR,
  DEFAULT_BATTERY_BACKUP_HOURS,
  DEFAULT_BATTERY_BACKUP_KWH,
  DEFAULT_BATTERY_RESERVE_PCT,
  EV_DEFAULTS,
  HOURS_PER_DAY,
  MAX_USER_RESERVE_PCT,
  MONTHS_PER_YEAR,
} from '../config/constants'
import { DAYS_IN_MONTH } from '../data/climate'
import type {
  BatteryBackupBufferMode,
  EvChargingSchedule,
  EvVehicleClass,
  EvVehicleProfile,
  HouseholdProfile,
  MonthlyClimateData,
} from '../types/models'

export const EV_VEHICLE_PRESETS: Array<{
  vehicleClass: Exclude<EvVehicleClass, 'custom'>
  label: string
  examples: string
  efficiencyMiPerKwh: number
  defaultCommuteMiles: number
  defaultExtraMilesPerWeek: number
  defaultChargerKw: number
}> = [
  {
    vehicleClass: 'sedan',
    label: 'Sedan / Compact',
    examples: 'Model 3, Ioniq 6, Bolt, Leaf',
    efficiencyMiPerKwh: 3.8,
    defaultCommuteMiles: 30,
    defaultExtraMilesPerWeek: 60,
    defaultChargerKw: 7.2,
  },
  {
    vehicleClass: 'suv',
    label: 'Crossover / SUV',
    examples: 'Model Y, Ioniq 5, ID.4, Mach-E',
    efficiencyMiPerKwh: 3.3,
    defaultCommuteMiles: 30,
    defaultExtraMilesPerWeek: 60,
    defaultChargerKw: 7.2,
  },
  {
    vehicleClass: 'truck',
    label: 'Large SUV / Pickup',
    examples: 'Rivian R1S/R1T, F-150 Lightning, EV9',
    efficiencyMiPerKwh: 2.2,
    defaultCommuteMiles: 30,
    defaultExtraMilesPerWeek: 60,
    defaultChargerKw: 9.6,
  },
  {
    vehicleClass: 'phev',
    label: 'Plug-In Hybrid (PHEV)',
    examples: 'RAV4 Prime, Wrangler 4xe, Prius Prime',
    efficiencyMiPerKwh: 2.7,
    defaultCommuteMiles: 24,
    defaultExtraMilesPerWeek: 35,
    defaultChargerKw: 3.6,
  },
]

export const EV_CHARGER_PRESETS: Array<{
  label: string
  detail: string
  kw: number
}> = [
  { label: '1.4 kW', detail: 'Level 1 (120V/12A)', kw: 1.4 },
  { label: '3.8 kW', detail: 'L2 16A (demand-friendly)', kw: 3.8 },
  { label: '7.2 kW', detail: 'L2 32A (standard)', kw: 7.2 },
  { label: '9.6 kW', detail: 'L2 40A', kw: 9.6 },
  { label: '11.5 kW', detail: 'L2 48A (fast home)', kw: 11.5 },
]

export function getDefaultEvStartHour(schedule: Exclude<EvChargingSchedule, 'none'>): number {
  if (schedule === 'midday-solar') return 10
  if (schedule === 'evening-peak') return 17
  return 23
}

export function inferEvScheduleFromStartHour(startHour: number): Exclude<EvChargingSchedule, 'none'> {
  const h = ((Math.round(startHour) % 24) + 24) % 24
  if (h >= 9 && h <= 14) return 'midday-solar'
  if (h >= 15 && h <= 20) return 'evening-peak'
  return 'overnight'
}

export function createDefaultEvVehicle(
  index = 1,
  schedule: EvChargingSchedule = 'overnight',
  vehicleClass: Exclude<EvVehicleClass, 'custom'> = 'suv',
): EvVehicleProfile {
  const effectiveSchedule: Exclude<EvChargingSchedule, 'none'> =
    schedule === 'none' ? 'overnight' : schedule
  const preset =
    EV_VEHICLE_PRESETS.find((p) => p.vehicleClass === vehicleClass) ?? EV_VEHICLE_PRESETS[1]
  return {
    id: `ev-${index}`,
    name: `EV ${index} (${preset.label})`,
    vehicleClass,
    commuteMilesPerDay: preset.defaultCommuteMiles,
    commuteDaysPerWeek: EV_DEFAULTS.commuteDaysPerWeek,
    extraMilesPerWeek: preset.defaultExtraMilesPerWeek,
    efficiencyMiPerKwh: preset.efficiencyMiPerKwh,
    homeChargingSharePct: EV_DEFAULTS.homeChargingSharePct,
    chargingOverheadPct: EV_DEFAULTS.chargingOverheadPct,
    chargerPowerKw: preset.defaultChargerKw,
    schedule: effectiveSchedule,
    startHour: getDefaultEvStartHour(effectiveSchedule),
  }
}

/**
 * Returns the active list of configured EVs for a HouseholdProfile.
 * Backwards-compatible with profiles/tests that only set `evCount` and `evCharging`
 * without an explicit `evVehicles` array.
 */
export function getEffectiveEvVehicles(profile: HouseholdProfile): EvVehicleProfile[] {
  const count = Math.max(0, Math.round(profile.evCount))
  if (count <= 0) return []

  if (profile.evVehicles && profile.evVehicles.length === count) {
    return profile.evVehicles
  }

  const base = profile.evVehicles ? profile.evVehicles.slice(0, count) : []
  while (base.length < count) {
    base.push(createDefaultEvVehicle(base.length + 1, profile.evCharging))
  }
  return base
}

/**
 * Cold-weather EV efficiency penalty multiplier based on monthly mean ambient temperature.
 * Accounts for cabin heating, cold battery conditioning, and denser winter air (+0% at >=12°C up to +24% below -4°C).
 */
export function getEvColdWeatherMultiplier(avgTempC: number): number {
  if (avgTempC >= 12) return 1.0
  return 1 + Math.min(0.24, (12 - avgTempC) * 0.015)
}

function getSeasonalEvColdMultiplierFallback(month: number): number {
  if (month <= 1 || month === 11) return 1.18
  if (month === 2 || month === 10) return 1.1
  if (month === 3 || month === 9) return 1.05
  return 1.0
}

export interface EvEnergySummary {
  weeklyMiles: number
  annualMiles: number
  avgDailyMiles: number
  /** Typical commute-day wall kWh needed at baseline warm temperatures */
  weekdayHomeKwh: number
  /** Typical weekend-day wall kWh needed at baseline warm temperatures */
  weekendHomeKwh: number
  /** Daily average wall kWh at baseline warm temperatures */
  avgDailyHomeKwh: number
  /** Typical commute-day charging duration (hours) at configured charger kW */
  weekdayChargeHours: number
  /** Estimated annual home electricity draw (kWh/yr) using provided monthly climate (or mild baseline) */
  annualHomeKwh: number
}

export function computeEvEnergySummary(
  ev: EvVehicleProfile,
  climate?: MonthlyClimateData[],
): EvEnergySummary {
  const commuteDays = Math.max(0, Math.min(7, ev.commuteDaysPerWeek))
  const commuteMi = Math.max(0, ev.commuteMilesPerDay)
  const extraMi = Math.max(0, ev.extraMilesPerWeek)
  const eff = Math.max(1.2, ev.efficiencyMiPerKwh)
  const homeFrac = Math.max(0, Math.min(1, ev.homeChargingSharePct / 100))
  const overheadMult = 1 + Math.max(0, ev.chargingOverheadPct / 100)
  const baseKwhPerMile = (homeFrac * overheadMult) / eff

  const weeklyMiles = commuteMi * commuteDays + extraMi
  const annualMiles = Math.round((weeklyMiles * 365) / 7)
  const avgDailyMiles = weeklyMiles / 7

  const weekdayCommuteDays = Math.min(5, commuteDays)
  const weekendCommuteDays = Math.max(0, commuteDays - 5)
  const weekdayMilesTotal = weekdayCommuteDays * commuteMi + extraMi * 0.4
  const weekendMilesTotal = weekendCommuteDays * commuteMi + extraMi * 0.6

  const weekdayHomeKwh = (weekdayMilesTotal / 5) * baseKwhPerMile
  const weekendHomeKwh = (weekendMilesTotal / 2) * baseKwhPerMile
  const avgDailyHomeKwh = avgDailyMiles * baseKwhPerMile
  const chargerKw = Math.max(1.0, ev.chargerPowerKw)
  const weekdayChargeHours = weekdayHomeKwh / chargerKw

  let annualHomeKwh = 0
  for (let m = 0; m < 12; m++) {
    const winterMult = climate?.[m]
      ? getEvColdWeatherMultiplier(climate[m].avgTempC)
      : getSeasonalEvColdMultiplierFallback(m)
    annualHomeKwh += avgDailyHomeKwh * DAYS_IN_MONTH[m] * winterMult
  }

  return {
    weeklyMiles,
    annualMiles,
    avgDailyMiles,
    weekdayHomeKwh,
    weekendHomeKwh,
    avgDailyHomeKwh,
    weekdayChargeHours,
    annualHomeKwh: Math.round(annualHomeKwh),
  }
}

/**
 * Computes exact 24-hour EV charging kW curves (weekday & weekend) for all configured EVs in a given month.
 * Places each EV's exact required daily wall energy starting at `ev.startHour` at its physical `ev.chargerPowerKw`
 * so L1 vs L2 power, commute miles, and staggered start hours directly impact TOU and demand billing.
 */
export function buildHourlyEvChargingKw(
  profile: HouseholdProfile,
  month: number,
  avgTempC?: number,
): {
  weekdayEvKw: number[]
  sundayEvKw: number[]
  avgDailyEvKwh: number
  hasEveningPeakCharging: boolean
} {
  const vehicles = getEffectiveEvVehicles(profile)
  const weekdayEvKw = new Array<number>(24).fill(0)
  const sundayEvKw = new Array<number>(24).fill(0)

  if (vehicles.length === 0) {
    return { weekdayEvKw, sundayEvKw, avgDailyEvKwh: 0, hasEveningPeakCharging: false }
  }

  const winterMult =
    avgTempC !== undefined
      ? getEvColdWeatherMultiplier(avgTempC)
      : getSeasonalEvColdMultiplierFallback(month)

  let avgDailyEvKwh = 0
  let hasEveningPeakCharging = false

  const placeChargingSession = (target: number[], dailyKwh: number, startHour: number, powerKw: number) => {
    if (dailyKwh <= 0.001) return
    const pKw = Math.max(1.0, powerKw)
    const startH = ((Math.round(startHour) % 24) + 24) % 24
    let remaining = dailyKwh
    for (let offset = 0; offset < 24 && remaining > 0.0001; offset++) {
      const h = (startH + offset) % 24
      const draw = Math.min(pKw, remaining)
      target[h] += draw
      remaining -= draw
    }
    // If daily kWh exceeds 24h at chargerPowerKw (extreme commute on L1), distribute any overflow evenly
    if (remaining > 0.0001) {
      const extraPerHr = remaining / 24
      for (let h = 0; h < 24; h++) target[h] += extraPerHr
    }
  }

  for (const ev of vehicles) {
    const summary = computeEvEnergySummary(ev)
    const wdKwh = summary.weekdayHomeKwh * winterMult
    const wkndKwh = summary.weekendHomeKwh * winterMult
    avgDailyEvKwh += summary.avgDailyHomeKwh * winterMult

    placeChargingSession(weekdayEvKw, wdKwh, ev.startHour, ev.chargerPowerKw)
    placeChargingSession(sundayEvKw, wkndKwh, ev.startHour, ev.chargerPowerKw)
  }

  for (let h = 16; h < 21; h++) {
    if (weekdayEvKw[h] > 0.25) {
      hasEveningPeakCharging = true
      break
    }
  }

  return { weekdayEvKw, sundayEvKw, avgDailyEvKwh, hasEveningPeakCharging }
}

export const DEFAULT_HOUSEHOLD_PROFILE: HouseholdProfile = {
  homeSizeSqFt: 2000,
  householdSize: 3,
  occupancy: 'away-daytime',
  heating: 'gas-propane',
  heatingUnits: 1,
  cooling: 'central-ac',
  coolingUnits: 1,
  waterHeater: 'gas-propane',
  waterHeaterUnits: 1,
  evCount: 0,
  evCharging: 'none',
  electricCookingEvening: false,
  hasHotTubOrSpa: false,
  hasSauna: false,
  hasSteamShower: false,
  hasWellPump: false,
  wholeHouseHumidifier: 'none',
  hasWholeHouseDehumidifier: false,
  shiftsFlexibleAppliances: false,
  wantsBatteryBackup: false,
  batteryBackupMode: 'hours',
  batteryBackupHours: DEFAULT_BATTERY_BACKUP_HOURS,
  batteryBackupKwh: DEFAULT_BATTERY_BACKUP_KWH,
  batteryReservePct: DEFAULT_BATTERY_RESERVE_PCT,
}

/**
 * Estimates the household's average essential ("load-shed") power draw (kW) during a grid outage.
 * Strips out discretionary heavy loads (EV charging, hot tub/spa, sauna, steam shower, steam humidifier)
 * and scales remaining household usage by a realistic 55% essential-circuits load-shed factor,
 * with small allowances for critical electric well pumps and minimal freeze-protection heating.
 */
export function estimateEssentialBackupLoadKw(
  profile: HouseholdProfile,
  monthlyUsageKwh?: number[],
): number {
  const annualKwh =
    monthlyUsageKwh && monthlyUsageKwh.length === MONTHS_PER_YEAR
      ? monthlyUsageKwh.reduce((s, v) => s + Math.max(0, v), 0)
      : Math.max(3650, (profile.homeSizeSqFt / 2000) * 9500)
  const avgDailyKwh = Math.max(2, annualKwh / DAYS_PER_YEAR)

  // Subtract discretionary loads typically shed during a grid outage
  const evVehicles = getEffectiveEvVehicles(profile)
  let evDailyKwh = 0
  for (const ev of evVehicles) {
    evDailyKwh += computeEvEnergySummary(ev).avgDailyHomeKwh
  }

  let discretionaryDailyKwh = evDailyKwh
  if (profile.hasHotTubOrSpa) discretionaryDailyKwh += 7.5
  if (profile.hasSauna) discretionaryDailyKwh += 4.2
  if (profile.hasSteamShower) discretionaryDailyKwh += 2.8
  if (profile.wholeHouseHumidifier === 'steam') discretionaryDailyKwh += 3.0

  const nonDiscretionaryDailyKwh = Math.max(
    Math.min(avgDailyKwh, 6),
    avgDailyKwh - discretionaryDailyKwh,
  )

  // Essential circuits (fridge/freezer, lights, Wi-Fi/electronics, furnace blower, light water/HVAC)
  let essentialKw = (nonDiscretionaryDailyKwh * 0.55) / HOURS_PER_DAY
  if (profile.hasWellPump) essentialKw += 0.08
  if (profile.heating === 'electric-heat-pump' || profile.heating === 'electric-resistance') {
    essentialKw += 0.15
  }

  const maxSensibleKw = Math.max(0.3, avgDailyKwh / HOURS_PER_DAY)
  const clamped = Math.max(0.25, Math.min(maxSensibleKw, essentialKw))
  return Math.round(clamped * 100) / 100
}

export interface ResolvedBatteryBackupReserve {
  enabled: boolean
  mode: BatteryBackupBufferMode
  /** Estimated essential (load-shed) average household power during an outage (kW) */
  essentialLoadKw: number
  /** Target reserve energy requested by user (kWh), 0 when backup disabled */
  targetReserveKwh: number
  /** Effective reserve energy held in the installed battery bank (kWh), capped at 80% of bank capacity */
  effectiveReserveKwh: number
  /** Effective reserve percentage (0–80%) of total battery bank capacity */
  effectiveReservePct: number
  /** Estimated outage hours covered by `effectiveReserveKwh` at `essentialLoadKw` */
  effectiveBackupHours: number
  /** True when requested targetReserveKwh exceeds 80% of the active battery bank capacity */
  exceedsBatteryCapacity: boolean
  /** Human-readable summary (e.g. "8 hrs (~4.9 kWh)" or "5.0 kWh (~8.2 hrs)") */
  summaryLabel: string
}

/**
 * Resolves the homeowner's outage backup preference (load-shed hours, fixed kWh buffer, or
 * legacy percentage fallback) into concrete kWh and battery-bank SoC reserve % values.
 */
export function resolveBatteryBackupReserve(params: {
  householdProfile: HouseholdProfile
  monthlyUsageKwh?: number[]
  totalBatteryCapacityKwh: number
}): ResolvedBatteryBackupReserve {
  const { householdProfile, monthlyUsageKwh, totalBatteryCapacityKwh } = params
  const essentialLoadKw = estimateEssentialBackupLoadKw(householdProfile, monthlyUsageKwh)
  const capKwh = Math.max(0, totalBatteryCapacityKwh)
  const mode: BatteryBackupBufferMode =
    householdProfile.batteryBackupMode === 'kwh' ? 'kwh' : 'hours'

  if (!householdProfile.wantsBatteryBackup) {
    return {
      enabled: false,
      mode,
      essentialLoadKw,
      targetReserveKwh: 0,
      effectiveReserveKwh: 0,
      effectiveReservePct: 0,
      effectiveBackupHours: 0,
      exceedsBatteryCapacity: false,
      summaryLabel: 'No backup reserve',
    }
  }

  let targetReserveKwh: number
  if (
    householdProfile.batteryBackupMode === 'kwh' &&
    typeof householdProfile.batteryBackupKwh === 'number' &&
    Number.isFinite(householdProfile.batteryBackupKwh)
  ) {
    targetReserveKwh = Math.max(0, householdProfile.batteryBackupKwh)
  } else if (
    householdProfile.batteryBackupMode === 'hours' &&
    typeof householdProfile.batteryBackupHours === 'number' &&
    Number.isFinite(householdProfile.batteryBackupHours)
  ) {
    targetReserveKwh = Math.max(0, householdProfile.batteryBackupHours) * essentialLoadKw
  } else {
    // Legacy compatibility: profiles/tests that only set wantsBatteryBackup + batteryReservePct
    const legacyPct = Math.max(
      0,
      Math.min(MAX_USER_RESERVE_PCT, householdProfile.batteryReservePct ?? DEFAULT_BATTERY_RESERVE_PCT),
    )
    targetReserveKwh = (capKwh * legacyPct) / 100
  }

  const maxAllowedReserveKwh = capKwh * (MAX_USER_RESERVE_PCT / 100)
  const exceedsBatteryCapacity = capKwh > 0 ? targetReserveKwh > maxAllowedReserveKwh + 0.05 : targetReserveKwh > 0
  const effectiveReserveKwh =
    capKwh > 0 ? Math.min(targetReserveKwh, maxAllowedReserveKwh) : 0
  const effectiveReservePct =
    capKwh > 0 ? Math.round((effectiveReserveKwh / capKwh) * 1000) / 10 : 0
  const effectiveBackupHours =
    essentialLoadKw > 0 ? Math.round((effectiveReserveKwh / essentialLoadKw) * 10) / 10 : 0

  const roundedTargetKwh = Math.round(targetReserveKwh * 10) / 10
  let summaryLabel: string
  if (householdProfile.batteryBackupMode === 'kwh') {
    const hrsForTarget = essentialLoadKw > 0 ? Math.round((targetReserveKwh / essentialLoadKw) * 10) / 10 : 0
    summaryLabel = `${roundedTargetKwh.toFixed(1)} kWh buffer (~${hrsForTarget} hrs load-shed)`
  } else if (householdProfile.batteryBackupMode === 'hours') {
    const hrs = Math.round((householdProfile.batteryBackupHours ?? 8) * 10) / 10
    summaryLabel = `${hrs} hrs load-shed (~${roundedTargetKwh.toFixed(1)} kWh)`
  } else {
    summaryLabel = `${Math.round(effectiveReservePct)}% reserve (~${effectiveReserveKwh.toFixed(1)} kWh)`
  }

  return {
    enabled: true,
    mode,
    essentialLoadKw,
    targetReserveKwh: roundedTargetKwh,
    effectiveReserveKwh: Math.round(effectiveReserveKwh * 10) / 10,
    effectiveReservePct,
    effectiveBackupHours,
    exceedsBatteryCapacity,
    summaryLabel,
  }
}

export interface MonthlyUsageBreakdown {
  monthlyKwh: number[]
  annualTotalKwh: number
  annualCategories: {
    baseAndAppliancesKwh: number
    heatingKwh: number
    coolingKwh: number
    waterHeatingKwh: number
    evChargingKwh: number
    specialtyLoadsKwh: number // hot tub, sauna, steam shower, well pump, whole-house humidity
  }
}

/**
 * Derives realistic 12-month electricity consumption (kWh/month) directly from the user's
 * home specifications (sq ft, occupants, # of furnaces/AC units/water heaters, # of EVs,
 * sauna, hot tub, well pump) combined with the property's local monthly temperature averages
 * (heating degree days & cooling degree days).
 */
export function estimateMonthlyUsageFromProfile(
  profile: HouseholdProfile,
  climate: MonthlyClimateData[],
): MonthlyUsageBreakdown {
  const sizeFactor = Math.max(0.45, Math.min(50, profile.homeSizeSqFt / 2000))
  const occupants = Math.max(1, profile.householdSize)
  const heatUnits = Math.max(0, profile.heatingUnits)
  const coolUnits = profile.cooling === 'none' ? 0 : Math.max(0, profile.coolingUnits)
  const whUnits = Math.max(0, profile.waterHeaterUnits)
  const evVehicles = getEffectiveEvVehicles(profile)

  // Multi-unit scaling: each additional unit adds meaningful capacity/standby but with diminishing marginal load
  const multiUnitFactor = (n: number) => (n <= 0 ? 0 : 1 + (n - 1) * 0.55)

  let annualBase = 0
  let annualHeat = 0
  let annualCool = 0
  let annualWater = 0
  let annualEv = 0
  let annualSpec = 0

  const monthlyKwh: number[] = []

  for (let m = 0; m < 12; m++) {
    const days = DAYS_IN_MONTH[m]
    const avgTempC = climate[m]?.avgTempC ?? 10
    const avgHighTempC = climate[m]?.avgHighTempC ?? avgTempC + 7.5

    // 1. Base household plug loads, lighting, refrigeration, cooking
    // Subtle ±5% daylight-length seasonality (more indoor lighting & warm laundry cycles in winter)
    const occupancyMult =
      profile.occupancy === 'always-home'
        ? 1.12
        : profile.occupancy === 'work-from-home'
          ? 1.07
          : 0.96
    const daylightSeasonMult = 1 + 0.05 * Math.cos(((m + 0.5) / 12) * 2 * Math.PI)
    const baseDailyKwh =
      (5.2 + 2.4 * sizeFactor + 1.9 * occupants + (profile.electricCookingEvening ? 2.4 : 0.4)) *
      occupancyMult *
      daylightSeasonMult
    const baseKwh = baseDailyKwh * days

    // 2. Weather-driven space heating (Heating Degree Days base 18.0°C / 64.4°F with shoulder-month variance smoothing)
    const heatDelta = 18.0 - avgTempC
    const dailyHddC =
      heatDelta > 0
        ? heatDelta + 0.8 * Math.exp(-heatDelta / 3.0)
        : 0.8 * Math.exp(heatDelta / 3.0)
    const hddC = dailyHddC * days
    let heatKwh = 0
    if (heatUnits > 0 && hddC > 0) {
      const unitScale = multiUnitFactor(heatUnits)
      if (profile.heating === 'electric-resistance') {
        // Direct resistance heating (~1.0 COP): ~2.65 kWh per HDD-C for a 2000 sq ft home (EIA RECS calibrated)
        heatKwh = hddC * 2.65 * sizeFactor * unitScale
      } else if (profile.heating === 'electric-heat-pump') {
        // Cold-climate heat pump COP drops from ~3.1 at 10°C to ~1.9 at -8°C
        const cop = Math.max(1.75, Math.min(3.3, 2.55 + avgTempC * 0.065))
        heatKwh = (hddC * 2.65 * sizeFactor * unitScale) / cop
      } else if (profile.heating === 'dual-fuel') {
        // Dual-fuel (Heat pump + Gas/Propane furnace backup):
        // Heat pump handles mild/shoulder heating above ~35–40°F balance point (~48% share in Oct/May,
        // ~24% in Nov/Mar, ~8–10% mild afternoon share in Dec–Feb while gas furnace covers freezing nights).
        const hpShare = Math.max(0.08, Math.min(0.6, 0.16 + avgTempC * 0.035))
        const cop = Math.max(2.2, Math.min(3.4, 2.7 + Math.max(0, avgTempC) * 0.055))
        const hpKwh = (hddC * hpShare * 2.65 * sizeFactor * unitScale) / cop
        const furnaceBlowerKwh = hddC * (1 - hpShare) * 0.14 * sizeFactor * unitScale
        heatKwh = hpKwh + furnaceBlowerKwh
      } else if (profile.heating === 'gas-propane') {
        // Furnace blower motor electricity only
        heatKwh = hddC * 0.14 * sizeFactor * unitScale
      } else {
        // Wood / passive solar: minimal circulation fan
        heatKwh = hddC * 0.05 * unitScale
      }
    }

    // 3. Weather-driven space cooling: uses BOTH 24-hr mean CDD (humid nights) and afternoon high-temp CDD
    // (critical in dry high-elevation climates where 85–90°F afternoons require AC despite cool 50–58°F nights!)
    const meanDailyCddC = Math.max(0, avgTempC - 18.3)
    const afternoonDailyCddC = Math.max(0, avgHighTempC - 23.0) * 0.55
    const cddC = Math.max(meanDailyCddC, afternoonDailyCddC) * days
    let coolKwh = 0
    if (coolUnits > 0 && cddC > 0) {
      const unitScale = multiUnitFactor(coolUnits)
      if (profile.cooling === 'central-ac') {
        // EIA RECS calibrated (~425 kWh in July / ~1,150 kWh/yr for a typical 2,200 sq ft US home)
        coolKwh = cddC * 2.35 * sizeFactor * unitScale
      } else if (profile.cooling === 'mini-split') {
        coolKwh = cddC * 1.5 * sizeFactor * unitScale
      } else if (profile.cooling === 'swamp-cooler') {
        coolKwh = cddC * 0.65 * unitScale
      }
    }

    // 4. Water heating (colder inlet ground water in winter increases kWh slightly)
    const coldWaterMult = 1 + Math.max(0, (12 - avgTempC) * 0.015)
    let waterKwh = 0
    if (whUnits > 0) {
      const whScale = 1 + (whUnits - 1) * 0.35 // standby + extra draw for 2nd heater
      if (profile.waterHeater === 'electric-tank') {
        waterKwh = (2.8 * occupants + 2.2) * days * coldWaterMult * whScale
      } else if (profile.waterHeater === 'heat-pump-water-heater') {
        waterKwh = (1.05 * occupants + 0.85) * days * coldWaterMult * whScale
      } else {
        waterKwh = 0.35 * days * whScale
      }
    }

    // 5. Electric Vehicles (exact per-vehicle commute miles, errands/weekend driving, efficiency, home share, overhead & winter penalty)
    const winterEvMult = getEvColdWeatherMultiplier(avgTempC)
    let evKwh = 0
    for (const ev of evVehicles) {
      const evSummary = computeEvEnergySummary(ev)
      evKwh += evSummary.avgDailyHomeKwh * days * winterEvMult
    }

    // 6. Specialty & whole-house humidity loads (Hot tub, Sauna, Steam shower, Well pump, Humidifier, Dehumidifier)
    let specKwh = 0
    if (profile.hasHotTubOrSpa) {
      // Higher thermal standby loss in winter
      const spaDaily = 7.0 + Math.max(0, 15 - avgTempC) * 0.32
      specKwh += spaDaily * days
    }
    if (profile.hasSauna) {
      // ~6-8 kW heater used ~3-4x/wk for ~1.5 hrs (slightly more often in cold months)
      const saunaDaily = avgTempC < 10 ? 5.4 : 3.6
      specKwh += saunaDaily * days
    }
    if (profile.hasSteamShower) {
      // ~7.5-12 kW electric steam generator used ~25-30 min, 4-5x/wk (higher in cold months)
      const steamDaily = avgTempC < 10 ? 3.4 : 2.4
      specKwh += steamDaily * days
    }
    if (profile.hasWellPump) {
      specKwh += (0.8 + 0.3 * occupants) * days
    }
    if (profile.wholeHouseHumidifier === 'evaporative') {
      // Fan-powered / bypass whole-house evaporative humidifier (~40-80W fan + solenoid during dry heating weather)
      const dryWinterDrive = Math.max(0, 14 - avgTempC)
      if (dryWinterDrive > 0) {
        const evapDaily = (0.15 + Math.min(0.85, dryWinterDrive * 0.045)) * Math.sqrt(sizeFactor)
        specKwh += evapDaily * days
      }
    } else if (profile.wholeHouseHumidifier === 'steam') {
      // Electrode / canister whole-house steam humidifier (1.7-3.8 kW boiling during cold dry winter heating calls)
      const dryWinterDrive = Math.max(0, 15 - avgTempC)
      if (dryWinterDrive > 0) {
        const steamHumidDaily = (0.8 + Math.min(9.5, dryWinterDrive * 0.38)) * Math.pow(sizeFactor, 0.75)
        specKwh += steamHumidDaily * days
      }
    }
    if (profile.hasWholeHouseDehumidifier) {
      // Whole-house ducted / crawlspace dehumidifier (~550-800W compressor cycling heavily in warm months, light year-round control)
      const warmDrive = Math.max(0, avgTempC - 8)
      const dehumDaily =
        (0.9 + Math.min(5.2, warmDrive * 0.32)) * Math.pow(sizeFactor, 0.65)
      specKwh += dehumDaily * days
    }

    annualBase += baseKwh
    annualHeat += heatKwh
    annualCool += coolKwh
    annualWater += waterKwh
    annualEv += evKwh
    annualSpec += specKwh

    monthlyKwh.push(Math.max(100, Math.round(baseKwh + heatKwh + coolKwh + waterKwh + evKwh + specKwh)))
  }

  return {
    monthlyKwh,
    annualTotalKwh: monthlyKwh.reduce((s, v) => s + v, 0),
    annualCategories: {
      baseAndAppliancesKwh: Math.round(annualBase),
      heatingKwh: Math.round(annualHeat),
      coolingKwh: Math.round(annualCool),
      waterHeatingKwh: Math.round(annualWater),
      evChargingKwh: Math.round(annualEv),
      specialtyLoadsKwh: Math.round(annualSpec),
    },
  }
}

export interface HourlyLoadProfile {
  /** Normalized 24-hour weights summing to 1.0 (Mon–Sat) */
  weekdayWeights: number[]
  /** Normalized 24-hour weights summing to 1.0 (Sunday) */
  sundayWeights: number[]
  /** Ratio of monthly single-highest 1-hour evening demand to average-day evening peak hour */
  monthlyPeakSpikeFactor: number
  summaryTags: string[]
}

function normalizeWeights(arr: number[]): number[] {
  const sum = arr.reduce((acc, v) => acc + Math.max(0.01, v), 0)
  return arr.map((v) => Math.max(0.01, v) / sum)
}

/**
 * Builds unnormalized 24-hour non-EV household load weights, peak spike factor, and summary tags.
 */
function buildNonEvHourlyLoadProfile(
  profile: HouseholdProfile,
  month: number,
): {
  weekdayNonEvWeights: number[]
  sundayNonEvWeights: number[]
  monthlyPeakSpikeFactor: number
  summaryTags: string[]
} {
  const isWinter = month <= 2 || month >= 10
  const isShoulderHeat = month === 3 || month === 4 || month === 9 || month === 10
  const isSummer = month >= 5 && month <= 8

  // Realistic base standby curve: lower sleeping vampire draw (11 PM – 5 AM ~0.25) vs waking base (~0.40)
  const weekday = Array.from({ length: 24 }, (_, h) => (h >= 23 || h <= 4 ? 0.25 : 0.38))
  const sunday = Array.from({ length: 24 }, (_, h) => (h >= 23 || h <= 5 ? 0.25 : 0.38))

  // Occupancy pattern
  for (let h = 0; h < 24; h++) {
    if (profile.occupancy === 'away-daytime') {
      if (h >= 6 && h <= 8) weekday[h] += 0.62
      if (h >= 9 && h <= 15) weekday[h] += 0.08
      if (h >= 16 && h <= 21) weekday[h] += 1.05
      if (h === 22) weekday[h] += 0.42
      if (h >= 8 && h <= 21) sunday[h] += 0.68
    } else if (profile.occupancy === 'work-from-home') {
      if (h >= 6 && h <= 8) weekday[h] += 0.56
      if (h >= 9 && h <= 16) weekday[h] += 0.46
      if (h >= 17 && h <= 21) weekday[h] += 0.94
      if (h === 22) weekday[h] += 0.38
      if (h >= 8 && h <= 21) sunday[h] += 0.68
    } else if (profile.occupancy === 'always-home') {
      if (h >= 7 && h <= 20) {
        weekday[h] += 0.65
        sunday[h] += 0.65
      }
      if (h >= 17 && h <= 20) {
        weekday[h] += 0.25
        sunday[h] += 0.25
      }
    } else {
      if (h >= 8 && h <= 14) weekday[h] += 0.72
      if (h >= 15 && h <= 21) weekday[h] += 0.28
      if (h >= 22 || h <= 1) weekday[h] += 0.55
      if (h >= 9 && h <= 21) sunday[h] += 0.58
    }
  }

  // Space heating
  if (
    (isWinter || isShoulderHeat) &&
    profile.heatingUnits > 0 &&
    (profile.heating === 'electric-heat-pump' ||
      profile.heating === 'electric-resistance' ||
      profile.heating === 'dual-fuel')
  ) {
    const unitMult = 1 + (profile.heatingUnits - 1) * 0.45
    const baseHeatScale =
      profile.heating === 'electric-resistance'
        ? 1.55
        : profile.heating === 'electric-heat-pump'
          ? isWinter
            ? 0.95
            : 0.45
          : isShoulderHeat
            ? 0.42
            : 0.18
    const heatScale = baseHeatScale * unitMult
    for (let h = 0; h < 24; h++) {
      let factor = 0.65
      if (profile.heating === 'dual-fuel') {
        // Dual-fuel runs heat pump primarily in cool morning recovery & late-afternoon/evening shoulder temps
        factor = h >= 6 && h <= 9 ? 1.05 : h >= 16 && h <= 21 ? 1.15 : 0.25
      } else {
        if (h >= 5 && h <= 9) factor = 1.25
        else if (h >= 11 && h <= 15) factor = 0.35
        else if (h >= 17 && h <= 22) factor = 1.15
      }
      weekday[h] += heatScale * factor
      sunday[h] += heatScale * factor
    }
  }

  // Space cooling (realistic building thermal lag: light midday ramp, peaking 5–8 PM, tailing through 10 PM)
  if (isSummer && profile.cooling !== 'none' && profile.coolingUnits > 0) {
    const unitMult = 1 + (profile.coolingUnits - 1) * 0.45
    const coolScale =
      (profile.cooling === 'central-ac' ? 1.25 : profile.cooling === 'mini-split' ? 0.7 : 0.38) *
      unitMult
    const acThermalLagWeights: Record<number, number> = {
      12: 0.18,
      13: 0.34,
      14: 0.54,
      15: 0.76,
      16: 0.92,
      17: 1.0,
      18: 0.98,
      19: 0.86,
      20: 0.66,
      21: 0.44,
      22: 0.22,
    }
    for (const [hStr, curve] of Object.entries(acThermalLagWeights)) {
      const h = Number(hStr)
      weekday[h] += coolScale * curve
      sunday[h] += coolScale * curve
    }
  }

  // Electric water heating
  if (
    profile.waterHeaterUnits > 0 &&
    (profile.waterHeater === 'electric-tank' || profile.waterHeater === 'heat-pump-water-heater')
  ) {
    const whScale =
      (profile.waterHeater === 'electric-tank' ? 0.72 : 0.28) *
      (1 + (profile.waterHeaterUnits - 1) * 0.3)
    for (const h of [6, 7, 8]) {
      weekday[h] += whScale
      sunday[h + 2] += whScale * 0.85
    }
    for (const h of [18, 19, 20]) {
      weekday[h] += whScale * 0.85
      sunday[h] += whScale * 0.85
    }
  }

  // Electric evening cooking
  if (profile.electricCookingEvening) {
    weekday[17] += 0.55
    weekday[18] += 0.75
    weekday[19] += 0.35
    sunday[17] += 0.5
    sunday[18] += 0.65
  }

  // Laundry & dishwasher
  if (profile.shiftsFlexibleAppliances) {
    for (const h of [10, 11, 12, 13]) {
      weekday[h] += 0.32
      sunday[h] += 0.42
    }
  } else {
    for (const h of [18, 19, 20]) {
      weekday[h] += 0.34
    }
    for (const h of [11, 12, 13, 18, 19]) {
      sunday[h] += 0.28
    }
  }

  // Hot tub / spa
  if (profile.hasHotTubOrSpa) {
    for (let h = 0; h < 24; h++) {
      weekday[h] += isWinter ? 0.35 : 0.18
      sunday[h] += isWinter ? 0.35 : 0.18
    }
    weekday[19] += 0.45
    weekday[20] += 0.45
    sunday[19] += 0.45
    sunday[20] += 0.45
  }

  // Electric sauna (high evening / early-evening preheat & session draw)
  if (profile.hasSauna) {
    weekday[18] += 0.55
    weekday[19] += 0.85
    weekday[20] += 0.55
    sunday[17] += 0.6
    sunday[18] += 0.85
    sunday[19] += 0.6
  }

  // Electric steam shower (7.5–12 kW resistive steam generator during morning & evening shower hours)
  if (profile.hasSteamShower) {
    weekday[6] += 0.45
    weekday[7] += 0.5
    weekday[19] += 0.45
    weekday[20] += 0.35
    sunday[8] += 0.55
    sunday[9] += 0.4
    sunday[18] += 0.45
    sunday[19] += 0.4
  }

  // Well pump
  if (profile.hasWellPump) {
    for (const h of [7, 8, 18, 19]) {
      weekday[h] += 0.18
      sunday[h] += 0.22
    }
  }

  // Whole-house humidifier (runs predominantly during cold dry winter/shoulder nights & mornings)
  if ((isWinter || isShoulderHeat) && profile.wholeHouseHumidifier !== 'none') {
    const isSteam = profile.wholeHouseHumidifier === 'steam'
    const humidBase = isSteam ? (isWinter ? 0.42 : 0.18) : isWinter ? 0.06 : 0.03
    for (let h = 0; h < 24; h++) {
      // Higher humidity demand overnight & early morning when indoor heat cycles frequently
      const timeWeight = h >= 21 || h <= 8 ? 1.25 : h >= 11 && h <= 15 ? 0.55 : 0.9
      weekday[h] += humidBase * timeWeight
      sunday[h] += humidBase * timeWeight
    }
  }

  // Whole-house dehumidifier (steady compressor cycling, strongest in warm/humid afternoons through overnight)
  if (profile.hasWholeHouseDehumidifier) {
    const dehumScale = isSummer ? 0.34 : isShoulderHeat ? 0.18 : 0.08
    for (let h = 0; h < 24; h++) {
      const timeWeight = h >= 13 && h <= 22 ? 1.2 : 0.85
      weekday[h] += dehumScale * timeWeight
      sunday[h] += dehumScale * timeWeight
    }
  }

  // Monthly 1-hour peak spike multiplier for stochastic non-EV appliances on demand-billed rate plans
  // (EV chargers are modeled directly at their exact physical kW in `buildHourlyEvChargingKw` without artificial spike inflation.)
  let monthlyPeakSpikeFactor = 1.4 + Math.min(0.22, (profile.householdSize - 2) * 0.04)
  if (profile.waterHeater === 'electric-tank' && profile.waterHeaterUnits > 0) {
    monthlyPeakSpikeFactor += 0.08
  }
  if (profile.electricCookingEvening) monthlyPeakSpikeFactor += 0.08
  if (profile.hasSauna) monthlyPeakSpikeFactor += 0.22 // 6–8 kW sauna heater creates notable evening 1-hr peak!
  if (profile.hasSteamShower) monthlyPeakSpikeFactor += 0.18 // 7.5–12 kW steam generator creates sharp 15-min / 1-hr spikes
  if (profile.wholeHouseHumidifier === 'steam') monthlyPeakSpikeFactor += 0.08 // 1.7–3.8 kW electrode steam humidifier
  if (profile.hasWholeHouseDehumidifier) monthlyPeakSpikeFactor += 0.02
  if (profile.shiftsFlexibleAppliances) monthlyPeakSpikeFactor -= 0.12

  const summaryTags: string[] = []
  const effectiveEvCount = getEffectiveEvVehicles(profile).length
  if (effectiveEvCount > 0) summaryTags.push(`${effectiveEvCount} EV`)
  if (profile.hasSauna) summaryTags.push('Sauna')
  if (profile.hasSteamShower) summaryTags.push('Steam Shower')
  if (profile.wholeHouseHumidifier === 'steam') summaryTags.push('Steam Humidifier')
  else if (profile.wholeHouseHumidifier === 'evaporative') summaryTags.push('Evap Humidifier')
  if (profile.hasWholeHouseDehumidifier) summaryTags.push('Dehumidifier')
  if (profile.heating === 'electric-heat-pump') summaryTags.push('Heat Pump')
  else if (profile.heating === 'dual-fuel') summaryTags.push('Dual-Fuel HP')
  else if (profile.heating === 'electric-resistance') summaryTags.push('Electric Heat')

  return {
    weekdayNonEvWeights: normalizeWeights(weekday),
    sundayNonEvWeights: normalizeWeights(sunday),
    monthlyPeakSpikeFactor: Math.max(1.2, Math.min(2.2, monthlyPeakSpikeFactor)),
    summaryTags,
  }
}

/**
 * Synthesizes a normalized 24-hour residential load curve for a given calendar month (0..11)
 * combining non-EV household habits with configured EV charging sessions.
 */
export function buildHourlyLoadProfile(
  profile: HouseholdProfile,
  month: number,
  avgTempC?: number,
): HourlyLoadProfile {
  const nonEv = buildNonEvHourlyLoadProfile(profile, month)
  const ev = buildHourlyEvChargingKw(profile, month, avgTempC)
  if (ev.avgDailyEvKwh <= 0.001) {
    return {
      weekdayWeights: nonEv.weekdayNonEvWeights,
      sundayWeights: nonEv.sundayNonEvWeights,
      monthlyPeakSpikeFactor: nonEv.monthlyPeakSpikeFactor,
      summaryTags: nonEv.summaryTags,
    }
  }

  // Combine using a realistic ~22 kWh/day baseline household anchor for dimensionless weight visualization
  const approxBaseDailyKwh = Math.max(12, 14 + profile.homeSizeSqFt / 450 + profile.householdSize * 2)
  const wdCombined = nonEv.weekdayNonEvWeights.map((w, h) => w * approxBaseDailyKwh + ev.weekdayEvKw[h])
  const sunCombined = nonEv.sundayNonEvWeights.map((w, h) => w * approxBaseDailyKwh + ev.sundayEvKw[h])

  return {
    weekdayWeights: normalizeWeights(wdCombined),
    sundayWeights: normalizeWeights(sunCombined),
    monthlyPeakSpikeFactor: nonEv.monthlyPeakSpikeFactor,
    summaryTags: nonEv.summaryTags,
  }
}

/**
 * Scales non-EV household load weights + exact physical EV charging sessions to hourly kW for a month,
 * strictly conserving the monthly total kWh (`(5 * sum(weekdayKw) + 2 * sum(sundayKw)) / 7 === avgDailyKwh`).
 */
export function getMonthlyHourlyLoadKw(
  profile: HouseholdProfile,
  month: number,
  monthlyKwh: number,
  daysInMonth: number,
  avgTempC?: number,
): {
  weekdayKw: number[]
  sundayKw: number[]
  weekdayEvKw: number[]
  sundayEvKw: number[]
  peakSpikeFactor: number
} {
  const nonEv = buildNonEvHourlyLoadProfile(profile, month)
  const ev = buildHourlyEvChargingKw(profile, month, avgTempC)
  const avgDailyKwh = Math.max(0, monthlyKwh) / Math.max(1, daysInMonth)

  // If the user manually entered a very low custom monthly bill below their EV estimate,
  // cap EV share at 85% of the monthly bill so non-EV household base load stays non-negative.
  const evScale =
    ev.avgDailyEvKwh > avgDailyKwh * 0.85 && ev.avgDailyEvKwh > 0
      ? (avgDailyKwh * 0.85) / ev.avgDailyEvKwh
      : 1.0

  const weekdayEvKw = ev.weekdayEvKw.map((v) => v * evScale)
  const sundayEvKw = ev.sundayEvKw.map((v) => v * evScale)
  const scaledAvgDailyEvKwh = ev.avgDailyEvKwh * evScale
  const avgDailyNonEvKwh = Math.max(0, avgDailyKwh - scaledAvgDailyEvKwh)

  return {
    weekdayKw: nonEv.weekdayNonEvWeights.map((w, h) => w * avgDailyNonEvKwh + weekdayEvKw[h]),
    sundayKw: nonEv.sundayNonEvWeights.map((w, h) => w * avgDailyNonEvKwh + sundayEvKw[h]),
    weekdayEvKw,
    sundayEvKw,
    peakSpikeFactor: nonEv.monthlyPeakSpikeFactor,
  }
}
