import {
  DC_EXPANSION_PACK_STANDBY_W,
  DEFAULT_BATTERY_INSTALL_LOCATION,
  DEFAULT_BATTERY_LRA_AMPS,
  DEFAULT_BATTERY_STANDBY_W,
  HOURS_PER_YEAR,
  MAX_BATTERY_LRA_AMPS,
  MAX_BATTERY_STANDBY_W,
  MAX_SIMULATION_RESERVE_PCT,
  MIN_BATTERY_LRA_AMPS,
  MIN_BATTERY_RTE,
  MIN_INVERTER_EFFICIENCY,
  MIN_OFF_GRID_RESERVE_PCT,
  STACKED_INVERTER_STANDBY_FACTOR,
} from '../config/constants'
import { DAYS_IN_MONTH, MONTH_NAMES, MONTH_START_DAY_INDEX } from '../data/climate'
import { RATE_TIER_COLORS } from '../data/utilities/planBuilders'
import type {
  BatteryInstallLocation,
  BatterySpec,
  GridConnectionMode,
  HourlySimulationPoint,
  HouseholdProfile,
  ImportedLoadTelemetry,
  MonthSimulationResult,
  MonthlyClimateData,
  RatePeriod,
  RatePlan,
  RatePlanEvaluation,
  RoofPlaneAnalysis,
  SiteWeatherProfile,
  SolarPanelSpec,
  UsageBlockTier,
} from '../types/models'
import {
  computeDewPointC,
  getHomeEnvelopeSpec,
  getMonthlyHourlyLoadKw,
  resolveBatteryBackupReserve,
} from './loadProfile'

/**
 * 0-indexed day-of-year indices (in a 365-day calendar year) for the 6 standard US utility
 * Off-Peak holidays: New Year's Day (Jan 1), Memorial Day (late May), Independence Day (Jul 4),
 * Labor Day (early Sep), Thanksgiving Day (4th Thu Nov), and Christmas Day (Dec 25).
 */
export const US_UTILITY_HOLIDAY_DAY_INDICES = new Set<number>([0, 144, 184, 243, 330, 358])

/** Number of standard US utility holidays occurring in each calendar month (0=Jan .. 11=Dec) */
export const US_UTILITY_HOLIDAYS_BY_MONTH = [1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 1, 1] as const

/**
 * Computes monthly energy cost for `billedKwh` under an optional inclining- or declining-block
 * tiered schedule (`usageTiers`). When no tiers are defined, bills linearly at `fallbackRatePerKwh`.
 */
export function computeTieredEnergyCost(
  billedKwh: number,
  fallbackRatePerKwh: number,
  usageTiers?: UsageBlockTier[],
): number {
  const kwh = Math.max(0, billedKwh)
  if (kwh <= 0) return 0
  if (!usageTiers || usageTiers.length === 0) {
    return kwh * fallbackRatePerKwh
  }

  const finiteTiers = usageTiers
    .filter((t) => t.upToKwh !== undefined && t.upToKwh !== null)
    .sort((a, b) => (a.upToKwh ?? 0) - (b.upToKwh ?? 0))
  const openTiers = usageTiers.filter((t) => t.upToKwh === undefined || t.upToKwh === null)
  const ordered = [...finiteTiers, ...openTiers]

  let remaining = kwh
  let prevLimit = 0
  let totalUsd = 0

  for (const tier of ordered) {
    if (remaining <= 0) break
    const hasCap = tier.upToKwh !== undefined && tier.upToKwh !== null
    const blockWidth = hasCap ? Math.max(0, (tier.upToKwh as number) - prevLimit) : Infinity
    const kwhInBlock = Math.min(remaining, blockWidth)
    totalUsd += kwhInBlock * tier.ratePerKwh
    remaining -= kwhInBlock
    if (hasCap) {
      prevLimit = Math.max(prevLimit, tier.upToKwh as number)
    }
  }

  // If user configured only capped tiers without an unlimited top tier, bill overflow at the final tier rate
  if (remaining > 0) {
    const topRate = ordered[ordered.length - 1]?.ratePerKwh ?? fallbackRatePerKwh
    totalUsd += remaining * topRate
  }

  return totalUsd
}

export function formatHourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '12 AM'
  if (h < 12) return `${h} AM`
  if (h === 12) return '12 PM'
  return `${h - 12} PM`
}

/**
 * Computes effective power, PV input, continuous standby draw, and 240V motor-surge LRA limits
 * for `batteryUnits` modules under the selected multi-battery hardware architecture
 * ('dc-expansion' vs 'stacked-inverters').
 */
export function getEffectiveBatteryPowerLimits(
  batterySpec: BatterySpec,
  batteryUnits: number,
): {
  maxChargeKw: number
  maxDischargeKw: number
  maxInverterAcKw: number
  maxSolarDcKw: number
  /** Continuous 24/7 inverter + BMS standby idle draw (kW) */
  standbyKw: number
  /** Maximum 240V motor-starting Locked Rotor Amps (LRA) surge capability */
  maxSurgeLraAmps: number
} {
  if (batteryUnits <= 0) {
    return {
      maxChargeKw: 0,
      maxDischargeKw: 0,
      maxInverterAcKw: Infinity,
      maxSolarDcKw: Infinity,
      standbyKw: 0,
      maxSurgeLraAmps: 0,
    }
  }
  const rawStandbyW =
    typeof batterySpec.standbyPowerW === 'number' && Number.isFinite(batterySpec.standbyPowerW)
      ? batterySpec.standbyPowerW
      : DEFAULT_BATTERY_STANDBY_W
  const baseStandbyW = Math.max(0, Math.min(MAX_BATTERY_STANDBY_W, rawStandbyW))
  const baseStandbyKw = baseStandbyW / 1000
  const rawLra =
    typeof batterySpec.lraRatingAmps === 'number' && Number.isFinite(batterySpec.lraRatingAmps)
      ? batterySpec.lraRatingAmps
      : DEFAULT_BATTERY_LRA_AMPS
  const baseLra = Math.max(MIN_BATTERY_LRA_AMPS, Math.min(MAX_BATTERY_LRA_AMPS, rawLra))

  if (batteryUnits === 1) {
    return {
      maxChargeKw: batterySpec.maxChargeKw,
      maxDischargeKw: batterySpec.maxDischargeKw,
      maxInverterAcKw: batterySpec.maxDischargeKw,
      maxSolarDcKw: batterySpec.maxSolarDcKw,
      standbyKw: baseStandbyKw,
      maxSurgeLraAmps: baseLra,
    }
  }
  if (batterySpec.expansionArchitecture === 'stacked-inverters') {
    return {
      maxChargeKw: batteryUnits * batterySpec.maxChargeKw,
      maxDischargeKw: batteryUnits * batterySpec.maxDischargeKw,
      maxInverterAcKw: batteryUnits * batterySpec.maxDischargeKw,
      maxSolarDcKw: batteryUnits * batterySpec.maxSolarDcKw,
      standbyKw:
        baseStandbyKw > 0
          ? baseStandbyKw * (1 + (batteryUnits - 1) * STACKED_INVERTER_STANDBY_FACTOR)
          : 0,
      maxSurgeLraAmps: batteryUnits * baseLra,
    }
  }
  // Default 'dc-expansion': 1 primary hybrid inverter + passive DC expansion packs sharing AC inverter
  return {
    maxChargeKw: batterySpec.maxChargeWithExpansionKw,
    maxDischargeKw: batterySpec.maxDischargeKw,
    maxInverterAcKw: batterySpec.maxDischargeKw,
    maxSolarDcKw: batterySpec.maxSolarDcKw,
    standbyKw:
      baseStandbyKw > 0
        ? baseStandbyKw + ((batteryUnits - 1) * DC_EXPANSION_PACK_STANDBY_W) / 1000
        : 0,
    maxSurgeLraAmps: baseLra,
  }
}

export interface BatteryThermalState {
  /** Effective ambient temperature around the battery enclosure (°C) */
  effectiveTempC: number
  /** Cold-weather usable LFP capacity multiplier (0.75–1.00) */
  capacityFactor: number
  /** Cold-weather LFP charge acceptance multiplier (0.35–1.00) */
  chargeRateFactor: number
  /** Average active internal battery cell heater draw across all modules (kW) */
  heaterKw: number
}

/**
 * Models cold-weather LFP battery thermal derating and active internal cell-heater power draw
 * across three residential installation environments:
 * - 'indoor-conditioned': ~20°C year-round (0% derating, 0 W heater)
 * - 'unconditioned-garage': buffered +7°C+ warmer than freezing outdoor air
 * - 'outdoor': full outdoor ambient temperature exposure
 */
export function computeBatteryThermalState(
  ambientTempC: number,
  installationLocation: BatteryInstallLocation | undefined,
  batteryUnits: number,
): BatteryThermalState {
  const safeAmbient = Number.isFinite(ambientTempC)
    ? Math.max(-60, Math.min(65, ambientTempC))
    : 15
  if (batteryUnits <= 0) {
    return {
      effectiveTempC: Math.round(safeAmbient * 10) / 10,
      capacityFactor: 1.0,
      chargeRateFactor: 1.0,
      heaterKw: 0,
    }
  }
  const loc = installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION
  if (loc === 'indoor-conditioned') {
    return {
      effectiveTempC: 20,
      capacityFactor: 1.0,
      chargeRateFactor: 1.0,
      heaterKw: 0,
    }
  }

  const effectiveTempC =
    loc === 'unconditioned-garage'
      ? safeAmbient < 15
        ? Math.max(safeAmbient + 7, 0.55 * safeAmbient + 8.5)
        : safeAmbient
      : safeAmbient

  const capacityFactor =
    effectiveTempC >= 10
      ? 1.0
      : effectiveTempC >= 0
        ? 1 - (10 - effectiveTempC) * 0.008
        : Math.max(0.75, 0.92 + effectiveTempC * 0.007)

  const chargeRateFactor =
    effectiveTempC >= 10
      ? 1.0
      : effectiveTempC >= 0
        ? 1 - (10 - effectiveTempC) * 0.035
        : Math.max(0.35, 0.65 + effectiveTempC * 0.02)

  // Active internal pack heater keeps LFP cells above freezing when enclosure drops below 5°C
  const heaterKwPerUnit =
    effectiveTempC >= 5 ? 0 : Math.min(0.25, (5 - effectiveTempC) * 0.01)

  return {
    effectiveTempC: Math.round(effectiveTempC * 10) / 10,
    capacityFactor: Math.round(capacityFactor * 1000) / 1000,
    chargeRateFactor: Math.round(chargeRateFactor * 1000) / 1000,
    heaterKw: Math.round(heaterKwPerUnit * batteryUnits * 10000) / 10000,
  }
}

/**
 * Resolves the active RatePeriod for a given month (0..11), dayOfWeek (0=Sun..6=Sat), and hour (0..23).
 */
export function getRatePeriodForHour(
  plan: RatePlan,
  month: number,
  dayOfWeek: number,
  hour: number,
): RatePeriod {
  for (const period of plan.periods) {
    if (period.months && period.months.length > 0 && !period.months.includes(month)) {
      continue
    }
    if (period.windows && period.windows.length > 0) {
      const matched = period.windows.some(
        (w) => w.daysOfWeek.includes(dayOfWeek) && hour >= w.startHour && hour < w.endHour,
      )
      if (matched) return period
    }
  }

  // Fallback to default period without windows (e.g. Off-Peak or Flat)
  const fallback =
    plan.periods.find(
      (p) =>
        (!p.windows || p.windows.length === 0) &&
        (!p.months || p.months.length === 0 || p.months.includes(month)),
    ) ?? plan.periods[plan.periods.length - 1]

  return fallback
}

/**
 * Resolves the active monthly demand rate ($/kW) for a given month (0=Jan..11=Dec),
 * applying any seasonal override (e.g. summer vs. winter demand rates) when present.
 */
export function getDemandRateForMonth(dc: NonNullable<RatePlan['demandCharge']>, month: number): number {
  if (dc.seasonalOverrides && dc.seasonalOverrides.length > 0) {
    const match = dc.seasonalOverrides.find((o) => o.months.includes(month))
    if (match) return match.ratePerKw
  }
  return dc.ratePerKw
}

export function isDemandWindowHour(
  plan: RatePlan,
  dayOfWeek: number,
  hour: number,
  month?: number,
): boolean {
  const dc = plan.demandCharge
  if (!dc) return false
  if (month !== undefined && dc.seasonalOverrides && dc.seasonalOverrides.length > 0) {
    const match = dc.seasonalOverrides.find((o) => o.months.includes(month))
    if (match?.windows && match.windows.length > 0) {
      return match.windows.some(
        (w) => w.daysOfWeek.includes(dayOfWeek) && hour >= w.startHour && hour < w.endHour,
      )
    }
  }
  return dc.daysOfWeek.includes(dayOfWeek) && hour >= dc.startHour && hour < dc.endHour
}

// Reusable module-level typed scratch buffers for zero-GC-pressure inner daily simulation loops.
// Safe because simulateDay is strictly synchronous and non-reentrant.
const SCRATCH_LOAD = new Float64Array(24)
const SCRATCH_CLAMPED_SOLAR = new Float64Array(24)
const SCRATCH_CLIPPED_DC = new Float64Array(24)
const SCRATCH_IS_PEAK = new Uint8Array(24)
const SCRATCH_DEFICITS = new Float64Array(24)
const SCRATCH_NEXT_WIN_IDX = new Int8Array(24)
const SCRATCH_FUTURE_SOLAR = new Float64Array(24)
const SCRATCH_FUTURE_GRID = new Float64Array(24)
const EMPTY_RECORD: Record<string, number> = {}

interface DaySimInput {
  plan: RatePlan
  month: number
  dayOfWeek: number // 3 = typical weekday (Wed), 6 = Saturday, 0 = Sunday
  hourlySolarKw: number[] | Float32Array
  hourlyLoadKw: number[] | Float32Array
  batterySpec: BatterySpec
  batteryUnits: number
  reservePct: number
  /** Grid interconnection mode (default: 'grid-tied') */
  gridMode?: GridConnectionMode
  /** Optional outdoor ambient temperature (°C) for cold-weather battery thermal derating & pack heating */
  ambientTempC?: number
  /** Optional explicit starting SoC (kWh) for sequential multi-day simulation */
  initialSocKwh?: number
  /** Optional deterministic EV charging kW per hour (excluded from stochastic appliance spike multiplication) */
  hourlyEvKw?: number[] | Float32Array
  /** Peak appliance coincidence spike factor on the worst demand evening of the month */
  demandWindowSpikeFactor?: number
  /**
   * Measured sub-hourly burst ratio (e.g. 15-min or 30-min peak / 60-min average) for imported
   * interval telemetry; scales ONLY the single highest net-deficit demand hour without synthetic spikes.
   */
  measuredDemandBurstFactor?: number
  /** Optional precomputed 24-hour rate periods for high-speed 365-day runs */
  precomputedPeriods?: RatePeriod[]
  /** Optional precomputed 24-hour demand flags for high-speed 365-day runs */
  precomputedDemandFlags?: boolean[]
  /** Optional precomputed period index per hour (0..plan.periods.length-1) for flat accumulation */
  periodIndexByHour?: Int8Array
  /** Optional flat period import accumulator (added in-place, avoids per-day Record allocations) */
  outImportByPeriod?: Float64Array
  /** Optional flat period export accumulator (added in-place, avoids per-day Record allocations) */
  outExportByPeriod?: Float64Array
  /** Set false to skip allocating 24 HourlySimulationPoint objects during bulk 365-day runs */
  includeHourlyPoints?: boolean
}

interface DaySimOutput {
  hourly: HourlySimulationPoint[]
  endingSocKwh: number
  totalSolarKwh: number
  totalCurtailedSolarKwh: number
  totalLoadKwh: number
  totalGridImportKwh: number
  totalGridExportKwh: number
  totalUnmetLoadKwh: number
  totalSelfConsumedKwh: number
  totalBatteryThroughputKwh: number
  /** Daily battery inverter/BMS standby idle draw (kWh) */
  totalStandbyKwh: number
  /** Daily cold-weather internal cell heater energy draw (kWh) */
  totalHeaterKwh: number
  /** Active thermal usable capacity factor for this day (0.75–1.00) */
  thermalCapacityFactor: number
  maxDemandWindowImportKw: number
  importByPeriodKwh: Record<string, number>
  exportByPeriodKwh: Record<string, number>
}

/**
 * Simulates a 24-hour day with rate- and demand-aware home battery dispatch.
 * Supports Grid-Tied (Net Metering), Zero-Export (Non-Export), and Off-Grid (Standalone) modes.
 * Runs iterative cyclic warm-up passes until midnight SoC converges (`|ΔSoC| < 0.002 kWh`)
 * unless `initialSocKwh` is explicitly passed for sequential multi-day storm modeling.
 */
export function simulateDay(input: DaySimInput): DaySimOutput {
  const {
    plan,
    month,
    dayOfWeek,
    hourlySolarKw,
    hourlyLoadKw,
    hourlyEvKw,
    batterySpec,
    batteryUnits,
    reservePct,
    gridMode = 'grid-tied',
    ambientTempC,
    initialSocKwh,
    demandWindowSpikeFactor = 1.0,
    measuredDemandBurstFactor,
    precomputedPeriods,
    precomputedDemandFlags,
    periodIndexByHour,
    outImportByPeriod,
    outExportByPeriod,
    includeHourlyPoints = true,
  } = input

  const isOffGrid = gridMode === 'off-grid'
  const isZeroExport = gridMode === 'zero-export'

  const hasBattery = batteryUnits > 0
  const thermal = hasBattery
    ? computeBatteryThermalState(
        ambientTempC ?? 20,
        batterySpec.installationLocation,
        batteryUnits,
      )
    : { effectiveTempC: ambientTempC ?? 20, capacityFactor: 1.0, chargeRateFactor: 1.0, heaterKw: 0 }

  const totalCapacityKwh =
    batteryUnits * batterySpec.usableCapacityKwh * thermal.capacityFactor
  const clampedReservePct = isOffGrid
    ? Math.min(MAX_SIMULATION_RESERVE_PCT, Math.max(MIN_OFF_GRID_RESERVE_PCT, reservePct))
    : Math.min(MAX_SIMULATION_RESERVE_PCT, Math.max(0, reservePct))
  const minEnergyKwh = totalCapacityKwh * (clampedReservePct / 100)
  const usableSwingKwh = Math.max(0, totalCapacityKwh - minEnergyKwh)

  // Precompute period & demand metadata for each hour of THIS dayOfWeek and month
  const periods =
    precomputedPeriods ??
    Array.from({ length: 24 }, (_, h) =>
      isOffGrid
        ? {
            id: 'off-grid',
            name: 'Off-Grid',
            tier: 'flat' as const,
            energyRatePerKwh: 0,
            color: RATE_TIER_COLORS.offGrid,
          }
        : getRatePeriodForHour(plan, month, dayOfWeek, h),
    )
  const demandFlags =
    precomputedDemandFlags ??
    Array.from({ length: 24 }, (_, h) =>
      isOffGrid ? false : isDemandWindowHour(plan, dayOfWeek, h, month),
    )

  let hasDemandChargeToday = false
  let allDemandFlagsTrue = true
  for (let h = 0; h < 24; h++) {
    if (demandFlags[h]) hasDemandChargeToday = true
    else allDemandFlagsTrue = false
    SCRATCH_LOAD[h] = hourlyLoadKw[h] ?? 0
  }

  // Build effective hourly load:
  // 1) For imported interval telemetry on a measured month, apply ONLY the measured sub-hourly
  //    burst ratio (e.g. 15-min or 30-min peak / hourly average) to the worst net-deficit demand hour.
  // 2) For synthetic household profiles (demandWindowSpikeFactor > 1), apply a localized appliance
  //    coincidence spike on the highest net-deficit demand hour (plus 35% shoulder on adjacent hours).
  if (
    measuredDemandBurstFactor !== undefined &&
    measuredDemandBurstFactor > 1.0 &&
    hasDemandChargeToday
  ) {
    let worstHour = -1
    let worstNetDeficit = -Infinity
    for (let h = 0; h < 24; h++) {
      if (demandFlags[h]) {
        const netDef = SCRATCH_LOAD[h] - (hourlySolarKw[h] ?? 0)
        if (netDef > worstNetDeficit) {
          worstNetDeficit = netDef
          worstHour = h
        }
      }
    }
    if (worstHour >= 0) {
      SCRATCH_LOAD[worstHour] = (hourlyLoadKw[worstHour] ?? 0) * measuredDemandBurstFactor
    }
  } else if (demandWindowSpikeFactor > 1.0 && hasDemandChargeToday) {
    const intervalMinutes = plan.demandCharge?.intervalMinutes ?? 60
    const intervalMult = intervalMinutes <= 15 ? 1.18 : intervalMinutes <= 30 ? 1.08 : 1.0
    const peakMult = demandWindowSpikeFactor * intervalMult

    let worstHour = -1
    let worstNetDeficit = -1
    for (let h = 0; h < 24; h++) {
      if (demandFlags[h]) {
        const netDef = SCRATCH_LOAD[h] - (hourlySolarKw[h] ?? 0)
        if (netDef > worstNetDeficit) {
          worstNetDeficit = netDef
          worstHour = h
        }
      }
    }

    if (worstHour >= 0) {
      const evWorst = hourlyEvKw?.[worstHour] ?? 0
      const nonEvWorst = Math.max(0, (hourlyLoadKw[worstHour] ?? 0) - evWorst)
      SCRATCH_LOAD[worstHour] = nonEvWorst * peakMult + evWorst
      const shoulderMult = 1 + 0.35 * (demandWindowSpikeFactor - 1)
      const prevH = (worstHour + 23) % 24
      const nextH = (worstHour + 1) % 24
      if (demandFlags[prevH]) {
        const evPrev = hourlyEvKw?.[prevH] ?? 0
        SCRATCH_LOAD[prevH] = Math.max(0, (hourlyLoadKw[prevH] ?? 0) - evPrev) * shoulderMult + evPrev
      }
      if (demandFlags[nextH]) {
        const evNext = hourlyEvKw?.[nextH] ?? 0
        SCRATCH_LOAD[nextH] = Math.max(0, (hourlyLoadKw[nextH] ?? 0) - evNext) * shoulderMult + evNext
      }
    }
  }

  // Ultra-fast 0-battery path for bulk 365-day runs (skips all battery/TOU dispatch machinery!)
  const useFlatPeriodOut = Boolean(periodIndexByHour && outImportByPeriod && outExportByPeriod)
  if (!hasBattery && !includeHourlyPoints) {
    let totalSolarKwh = 0
    let totalCurtailedSolarKwh = 0
    let totalLoadKwh = 0
    let totalGridImportKwh = 0
    let totalGridExportKwh = 0
    let totalUnmetLoadKwh = 0
    let directSolarToLoadKwh = 0
    let maxDemandWindowImportKw = 0
    const importByPeriodKwh: Record<string, number> = useFlatPeriodOut ? EMPTY_RECORD : {}
    const exportByPeriodKwh: Record<string, number> = useFlatPeriodOut ? EMPTY_RECORD : {}

    for (let h = 0; h < 24; h++) {
      const loadKw = SCRATCH_LOAD[h]
      const solarKw = hourlySolarKw[h] ?? 0
      const rawNetKw = loadKw - solarKw
      let gridImportKw = 0
      let gridExportKw = 0
      let curtailedSolarKw = 0
      let unmetLoadKw = 0
      let deliveredSolarKw = solarKw

      if (rawNetKw >= 0) {
        if (isOffGrid) unmetLoadKw = rawNetKw
        else gridImportKw = rawNetKw
      } else {
        const excess = -rawNetKw
        if (isZeroExport || isOffGrid) {
          curtailedSolarKw = excess
          deliveredSolarKw = Math.max(0, solarKw - curtailedSolarKw)
        } else {
          gridExportKw = excess
        }
      }

      totalSolarKwh += deliveredSolarKw
      totalCurtailedSolarKwh += curtailedSolarKw
      totalLoadKwh += loadKw
      totalGridImportKwh += gridImportKw
      totalGridExportKwh += gridExportKw
      totalUnmetLoadKwh += unmetLoadKw
      directSolarToLoadKwh += deliveredSolarKw < loadKw ? deliveredSolarKw : loadKw
      if (demandFlags[h] && gridImportKw > maxDemandWindowImportKw) {
        maxDemandWindowImportKw = gridImportKw
      }
      if (useFlatPeriodOut) {
        const pIdx = periodIndexByHour![h]
        if (pIdx >= 0) {
          outImportByPeriod![pIdx] += gridImportKw
          outExportByPeriod![pIdx] += gridExportKw
        }
      } else {
        const pid = periods[h].id
        importByPeriodKwh[pid] = (importByPeriodKwh[pid] ?? 0) + gridImportKw
        exportByPeriodKwh[pid] = (exportByPeriodKwh[pid] ?? 0) + gridExportKw
      }
    }

    return {
      hourly: [],
      endingSocKwh: 0,
      totalSolarKwh,
      totalCurtailedSolarKwh,
      totalLoadKwh,
      totalGridImportKwh,
      totalGridExportKwh,
      totalUnmetLoadKwh,
      totalSelfConsumedKwh: Math.min(totalLoadKwh, totalSolarKwh, directSolarToLoadKwh),
      totalBatteryThroughputKwh: 0,
      totalStandbyKwh: 0,
      totalHeaterKwh: 0,
      thermalCapacityFactor: 1.0,
      maxDemandWindowImportKw,
      importByPeriodKwh,
      exportByPeriodKwh,
    }
  }

  const {
    maxChargeKw: rawMaxChargeKw,
    maxDischargeKw,
    maxInverterAcKw,
    standbyKw,
  } = getEffectiveBatteryPowerLimits(batterySpec, batteryUnits)
  const maxChargeKw = rawMaxChargeKw * thermal.chargeRateFactor
  const parasiticKw = hasBattery ? standbyKw + thermal.heaterKw : 0

  const invEff = Math.max(MIN_INVERTER_EFFICIENCY, Math.min(1, batterySpec.inverterEfficiency))
  const oneWayEff = Math.sqrt(
    Math.max(MIN_BATTERY_RTE, Math.min(1, batterySpec.roundTripEfficiency)),
  )
  // hourlySolarKw already incorporates DC->AC invEff; DC-coupled PV charging bypasses that first inversion
  const isDcCoupled = batterySpec.expansionArchitecture === 'dc-expansion'
  const solarChargeEff = isDcCoupled ? Math.min(0.985, oneWayEff / invEff) : oneWayEff

  const is24x7Demand = hasDemandChargeToday && allDemandFlagsTrue
  const hasWindowedDemand = hasDemandChargeToday && !is24x7Demand

  // Precompute clamped AC solar, DC-clipped PV, and peak flags in reusable scratch buffers
  let maxOffPeakNaturalDeficitKw = 0
  for (let h = 0; h < 24; h++) {
    const raw = hourlySolarKw[h] ?? 0
    const clamped = hasBattery && raw > maxInverterAcKw ? maxInverterAcKw : raw
    SCRATCH_CLAMPED_SOLAR[h] = clamped
    SCRATCH_CLIPPED_DC[h] = hasBattery && isDcCoupled && raw > clamped ? raw - clamped : 0
    const tier = periods[h].tier
    const peak =
      tier === 'on-peak' || tier === 'mid-peak' || (hasWindowedDemand && demandFlags[h]) ? 1 : 0
    SCRATCH_IS_PEAK[h] = peak
    if (!peak) {
      const def = SCRATCH_LOAD[h] + parasiticKw - clamped
      if (def > maxOffPeakNaturalDeficitKw) maxOffPeakNaturalDeficitKw = def
    }
  }

  interface PeakWindowSpec {
    startHour: number
    endHour: number // exclusive (1..24)
    maxRate: number
    hasDemand: boolean
    targetSocKwh: number
  }

  const peakWindows: PeakWindowSpec[] = []
  if (hasBattery) {
    let h = 0
    while (h < 24) {
      if (!SCRATCH_IS_PEAK[h]) {
        h++
        continue
      }
      const startHour = h
      let maxRate = periods[h].energyRatePerKwh
      let hasDem = demandFlags[h]
      while (h < 24 && SCRATCH_IS_PEAK[h]) {
        if (periods[h].energyRatePerKwh > maxRate) maxRate = periods[h].energyRatePerKwh
        if (demandFlags[h]) hasDem = true
        h++
      }
      const endHour = h

      // Exact backward energy pass across this peak window:
      // determines the exact stored energy above `minEnergyKwh` needed at `startHour`
      // so the battery carries the entire peak window without grid draw (up to physical capacity).
      let requiredStoredAboveMin = 0
      for (let hh = endHour - 1; hh >= startHour; hh--) {
        const net = SCRATCH_CLAMPED_SOLAR[hh] - (SCRATCH_LOAD[hh] + parasiticKw)
        if (net < 0) {
          requiredStoredAboveMin += -net / oneWayEff
        } else {
          const maxSolarRefill =
            Math.min(maxChargeKw, net + SCRATCH_CLIPPED_DC[hh]) * solarChargeEff
          requiredStoredAboveMin = Math.max(0, requiredStoredAboveMin - maxSolarRefill)
        }
      }

      const spikeDemandBufferAboveMin =
        hasDem && hasWindowedDemand && demandWindowSpikeFactor > 1.0 ? usableSwingKwh * 0.95 : 0
      const targetAboveMin = Math.max(
        spikeDemandBufferAboveMin,
        requiredStoredAboveMin > 0 ? requiredStoredAboveMin + 0.03 : 0,
      )
      const targetSocKwh = Math.min(totalCapacityKwh, minEnergyKwh + targetAboveMin)

      peakWindows.push({
        startHour,
        endHour,
        maxRate,
        hasDemand: hasDem,
        targetSocKwh,
      })
    }
  }

  // On 24/7 demand + TOU plans, cap off-peak grid pre-charging at the home's natural off-peak peak load
  const safe24x7PreChargeImportCapKw = Math.max(1.8, maxOffPeakNaturalDeficitKw)

  const canGridChargeHourForWindow = (hourIdx: number, win: PeakWindowSpec): boolean => {
    if (SCRATCH_IS_PEAK[hourIdx]) return false
    const rate = periods[hourIdx].energyRatePerKwh
    const touProfitable = win.maxRate > rate / batterySpec.roundTripEfficiency + 0.002
    const demandWorthPrecharge = win.hasDemand && !demandFlags[hourIdx]
    return touProfitable || demandWorthPrecharge
  }

  const getMaxGridChargeKwAtHour = (hourIdx: number, solarChargeUsedKw: number): number => {
    let capKw = Math.max(0, maxChargeKw - solarChargeUsedKw)
    if (is24x7Demand) {
      const currentNetDeficit = Math.max(
        0,
        SCRATCH_LOAD[hourIdx] + parasiticKw - SCRATCH_CLAMPED_SOLAR[hourIdx],
      )
      const importHeadroom = Math.max(0, safe24x7PreChargeImportCapKw - currentNetDeficit)
      capKw = Math.min(capKw, importHeadroom)
    }
    return capKw
  }

  // O(24) backward suffix precomputation of upcoming peak window lookahead (replaces O(24²) inner loops!)
  SCRATCH_NEXT_WIN_IDX.fill(-1)
  if (hasBattery && peakWindows.length > 0) {
    for (let wIdx = 0; wIdx < peakWindows.length; wIdx++) {
      const win = peakWindows[wIdx]
      let accSolar = 0
      let accGrid = 0
      let cur = (win.startHour + 23) % 24
      for (let steps = 0; steps < 24; steps++) {
        if (SCRATCH_IS_PEAK[cur]) break
        SCRATCH_NEXT_WIN_IDX[cur] = wIdx
        SCRATCH_FUTURE_SOLAR[cur] = accSolar
        SCRATCH_FUTURE_GRID[cur] = accGrid

        const surplus =
          Math.max(0, SCRATCH_CLAMPED_SOLAR[cur] - (SCRATCH_LOAD[cur] + parasiticKw)) +
          SCRATCH_CLIPPED_DC[cur]
        const solarUsed = Math.min(maxChargeKw, surplus)
        if (solarUsed > 0) accSolar += solarUsed * solarChargeEff
        if (canGridChargeHourForWindow(cur, win)) {
          accGrid += getMaxGridChargeKwAtHour(cur, solarUsed) * oneWayEff
        }
        cur = (cur + 23) % 24
      }
    }
  }

  /**
   * Zero-allocation water-filling demand cap (kW) from current hour `startH` forward across
   * contiguous remaining demand-window deficit hours until the demand window ends OR midday solar
   * surplus (`solarKw > loadKw + parasiticKw + 0.25`) begins refilling the battery.
   */
  let lastCapKw = 0
  let lastLaterEnergyForCapKwh = 0
  const computeRemainingDemandPlan = (startH: number, availableAcKwh: number): void => {
    let len = 0
    let maxDef = 0
    let totalDef = 0
    for (let step = 0; step < 24; step++) {
      const hh = (startH + step) % 24
      if (!demandFlags[hh]) break
      const netSolarH = SCRATCH_CLAMPED_SOLAR[hh] - (SCRATCH_LOAD[hh] + parasiticKw)
      if (step > 0 && netSolarH > 0.25) break
      const def = netSolarH < 0 ? -netSolarH : 0
      SCRATCH_DEFICITS[len++] = def
      if (def > maxDef) maxDef = def
      totalDef += def
    }

    if (len === 0 || maxDef <= 0) {
      lastCapKw = 0
      lastLaterEnergyForCapKwh = 0
      return
    }

    let capKw = 0
    if (totalDef > availableAcKwh) {
      let lo = 0
      let hi = maxDef
      for (let iter = 0; iter < 20; iter++) {
        const mid = (lo + hi) * 0.5
        let needed = 0
        for (let i = 0; i < len; i++) {
          const excess = SCRATCH_DEFICITS[i] - mid
          if (excess > 0) needed += excess < maxDischargeKw ? excess : maxDischargeKw
        }
        if (needed > availableAcKwh) lo = mid
        else hi = mid
      }
      capKw = hi
    }

    let laterEnergy = 0
    for (let i = 1; i < len; i++) {
      const excess = SCRATCH_DEFICITS[i] - capKw
      if (excess > 0) laterEnergy += excess < maxDischargeKw ? excess : maxDischargeKw
    }
    lastCapKw = capKw
    lastLaterEnergyForCapKwh = laterEnergy
  }

  let socKwh = hasBattery
    ? initialSocKwh !== undefined
      ? Math.max(minEnergyKwh, Math.min(totalCapacityKwh, initialSocKwh))
      : Math.min(totalCapacityKwh, minEnergyKwh + usableSwingKwh * 0.4)
    : 0
  let recorded: HourlySimulationPoint[] = []
  let directSolarToLoadKwh = 0
  let solarChargedToBatteryAcEquivKwh = 0

  // Run up to 6 warm-up passes + 1 final recording pass so cyclic midnight SoC strictly converges
  // (or a single sequential pass when explicit `initialSocKwh` is supplied for multi-day off-grid streaks)
  const useSinglePass = !hasBattery || initialSocKwh !== undefined
  const maxWarmupPasses = useSinglePass ? 0 : 6
  let isRecordingPass = useSinglePass

  let totalSolarKwh = 0
  let totalCurtailedSolarKwh = 0
  let totalLoadKwh = 0
  let totalGridImportKwh = 0
  let totalGridExportKwh = 0
  let totalUnmetLoadKwh = 0
  let totalBatteryThroughputKwh = 0
  let maxDemandWindowImportKw = 0
  const importByPeriodKwh: Record<string, number> = useFlatPeriodOut ? EMPTY_RECORD : {}
  const exportByPeriodKwh: Record<string, number> = useFlatPeriodOut ? EMPTY_RECORD : {}

  for (let pass = 0; pass <= maxWarmupPasses; pass++) {
    const socAtStartOfPass = socKwh
    if (isRecordingPass) {
      if (includeHourlyPoints) recorded = []
      directSolarToLoadKwh = 0
      solarChargedToBatteryAcEquivKwh = 0
      totalSolarKwh = 0
      totalCurtailedSolarKwh = 0
      totalLoadKwh = 0
      totalGridImportKwh = 0
      totalGridExportKwh = 0
      totalUnmetLoadKwh = 0
      totalBatteryThroughputKwh = 0
      maxDemandWindowImportKw = 0
      if (!useFlatPeriodOut) {
        for (const k of Object.keys(importByPeriodKwh)) delete importByPeriodKwh[k]
        for (const k of Object.keys(exportByPeriodKwh)) delete exportByPeriodKwh[k]
      }
    }

    for (let h = 0; h < 24; h++) {
      const loadKw = SCRATCH_LOAD[h]
      const period = periods[h]
      const inDemandWin = demandFlags[h]
      const isPeakPeriod = period.tier === 'on-peak' || period.tier === 'mid-peak'
      const isPeakNow = SCRATCH_IS_PEAK[h] === 1

      // Effective AC solar limit when routed through hybrid battery inverter(s)
      let solarKw = SCRATCH_CLAMPED_SOLAR[h]
      // DC-coupled hybrid systems can still capture DC PV above the AC inverter cap directly into the battery!
      const clippedPvAvailableForDcChargeKw = SCRATCH_CLIPPED_DC[h]

      let batteryFlowKw = 0 // + charging (AC-side net), - discharging (AC-side net)
      let dcClippedCapturedKw = 0
      const netSolarAc = solarKw - (loadKw + parasiticKw)

      if (hasBattery && totalCapacityKwh > 0) {
        const headroomStoredKwh = Math.max(0, totalCapacityKwh - socKwh)

        if (netSolarAc > 0 || clippedPvAvailableForDcChargeKw > 0) {
          // 1. Charge from otherwise-clipped DC PV first, then from AC-equivalent surplus solar
          const maxSolarChargeTotal = Math.min(
            maxChargeKw,
            headroomStoredKwh / solarChargeEff,
            Math.max(0, netSolarAc) + clippedPvAvailableForDcChargeKw,
          )
          dcClippedCapturedKw = Math.min(clippedPvAvailableForDcChargeKw, maxSolarChargeTotal)
          const acSurplusSolarChargeKw = Math.max(0, maxSolarChargeTotal - dcClippedCapturedKw)
          let acGridTopUpKw = 0
          let storedGainKwh = (dcClippedCapturedKw + acSurplusSolarChargeKw) * solarChargeEff

          // 2. If we're in an off-peak hour right before an upcoming peak/demand window and
          // solar alone (now + remaining hours before peak) + future grid hours can't hit targetSocKwh,
          // top up just enough from the grid now!
          if (!isPeakNow && peakWindows.length > 0) {
            const winIdx = SCRATCH_NEXT_WIN_IDX[h]
            if (winIdx >= 0) {
              const nextWin = peakWindows[winIdx]
              if (canGridChargeHourForWindow(h, nextWin)) {
                const futureSolarGainKwh = SCRATCH_FUTURE_SOLAR[h]
                const maxFutureGridGainKwh = SCRATCH_FUTURE_GRID[h]
                const socAfterSolar = socKwh + storedGainKwh
                const shortfallStoredKwh = Math.max(
                  0,
                  nextWin.targetSocKwh - (socAfterSolar + futureSolarGainKwh),
                )
                if (shortfallStoredKwh > maxFutureGridGainKwh + 0.01) {
                  const neededNowStoredKwh = shortfallStoredKwh - maxFutureGridGainKwh
                  const remainingHeadroomKwh = Math.max(0, headroomStoredKwh - storedGainKwh)
                  const gridCapKw = getMaxGridChargeKwAtHour(h, maxSolarChargeTotal)
                  acGridTopUpKw = Math.min(
                    gridCapKw,
                    remainingHeadroomKwh / oneWayEff,
                    neededNowStoredKwh / oneWayEff,
                  )
                  storedGainKwh += acGridTopUpKw * oneWayEff
                }
              }
            }
          }

          batteryFlowKw = acSurplusSolarChargeKw + acGridTopUpKw
          socKwh += storedGainKwh

          if (isRecordingPass) {
            solarKw += dcClippedCapturedKw // Account for captured DC-coupled PV in total solar generation
            batteryFlowKw += dcClippedCapturedKw
            solarChargedToBatteryAcEquivKwh += acSurplusSolarChargeKw + dcClippedCapturedKw
          }
        } else {
          // Load exceeds solar by deficitKw
          const deficitKw = -netSolarAc
          const availableStoredKwh = Math.max(0, socKwh - minEnergyKwh)
          const maxAcInverterHeadroom = Math.max(0, maxInverterAcKw - solarKw)
          const maxAcDischargeAvailable = Math.min(
            maxDischargeKw,
            maxAcInverterHeadroom,
            availableStoredKwh * oneWayEff,
          )

          if (isPeakNow) {
            if (inDemandWin) {
              // Dynamic water-filling peak shave across remaining deficit hours until next solar recharge
              computeRemainingDemandPlan(h, availableStoredKwh * oneWayEff)
              const capKw = lastCapKw
              const laterEnergyForCapKwh = lastLaterEnergyForCapKwh
              let targetDischarge = Math.max(0, deficitKw - capKw)

              if (isPeakPeriod) {
                let laterReserveAc = laterEnergyForCapKwh
                if (is24x7Demand) {
                  const floorKw = Math.max(capKw, safe24x7PreChargeImportCapKw)
                  let neededAboveFloor = 0
                  for (let step = 1; step < 24; step++) {
                    const hh = (h + step) % 24
                    const netSolarH = SCRATCH_CLAMPED_SOLAR[hh] - (SCRATCH_LOAD[hh] + parasiticKw)
                    if (netSolarH > 0.25) break
                    const defH = netSolarH < 0 ? -netSolarH : 0
                    const above = defH - floorKw
                    if (above > 0) neededAboveFloor += above < maxDischargeKw ? above : maxDischargeKw
                  }
                  laterReserveAc = Math.min(laterEnergyForCapKwh, neededAboveFloor)
                }
                const spareAcForTou = Math.max(0, availableStoredKwh * oneWayEff - laterReserveAc)
                targetDischarge = Math.max(targetDischarge, Math.min(deficitKw, spareAcForTou))
              }

              const dischargeKw = Math.min(targetDischarge, maxAcDischargeAvailable)
              batteryFlowKw = -dischargeKw
              socKwh -= dischargeKw / oneWayEff
            } else {
              // Pure TOU On-Peak / Mid-Peak window: discharge to eliminate expensive peak imports
              const dischargeKw = Math.min(deficitKw, maxAcDischargeAvailable)
              batteryFlowKw = -dischargeKw
              socKwh -= dischargeKw / oneWayEff
            }
          } else if (peakWindows.length > 0) {
            // Off-Peak hour on a TOU or Windowed-Demand day (including 24/7 Demand + TOU off-peak hours!):
            const winIdx = SCRATCH_NEXT_WIN_IDX[h]
            const nextWin = winIdx >= 0 ? peakWindows[winIdx] : null
            const futureSolarGainKwh = winIdx >= 0 ? SCRATCH_FUTURE_SOLAR[h] : 0
            const maxFutureGridGainKwh = winIdx >= 0 ? SCRATCH_FUTURE_GRID[h] : 0
            let didGridCharge = false

            if (nextWin && canGridChargeHourForWindow(h, nextWin)) {
              const shortfallStoredKwh = Math.max(
                0,
                nextWin.targetSocKwh - (socKwh + futureSolarGainKwh),
              )
              if (shortfallStoredKwh > maxFutureGridGainKwh + 0.01) {
                const neededNowStoredKwh = shortfallStoredKwh - maxFutureGridGainKwh
                const gridCapKw = getMaxGridChargeKwAtHour(h, 0)
                const gridChargeKw = Math.min(
                  gridCapKw,
                  headroomStoredKwh / oneWayEff,
                  neededNowStoredKwh / oneWayEff,
                )
                if (gridChargeKw > 0.005) {
                  batteryFlowKw = gridChargeKw
                  socKwh += gridChargeKw * oneWayEff
                  didGridCharge = true
                }
              }
            }

            if (!didGridCharge) {
              if (is24x7Demand) {
                const holdFloorKwh = nextWin
                  ? Math.max(
                      minEnergyKwh,
                      nextWin.targetSocKwh - futureSolarGainKwh - maxFutureGridGainKwh,
                    )
                  : minEnergyKwh
                const spareStoredKwh = Math.max(0, socKwh - holdFloorKwh)
                computeRemainingDemandPlan(h, spareStoredKwh * oneWayEff)
                const targetDemandShave = Math.max(0, deficitKw - lastCapKw)
                const freeSolarFloorKwh = nextWin
                  ? Math.max(minEnergyKwh, nextWin.targetSocKwh - futureSolarGainKwh)
                  : minEnergyKwh
                const freeSolarDischargeAc = Math.max(0, socKwh - freeSolarFloorKwh) * oneWayEff
                const dischargeKw = Math.min(
                  maxAcDischargeAvailable,
                  Math.max(targetDemandShave, Math.min(deficitKw, freeSolarDischargeAc)),
                )
                batteryFlowKw = -dischargeKw
                socKwh -= dischargeKw / oneWayEff
              } else {
                const noChurnFloorKwh = nextWin
                  ? Math.max(minEnergyKwh, nextWin.targetSocKwh - futureSolarGainKwh)
                  : minEnergyKwh
                if (socKwh > noChurnFloorKwh + 0.01) {
                  const spareAc = Math.min(
                    maxAcDischargeAvailable,
                    (socKwh - noChurnFloorKwh) * oneWayEff,
                  )
                  const dischargeKw = Math.min(deficitKw, spareAc)
                  batteryFlowKw = -dischargeKw
                  socKwh -= dischargeKw / oneWayEff
                }
              }
            }
          } else if (inDemandWin) {
            // Flat-rate + 24/7 demand plan (no TOU): pure water-filling peak demand shaving
            computeRemainingDemandPlan(h, availableStoredKwh * oneWayEff)
            const targetDischarge = Math.max(0, deficitKw - lastCapKw)
            const dischargeKw = Math.min(targetDischarge, maxAcDischargeAvailable)
            batteryFlowKw = -dischargeKw
            socKwh -= dischargeKw / oneWayEff
          } else {
            // Simple flat plan without demand charge or active TOU today: pure solar self-consumption down to backup %
            const dischargeKw = Math.min(deficitKw, maxAcDischargeAvailable)
            batteryFlowKw = -dischargeKw
            socKwh -= dischargeKw / oneWayEff
          }
        }
      }

      socKwh = Math.max(minEnergyKwh, Math.min(totalCapacityKwh, socKwh))

      // Net power balance after solar, battery, and inverter/thermal overhead:
      // rawNetKw > 0 => power deficit (grid import, or unmet/generator load when off-grid)
      // rawNetKw < 0 => excess solar (grid export when grid-tied, or inverter-curtailed solar in zero-export/off-grid)
      const rawNetKw = loadKw + parasiticKw + batteryFlowKw - solarKw
      let gridImportKw = 0
      let gridExportKw = 0
      let curtailedSolarKw = 0
      let unmetLoadKw = 0
      let deliveredSolarKw = solarKw

      if (rawNetKw >= 0) {
        if (isOffGrid) {
          unmetLoadKw = rawNetKw
        } else {
          gridImportKw = rawNetKw
        }
      } else {
        const excessSolarKw = -rawNetKw
        if (isZeroExport || isOffGrid) {
          curtailedSolarKw = excessSolarKw
          deliveredSolarKw = Math.max(0, solarKw - curtailedSolarKw)
        } else {
          gridExportKw = excessSolarKw
        }
      }

      if (isRecordingPass) {
        directSolarToLoadKwh += Math.min(Math.max(0, deliveredSolarKw - dcClippedCapturedKw), loadKw)
        if (includeHourlyPoints) {
          const rSolar = Math.round(deliveredSolarKw * 1000) / 1000
          const rCurt = Math.round(curtailedSolarKw * 1000) / 1000
          const rLoad = Math.round(loadKw * 1000) / 1000
          const rParasitic = Math.round(parasiticKw * 1000) / 1000
          const rFlow = Math.round(batteryFlowKw * 1000) / 1000
          const rImp = Math.round(gridImportKw * 1000) / 1000
          const rExp = Math.round(gridExportKw * 1000) / 1000
          const rUnmet = Math.round(unmetLoadKw * 1000) / 1000
          totalSolarKwh += rSolar
          totalCurtailedSolarKwh += rCurt
          totalLoadKwh += rLoad
          totalGridImportKwh += rImp
          totalGridExportKwh += rExp
          totalUnmetLoadKwh += rUnmet
          if (rFlow < 0) totalBatteryThroughputKwh += -rFlow
          if (inDemandWin && rImp > maxDemandWindowImportKw) maxDemandWindowImportKw = rImp
          importByPeriodKwh[period.id] = (importByPeriodKwh[period.id] ?? 0) + rImp
          exportByPeriodKwh[period.id] = (exportByPeriodKwh[period.id] ?? 0) + rExp
          recorded.push({
            hour: h,
            label: formatHourLabel(h),
            solarKw: rSolar,
            curtailedSolarKw: rCurt,
            loadKw: rLoad,
            ...(rParasitic > 0 ? { parasiticLoadKw: rParasitic } : {}),
            batteryFlowKw: rFlow,
            batterySocPct:
              totalCapacityKwh > 0 ? Math.round((socKwh / totalCapacityKwh) * 1000) / 10 : 0,
            gridImportKw: rImp,
            gridExportKw: rExp,
            unmetLoadKw: rUnmet,
            ratePeriodId: period.id,
            ratePeriodName: period.name,
            rateTier: period.tier,
            energyRatePerKwh: period.energyRatePerKwh,
            isDemandWindow: inDemandWin,
          })
        } else {
          totalSolarKwh += deliveredSolarKw
          totalCurtailedSolarKwh += curtailedSolarKw
          totalLoadKwh += loadKw
          totalGridImportKwh += gridImportKw
          totalGridExportKwh += gridExportKw
          totalUnmetLoadKwh += unmetLoadKw
          if (batteryFlowKw < 0) totalBatteryThroughputKwh += -batteryFlowKw
          if (inDemandWin && gridImportKw > maxDemandWindowImportKw) {
            maxDemandWindowImportKw = gridImportKw
          }
          if (useFlatPeriodOut) {
            const pIdx = periodIndexByHour![h]
            if (pIdx >= 0) {
              outImportByPeriod![pIdx] += gridImportKw
              outExportByPeriod![pIdx] += gridExportKw
            }
          } else {
            importByPeriodKwh[period.id] = (importByPeriodKwh[period.id] ?? 0) + gridImportKw
            exportByPeriodKwh[period.id] = (exportByPeriodKwh[period.id] ?? 0) + gridExportKw
          }
        }
      }
    }

    if (isRecordingPass) break

    // Check cyclic midnight SoC convergence; once converged (or on final warm-up pass), next pass records!
    if (Math.abs(socKwh - socAtStartOfPass) < 0.002 || pass === maxWarmupPasses - 1) {
      isRecordingPass = true
    }
  }

  // True solar self-consumption: direct PV-to-load plus PV-charged battery energy delivered to load
  // (never counts grid-arbitrage pre-charging as solar self-consumption!)
  const solarDeliveredViaBatteryKwh = solarChargedToBatteryAcEquivKwh * solarChargeEff * oneWayEff
  const totalSelfConsumedKwh = Math.min(
    totalLoadKwh,
    totalSolarKwh,
    Math.max(0, directSolarToLoadKwh + solarDeliveredViaBatteryKwh),
  )

  return {
    hourly: recorded,
    endingSocKwh: socKwh,
    totalSolarKwh,
    totalCurtailedSolarKwh,
    totalLoadKwh,
    totalGridImportKwh,
    totalGridExportKwh,
    totalUnmetLoadKwh,
    totalSelfConsumedKwh,
    totalBatteryThroughputKwh,
    totalStandbyKwh: hasBattery ? standbyKw * 24 : 0,
    totalHeaterKwh: hasBattery ? thermal.heaterKw * 24 : 0,
    thermalCapacityFactor: thermal.capacityFactor,
    maxDemandWindowImportKw,
    importByPeriodKwh,
    exportByPeriodKwh,
  }
}

/**
 * Aggregates hourly solar output (12x24 kW, plus optional 8,760-hour continuous TMY array)
 * for a given panel count allocated across ranked roof planes (best-performing faces filled first).
 */
export function buildAggregatedSolarMatrix(
  rankedPlanes: RoofPlaneAnalysis[],
  totalPanels: number,
): {
  monthlyHourlySolarKw: number[][]
  hourlySolarKw8760?: Float32Array
  weightedSnowLossPct?: number
  allocations: Array<{
    planeId: string
    planeName: string
    panelCount: number
    maxPanels: number
    specificYield: number
  }>
} {
  const monthlyHourlySolarKw: number[][] = Array.from({ length: 12 }, () =>
    new Array<number>(24).fill(0),
  )
  const allocations: Array<{
    planeId: string
    planeName: string
    panelCount: number
    maxPanels: number
    specificYield: number
  }> = []

  let remaining = Math.max(0, Math.round(totalPanels))
  let allAssignedHave8760 = rankedPlanes.length > 0
  let anyPlaneHas8760 = false
  let snowLossWeightedSum = 0
  let snowLossWeight = 0

  for (const plane of rankedPlanes) {
    if (plane.dailyHourlyKwPerPanel && plane.dailyHourlyKwPerPanel.length === 8760) {
      anyPlaneHas8760 = true
    }
    const assigned = Math.min(remaining, plane.maxPanels)
    remaining -= assigned
    allocations.push({
      planeId: plane.planeId,
      planeName: plane.planeName,
      panelCount: assigned,
      maxPanels: plane.maxPanels,
      specificYield: plane.specificYieldKwhPerKw,
    })

    if (assigned > 0) {
      if (!plane.dailyHourlyKwPerPanel || plane.dailyHourlyKwPerPanel.length !== 8760) {
        allAssignedHave8760 = false
      }
      if (plane.annualSnowLossPct !== undefined) {
        snowLossWeightedSum += plane.annualSnowLossPct * assigned
        snowLossWeight += assigned
      }
      for (let m = 0; m < 12; m++) {
        for (let h = 0; h < 24; h++) {
          monthlyHourlySolarKw[m][h] += plane.monthlyHourlyKwPerPanel[m][h] * assigned
        }
      }
    }
  }

  let hourlySolarKw8760: Float32Array | undefined
  if ((totalPanels === 0 && anyPlaneHas8760) || (totalPanels > 0 && allAssignedHave8760 && anyPlaneHas8760)) {
    hourlySolarKw8760 = new Float32Array(8760)
    let rem8760 = Math.max(0, Math.round(totalPanels))
    for (const plane of rankedPlanes) {
      const assigned = Math.min(rem8760, plane.maxPanels)
      rem8760 -= assigned
      const src = plane.dailyHourlyKwPerPanel
      if (assigned > 0 && src && src.length === 8760) {
        for (let i = 0; i < 8760; i++) {
          hourlySolarKw8760[i] += src[i] * assigned
        }
      }
    }
  }

  const weightedSnowLossPct =
    snowLossWeight > 0
      ? Math.round((snowLossWeightedSum / snowLossWeight) * 10) / 10
      : undefined

  return { monthlyHourlySolarKw, hourlySolarKw8760, weightedSnowLossPct, allocations }
}

/**
 * Computes strictly energy-conserving daily HVAC/weather load multipliers across all 365 days
 * from real daily mean/max temperatures and daily irradiance.
 * Cold winter storm days drive higher heating draw and hot summer afternoons drive higher AC draw,
 * while guaranteeing each calendar month's mean multiplier is exactly 1.000 (exact kWh conservation).
 */
export function buildWeatherCoupledDailyLoadMultipliers(
  profile: HouseholdProfile,
  siteWeather: SiteWeatherProfile,
): Float32Array {
  const mults = new Float32Array(365)
  const sizeFactor = Math.max(0.5, Math.min(4.0, profile.homeSizeSqFt / 2000))
  const envelope = getHomeEnvelopeSpec(profile.homeEnvelope)

  // Heating sensitivity per Heating Degree Day (°C below 18°C) relative to household baseload
  let heatSens = 0.015 * envelope.heatingMult
  if (profile.heatingUnits > 0) {
    if (profile.heating === 'electric-resistance') {
      heatSens = 0.13 * Math.sqrt(sizeFactor) * envelope.heatingMult
    } else if (profile.heating === 'electric-heat-pump') {
      heatSens = 0.075 * Math.sqrt(sizeFactor) * envelope.heatingMult
    } else if (profile.heating === 'dual-fuel') {
      heatSens = 0.035 * Math.sqrt(sizeFactor) * envelope.heatingMult
    } else if (profile.heating === 'gas-propane') {
      heatSens = 0.012 * envelope.heatingMult
    }
  }
  if (profile.wholeHouseHumidifier === 'steam') {
    heatSens += 0.018 * envelope.infiltrationFactor
  }

  // Cooling sensitivity per Cooling Degree Day (°C above threshold)
  let coolSens = 0
  if (profile.coolingUnits > 0 && profile.cooling !== 'none') {
    if (profile.cooling === 'central-ac') {
      coolSens = 0.11 * Math.sqrt(sizeFactor) * envelope.coolingMult
    } else if (profile.cooling === 'mini-split') {
      coolSens = 0.075 * Math.sqrt(sizeFactor) * envelope.coolingMult
    } else if (profile.cooling === 'swamp-cooler') {
      coolSens = 0.03 * envelope.coolingMult
    }
  }
  const dehumSens = profile.hasWholeHouseDehumidifier ? 0.025 * envelope.infiltrationFactor : 0
  if (profile.hasWholeHouseDehumidifier) {
    coolSens += 0.02 * envelope.infiltrationFactor
  }

  const dailyRh = siteWeather.dailyMeanRelativeHumidityPct

  for (let m = 0; m < 12; m++) {
    const days = DAYS_IN_MONTH[m]
    const startDay = MONTH_START_DAY_INDEX[m]

    // First pass: mean daily GHI for this month to detect unusually dark overcast days
    let monthGhiSum = 0
    const dayGhi = new Float32Array(days)
    for (let d = 0; d < days; d++) {
      const base = (startDay + d) * 24
      let s = 0
      for (let h = 0; h < 24; h++) s += siteWeather.hourlyGhiWm2[base + h]
      dayGhi[d] = s
      monthGhiSum += s
    }
    const meanDayGhi = Math.max(1, monthGhiSum / days)

    // Raw weather-coupled daily weight
    const raw = new Float64Array(days)
    let rawSum = 0
    for (let d = 0; d < days; d++) {
      const dayIdx = startDay + d
      const tMean = siteWeather.dailyMeanTempC[dayIdx] ?? 10
      const tMax = siteWeather.dailyMaxTempC[dayIdx] ?? tMean + 7
      const hdd = Math.max(0, 18.0 - tMean)
      const cdd = Math.max(Math.max(0, tMean - 18.3), Math.max(0, tMax - 23.0) * 0.55)
      // Daily outdoor dew-point latent cooling & dehumidifier drive on muggy days
      let latentBonus = 0
      if (dailyRh && (coolSens > 0 || dehumSens > 0)) {
        const rhToday = dailyRh[dayIdx]
        if (rhToday > 0) {
          const dewC = computeDewPointC(tMean, rhToday)
          const excessDew = Math.max(0, dewC - 13)
          latentBonus = (coolSens * 0.35 + dehumSens) * excessDew
        }
      }
      // Subtle +5% indoor lighting/occupancy lift on heavily overcast days
      const cloudBoost = dayGhi[d] < meanDayGhi * 0.55 ? 0.05 : 0
      const w = 1.0 + heatSens * hdd + coolSens * cdd + latentBonus + cloudBoost
      raw[d] = w
      rawSum += w
    }

    // Normalize -> gentle clamp [0.6, 1.6] -> exact re-normalization so sum === days
    const norm1 = new Float64Array(days)
    let sum2 = 0
    for (let d = 0; d < days; d++) {
      const v = rawSum > 0 ? (raw[d] * days) / rawSum : 1.0
      const clamped = Math.max(0.6, Math.min(1.6, v))
      norm1[d] = clamped
      sum2 += clamped
    }
    for (let d = 0; d < days; d++) {
      mults[startDay + d] = sum2 > 0 ? (norm1[d] * days) / sum2 : 1.0
    }
  }

  return mults
}

/**
 * Checks whether Saturday (`dayOfWeek = 6`) has a distinct tariff schedule from Sunday (`dayOfWeek = 0`)
 * in month `m` (e.g. Mon–Sat TOU plans vs. Mon–Fri or daily TOU schedules).
 */
function saturdayDiffersFromSunday(plan: RatePlan, month: number): boolean {
  for (let h = 0; h < 24; h++) {
    if (getRatePeriodForHour(plan, month, 6, h).id !== getRatePeriodForHour(plan, month, 0, h).id) {
      return true
    }
    if (isDemandWindowHour(plan, 6, h, month) !== isDemandWindowHour(plan, 0, h, month)) {
      return true
    }
  }
  return false
}

/**
 * Evaluates a full 12-month simulation and utility bill calculation for a specific
 * RatePlan, Solar panel count, and Battery unit count — including exact 3-day-type
 * weighting (Mon–Fri, Sat, Sun) and utility-accurate net metering rollover:
 *  - 'single-bank' (1:1 kWh rollover priced at each month's active seasonal/weighted rate)
 *  - 'dollar-bank' (exports monetized at prevailing TOU retail rate into a rolling dollar credit bank)
 *  - 'separate-tou-banks' (1:1 kWh banks isolated by TOU tier across seasons)
 *  - 'avoided-cost-instant' (instant wholesale export credit)
 */
export function evaluateRatePlan(params: {
  plan: RatePlan
  rankedPlanes: RoofPlaneAnalysis[]
  panelSpec: SolarPanelSpec
  panelCount: number
  batterySpec: BatterySpec
  batteryUnits: number
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  gridMode?: GridConnectionMode
  /** Optional 8,760-hour Open-Meteo TMY weather for continuous 365-day simulation */
  siteWeather?: SiteWeatherProfile
  /** Optional client-side imported Green Button / interval load telemetry for direct 8,760-hr replay */
  importedLoad?: ImportedLoadTelemetry | null
  /** Internal optimization: skip building 24-hour chart series during recommender candidate sweeps */
  skipChartCurves?: boolean
  /** Internal optimization: build Standard Day unmet metrics without Storm Day chart re-simulation */
  skipStormCharts?: boolean
}): RatePlanEvaluation {
  const {
    plan,
    rankedPlanes,
    panelSpec,
    panelCount,
    batterySpec,
    batteryUnits,
    householdProfile,
    monthlyUsageKwh,
    climate,
    gridMode = 'grid-tied',
    siteWeather,
    importedLoad,
    skipChartCurves = false,
    skipStormCharts = false,
  } = params

  const isOffGrid = gridMode === 'off-grid'
  const isNetBillingMode =
    !isOffGrid && (gridMode === 'net-billing' || plan.netMetering.mode === 'avoided-cost-instant')
  const { monthlyHourlySolarKw, hourlySolarKw8760, weightedSnowLossPct } =
    buildAggregatedSolarMatrix(rankedPlanes, panelCount)

  const totalBatteryCapacityKwh = batteryUnits * batterySpec.usableCapacityKwh
  const resolvedBackupReserve = resolveBatteryBackupReserve({
    householdProfile,
    monthlyUsageKwh,
    totalBatteryCapacityKwh,
    importedLoad,
  })

  const hasImported8760 = Boolean(
    importedLoad && importedLoad.hourlyLoadKw8760.length === HOURS_PER_YEAR,
  )
  const isMonthMeasured = (m: number): boolean =>
    Boolean(hasImported8760 && importedLoad!.measuredMonths[m])

  const effectiveReservePct = isOffGrid
    ? Math.max(
        MIN_OFF_GRID_RESERVE_PCT,
        resolvedBackupReserve.enabled ? resolvedBackupReserve.effectiveReservePct : 10,
      )
    : resolvedBackupReserve.enabled
      ? resolvedBackupReserve.effectiveReservePct
      : 0

  const useContinuous365Day = Boolean(
    siteWeather &&
      siteWeather.hourlyGhiWm2.length === HOURS_PER_YEAR &&
      hourlySolarKw8760 &&
      hourlySolarKw8760.length === HOURS_PER_YEAR,
  )

  interface RawMonthSim {
    month: number
    days: number
    weekdayHourly: HourlySimulationPoint[]
    sundayHourly: HourlySimulationPoint[]
    stormWeekdayHourly: HourlySimulationPoint[]
    stormSundayHourly: HourlySimulationPoint[]
    peakDemandKw: number
    importByPeriodKwh: Record<string, number>
    exportByPeriodKwh: Record<string, number>
    solarGenerationKwh: number
    curtailedSolarKwh: number
    homeLoadKwh: number
    gridImportKwh: number
    gridExportKwh: number
    unmetLoadKwh: number
    selfConsumedKwh: number
    batteryThroughputKwh: number
    standbyKwh: number
    heaterKwh: number
    avgThermalCapFactor: number
  }

  let rawMonthSims: RawMonthSim[]

  if (useContinuous365Day && siteWeather && hourlySolarKw8760) {
    // =========================================================================
    // TRUE CONTINUOUS 365-DAY (8,760-HOUR) WEATHER-COUPLED SIMULATION
    // Preserves real diurnal cloud asymmetry, multi-day storm streaks, roof snow
    // cover events, and temperature-correlated daily HVAC loads with continuous
    // midnight SoC carryover across all 365 days of the year!
    // =========================================================================
    const offGridPeriod: RatePeriod = {
      id: 'off-grid',
      name: 'Off-Grid',
      tier: 'flat',
      energyRatePerKwh: 0,
      color: RATE_TIER_COLORS.offGrid,
    }
    const offGridPeriods24 = Array.from({ length: 24 }, () => offGridPeriod)
    const falseFlags24 = Array.from({ length: 24 }, () => false)

    // Precompute 12×3 (Sunday=0, Weekday=1, Saturday=2) tariff, period index & demand tables once
    const periodIdToIndex = new Map<string, number>()
    for (let i = 0; i < plan.periods.length; i++) {
      periodIdToIndex.set(plan.periods[i].id, i)
    }
    const numPeriods = plan.periods.length

    const cachedPeriods: RatePeriod[][][] = Array.from({ length: 12 }, (_, m) =>
      [0, 3, 6].map((dow) =>
        isOffGrid
          ? offGridPeriods24
          : Array.from({ length: 24 }, (_, h) => getRatePeriodForHour(plan, m, dow, h)),
      ),
    )
    const cachedPeriodIndices: Int8Array[][] = Array.from({ length: 12 }, (_, m) =>
      [0, 1, 2].map((dt) => {
        const arr = new Int8Array(24)
        for (let h = 0; h < 24; h++) {
          arr[h] = isOffGrid ? -1 : (periodIdToIndex.get(cachedPeriods[m][dt][h].id) ?? -1)
        }
        return arr
      }),
    )
    const cachedDemandFlags: boolean[][][] = Array.from({ length: 12 }, (_, m) =>
      [0, 3, 6].map((dow) =>
        isOffGrid
          ? falseFlags24
          : Array.from({ length: 24 }, (_, h) => isDemandWindowHour(plan, dow, h, m)),
      ),
    )

    const monthlyLoads = Array.from({ length: 12 }, (_, m) =>
      getMonthlyHourlyLoadKw(
        householdProfile,
        m,
        monthlyUsageKwh[m] ?? 800,
        DAYS_IN_MONTH[m],
        climate[m]?.avgTempC,
      ),
    )
    const dailyLoadMults = buildWeatherCoupledDailyLoadMultipliers(householdProfile, siteWeather)

    const totalCapKwh = batteryUnits * batterySpec.usableCapacityKwh
    const clampedRes = isOffGrid
      ? Math.min(MAX_SIMULATION_RESERVE_PCT, Math.max(MIN_OFF_GRID_RESERVE_PCT, effectiveReservePct))
      : Math.min(MAX_SIMULATION_RESERVE_PCT, Math.max(0, effectiveReservePct))
    const minSocKwh = totalCapKwh * (clampedRes / 100)
    let runningSoc =
      batteryUnits > 0 ? Math.max(minSocKwh, totalCapKwh * (isOffGrid ? 0.75 : 0.45)) : 0

    // Reusable 24-hour scratch buffers for zero-GC-pressure inner 365-day loop
    const daySolarBuf = new Float32Array(24)
    const dayLoadBuf = new Float32Array(24)
    const dummyPeriodImp = new Float64Array(Math.max(1, numPeriods))
    const dummyPeriodExp = new Float64Array(Math.max(1, numPeriods))
    const monthPeriodImp = new Float64Array(Math.max(1, numPeriods))
    const monthPeriodExp = new Float64Array(Math.max(1, numPeriods))

    const fillDayBuffers = (dayIdx: number, monthIdx: number, isWeekend: boolean) => {
      const baseHour = dayIdx * 24
      if (isMonthMeasured(monthIdx) && importedLoad) {
        const src8760 = importedLoad.hourlyLoadKw8760
        for (let h = 0; h < 24; h++) {
          daySolarBuf[h] = hourlySolarKw8760[baseHour + h]
          dayLoadBuf[h] = Math.max(0, src8760[baseHour + h] ?? 0)
        }
        return
      }
      const baseLoadArr = isWeekend ? monthlyLoads[monthIdx].sundayKw : monthlyLoads[monthIdx].weekdayKw
      const baseEvArr = isWeekend ? monthlyLoads[monthIdx].sundayEvKw : monthlyLoads[monthIdx].weekdayEvKw
      const mult = dailyLoadMults[dayIdx]
      for (let h = 0; h < 24; h++) {
        daySolarBuf[h] = hourlySolarKw8760[baseHour + h]
        const evKw = baseEvArr[h]
        dayLoadBuf[h] = Math.max(0, baseLoadArr[h] - evKw) * mult + evKw
      }
    }

    // 10-day late-December warm-up so Jan 1 begins with realistic winter midnight SoC
    if (batteryUnits > 0) {
      const decMeasured = isMonthMeasured(11)
      for (let d = 355; d < 365; d++) {
        const dow =
          decMeasured && importedLoad?.dayOfWeekByDay365?.length === 365
            ? importedLoad.dayOfWeekByDay365[d]
            : (d + 1) % 7
        const dayTypeIdx = dow === 0 ? 0 : dow === 6 ? 2 : 1
        fillDayBuffers(d, 11, dow === 0 || dow === 6)
        const warm = simulateDay({
          plan,
          month: 11,
          dayOfWeek: dow,
          hourlySolarKw: daySolarBuf,
          hourlyLoadKw: dayLoadBuf,
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: siteWeather.dailyMeanTempC[d] ?? climate[11]?.avgTempC ?? 5,
          initialSocKwh: runningSoc,
          precomputedPeriods: cachedPeriods[11][dayTypeIdx],
          precomputedDemandFlags: cachedDemandFlags[11][dayTypeIdx],
          periodIndexByHour: cachedPeriodIndices[11][dayTypeIdx],
          outImportByPeriod: dummyPeriodImp,
          outExportByPeriod: dummyPeriodExp,
          includeHourlyPoints: false,
        })
        runningSoc = warm.endingSocKwh
      }
    }

    rawMonthSims = Array.from({ length: 12 }, (_, m) => {
      const days = DAYS_IN_MONTH[m]
      const startDay = MONTH_START_DAY_INDEX[m]

      let solarGenerationKwh = 0
      let curtailedSolarKwh = 0
      let homeLoadKwh = 0
      let gridImportKwh = 0
      let gridExportKwh = 0
      let unmetLoadKwh = 0
      let selfConsumedKwh = 0
      let batteryThroughputKwh = 0
      let standbyKwh = 0
      let heaterKwh = 0
      let thermalCapFactorSum = 0
      let maxObservedDemandKw = 0
      monthPeriodImp.fill(0)
      monthPeriodExp.fill(0)

      let worstWeekdayIdx = startDay
      let worstWeekdayStartSoc = runningSoc
      let worstWeekdayScore = -Infinity

      let worstSundayIdx = startDay
      let worstSundayStartSoc = runningSoc
      let worstSundayScore = -Infinity

      let worstDemandDayIdx = startDay
      let worstDemandDow = 3
      let worstDemandIsWeekend = false
      let worstDemandStartSoc = runningSoc
      let worstDemandDeficit = -Infinity

      const monthMeasured = isMonthMeasured(m)
      for (let d = 0; d < days; d++) {
        const dayIdx = startDay + d
        const rawDow =
          monthMeasured && importedLoad?.dayOfWeekByDay365?.length === 365
            ? importedLoad.dayOfWeekByDay365[dayIdx]
            : (dayIdx + 1) % 7 // 0=Sun, 1..5=Mon..Fri, 6=Sat
        const isHolidayOffPeak =
          !isOffGrid && Boolean(plan.holidayOffPeak) && US_UTILITY_HOLIDAY_DAY_INDICES.has(dayIdx)
        const dow = isHolidayOffPeak ? 0 : rawDow
        const isWeekend = rawDow === 0 || rawDow === 6
        const dayTypeIdx = dow === 0 ? 0 : dow === 6 ? 2 : 1
        const startSocToday = runningSoc

        fillDayBuffers(dayIdx, m, isWeekend)
        const dayAmbientTempC = siteWeather.dailyMeanTempC[dayIdx] ?? climate[m]?.avgTempC ?? 15

        const dayOut = simulateDay({
          plan,
          month: m,
          dayOfWeek: dow,
          hourlySolarKw: daySolarBuf,
          hourlyLoadKw: dayLoadBuf,
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: dayAmbientTempC,
          initialSocKwh: startSocToday,
          precomputedPeriods: cachedPeriods[m][dayTypeIdx],
          precomputedDemandFlags: cachedDemandFlags[m][dayTypeIdx],
          periodIndexByHour: cachedPeriodIndices[m][dayTypeIdx],
          outImportByPeriod: monthPeriodImp,
          outExportByPeriod: monthPeriodExp,
          includeHourlyPoints: false,
        })
        runningSoc = dayOut.endingSocKwh

        solarGenerationKwh += dayOut.totalSolarKwh
        curtailedSolarKwh += dayOut.totalCurtailedSolarKwh
        homeLoadKwh += dayOut.totalLoadKwh
        gridImportKwh += dayOut.totalGridImportKwh
        gridExportKwh += dayOut.totalGridExportKwh
        unmetLoadKwh += dayOut.totalUnmetLoadKwh
        selfConsumedKwh += dayOut.totalSelfConsumedKwh
        batteryThroughputKwh += dayOut.totalBatteryThroughputKwh
        standbyKwh += dayOut.totalStandbyKwh
        heaterKwh += dayOut.totalHeaterKwh
        thermalCapFactorSum += dayOut.thermalCapacityFactor
        if (dayOut.maxDemandWindowImportKw > maxObservedDemandKw) {
          maxObservedDemandKw = dayOut.maxDemandWindowImportKw
        }

        // Track hardest real weather / storm day in this month for the Cloudy Storm Day chart
        if (!skipChartCurves && !skipStormCharts) {
          const stormSeverity =
            dayOut.totalUnmetLoadKwh * 100 +
            (dayOut.totalLoadKwh - dayOut.totalSolarKwh) +
            (batteryUnits > 0 ? (totalCapKwh - startSocToday) * 0.15 : 0)

          if (!isWeekend && stormSeverity > worstWeekdayScore) {
            worstWeekdayScore = stormSeverity
            worstWeekdayIdx = dayIdx
            worstWeekdayStartSoc = startSocToday
          } else if (isWeekend && stormSeverity > worstSundayScore) {
            worstSundayScore = stormSeverity
            worstSundayIdx = dayIdx
            worstSundayStartSoc = startSocToday
          }
        }

        // Track highest net peak-demand deficit day for monthly demand-charge peak event
        if (!isOffGrid && plan.demandCharge) {
          const dFlags = cachedDemandFlags[m][dayTypeIdx]
          let maxHourDef = -Infinity
          for (let h = 0; h < 24; h++) {
            if (dFlags[h]) {
              const def = dayLoadBuf[h] - daySolarBuf[h]
              if (def > maxHourDef) maxHourDef = def
            }
          }
          if (maxHourDef > worstDemandDeficit) {
            worstDemandDeficit = maxHourDef
            worstDemandDayIdx = dayIdx
            worstDemandDow = dow
            worstDemandIsWeekend = isWeekend
            worstDemandStartSoc = startSocToday
          }
        }
      }

      const importByPeriodKwh: Record<string, number> = {}
      const exportByPeriodKwh: Record<string, number> = {}
      if (!isOffGrid) {
        for (let i = 0; i < numPeriods; i++) {
          const pid = plan.periods[i].id
          if (monthPeriodImp[i] > 0) importByPeriodKwh[pid] = monthPeriodImp[i]
          if (monthPeriodExp[i] > 0) exportByPeriodKwh[pid] = monthPeriodExp[i]
        }
      }

      // Peak monthly demand-charge coincidence event on the actual worst demand-window weather day
      let peakDemandKw = maxObservedDemandKw
      if (!isOffGrid && plan.demandCharge) {
        if (monthMeasured && importedLoad) {
          // Measured 8,760-hr replay already captures real day-to-day load peaks across all days;
          // apply only the measured sub-hourly burst ratio for 15-min or 30-min demand billing.
          const intervalMin = plan.demandCharge.intervalMinutes ?? 60
          const burstFactor =
            intervalMin <= 15
              ? (importedLoad.burstRatio15MinByMonth[m] ?? 1.18)
              : intervalMin <= 30
                ? (importedLoad.burstRatio30MinByMonth[m] ?? 1.08)
                : 1.0
          if (burstFactor > 1.001) {
            const dTypeIdx = worstDemandDow === 0 ? 0 : worstDemandDow === 6 ? 2 : 1
            fillDayBuffers(worstDemandDayIdx, m, worstDemandIsWeekend)
            const peakEventSim = simulateDay({
              plan,
              month: m,
              dayOfWeek: worstDemandDow,
              hourlySolarKw: daySolarBuf,
              hourlyLoadKw: dayLoadBuf,
              batterySpec,
              batteryUnits,
              reservePct: effectiveReservePct,
              gridMode,
              ambientTempC:
                siteWeather.dailyMeanTempC[worstDemandDayIdx] ?? climate[m]?.avgTempC ?? 15,
              initialSocKwh: worstDemandStartSoc,
              measuredDemandBurstFactor: burstFactor,
              precomputedPeriods: cachedPeriods[m][dTypeIdx],
              precomputedDemandFlags: cachedDemandFlags[m][dTypeIdx],
              periodIndexByHour: cachedPeriodIndices[m][dTypeIdx],
              outImportByPeriod: dummyPeriodImp,
              outExportByPeriod: dummyPeriodExp,
              includeHourlyPoints: false,
            })
            peakDemandKw = Math.max(maxObservedDemandKw, peakEventSim.maxDemandWindowImportKw)
          }
        } else {
          const dTypeIdx = worstDemandDow === 0 ? 0 : worstDemandDow === 6 ? 2 : 1
          fillDayBuffers(worstDemandDayIdx, m, worstDemandIsWeekend)
          const peakEventSim = simulateDay({
            plan,
            month: m,
            dayOfWeek: worstDemandDow,
            hourlySolarKw: daySolarBuf,
            hourlyLoadKw: dayLoadBuf,
            hourlyEvKw: worstDemandIsWeekend ? monthlyLoads[m].sundayEvKw : monthlyLoads[m].weekdayEvKw,
            batterySpec,
            batteryUnits,
            reservePct: effectiveReservePct,
            gridMode,
            ambientTempC:
              siteWeather.dailyMeanTempC[worstDemandDayIdx] ?? climate[m]?.avgTempC ?? 15,
            initialSocKwh: worstDemandStartSoc,
            demandWindowSpikeFactor: monthlyLoads[m].peakSpikeFactor,
            precomputedPeriods: cachedPeriods[m][dTypeIdx],
            precomputedDemandFlags: cachedDemandFlags[m][dTypeIdx],
            periodIndexByHour: cachedPeriodIndices[m][dTypeIdx],
            outImportByPeriod: dummyPeriodImp,
            outExportByPeriod: dummyPeriodExp,
            includeHourlyPoints: false,
          })
          peakDemandKw = Math.max(maxObservedDemandKw, peakEventSim.maxDemandWindowImportKw)
        }
      }

      // Build clean 24-hour chart series (skipped during internal Grid-Tied candidate screening)
      let weekdayHourly: HourlySimulationPoint[] = []
      let sundayHourly: HourlySimulationPoint[] = []
      let stormWeekdayHourly: HourlySimulationPoint[] = []
      let stormSundayHourly: HourlySimulationPoint[] = []

      if (!skipChartCurves) {
        const repWeekdayLoad =
          monthMeasured && importedLoad?.weekdayProfileByMonth[m]
            ? importedLoad.weekdayProfileByMonth[m]!
            : monthlyLoads[m].weekdayKw
        const repSundayLoad =
          monthMeasured && (importedLoad?.weekendProfileByMonth[m] || importedLoad?.weekdayProfileByMonth[m])
            ? (importedLoad!.weekendProfileByMonth[m] ?? importedLoad!.weekdayProfileByMonth[m]!)
            : monthlyLoads[m].sundayKw

        const wdRep = simulateDay({
          plan,
          month: m,
          dayOfWeek: 3,
          hourlySolarKw: monthlyHourlySolarKw[m],
          hourlyLoadKw: repWeekdayLoad,
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: climate[m]?.avgTempC ?? 15,
          precomputedPeriods: cachedPeriods[m][1],
          precomputedDemandFlags: cachedDemandFlags[m][1],
        })
        const sunRep = simulateDay({
          plan,
          month: m,
          dayOfWeek: 0,
          hourlySolarKw: monthlyHourlySolarKw[m],
          hourlyLoadKw: repSundayLoad,
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: climate[m]?.avgTempC ?? 15,
          precomputedPeriods: cachedPeriods[m][0],
          precomputedDemandFlags: cachedDemandFlags[m][0],
        })
        weekdayHourly = wdRep.hourly
        sundayHourly = sunRep.hourly

        if (!skipStormCharts) {
          // Actual worst real weather storm day from the 365-day sequence (with carried-over morning SoC!)
          fillDayBuffers(worstWeekdayIdx, m, false)
          const stormWd = simulateDay({
            plan,
            month: m,
            dayOfWeek: 3,
            hourlySolarKw: daySolarBuf,
            hourlyLoadKw: dayLoadBuf,
            batterySpec,
            batteryUnits,
            reservePct: effectiveReservePct,
            gridMode,
            ambientTempC:
              siteWeather.dailyMeanTempC[worstWeekdayIdx] ?? climate[m]?.avgTempC ?? 15,
            initialSocKwh: worstWeekdayStartSoc,
            precomputedPeriods: cachedPeriods[m][1],
            precomputedDemandFlags: cachedDemandFlags[m][1],
          })
          fillDayBuffers(worstSundayIdx, m, true)
          const stormSun = simulateDay({
            plan,
            month: m,
            dayOfWeek: 0,
            hourlySolarKw: daySolarBuf,
            hourlyLoadKw: dayLoadBuf,
            batterySpec,
            batteryUnits,
            reservePct: effectiveReservePct,
            gridMode,
            ambientTempC:
              siteWeather.dailyMeanTempC[worstSundayIdx] ?? climate[m]?.avgTempC ?? 15,
            initialSocKwh: worstSundayStartSoc,
            precomputedPeriods: cachedPeriods[m][0],
            precomputedDemandFlags: cachedDemandFlags[m][0],
          })
          stormWeekdayHourly = stormWd.hourly
          stormSundayHourly = stormSun.hourly
        }
      }

      return {
        month: m,
        days,
        weekdayHourly,
        sundayHourly,
        stormWeekdayHourly,
        stormSundayHourly,
        peakDemandKw,
        importByPeriodKwh,
        exportByPeriodKwh,
        solarGenerationKwh,
        curtailedSolarKwh,
        homeLoadKwh,
        gridImportKwh,
        gridExportKwh,
        unmetLoadKwh,
        selfConsumedKwh,
        batteryThroughputKwh,
        standbyKwh,
        heaterKwh,
        avgThermalCapFactor: thermalCapFactorSum / Math.max(1, days),
      }
    })
  } else {
    // =========================================================================
    // PARAMETRIC 12-MONTH FALLBACK (Offline / Regional Defaults / Synthetic Tests)
    // =========================================================================
    rawMonthSims = Array.from({ length: 12 }, (_, m) => {
      const days = DAYS_IN_MONTH[m]
      const holidayDays =
        !isOffGrid && plan.holidayOffPeak ? (US_UTILITY_HOLIDAYS_BY_MONTH[m] ?? 0) : 0
      const weekdayDays = Math.max(0, (days * 5) / 7 - holidayDays)
      const saturdayDays = days / 7
      const sundayDays = days / 7

      const syntheticLoad = getMonthlyHourlyLoadKw(
        householdProfile,
        m,
        monthlyUsageKwh[m] ?? 800,
        days,
        climate[m]?.avgTempC,
      )
      const monthMeasured = Boolean(isMonthMeasured(m) && importedLoad?.weekdayProfileByMonth[m])
      let weekdayKw = syntheticLoad.weekdayKw
      let sundayKw = syntheticLoad.sundayKw
      const weekdayEvKw = monthMeasured ? undefined : syntheticLoad.weekdayEvKw
      const peakSpikeFactor = syntheticLoad.peakSpikeFactor

      if (monthMeasured && importedLoad?.weekdayProfileByMonth[m]) {
        const wdProf = importedLoad.weekdayProfileByMonth[m]!
        const weProf = importedLoad.weekendProfileByMonth[m] ?? wdProf
        const rawBlend =
          wdProf.reduce((s, v) => s + v, 0) * (weekdayDays + holidayDays) +
          weProf.reduce((s, v) => s + v, 0) * (saturdayDays + sundayDays)
        const targetKwh = monthlyUsageKwh[m] ?? rawBlend
        const scale = rawBlend > 0.01 ? targetKwh / rawBlend : 1
        weekdayKw = wdProf.map((v) => v * scale)
        sundayKw = weProf.map((v) => v * scale)
      }

      const monthAmbientTempC = climate[m]?.avgTempC ?? 15

      // Standard representative day curves (used for the 24-hour Simulated Standard Day chart)
      const weekdaySim = simulateDay({
        plan,
        month: m,
        dayOfWeek: 3, // Wed (Mon–Fri representative)
        hourlySolarKw: monthlyHourlySolarKw[m],
        hourlyLoadKw: weekdayKw,
        batterySpec,
        batteryUnits,
        reservePct: effectiveReservePct,
        gridMode,
        ambientTempC: monthAmbientTempC,
      })

      const sundaySim = simulateDay({
        plan,
        month: m,
        dayOfWeek: 0, // Sun
        hourlySolarKw: monthlyHourlySolarKw[m],
        hourlyLoadKw: sundayKw,
        batterySpec,
        batteryUnits,
        reservePct: effectiveReservePct,
        gridMode,
        ambientTempC: monthAmbientTempC,
      })

      // Energy-preserving 2-regime weather & load variance (Clear/Normal days vs. Cloudy/High-Load days):
      // Clear-day frequency scales smoothly with monthly cloud cover while guaranteeing exact 1.000
      // conservation of monthly potential solar kWh and monthly home load kWh across 0%–100% cloud cover.
      const hasSystem = panelCount > 0 || batteryUnits > 0
      const cloudFrac = Math.max(0.05, Math.min(0.92, (climate[m]?.cloudCoverPct ?? 25) / 100))
      const meanCloudTrans = Math.max(0.28, 1 - 0.42 * cloudFrac - 0.33 * cloudFrac * cloudFrac)
      const wClear = Math.max(0.25, Math.min(0.82, 0.88 - 0.6 * cloudFrac))
      const wDisturbed = 1 - wClear
      const minDisturbedSolMult = 0.14
      const solClearMult = Math.min(
        1 / meanCloudTrans,
        1 + 0.55 * cloudFrac,
        (1 - wDisturbed * minDisturbedSolMult) / wClear,
      )
      const solDisturbedMult = (1 - wClear * solClearMult) / wDisturbed
      const loadNormalMult = 0.92
      const loadHighMult = (1 - wClear * loadNormalMult) / wDisturbed

      const simulateAggregatedDayRegime = (
        dayOfWeek: number,
        baseLoadKw: number[],
        fallbackSim: DaySimOutput,
      ): { agg: DaySimOutput; stormHourly: HourlySimulationPoint[] } => {
        if (!hasSystem && !isOffGrid) {
          return { agg: fallbackSim, stormHourly: fallbackSim.hourly }
        }

        if (isOffGrid) {
          // Closed cyclic 8-day multi-day weather sequence for Standalone Off-Grid:
          // Couples clear recovery days and consecutive 2–3 day cloudy storms into a closed loop
          // (`SoC_start === SoC_end`) so every kWh discharged during a storm must be genuinely
          // recharged by subsequent clear-day solar surplus (strict multi-day Conservation of Energy).
          const CYCLE_LEN = 8
          const nStorm = Math.max(2, Math.min(6, Math.round(CYCLE_LEN * wDisturbed)))
          const stormMask: boolean[] =
            nStorm === 2
              ? [false, false, false, false, false, false, true, true]
              : nStorm === 3
                ? [false, false, true, false, false, false, true, true]
                : nStorm === 4
                  ? [false, false, true, true, false, false, true, true]
                  : nStorm === 5
                    ? [false, true, true, false, false, true, true, true]
                    : [false, true, true, true, false, true, true, true]

          const wC = (CYCLE_LEN - nStorm) / CYCLE_LEN
          const wS = nStorm / CYCLE_LEN
          const cSolMult = Math.min(
            1 / meanCloudTrans,
            1 + 0.55 * cloudFrac,
            (1 - wS * minDisturbedSolMult) / wC,
          )
          const sSolMult = (1 - wC * cSolMult) / wS
          const cLoadMult = 0.92
          const sLoadMult = (1 - wC * cLoadMult) / wS

          const clearSolar = monthlyHourlySolarKw[m].map((v) => v * cSolMult)
          const stormSolar = monthlyHourlySolarKw[m].map((v) => v * sSolMult)
          const clearLoad = baseLoadKw.map((v) => v * cLoadMult)
          const stormLoad = baseLoadKw.map((v) => v * sLoadMult)

          const totalCapKwh = batteryUnits * batterySpec.usableCapacityKwh
          const minSocKwh =
            totalCapKwh *
            (Math.min(
              MAX_SIMULATION_RESERVE_PCT,
              Math.max(MIN_OFF_GRID_RESERVE_PCT, effectiveReservePct),
            ) /
              100)
          let runningSoc = batteryUnits > 0 ? Math.max(minSocKwh, totalCapKwh * 0.85) : 0
          const maxCyclePasses = batteryUnits > 0 ? 3 : 1
          let dayOutputs: DaySimOutput[] = []

          for (let pass = 0; pass < maxCyclePasses; pass++) {
            const cycleStartSoc = runningSoc
            dayOutputs = []
            for (let d = 0; d < CYCLE_LEN; d++) {
              const isStorm = stormMask[d]
              const dayOut = simulateDay({
                plan,
                month: m,
                dayOfWeek,
                hourlySolarKw: isStorm ? stormSolar : clearSolar,
                hourlyLoadKw: isStorm ? stormLoad : clearLoad,
                batterySpec,
                batteryUnits,
                reservePct: effectiveReservePct,
                gridMode,
                ambientTempC: monthAmbientTempC,
                initialSocKwh: runningSoc,
              })
              runningSoc = dayOut.endingSocKwh
              dayOutputs.push(dayOut)
            }
            if (Math.abs(runningSoc - cycleStartSoc) < 0.01) {
              break
            }
          }

          const avg = (fn: (o: DaySimOutput) => number): number =>
            dayOutputs.reduce((sum, o) => sum + fn(o), 0) / CYCLE_LEN

          return {
            agg: {
              hourly: fallbackSim.hourly,
              endingSocKwh: runningSoc,
              totalSolarKwh: avg((o) => o.totalSolarKwh),
              totalCurtailedSolarKwh: avg((o) => o.totalCurtailedSolarKwh),
              totalLoadKwh: avg((o) => o.totalLoadKwh),
              totalGridImportKwh: 0,
              totalGridExportKwh: 0,
              totalUnmetLoadKwh: avg((o) => o.totalUnmetLoadKwh),
              totalSelfConsumedKwh: avg((o) => o.totalSelfConsumedKwh),
              totalBatteryThroughputKwh: avg((o) => o.totalBatteryThroughputKwh),
              totalStandbyKwh: avg((o) => o.totalStandbyKwh),
              totalHeaterKwh: avg((o) => o.totalHeaterKwh),
              thermalCapacityFactor: avg((o) => o.thermalCapacityFactor),
              maxDemandWindowImportKw: 0,
              importByPeriodKwh: {},
              exportByPeriodKwh: {},
            },
            // Index 7 is always Day 2+ of a consecutive multi-day cloudy storm in stormMask
            stormHourly: dayOutputs[CYCLE_LEN - 1]?.hourly ?? fallbackSim.hourly,
          }
        }

        const clearDay = simulateDay({
          plan,
          month: m,
          dayOfWeek,
          hourlySolarKw: monthlyHourlySolarKw[m].map((v) => v * solClearMult),
          hourlyLoadKw: baseLoadKw.map((v) => v * loadNormalMult),
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: monthAmbientTempC,
        })

        const disturbedDay = simulateDay({
          plan,
          month: m,
          dayOfWeek,
          hourlySolarKw: monthlyHourlySolarKw[m].map((v) => v * solDisturbedMult),
          hourlyLoadKw: baseLoadKw.map((v) => v * loadHighMult),
          batterySpec,
          batteryUnits,
          reservePct: effectiveReservePct,
          gridMode,
          ambientTempC: monthAmbientTempC,
        })

        const mixedImportByPeriod: Record<string, number> = {}
        const mixedExportByPeriod: Record<string, number> = {}
        for (const p of plan.periods) {
          mixedImportByPeriod[p.id] =
            wClear * (clearDay.importByPeriodKwh[p.id] ?? 0) +
            wDisturbed * (disturbedDay.importByPeriodKwh[p.id] ?? 0)
          mixedExportByPeriod[p.id] =
            wClear * (clearDay.exportByPeriodKwh[p.id] ?? 0) +
            wDisturbed * (disturbedDay.exportByPeriodKwh[p.id] ?? 0)
        }

        return {
          agg: {
            hourly: fallbackSim.hourly,
            endingSocKwh: clearDay.endingSocKwh,
            totalSolarKwh: wClear * clearDay.totalSolarKwh + wDisturbed * disturbedDay.totalSolarKwh,
            totalCurtailedSolarKwh:
              wClear * clearDay.totalCurtailedSolarKwh +
              wDisturbed * disturbedDay.totalCurtailedSolarKwh,
            totalLoadKwh: wClear * clearDay.totalLoadKwh + wDisturbed * disturbedDay.totalLoadKwh,
            totalGridImportKwh:
              wClear * clearDay.totalGridImportKwh + wDisturbed * disturbedDay.totalGridImportKwh,
            totalGridExportKwh:
              wClear * clearDay.totalGridExportKwh + wDisturbed * disturbedDay.totalGridExportKwh,
            totalUnmetLoadKwh:
              wClear * clearDay.totalUnmetLoadKwh + wDisturbed * disturbedDay.totalUnmetLoadKwh,
            totalSelfConsumedKwh:
              wClear * clearDay.totalSelfConsumedKwh + wDisturbed * disturbedDay.totalSelfConsumedKwh,
            totalBatteryThroughputKwh:
              wClear * clearDay.totalBatteryThroughputKwh +
              wDisturbed * disturbedDay.totalBatteryThroughputKwh,
            totalStandbyKwh:
              wClear * clearDay.totalStandbyKwh + wDisturbed * disturbedDay.totalStandbyKwh,
            totalHeaterKwh:
              wClear * clearDay.totalHeaterKwh + wDisturbed * disturbedDay.totalHeaterKwh,
            thermalCapacityFactor:
              wClear * clearDay.thermalCapacityFactor +
              wDisturbed * disturbedDay.thermalCapacityFactor,
            maxDemandWindowImportKw: Math.max(
              clearDay.maxDemandWindowImportKw,
              disturbedDay.maxDemandWindowImportKw,
            ),
            importByPeriodKwh: mixedImportByPeriod,
            exportByPeriodKwh: mixedExportByPeriod,
          },
          stormHourly: disturbedDay.hourly,
        }
      }

      const weekdayRegime = simulateAggregatedDayRegime(3, weekdayKw, weekdaySim)
      const sundayRegime = simulateAggregatedDayRegime(0, sundayKw, sundaySim)
      const weekdayAgg = weekdayRegime.agg
      const sundayAgg = sundayRegime.agg

      // Holidays keep weekday household load (so monthly EV/household kWh is strictly conserved!)
      // while applying Sunday/Off-Peak tariff pricing (dayOfWeek = 0).
      const holidayAgg =
        holidayDays > 0
          ? simulateAggregatedDayRegime(
              0,
              weekdayKw,
              simulateDay({
                plan,
                month: m,
                dayOfWeek: 0,
                hourlySolarKw: monthlyHourlySolarKw[m],
                hourlyLoadKw: weekdayKw,
                batterySpec,
                batteryUnits,
                reservePct: effectiveReservePct,
                gridMode,
                ambientTempC: monthAmbientTempC,
              }),
            ).agg
          : sundayAgg

      // Only run a separate Saturday pass when Saturday's tariff differs from Sunday's (e.g. Mon–Sat TOU)
      const saturdayAgg =
        !isOffGrid && saturdayDiffersFromSunday(plan, m)
          ? simulateAggregatedDayRegime(
              6,
              sundayKw,
              simulateDay({
                plan,
                month: m,
                dayOfWeek: 6,
                hourlySolarKw: monthlyHourlySolarKw[m],
                hourlyLoadKw: sundayKw,
                batterySpec,
                batteryUnits,
                reservePct: effectiveReservePct,
                gridMode,
                ambientTempC: monthAmbientTempC,
              }),
            ).agg
          : sundayAgg

      // Simulate the single highest peak-demand event of the month (grid-connected plans only)
      let peakDemandKw = 0
      if (!isOffGrid && plan.demandCharge) {
        if (monthMeasured && importedLoad) {
          const avgPeakHr = Math.max(0.1, ...weekdayKw)
          const measuredPeak = importedLoad.measuredPeakKwByMonth[m] ?? avgPeakHr
          const intervalMin = plan.demandCharge.intervalMinutes ?? 60
          const subHrBurst =
            intervalMin <= 15
              ? (importedLoad.burstRatio15MinByMonth[m] ?? 1.18)
              : intervalMin <= 30
                ? (importedLoad.burstRatio30MinByMonth[m] ?? 1.08)
                : 1.0
          // Combine measured peak-to-average day ratio without double-counting sub-hourly burst
          const measuredBurst = Math.max(
            subHrBurst,
            Math.min(2.6, measuredPeak / avgPeakHr),
          )
          const peakEventSim = simulateDay({
            plan,
            month: m,
            dayOfWeek: 3,
            hourlySolarKw: monthlyHourlySolarKw[m].map((v) => v * Math.min(1, solDisturbedMult + 0.15)),
            hourlyLoadKw: weekdayKw,
            batterySpec,
            batteryUnits,
            reservePct: effectiveReservePct,
            gridMode,
            ambientTempC: monthAmbientTempC,
            measuredDemandBurstFactor: measuredBurst,
          })
          peakDemandKw = peakEventSim.maxDemandWindowImportKw
        } else {
          const peakEventSim = simulateDay({
            plan,
            month: m,
            dayOfWeek: 3,
            hourlySolarKw: monthlyHourlySolarKw[m].map((v) => v * Math.min(1, solDisturbedMult + 0.15)),
            hourlyLoadKw: weekdayKw,
            hourlyEvKw: weekdayEvKw,
            batterySpec,
            batteryUnits,
            reservePct: effectiveReservePct,
            gridMode,
            ambientTempC: monthAmbientTempC,
            demandWindowSpikeFactor: peakSpikeFactor,
          })
          peakDemandKw = peakEventSim.maxDemandWindowImportKw
        }
      }

      const importByPeriodKwh: Record<string, number> = {}
      const exportByPeriodKwh: Record<string, number> = {}
      for (const p of plan.periods) {
        importByPeriodKwh[p.id] =
          (weekdayAgg.importByPeriodKwh[p.id] ?? 0) * weekdayDays +
          (holidayAgg.importByPeriodKwh[p.id] ?? 0) * holidayDays +
          (saturdayAgg.importByPeriodKwh[p.id] ?? 0) * saturdayDays +
          (sundayAgg.importByPeriodKwh[p.id] ?? 0) * sundayDays
        exportByPeriodKwh[p.id] =
          (weekdayAgg.exportByPeriodKwh[p.id] ?? 0) * weekdayDays +
          (holidayAgg.exportByPeriodKwh[p.id] ?? 0) * holidayDays +
          (saturdayAgg.exportByPeriodKwh[p.id] ?? 0) * saturdayDays +
          (sundayAgg.exportByPeriodKwh[p.id] ?? 0) * sundayDays
      }

      const blend = (
        fn: (s: DaySimOutput) => number,
      ): number =>
        fn(weekdayAgg) * weekdayDays +
        fn(holidayAgg) * holidayDays +
        fn(saturdayAgg) * saturdayDays +
        fn(sundayAgg) * sundayDays

      return {
        month: m,
        days,
        weekdayHourly: weekdaySim.hourly,
        sundayHourly: sundaySim.hourly,
        stormWeekdayHourly: weekdayRegime.stormHourly,
        stormSundayHourly: sundayRegime.stormHourly,
        peakDemandKw,
        importByPeriodKwh,
        exportByPeriodKwh,
        solarGenerationKwh: blend((s) => s.totalSolarKwh),
        curtailedSolarKwh: blend((s) => s.totalCurtailedSolarKwh),
        homeLoadKwh: blend((s) => s.totalLoadKwh),
        gridImportKwh: blend((s) => s.totalGridImportKwh),
        gridExportKwh: blend((s) => s.totalGridExportKwh),
        unmetLoadKwh: blend((s) => s.totalUnmetLoadKwh),
        selfConsumedKwh: blend((s) => s.totalSelfConsumedKwh),
        batteryThroughputKwh: blend((s) => s.totalBatteryThroughputKwh),
        standbyKwh: blend((s) => s.totalStandbyKwh),
        heaterKwh: blend((s) => s.totalHeaterKwh),
        avgThermalCapFactor: weekdaySim.thermalCapacityFactor,
      }
    })
  }

  // Apply net metering starting right after the annual true-up month
  const startMonth = (plan.netMetering.trueUpMonth + 1) % 12
  const billingOrder = Array.from({ length: 12 }, (_, idx) => (startMonth + idx) % 12)

  let singleBankKwh = 0
  let dollarBankUsd = 0
  let dollarBankSurplusKwh = 0
  let avoidedCostBankUsd = 0
  const touTierBanksKwh: Record<RatePeriod['tier'], number> = {
    'on-peak': 0,
    'mid-peak': 0,
    'off-peak': 0,
    flat: 0,
  }

  const monthResultsByIdx: MonthSimulationResult[] = new Array(12)

  for (const m of billingOrder) {
    const sim = rawMonthSims[m]
    const baseChargeUsd = isOffGrid ? 0 : plan.monthlyBaseChargeUsd
    const demandChargeUsd =
      !isOffGrid && plan.demandCharge
        ? sim.peakDemandKw * getDemandRateForMonth(plan.demandCharge, m)
        : 0
    let energyChargeUsd = 0
    let rolloverCreditAppliedUsd = 0
    let trueUpCreditUsd = 0
    let endingBankKwh = 0
    let endingBankUsd = 0

    if (isOffGrid) {
      // Off-Grid standalone mode: zero utility connection, zero utility bill
      energyChargeUsd = 0
    } else if (isNetBillingMode) {
      // Net Billing (instant avoided-cost export / NEM 3.0):
      // Every kWh exported is valued immediately at the period's export rate (or plan avoided-cost rate),
      // while grid imports are billed at full retail (including any inclining-block tiers).
      // Optional Non-Bypassable Charges (NBCs) on grid imports cannot be offset by export credits.
      const nbcPerKwh = Math.max(0, plan.netMetering.nonBypassableChargePerKwh ?? 0)
      let monthImportEnergyUsd = 0
      let monthNbcUsd = 0
      let monthExportCreditUsd = 0
      for (const p of plan.periods) {
        const imp = sim.importByPeriodKwh[p.id] ?? 0
        const exp = sim.exportByPeriodKwh[p.id] ?? 0
        const retailUsd = computeTieredEnergyCost(imp, p.energyRatePerKwh, p.usageTiers)
        const nbcUsd = Math.min(retailUsd, imp * nbcPerKwh)
        monthImportEnergyUsd += Math.max(0, retailUsd - nbcUsd)
        monthNbcUsd += nbcUsd
        const exportRate =
          p.exportRatePerKwh !== undefined
            ? p.exportRatePerKwh
            : plan.netMetering.avoidedCostRatePerKwh
        monthExportCreditUsd += exp * exportRate
      }
      const netBypassableUsd = monthImportEnergyUsd - monthExportCreditUsd
      if (netBypassableUsd >= 0) {
        const usedCredit = Math.min(avoidedCostBankUsd, netBypassableUsd)
        rolloverCreditAppliedUsd = usedCredit
        avoidedCostBankUsd -= usedCredit
        energyChargeUsd = netBypassableUsd - usedCredit + monthNbcUsd
      } else {
        avoidedCostBankUsd += -netBypassableUsd
        energyChargeUsd = monthNbcUsd
      }

      if (m === plan.netMetering.trueUpMonth && avoidedCostBankUsd > 0) {
        trueUpCreditUsd = avoidedCostBankUsd
        avoidedCostBankUsd = 0
      }
      endingBankUsd = avoidedCostBankUsd
    } else if (plan.netMetering.mode === 'single-bank') {
      // 1:1 kWh rollover across all hours, supporting both seasonal flat rates and inclining/declining block tiers
      const activeMonthPeriods = plan.periods.filter(
        (p) => !p.months || p.months.length === 0 || p.months.includes(m),
      )
      const activeSeasonPeriod = activeMonthPeriods[0]
      // Only bill the entire monthly netKwh directly through a single period's block tiers when
      // this month has a single active period (flat or seasonal-flat); multi-period TOU plans use weighted cost.
      const activeUsageTiers =
        activeMonthPeriods.length === 1 &&
        activeSeasonPeriod?.usageTiers &&
        activeSeasonPeriod.usageTiers.length > 0
          ? activeSeasonPeriod.usageTiers
          : undefined

      let grossImportCost = 0
      let grossImportKwh = 0
      for (const p of plan.periods) {
        const imp = sim.importByPeriodKwh[p.id] ?? 0
        grossImportCost += computeTieredEnergyCost(imp, p.energyRatePerKwh, p.usageTiers)
        grossImportKwh += imp
      }
      const effectiveMonthRate =
        grossImportKwh > 1e-3
          ? grossImportCost / grossImportKwh
          : activeSeasonPeriod?.energyRatePerKwh ?? plan.periods[0]?.energyRatePerKwh ?? 0.12

      const netKwh = sim.gridImportKwh - sim.gridExportKwh
      if (netKwh >= 0) {
        const coveredByBank = Math.min(singleBankKwh, netKwh)
        singleBankKwh -= coveredByBank
        const billedKwh = netKwh - coveredByBank
        if (activeUsageTiers) {
          const preBankCost = computeTieredEnergyCost(
            netKwh,
            activeSeasonPeriod?.energyRatePerKwh ?? effectiveMonthRate,
            activeUsageTiers,
          )
          energyChargeUsd = computeTieredEnergyCost(
            billedKwh,
            activeSeasonPeriod?.energyRatePerKwh ?? effectiveMonthRate,
            activeUsageTiers,
          )
          rolloverCreditAppliedUsd = Math.max(0, preBankCost - energyChargeUsd)
        } else {
          rolloverCreditAppliedUsd = coveredByBank * effectiveMonthRate
          energyChargeUsd = billedKwh * effectiveMonthRate
        }
      } else {
        singleBankKwh += -netKwh
        energyChargeUsd = 0
      }

      if (m === plan.netMetering.trueUpMonth && singleBankKwh > 0) {
        trueUpCreditUsd = singleBankKwh * plan.netMetering.avoidedCostRatePerKwh
        singleBankKwh = 0
      }
      endingBankKwh = singleBankKwh
    } else if (plan.netMetering.mode === 'dollar-bank') {
      // TOU Dollar Credit Banking (retail monetary rollover across months & tiers):
      // Net exports in each tier earn retail dollar credits that roll over across months & tiers.
      let monthImportUsd = 0
      let monthExportUsd = 0
      let exportKwhForAvgRate = 0
      for (const p of plan.periods) {
        const imp = sim.importByPeriodKwh[p.id] ?? 0
        const exp = sim.exportByPeriodKwh[p.id] ?? 0
        if (p.usageTiers && p.usageTiers.length > 0) {
          // Within a block-tiered period, same-month exports offset higher-tier imports first;
          // net surplus exports earn the Tier 1 base rate rather than higher penalty tier rates.
          if (imp >= exp) {
            monthImportUsd += computeTieredEnergyCost(imp - exp, p.energyRatePerKwh, p.usageTiers)
          } else {
            const netExp = exp - imp
            monthExportUsd += netExp * p.energyRatePerKwh
            exportKwhForAvgRate += netExp
          }
        } else {
          monthImportUsd += imp * p.energyRatePerKwh
          monthExportUsd += exp * p.energyRatePerKwh
          exportKwhForAvgRate += exp
        }
      }
      const netMonthUsd = monthImportUsd - monthExportUsd
      if (netMonthUsd >= 0) {
        const usedDollarBank = Math.min(dollarBankUsd, netMonthUsd)
        rolloverCreditAppliedUsd = usedDollarBank
        if (dollarBankUsd > 0) {
          const fracUsed = usedDollarBank / dollarBankUsd
          dollarBankSurplusKwh = Math.max(0, dollarBankSurplusKwh * (1 - fracUsed))
        }
        dollarBankUsd -= usedDollarBank
        energyChargeUsd = netMonthUsd - usedDollarBank
      } else {
        dollarBankUsd += -netMonthUsd
        const avgExportRate =
          exportKwhForAvgRate > 1e-3 ? monthExportUsd / exportKwhForAvgRate : 0.1
        dollarBankSurplusKwh += (-netMonthUsd) / Math.max(0.02, avgExportRate)
        energyChargeUsd = 0
      }

      if (m === plan.netMetering.trueUpMonth && dollarBankUsd > 0) {
        // Annual cash-out converts remaining unused surplus kWh equivalent at wholesale avoided cost
        trueUpCreditUsd = Math.min(
          dollarBankUsd,
          dollarBankSurplusKwh * plan.netMetering.avoidedCostRatePerKwh,
        )
        dollarBankUsd = 0
        dollarBankSurplusKwh = 0
      }
      endingBankUsd = dollarBankUsd
      endingBankKwh = dollarBankSurplusKwh
    } else {
      // Separate 1:1 kWh banks keyed by TOU TIER ('on-peak' | 'mid-peak' | 'off-peak' | 'flat')
      // so seasonal summer/winter periods of the same tier roll over while Off-Peak cannot offset On-Peak!
      for (const p of plan.periods) {
        const imp = sim.importByPeriodKwh[p.id] ?? 0
        const exp = sim.exportByPeriodKwh[p.id] ?? 0
        if (imp === 0 && exp === 0) continue
        const tier = p.tier
        const net = imp - exp
        if (net >= 0) {
          const usedBank = Math.min(touTierBanksKwh[tier], net)
          touTierBanksKwh[tier] -= usedBank
          const billed = net - usedBank
          if (p.usageTiers && p.usageTiers.length > 0) {
            const preBank = computeTieredEnergyCost(net, p.energyRatePerKwh, p.usageTiers)
            const postBank = computeTieredEnergyCost(billed, p.energyRatePerKwh, p.usageTiers)
            rolloverCreditAppliedUsd += Math.max(0, preBank - postBank)
            energyChargeUsd += postBank
          } else {
            rolloverCreditAppliedUsd += usedBank * p.energyRatePerKwh
            energyChargeUsd += billed * p.energyRatePerKwh
          }
        } else {
          touTierBanksKwh[tier] += -net
        }
      }

      if (m === plan.netMetering.trueUpMonth) {
        for (const tier of Object.keys(touTierBanksKwh) as Array<RatePeriod['tier']>) {
          if (touTierBanksKwh[tier] > 0) {
            trueUpCreditUsd += touTierBanksKwh[tier] * plan.netMetering.avoidedCostRatePerKwh
            touTierBanksKwh[tier] = 0
          }
        }
      }
      endingBankKwh =
        touTierBanksKwh['on-peak'] +
        touTierBanksKwh['mid-peak'] +
        touTierBanksKwh['off-peak'] +
        touTierBanksKwh.flat
    }

    // Monthly energy + base + demand charges are >= 0, while annual cash-redeemed trueUpCreditUsd
    // can exceed that single month's fixed charge (yielding a net negative bill / cash payout check!)
    const preTrueUpBillUsd = Math.max(0, baseChargeUsd + energyChargeUsd + demandChargeUsd)
    const totalBillUsd = preTrueUpBillUsd - trueUpCreditUsd

    monthResultsByIdx[m] = {
      month: m,
      monthName: MONTH_NAMES[m],
      daysInMonth: sim.days,
      cloudCoverPct: climate[m]?.cloudCoverPct ?? 30,
      solarGenerationKwh: Math.round(sim.solarGenerationKwh),
      curtailedSolarKwh: Math.round(sim.curtailedSolarKwh),
      homeLoadKwh: Math.round(sim.homeLoadKwh),
      gridImportKwh: Math.round(sim.gridImportKwh),
      gridExportKwh: Math.round(sim.gridExportKwh),
      unmetLoadKwh: Math.round(sim.unmetLoadKwh),
      selfConsumedKwh: Math.round(sim.selfConsumedKwh),
      batteryThroughputKwh: Math.round(sim.batteryThroughputKwh),
      batteryOverheadKwh: Math.round((sim.standbyKwh + sim.heaterKwh) * 10) / 10,
      thermalCapacityDeratePct:
        Math.round(Math.max(0, (1 - sim.avgThermalCapFactor) * 100) * 10) / 10,
      peakDemandKw: Math.round(sim.peakDemandKw * 100) / 100,
      baseChargeUsd: Math.round(baseChargeUsd * 100) / 100,
      energyChargeUsd: Math.round(energyChargeUsd * 100) / 100,
      demandChargeUsd: Math.round(demandChargeUsd * 100) / 100,
      rolloverCreditAppliedUsd: Math.round(rolloverCreditAppliedUsd * 100) / 100,
      endingBankKwh: Math.round(endingBankKwh),
      endingBankUsd: Math.round(endingBankUsd * 100) / 100,
      trueUpCreditUsd: Math.round(trueUpCreditUsd * 100) / 100,
      totalBillUsd: Math.round(totalBillUsd * 100) / 100,
      weekdayHourly: sim.weekdayHourly,
      sundayHourly: sim.sundayHourly,
      stormWeekdayHourly: sim.stormWeekdayHourly,
      stormSundayHourly: sim.stormSundayHourly,
    }
  }

  const annualLoadKwh = monthResultsByIdx.reduce((s, x) => s + x.homeLoadKwh, 0)
  const annualSolarKwh = monthResultsByIdx.reduce((s, x) => s + x.solarGenerationKwh, 0)
  const annualCurtailedSolarKwh = monthResultsByIdx.reduce((s, x) => s + x.curtailedSolarKwh, 0)
  const annualUnmetLoadKwh = monthResultsByIdx.reduce((s, x) => s + x.unmetLoadKwh, 0)
  const annualBaseChargeUsd = monthResultsByIdx.reduce((s, x) => s + x.baseChargeUsd, 0)
  const annualEnergyChargeUsd = monthResultsByIdx.reduce((s, x) => s + x.energyChargeUsd, 0)
  const annualDemandChargeUsd = monthResultsByIdx.reduce((s, x) => s + x.demandChargeUsd, 0)
  const annualTrueUpCreditUsd = monthResultsByIdx.reduce((s, x) => s + x.trueUpCreditUsd, 0)
  const annualTotalBillUsd = monthResultsByIdx.reduce((s, x) => s + x.totalBillUsd, 0)
  const totalSelfConsumed = monthResultsByIdx.reduce((s, x) => s + x.selfConsumedKwh, 0)
  const avgPeakKw = monthResultsByIdx.reduce((s, x) => s + x.peakDemandKw, 0) / 12

  let worstMonthAutonomyPct = 100
  let worstMonthName = MONTH_NAMES[11]
  for (const mr of monthResultsByIdx) {
    const mAut =
      mr.homeLoadKwh > 0 ? Math.max(0, (1 - mr.unmetLoadKwh / mr.homeLoadKwh) * 100) : 100
    if (mAut < worstMonthAutonomyPct) {
      worstMonthAutonomyPct = mAut
      worstMonthName = mr.monthName
    }
  }
  const autonomyPct =
    annualLoadKwh > 0
      ? Math.round(Math.max(0, (1 - annualUnmetLoadKwh / annualLoadKwh) * 100) * 10) / 10
      : 100

  // Peak winter daily load (Nov–Feb) for off-grid days-of-autonomy calculation,
  // incorporating cold-weather thermal capacity derating and battery standby/heater draw
  const winterIndices = [0, 1, 10, 11]
  const peakWinterDailyKwh = Math.max(
    1,
    ...winterIndices.map(
      (idx) =>
        ((monthResultsByIdx[idx]?.homeLoadKwh ?? 0) +
          (monthResultsByIdx[idx]?.batteryOverheadKwh ?? 0)) /
        Math.max(1, DAYS_IN_MONTH[idx]),
    ),
  )
  const avgWinterThermalCapFactor =
    batteryUnits > 0
      ? winterIndices.reduce((s, idx) => s + (rawMonthSims[idx]?.avgThermalCapFactor ?? 1), 0) /
        winterIndices.length
      : 1
  const usableBatteryKwh =
    batteryUnits *
    batterySpec.usableCapacityKwh *
    avgWinterThermalCapFactor *
    (1 - effectiveReservePct / 100)
  const winterDaysOfAutonomy = Math.round((usableBatteryKwh / peakWinterDailyKwh) * 10) / 10

  const annualBatteryStandbyKwh =
    batteryUnits > 0 ? Math.round(rawMonthSims.reduce((s, x) => s + x.standbyKwh, 0)) : 0
  const annualBatteryHeaterKwh =
    batteryUnits > 0 ? Math.round(rawMonthSims.reduce((s, x) => s + x.heaterKwh, 0)) : 0
  const worstMonthThermalDeratePct =
    batteryUnits > 0
      ? Math.round(
          Math.max(0, ...rawMonthSims.map((x) => (1 - x.avgThermalCapFactor) * 100)) * 10,
        ) / 10
      : 0

  return {
    gridConnectionMode: gridMode,
    weatherModel: useContinuous365Day ? 'hourly-tmy-8760' : 'monthly-parametric',
    annualSnowLossPct: weightedSnowLossPct,
    ratePlanId: isOffGrid ? 'off-grid' : plan.id,
    ratePlanCode: isOffGrid ? 'Off-Grid' : plan.code,
    ratePlanName: isOffGrid ? 'Standalone Off-Grid System' : plan.name,
    panelCount,
    systemSizeKw: Math.round(((panelCount * panelSpec.wattageW) / 1000) * 100) / 100,
    batteryUnits,
    batteryCapacityKwh: Math.round(batteryUnits * batterySpec.usableCapacityKwh * 10) / 10,
    annualBatteryStandbyKwh,
    annualBatteryHeaterKwh,
    worstMonthThermalDeratePct,
    annualLoadKwh,
    annualSolarKwh,
    annualCurtailedSolarKwh,
    annualUnmetLoadKwh,
    autonomyPct,
    worstMonthAutonomyPct: Math.round(worstMonthAutonomyPct * 10) / 10,
    worstMonthName,
    winterDaysOfAutonomy,
    solarOffsetPct: annualLoadKwh > 0 ? Math.round((annualSolarKwh / annualLoadKwh) * 100) : 0,
    selfConsumptionPct:
      annualLoadKwh > 0 ? Math.round((totalSelfConsumed / annualLoadKwh) * 100) : 0,
    annualBaseChargeUsd: Math.round(annualBaseChargeUsd * 100) / 100,
    annualEnergyChargeUsd: Math.round(annualEnergyChargeUsd * 100) / 100,
    annualDemandChargeUsd: Math.round(annualDemandChargeUsd * 100) / 100,
    annualTrueUpCreditUsd: Math.round(annualTrueUpCreditUsd * 100) / 100,
    annualTotalBillUsd: Math.round(annualTotalBillUsd * 100) / 100,
    monthlyAverageBillUsd: Math.round((annualTotalBillUsd / 12) * 100) / 100,
    averageMonthlyPeakKw: Math.round(avgPeakKw * 100) / 100,
    months: monthResultsByIdx,
  }
}
