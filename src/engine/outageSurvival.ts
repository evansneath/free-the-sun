import {
  DAYS_IN_MONTH,
  HOURS_PER_DAY,
  MONTHS_PER_YEAR,
  SOFT_STARTER_LRA_REDUCTION_FACTOR,
} from '../config/constants'
import type {
  BatterySpec,
  GridOutageSurvivalAnalysis,
  HouseholdProfile,
  ImportedLoadTelemetry,
  MonthlyClimateData,
  MotorSurgeCheckItem,
  MotorSurgeStatus,
  OutageSeason,
  OutageStartSocMode,
  OutageSurvivalScenarioResult,
  OutageWeatherRegime,
  RoofPlaneAnalysis,
} from '../types/models'
import {
  estimateEssentialBackupLoadKw,
  getEffectiveEvVehicles,
  getMonthlyHourlyLoadKw,
  resolveBatteryBackupReserve,
} from './loadProfile'
import {
  buildAggregatedSolarMatrix,
  computeBatteryThermalState,
  getEffectiveBatteryPowerLimits,
} from './simulation'

const OUTAGE_HORIZON_HOURS = 168 // 7 full days
const OUTAGE_START_HOUR = 18 // 6:00 PM evening outage onset (worst realistic time after sunset)

/**
 * Computes typical central AC / heat-pump compressor LRA (240V) scaled by home floor area.
 */
function estimateCompressorLraAmps(homeSizeSqFt: number): { tonsLabel: string; lraAmps: number } {
  const safeSqFt = Number.isFinite(homeSizeSqFt) && homeSizeSqFt > 0 ? homeSizeSqFt : 2000
  if (safeSqFt <= 1600) return { tonsLabel: '2–2.5 ton', lraAmps: 75 }
  if (safeSqFt <= 2600) return { tonsLabel: '3–3.5 ton', lraAmps: 105 }
  if (safeSqFt <= 3800) return { tonsLabel: '4 ton', lraAmps: 125 }
  return { tonsLabel: '5 ton', lraAmps: 150 }
}

function resolveSeasonContext(params: {
  season: OutageSeason
  monthlyHourlySolarKw: number[][]
  climate: MonthlyClimateData[]
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  importedLoad?: ImportedLoadTelemetry | null
}): {
  ambientTempC: number
  hourlySolarKw24: number[]
  wholeHomeLoadKw24: number[]
  representativeMonth: number
} {
  const { season, monthlyHourlySolarKw, climate, householdProfile, monthlyUsageKwh, importedLoad } =
    params

  if (season === 'winter') {
    const m = 0 // January (coldest & near-lowest sun)
    const amb = climate[m]?.avgTempC ?? 0
    const wholeHome =
      importedLoad?.measuredMonths[m] && importedLoad.weekdayProfileByMonth[m]
        ? importedLoad.weekdayProfileByMonth[m]!
        : getMonthlyHourlyLoadKw(
            householdProfile,
            m,
            monthlyUsageKwh[m] ?? 950,
            DAYS_IN_MONTH[m],
            amb,
          ).weekdayKw
    return {
      ambientTempC: amb,
      hourlySolarKw24: monthlyHourlySolarKw[m],
      wholeHomeLoadKw24: wholeHome,
      representativeMonth: m,
    }
  }

  if (season === 'summer') {
    const m = 6 // July (peak AC / hot summer)
    const amb = climate[m]?.avgTempC ?? 24
    const wholeHome =
      importedLoad?.measuredMonths[m] && importedLoad.weekdayProfileByMonth[m]
        ? importedLoad.weekdayProfileByMonth[m]!
        : getMonthlyHourlyLoadKw(
            householdProfile,
            m,
            monthlyUsageKwh[m] ?? 950,
            DAYS_IN_MONTH[m],
            amb,
          ).weekdayKw
    return {
      ambientTempC: amb,
      hourlySolarKw24: monthlyHourlySolarKw[m],
      wholeHomeLoadKw24: wholeHome,
      representativeMonth: m,
    }
  }

  // Annual average across all 12 months
  const avgTemp =
    climate.reduce((s, c) => s + c.avgTempC, 0) / Math.max(1, climate.length)
  const hourlySolarKw24 = new Array<number>(HOURS_PER_DAY).fill(0)
  const wholeHomeLoadKw24 = new Array<number>(HOURS_PER_DAY).fill(0)

  for (let m = 0; m < MONTHS_PER_YEAR; m++) {
    const mLoad =
      importedLoad?.measuredMonths[m] && importedLoad.weekdayProfileByMonth[m]
        ? importedLoad.weekdayProfileByMonth[m]!
        : getMonthlyHourlyLoadKw(
            householdProfile,
            m,
            monthlyUsageKwh[m] ?? 850,
            DAYS_IN_MONTH[m],
            climate[m]?.avgTempC,
          ).weekdayKw
    for (let h = 0; h < HOURS_PER_DAY; h++) {
      hourlySolarKw24[h] += (monthlyHourlySolarKw[m]?.[h] ?? 0) / MONTHS_PER_YEAR
      wholeHomeLoadKw24[h] += (mLoad[h] ?? 0) / MONTHS_PER_YEAR
    }
  }

  return {
    ambientTempC: Math.round(avgTemp * 10) / 10,
    hourlySolarKw24,
    wholeHomeLoadKw24,
    representativeMonth: 3,
  }
}

/**
 * Shapes the average essential load-shed draw into a realistic 24-hour curve
 * (lower sleeping draw 11 PM–5 AM, modestly higher waking draw for fridge cycles, lights & blower)
 * while strictly preserving the mean `essentialAvgKw`.
 */
function buildEssentialHourlyCurve(essentialAvgKw: number): number[] {
  const rawWeights = Array.from({ length: HOURS_PER_DAY }, (_, h) => {
    if (h >= 23 || h <= 5) return 0.78
    if (h >= 6 && h <= 8) return 1.15
    if (h >= 17 && h <= 21) return 1.22
    return 0.98
  })
  const meanW = rawWeights.reduce((s, v) => s + v, 0) / HOURS_PER_DAY
  return rawWeights.map((w) => (w / meanW) * essentialAvgKw)
}

function simulateOutageScenario(params: {
  id: 'critical' | 'whole-home'
  label: string
  hourlyHouseholdLoadKw: number[]
  hourlySolarKw: number[]
  parasiticKw: number
  effectiveCapacityKwh: number
  startingSocPct: number
  maxChargeKw: number
  maxDischargeKw: number
  isDcCoupled: boolean
  oneWayEff: number
  solarChargeEff: number
}): OutageSurvivalScenarioResult {
  const {
    id,
    label,
    hourlyHouseholdLoadKw,
    hourlySolarKw,
    parasiticKw,
    effectiveCapacityKwh,
    startingSocPct,
    maxChargeKw,
    maxDischargeKw,
    isDcCoupled,
    oneWayEff,
    solarChargeEff,
  } = params

  const dailyHouseholdKwh = hourlyHouseholdLoadKw.reduce((s, v) => s + v, 0)
  const dailySolarKwh = hourlySolarKw.reduce((s, v) => s + v, 0)
  const avgHouseholdLoadKw = dailyHouseholdKwh / HOURS_PER_DAY
  const avgTotalDrawKw = avgHouseholdLoadKw + parasiticKw
  const dailyTotalDemandKwh = avgTotalDrawKw * HOURS_PER_DAY
  const peakRunningKw =
    Math.max(0, ...hourlyHouseholdLoadKw) + parasiticKw
  const initialAvailableKwh = effectiveCapacityKwh * (startingSocPct / 100)

  if (effectiveCapacityKwh <= 0 || maxDischargeKw <= 0) {
    return {
      id,
      label,
      survivalHours: 0,
      isIndefinite: false,
      batteryOnlyHours: 0,
      avgHouseholdLoadKw: Math.round(avgHouseholdLoadKw * 100) / 100,
      avgTotalDrawKw: Math.round(avgTotalDrawKw * 100) / 100,
      peakRunningKw: Math.round(peakRunningKw * 100) / 100,
      inverterContinuousKw: 0,
      continuousPowerOk: false,
      dailySolarKwh: Math.round(dailySolarKwh * 10) / 10,
      dailyTotalDemandKwh: Math.round(dailyTotalDemandKwh * 10) / 10,
      dailyNetMarginKwh: Math.round((dailySolarKwh - dailyTotalDemandKwh) * 10) / 10,
      initialAvailableKwh: 0,
    }
  }

  // Pure no-solar battery-only runtime (accounting for one-way discharge efficiency)
  const deliverableNoSolarKwh = initialAvailableKwh * oneWayEff
  const batteryOnlyHours =
    avgTotalDrawKw > 0.01 ? deliverableNoSolarKwh / avgTotalDrawKw : OUTAGE_HORIZON_HOURS

  // 168-hour islanded survival replay starting at 6:00 PM (hour 18)
  let socKwh = initialAvailableKwh
  let survivalHours = OUTAGE_HORIZON_HOURS
  let depleted = false

  for (let step = 0; step < OUTAGE_HORIZON_HOURS; step++) {
    const h = (OUTAGE_START_HOUR + step) % HOURS_PER_DAY
    const demandKw = Math.max(0, hourlyHouseholdLoadKw[h] ?? 0) + parasiticKw
    // In a DC-coupled hybrid inverter, all islanded AC home load passes through the single inverter
    // stage (capped at maxDischargeKw), while excess DC solar can still charge the battery up to maxChargeKw.
    if (isDcCoupled && demandKw > maxDischargeKw + 0.05) {
      survivalHours = step
      depleted = true
      break
    }
    const rawSolar = Math.max(0, hourlySolarKw[h] ?? 0)
    const solarKw = isDcCoupled
      ? Math.min(maxDischargeKw + maxChargeKw, rawSolar)
      : Math.min(maxDischargeKw, rawSolar)
    const netSolar = solarKw - demandKw

    if (netSolar >= 0) {
      const chargeKw = Math.min(maxChargeKw, netSolar)
      const headroom = Math.max(0, effectiveCapacityKwh - socKwh)
      socKwh += Math.min(headroom, chargeKw * solarChargeEff)
    } else {
      const deficitKw = -netSolar
      // Continuous inverter overload during islanded operation causes immediate trip
      if (deficitKw > maxDischargeKw + 0.05) {
        survivalHours = step
        depleted = true
        break
      }
      const requiredStoredKwh = deficitKw / oneWayEff
      if (requiredStoredKwh > socKwh) {
        const fracHour = socKwh > 0 ? socKwh / requiredStoredKwh : 0
        survivalHours = step + fracHour
        depleted = true
        break
      }
      socKwh -= requiredStoredKwh
    }
  }

  return {
    id,
    label,
    survivalHours: Math.round(survivalHours * 10) / 10,
    isIndefinite: !depleted,
    batteryOnlyHours: Math.round(batteryOnlyHours * 10) / 10,
    avgHouseholdLoadKw: Math.round(avgHouseholdLoadKw * 100) / 100,
    avgTotalDrawKw: Math.round(avgTotalDrawKw * 100) / 100,
    peakRunningKw: Math.round(peakRunningKw * 100) / 100,
    inverterContinuousKw: Math.round(maxDischargeKw * 10) / 10,
    continuousPowerOk: peakRunningKw <= maxDischargeKw + 0.01,
    dailySolarKwh: Math.round(dailySolarKwh * 10) / 10,
    dailyTotalDemandKwh: Math.round(dailyTotalDemandKwh * 10) / 10,
    dailyNetMarginKwh: Math.round((dailySolarKwh - dailyTotalDemandKwh) * 10) / 10,
    initialAvailableKwh: Math.round(initialAvailableKwh * 10) / 10,
  }
}

function buildMotorSurgeChecks(params: {
  householdProfile: HouseholdProfile
  inverterContinuousKw: number
  inverterSurgeLraAmps: number
  withSoftStarter: boolean
}): {
  checks: MotorSurgeCheckItem[]
  overallSurgeStatus: GridOutageSurvivalAnalysis['overallSurgeStatus']
} {
  const { householdProfile, inverterContinuousKw, inverterSurgeLraAmps, withSoftStarter } = params
  const checks: MotorSurgeCheckItem[] = []
  const hasInverter = inverterSurgeLraAmps > 0 && inverterContinuousKw > 0

  const classifyMotor = (
    baseLraAmps: number,
    supportsSoftStarter: boolean,
  ): { effectiveLraAmps: number; status: MotorSurgeStatus } => {
    const effectiveLraAmps =
      supportsSoftStarter && withSoftStarter
        ? Math.round(baseLraAmps * SOFT_STARTER_LRA_REDUCTION_FACTOR)
        : baseLraAmps

    if (!hasInverter) {
      return { effectiveLraAmps, status: 'overload' }
    }
    if (effectiveLraAmps <= inverterSurgeLraAmps * 0.9) {
      return { effectiveLraAmps, status: 'pass' }
    }
    if (effectiveLraAmps <= inverterSurgeLraAmps) {
      return { effectiveLraAmps, status: 'marginal' }
    }
    if (
      supportsSoftStarter &&
      !withSoftStarter &&
      Math.round(baseLraAmps * SOFT_STARTER_LRA_REDUCTION_FACTOR) <= inverterSurgeLraAmps
    ) {
      return { effectiveLraAmps, status: 'soft-starter' }
    }
    return { effectiveLraAmps, status: 'overload' }
  }

  const classifyContinuous = (runningKw: number): MotorSurgeStatus => {
    if (!hasInverter) return 'overload'
    if (runningKw <= inverterContinuousKw * 0.65) return 'pass'
    if (runningKw <= inverterContinuousKw * 0.9) return 'marginal'
    return 'shed-continuous'
  }

  const hasCentralAc = householdProfile.cooling === 'central-ac' && householdProfile.coolingUnits > 0
  const hasHeatPump =
    (householdProfile.heating === 'electric-heat-pump' || householdProfile.heating === 'dual-fuel') &&
    householdProfile.heatingUnits > 0

  // 1. Primary Compressor (Central AC and/or Heat Pump — combine if both present to avoid double counting)
  if (hasCentralAc || hasHeatPump) {
    const { tonsLabel, lraAmps } = estimateCompressorLraAmps(householdProfile.homeSizeSqFt)
    const { effectiveLraAmps, status } = classifyMotor(lraAmps, true)
    const runningKw = lraAmps >= 140 ? 4.8 : lraAmps >= 120 ? 4.0 : lraAmps >= 100 ? 3.3 : 2.5
    const label =
      hasCentralAc && hasHeatPump
        ? `Heat Pump / Central AC (${tonsLabel})`
        : hasCentralAc
          ? `Central AC Compressor (${tonsLabel})`
          : `Heat Pump Compressor (${tonsLabel})`
    checks.push({
      id: 'hvac-compressor',
      name: label,
      category: 'motor',
      baseLraAmps: lraAmps,
      effectiveLraAmps,
      runningKw,
      status,
      supportsSoftStarter: true,
      note:
        status === 'soft-starter'
          ? `Exceeds ${inverterSurgeLraAmps} A inverter LRA without soft starter; adding a ~$350 soft starter cuts startup to ~${Math.round(lraAmps * SOFT_STARTER_LRA_REDUCTION_FACTOR)} A.`
          : withSoftStarter
            ? `Soft starter active (~65% inrush reduction from ${lraAmps} A → ${effectiveLraAmps} A).`
            : `Single-stage startup surge ~${lraAmps} A vs. ${inverterSurgeLraAmps} A inverter LRA cap.`,
    })
  } else if (householdProfile.cooling === 'mini-split' && householdProfile.coolingUnits > 0) {
    const { effectiveLraAmps, status } = classifyMotor(18, false)
    checks.push({
      id: 'mini-split',
      name: 'Ductless Mini-Split (Inverter)',
      category: 'motor',
      baseLraAmps: 18,
      effectiveLraAmps,
      runningKw: 1.6,
      status,
      supportsSoftStarter: false,
      note: 'Inverter-driven variable-speed compressor ramps smoothly with minimal startup surge.',
    })
  } else if (householdProfile.cooling === 'swamp-cooler' && householdProfile.coolingUnits > 0) {
    const { effectiveLraAmps, status } = classifyMotor(16, false)
    checks.push({
      id: 'swamp-cooler',
      name: 'Evaporative / Swamp Cooler',
      category: 'motor',
      baseLraAmps: 16,
      effectiveLraAmps,
      runningKw: 0.7,
      status,
      supportsSoftStarter: false,
      note: 'Blower motor startup surge is well within residential hybrid inverter limits.',
    })
  }

  // 2. Private Submersible Well Pump
  if (householdProfile.hasWellPump) {
    const { effectiveLraAmps, status } = classifyMotor(50, false)
    checks.push({
      id: 'well-pump',
      name: 'Submersible Well Pump (240V)',
      category: 'motor',
      baseLraAmps: 50,
      effectiveLraAmps,
      runningKw: 1.8,
      status,
      supportsSoftStarter: false,
      note: 'Typical 1.5 HP 240V submersible pump (~50 A LRA); VFD controller further reduces surge.',
    })
  }

  // 3. Refrigerator / Freezer & Furnace Blower (always present essential inductive loads)
  {
    const { effectiveLraAmps, status } = classifyMotor(15, false)
    checks.push({
      id: 'fridge-blower',
      name: 'Refrigerator & Furnace Blower (120V)',
      category: 'motor',
      baseLraAmps: 15,
      effectiveLraAmps,
      runningKw: 0.65,
      status,
      supportsSoftStarter: false,
      note: 'Critical baseline motor loads (fridge compressor + gas furnace blower fan).',
    })
  }

  // 4. Heavy Continuous Resistive / EV Loads (continuous kW check for whole-home backup)
  if (householdProfile.heating === 'electric-resistance' && householdProfile.heatingUnits > 0) {
    const kw = Math.min(18, Math.max(6, Math.round((householdProfile.homeSizeSqFt / 2000) * 10)))
    const status = classifyContinuous(kw)
    checks.push({
      id: 'electric-resistance-heat',
      name: 'Electric Baseboard / Resistance Furnace',
      category: 'continuous-heavy',
      baseLraAmps: 0,
      effectiveLraAmps: 0,
      runningKw: kw,
      status,
      supportsSoftStarter: false,
      note:
        status === 'shed-continuous'
          ? `~${kw} kW continuous resistive draw nears/exceeds ${inverterContinuousKw} kW inverter output — load-shed during outages.`
          : `~${kw} kW continuous draw drains storage rapidly during winter blackouts; shed non-essential zones.`,
    })
  }

  const evs = getEffectiveEvVehicles(householdProfile)
  if (evs.length > 0) {
    const maxEvKw = Math.max(...evs.map((v) => v.chargerPowerKw))
    const status = classifyContinuous(maxEvKw)
    checks.push({
      id: 'ev-charger',
      name: `EV Home Charger (${maxEvKw.toFixed(1)} kW)`,
      category: 'continuous-heavy',
      baseLraAmps: 0,
      effectiveLraAmps: 0,
      runningKw: maxEvKw,
      status,
      supportsSoftStarter: false,
      note: 'Recommended to pause EV charging automatically via smart load management during grid outages.',
    })
  }

  if (householdProfile.hasHotTubOrSpa) {
    const status = classifyContinuous(5.5)
    checks.push({
      id: 'hot-tub',
      name: 'Outdoor Hot Tub / Spa',
      category: 'continuous-heavy',
      baseLraAmps: 0,
      effectiveLraAmps: 0,
      runningKw: 5.5,
      status,
      supportsSoftStarter: false,
      note: '5.5 kW heater + pump should be shed during outages to preserve multi-day backup.',
    })
  }

  if (householdProfile.hasSauna) {
    const status = classifyContinuous(7.5)
    checks.push({
      id: 'sauna',
      name: 'Electric Sauna Heater',
      category: 'continuous-heavy',
      baseLraAmps: 0,
      effectiveLraAmps: 0,
      runningKw: 7.5,
      status,
      supportsSoftStarter: false,
      note: '7.5 kW resistive load — keep turned off during grid outages.',
    })
  }

  if (householdProfile.hasSteamShower) {
    const status = classifyContinuous(9.0)
    checks.push({
      id: 'steam-shower',
      name: 'Electric Steam Shower',
      category: 'continuous-heavy',
      baseLraAmps: 0,
      effectiveLraAmps: 0,
      runningKw: 9.0,
      status,
      supportsSoftStarter: false,
      note: '7.5–12 kW resistive steam generator — keep off during outages.',
    })
  }

  const motorItems = checks.filter((c) => c.category === 'motor')
  let overallSurgeStatus: GridOutageSurvivalAnalysis['overallSurgeStatus'] = 'none'
  if (motorItems.length > 0) {
    if (motorItems.some((m) => m.status === 'overload')) overallSurgeStatus = 'overload'
    else if (motorItems.some((m) => m.status === 'soft-starter'))
      overallSurgeStatus = 'needs-soft-starter'
    else if (motorItems.some((m) => m.status === 'marginal')) overallSurgeStatus = 'marginal'
    else overallSurgeStatus = 'pass'
  }

  return { checks, overallSurgeStatus }
}

/**
 * Simulates islanded Grid Outage Survival (Critical Loads vs. Whole-Home Backup) across up to
 * 7 days (168 hours) starting at 6:00 PM evening onset, incorporating battery standby draw,
 * cold-weather thermal derating + pack heating, and 240V LRA motor-starting surge checks.
 */
export function computeGridOutageSurvival(params: {
  batterySpec: BatterySpec
  batteryUnits: number
  rankedPlanes: RoofPlaneAnalysis[]
  panelCount: number
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  importedLoad?: ImportedLoadTelemetry | null
  season?: OutageSeason
  weather?: OutageWeatherRegime
  startSocMode?: OutageStartSocMode
  withSoftStarter?: boolean
}): GridOutageSurvivalAnalysis {
  const {
    batterySpec,
    batteryUnits,
    rankedPlanes,
    panelCount,
    householdProfile,
    monthlyUsageKwh,
    climate,
    importedLoad = null,
    season = 'winter',
    weather = 'typical',
    startSocMode = 'reserve',
    withSoftStarter = false,
  } = params

  const hasBackupCapability = batteryUnits > 0
  const { monthlyHourlySolarKw } = buildAggregatedSolarMatrix(rankedPlanes, panelCount)

  const seasonCtx = resolveSeasonContext({
    season,
    monthlyHourlySolarKw,
    climate,
    householdProfile,
    monthlyUsageKwh,
    importedLoad,
  })

  const { maxChargeKw: rawMaxChargeKw, maxDischargeKw, standbyKw, maxSurgeLraAmps } =
    getEffectiveBatteryPowerLimits(batterySpec, batteryUnits)

  const thermal = computeBatteryThermalState(
    seasonCtx.ambientTempC,
    batterySpec.installationLocation,
    batteryUnits,
  )

  const effectiveBatteryCapacityKwh =
    batteryUnits * batterySpec.usableCapacityKwh * thermal.capacityFactor
  const effectiveMaxChargeKw = rawMaxChargeKw * thermal.chargeRateFactor
  const parasiticKw = hasBackupCapability ? standbyKw + thermal.heaterKw : 0

  const resolvedReserve = resolveBatteryBackupReserve({
    householdProfile,
    monthlyUsageKwh,
    totalBatteryCapacityKwh: batteryUnits * batterySpec.usableCapacityKwh,
    importedLoad,
  })

  // Starting SoC at 6 PM outage onset:
  // - 'storm-watch': 100% pre-charged before forecasted weather event
  // - 'reserve': configured backup reserve % (or typical 35% evening cycling SoC if reserve disabled)
  const startingSocPct = !hasBackupCapability
    ? 0
    : startSocMode === 'storm-watch'
      ? 100
      : resolvedReserve.enabled
        ? Math.max(15, Math.min(100, resolvedReserve.effectiveReservePct))
        : 35

  const weatherMult = weather === 'typical' ? 1.0 : weather === 'cloudy-storm' ? 0.25 : 0.0
  const outageSolarKw24 = seasonCtx.hourlySolarKw24.map((v) => v * weatherMult)

  const essentialAvgKw = estimateEssentialBackupLoadKw(
    householdProfile,
    monthlyUsageKwh,
    importedLoad,
  )
  // Modest winter heating-blower / summer fridge-ambient adjustment on essential loads;
  // physically cap each hour at whole-home load so load-shedding never exceeds unrestricted usage
  const seasonEssentialMult = season === 'winter' ? 1.08 : season === 'summer' ? 1.04 : 1.0
  const rawCriticalLoadKw24 = buildEssentialHourlyCurve(essentialAvgKw * seasonEssentialMult)
  const criticalLoadKw24 = rawCriticalLoadKw24.map((v, h) =>
    Math.min(v, Math.max(0, seasonCtx.wholeHomeLoadKw24[h] ?? 0)),
  )

  const oneWayEff = Math.sqrt(Math.max(0.7, Math.min(1, batterySpec.roundTripEfficiency)))
  const invEff = Math.max(0.88, Math.min(1, batterySpec.inverterEfficiency))
  const isDcCoupled = batterySpec.expansionArchitecture === 'dc-expansion'
  const solarChargeEff = isDcCoupled ? Math.min(0.985, oneWayEff / invEff) : oneWayEff

  const criticalLoads = simulateOutageScenario({
    id: 'critical',
    label: 'Critical Loads (Load-Shed)',
    hourlyHouseholdLoadKw: criticalLoadKw24,
    hourlySolarKw: outageSolarKw24,
    parasiticKw,
    effectiveCapacityKwh: effectiveBatteryCapacityKwh,
    startingSocPct,
    maxChargeKw: effectiveMaxChargeKw,
    maxDischargeKw,
    isDcCoupled,
    oneWayEff,
    solarChargeEff,
  })

  const wholeHome = simulateOutageScenario({
    id: 'whole-home',
    label: 'Whole-Home Backup (Unrestricted)',
    hourlyHouseholdLoadKw: seasonCtx.wholeHomeLoadKw24,
    hourlySolarKw: outageSolarKw24,
    parasiticKw,
    effectiveCapacityKwh: effectiveBatteryCapacityKwh,
    startingSocPct,
    maxChargeKw: effectiveMaxChargeKw,
    maxDischargeKw,
    isDcCoupled,
    oneWayEff,
    solarChargeEff,
  })

  const { checks: surgeChecks, overallSurgeStatus } = buildMotorSurgeChecks({
    householdProfile,
    inverterContinuousKw: maxDischargeKw,
    inverterSurgeLraAmps: maxSurgeLraAmps,
    withSoftStarter,
  })

  let summaryAdvisory: string
  if (!hasBackupCapability) {
    summaryAdvisory =
      'Grid-tied Solar-Only shuts down automatically during power outages (IEEE 1547 anti-islanding). Add at least 1 battery module to enable islanded backup power.'
  } else if (overallSurgeStatus === 'needs-soft-starter') {
    summaryAdvisory = `Critical loads survive ${criticalLoads.isIndefinite ? 'indefinitely (7+ days)' : `~${criticalLoads.survivalHours} hrs`}, but your HVAC compressor exceeds the ${maxSurgeLraAmps} A inverter surge cap—adding an AC soft starter unlocks reliable whole-home cooling/heating startup.`
  } else if (overallSurgeStatus === 'overload') {
    summaryAdvisory = `Critical loads survive ${criticalLoads.isIndefinite ? 'indefinitely (7+ days)' : `~${criticalLoads.survivalHours} hrs`}, while one or more heavy motor loads exceed the ${maxSurgeLraAmps} A LRA ceiling—switch to Stacked Full Inverter units or shed that circuit during outages.`
  } else if (criticalLoads.isIndefinite && wholeHome.isIndefinite) {
    summaryAdvisory = `Strong resilience: both Critical Loads and Whole-Home usage survive indefinitely (7+ days) in this scenario, and all detected motor surge loads pass the ${maxSurgeLraAmps} A LRA check.`
  } else if (criticalLoads.isIndefinite) {
    summaryAdvisory = `Critical Loads survive indefinitely (7+ days) via daily solar recharge; unrestricted Whole-Home usage lasts ~${wholeHome.survivalHours} hrs (${(wholeHome.survivalHours / 24).toFixed(1)} days).`
  } else {
    summaryAdvisory = `Under this ${weather === 'no-solar' ? 'no-solar' : weather === 'cloudy-storm' ? 'cloudy storm' : 'typical'} ${season} outage starting at ${Math.round(startingSocPct)}% SoC, Critical Loads last ~${criticalLoads.survivalHours} hrs vs. ~${wholeHome.survivalHours} hrs Whole-Home.`
  }

  return {
    hasBackupCapability,
    season,
    weather,
    startSocMode,
    withSoftStarter,
    ambientTempC: Math.round(seasonCtx.ambientTempC * 10) / 10,
    effectiveBatteryTempC: thermal.effectiveTempC,
    thermalCapacityFactor: thermal.capacityFactor,
    thermalChargeFactor: thermal.chargeRateFactor,
    standbyKw: Math.round(standbyKw * 1000) / 1000,
    heaterKw: Math.round(thermal.heaterKw * 1000) / 1000,
    effectiveBatteryCapacityKwh: Math.round(effectiveBatteryCapacityKwh * 10) / 10,
    startingSocPct: Math.round(startingSocPct),
    inverterContinuousKw: Math.round(maxDischargeKw * 10) / 10,
    inverterSurgeLraAmps: Math.round(maxSurgeLraAmps),
    criticalLoads,
    wholeHome,
    surgeChecks,
    overallSurgeStatus,
    summaryAdvisory,
  }
}
