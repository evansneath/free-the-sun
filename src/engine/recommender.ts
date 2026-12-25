import { ANALYSIS_HORIZON_YEARS, MAX_TAX_CREDIT_PCT } from '../config/constants'
import { MONTH_NAMES } from '../data/climate'
import { formatDemandRateSummary, formatDemandWindowLabel } from '../data/utilities/planBuilders'
import { resolveBatteryBackupReserve } from './loadProfile'
import type {
  BatterySpec,
  FinancingOptions,
  GridConnectionMode,
  HouseholdProfile,
  ImportedLoadTelemetry,
  MonthlyClimateData,
  RatePlan,
  RatePlanEvaluation,
  RoofPlaneAnalysis,
  SiteWeatherProfile,
  SolarPanelSpec,
  SystemOptionSummary,
  SystemRecommendation,
  UtilityProvider,
} from '../types/models'
import {
  buildAggregatedSolarMatrix,
  evaluateRatePlan,
  getEffectiveBatteryPowerLimits,
} from './simulation'

/** Expanded battery ceiling in standalone Off-Grid mode to carry overnight loads & multi-day winter storms */
export const OFF_GRID_MAX_BATTERY_UNITS = 8
/** Assumed fuel + wear cost per kWh of backup propane/gas generator runtime in Off-Grid mode */
export const OFF_GRID_GENERATOR_COST_PER_KWH = 0.45

export const DEFAULT_FINANCING_OPTIONS: FinancingOptions = {
  mode: 'cash',
  loanAprPct: 6.99,
  loanTermYears: 15,
  downPaymentUsd: 0,
  dealerFeePct: 0,
  applyIncentivesToLoan: true,
  investmentReturnPct: 5.0,
}

export const SOLAR_LOAN_PRESETS: Array<{
  id: string
  label: string
  aprPct: number
  termYears: number
  dealerFeePct: number
  note: string
}> = [
  {
    id: 'credit-union',
    label: 'Credit Union (6.99%, 0% fee)',
    aprPct: 6.99,
    termYears: 15,
    dealerFeePct: 0,
    note: 'Direct lender solar loan with no inflated dealer fee.',
  },
  {
    id: 'dealer-low-apr',
    label: 'Dealer Low-APR (4.99%, 20% fee)',
    aprPct: 4.99,
    termYears: 25,
    dealerFeePct: 20,
    note: 'Typical installer financing with a ~20% origination/dealer fee rolled into principal.',
  },
  {
    id: 'heloc',
    label: 'HELOC / Home Equity (7.75%, 0% fee)',
    aprPct: 7.75,
    termYears: 15,
    dealerFeePct: 0,
    note: 'Home equity financing with zero dealer fee.',
  },
]

// ============================================================================
// Physics-Keyed LRU Evaluation Cache
// Caches `evaluateRatePlan` results strictly by physical/tariff inputs so
// financial edits (tax credits, rebates, $/W, escalation, VPP) and Step 06
// interactive overrides (panel slider, battery count, rate plan) skip redundant
// 365-day simulations and run in <2 ms.
// ============================================================================
const objectIds = new WeakMap<object, number>()
let nextObjectId = 1
function getObjectId(obj: object | undefined): number {
  if (!obj) return 0
  let id = objectIds.get(obj)
  if (id === undefined) {
    id = nextObjectId++
    objectIds.set(obj, id)
  }
  return id
}

const EVAL_CACHE_MAX = 400
const evalFullCache = new Map<string, RatePlanEvaluation>()
const evalStdCache = new Map<string, RatePlanEvaluation>()
const evalSummaryCache = new Map<string, RatePlanEvaluation>()

function putCache(map: Map<string, RatePlanEvaluation>, key: string, val: RatePlanEvaluation): void {
  if (map.size >= EVAL_CACHE_MAX) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, val)
}

function buildPhysicsCacheKey(params: {
  plan: RatePlan
  rankedPlanes: RoofPlaneAnalysis[]
  panelSpec: SolarPanelSpec
  panelCount: number
  batterySpec: BatterySpec
  batteryUnits: number
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  siteWeather?: SiteWeatherProfile
  importedLoad?: ImportedLoadTelemetry | null
  gridMode: GridConnectionMode
}): string {
  const {
    plan,
    rankedPlanes,
    panelSpec,
    panelCount,
    batterySpec,
    batteryUnits,
    householdProfile: hp,
    monthlyUsageKwh,
    climate,
    siteWeather,
    importedLoad,
    gridMode,
  } = params

  const planesSig = rankedPlanes
    .map(
      (p) =>
        `${p.planeId}:${p.maxPanels}:${Math.round(p.tiltDeg * 10)}:${Math.round(p.azimuthDeg)}:${Math.round(p.effectiveShadeLossPct)}:${Math.round(p.annualKwhPerPanel * 10)}:${p.weatherModel ?? 'p'}:${getObjectId(p.monthlyHourlyKwPerPanel)}:${getObjectId(p.dailyHourlyKwPerPanel)}`,
    )
    .join('|')

  const planSig =
    gridMode === 'off-grid'
      ? 'off-grid'
      : `${plan.id}:${plan.monthlyBaseChargeUsd}:${plan.holidayOffPeak ? 1 : 0}:${plan.netMetering.mode}:${plan.netMetering.trueUpMonth}:${plan.netMetering.avoidedCostRatePerKwh}:${plan.netMetering.nonBypassableChargePerKwh ?? 0}:${
          plan.demandCharge
            ? `${plan.demandCharge.ratePerKw},${plan.demandCharge.startHour}-${plan.demandCharge.endHour},${plan.demandCharge.intervalMinutes},${plan.demandCharge.daysOfWeek.join('')}:${
                plan.demandCharge.seasonalOverrides
                  ?.map(
                    (o) =>
                      `${o.months.join('')}=${o.ratePerKw}@${
                        o.windows?.map((w) => `${w.daysOfWeek.join('')}:${w.startHour}-${w.endHour}`).join('/') ?? ''
                      }`,
                  )
                  .join(',') ?? ''
              }`
            : 'nd'
        }:${plan.periods
          .map(
            (pr) =>
              `${pr.id}=${pr.tier}@${pr.energyRatePerKwh}/${pr.exportRatePerKwh ?? ''}:${
                pr.usageTiers?.map((t) => `${t.upToKwh ?? 'inf'}=${t.ratePerKwh}`).join(',') ?? ''
              }:${pr.months?.join('') ?? ''}:${
                pr.windows?.map((w) => `${w.daysOfWeek.join('')}:${w.startHour}-${w.endHour}`).join('/') ?? ''
              }`,
          )
          .join(';')}`

  const batSig =
    batteryUnits > 0
      ? `${batterySpec.usableCapacityKwh}:${batterySpec.maxDischargeKw}:${batterySpec.maxChargeKw}:${batterySpec.maxChargeWithExpansionKw}:${batterySpec.roundTripEfficiency}:${batterySpec.inverterEfficiency}:${batterySpec.maxSolarDcKw}:${batterySpec.expansionArchitecture}:${batterySpec.standbyPowerW ?? ''}:${batterySpec.installationLocation ?? ''}:${batterySpec.lraRatingAmps ?? ''}`
      : '0'

  const evSig = (hp.evVehicles ?? [])
    .map(
      (v) =>
        `${v.commuteMilesPerDay},${v.commuteDaysPerWeek},${v.extraMilesPerWeek},${v.efficiencyMiPerKwh},${v.homeChargingSharePct},${v.chargingOverheadPct},${v.chargerPowerKw},${v.schedule},${v.startHour}`,
    )
    .join(';')

  const backupSig = hp.wantsBatteryBackup
    ? `${hp.batteryBackupMode ?? 'pct'}:${hp.batteryBackupHours ?? ''}:${hp.batteryBackupKwh ?? ''}:${hp.batteryReservePct}`
    : '-1'

  const hpSig = `${hp.homeSizeSqFt}:${hp.homeEnvelope ?? 'average'}:${hp.householdSize}:${hp.occupancy}:${hp.heating}:${hp.heatingUnits}:${hp.cooling}:${hp.coolingUnits}:${hp.waterHeater}:${hp.waterHeaterUnits}:${hp.evCount}:${hp.evCharging}:${evSig}:${hp.electricCookingEvening ? 1 : 0}:${hp.hasHotTubOrSpa ? 1 : 0}:${hp.hasSauna ? 1 : 0}:${hp.hasSteamShower ? 1 : 0}:${hp.hasWellPump ? 1 : 0}:${hp.wholeHouseHumidifier}:${hp.hasWholeHouseDehumidifier ? 1 : 0}:${hp.shiftsFlexibleAppliances ? 1 : 0}:${backupSig}`

  const usageSig = monthlyUsageKwh.map((v) => Math.round(v)).join(',')
  const climateSig = `${getObjectId(siteWeather)}:${climate.map((c) => `${c.cloudCoverPct}:${c.avgRelativeHumidityPct ?? ''}:${c.source[0]}`).join(',')}`
  const importedSig = importedLoad
    ? `${getObjectId(importedLoad)}:${importedLoad.measuredMonths.map((b) => (b ? '1' : '0')).join('')}:${importedLoad.readingCount}:${importedLoad.dateRangeStartIso}:${importedLoad.dateRangeEndIso}:${importedLoad.overnightBaseloadKw}`
    : '0'

  return `${gridMode}#${panelCount}#${batteryUnits}#${panelSpec.wattageW}#${planesSig}#${planSig}#${batSig}#${hpSig}#${usageSig}#${climateSig}#${importedSig}`
}

function cachedEvaluateRatePlan(params: {
  plan: RatePlan
  rankedPlanes: RoofPlaneAnalysis[]
  panelSpec: SolarPanelSpec
  panelCount: number
  batterySpec: BatterySpec
  batteryUnits: number
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  siteWeather?: SiteWeatherProfile
  importedLoad?: ImportedLoadTelemetry | null
  gridMode?: GridConnectionMode
  skipChartCurves?: boolean
  skipStormCharts?: boolean
}): RatePlanEvaluation {
  const gridMode = params.gridMode ?? 'grid-tied'
  const detail: 'summary' | 'std' | 'full' = params.skipChartCurves
    ? 'summary'
    : params.skipStormCharts
      ? 'std'
      : 'full'

  const key = buildPhysicsCacheKey({ ...params, gridMode })

  const fullHit = evalFullCache.get(key)
  if (fullHit) return fullHit

  if (detail === 'std' || detail === 'summary') {
    const stdHit = evalStdCache.get(key)
    if (stdHit) return stdHit
  }
  if (detail === 'summary') {
    const sumHit = evalSummaryCache.get(key)
    if (sumHit) return sumHit
  }

  const res = evaluateRatePlan(params)
  if (detail === 'full') putCache(evalFullCache, key, res)
  else if (detail === 'std') putCache(evalStdCache, key, res)
  else putCache(evalSummaryCache, key, res)
  return res
}

export function estimateSystemCosts(params: {
  panelCount: number
  panelSpec: SolarPanelSpec
  batteryUnits: number
  batterySpec: BatterySpec
  taxCreditPct: number
  solarFlatRebateUsd?: number
  batteryFlatRebateUsd?: number
}): { grossUsd: number; netUsd: number; batteryGrossUsd: number } {
  const {
    panelCount,
    panelSpec,
    batteryUnits,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd = 0,
    batteryFlatRebateUsd = 0,
  } = params
  const solarWatts = panelCount * panelSpec.wattageW
  const solarCost = solarWatts * panelSpec.installedCostPerWatt
  const batteryCost =
    batteryUnits > 0
      ? batterySpec.baseUnitCostUsd + Math.max(0, batteryUnits - 1) * batterySpec.expansionUnitCostUsd
      : 0

  const grossUsd = Math.round(solarCost + batteryCost)
  const pctMultiplier = 1 - Math.max(0, Math.min(MAX_TAX_CREDIT_PCT, taxCreditPct)) / 100
  const applicableFlatRebateUsd =
    (panelCount > 0 ? Math.max(0, solarFlatRebateUsd) : 0) +
    (batteryUnits > 0 ? Math.max(0, batteryFlatRebateUsd) : 0)
  const netUsd = Math.max(0, Math.round(grossUsd * pctMultiplier - applicableFlatRebateUsd))
  return { grossUsd, netUsd, batteryGrossUsd: Math.round(batteryCost) }
}

export interface YearlyCashflowPoint {
  year: number // 0..25
  annualSavingsUsd: number
  replacementCostUsd: number
  netCashflowUsd: number
  cumulativeNetUsd: number
}

export interface TwentyFiveYearCashflowSummary {
  points: YearlyCashflowPoint[]
  net25YrUsd: number
  cumulativeSavingsUsd: number
  batteryReplacementCostUsd: number
  replacementYear: number | null
  /** Interpolated years until cumulative net cashflow permanently crosses $0 (null if > 25 yrs) */
  breakevenYears: number | null
  /** Total 25-year return on total capital outlay (%) */
  roiPct: number | null
  /** Annualized internal rate of return (%, tax-free equivalent) */
  irrPct: number | null
  /** Total degraded solar generation over 25 years (kWh) */
  cumulative25YrSolarKwh: number
  /** Levelized cost of energy across 25 years ($/kWh of solar produced, or null if 0 solar) */
  effectiveLcoeUsdPerKwh: number | null
}

/**
 * Builds the full Year 0..25 cashflow schedule, breakeven timeline, ROI, IRR, and LCOE
 * incorporating configurable utility inflation (default 2.5%/yr), PV degradation, battery capacity fade,
 * and mid-life battery pack replacement when `batterySpec.expectedLifespanYears < 25`.
 */
export function buildTwentyFiveYearCashflow(params: {
  solarOnlyAnnualSavingsUsd: number
  totalAnnualSavingsUsd: number
  annualSolarKwh?: number
  annualLoadKwh?: number
  annualTrueUpCreditUsd?: number
  /** Annual fixed Virtual Power Plant (VPP) / grid-services credit across active battery units ($/yr) */
  annualVppCreditUsd?: number
  netUpfrontCostUsd: number
  batteryGrossUsd: number
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  batteryUnits: number
  utilityInflationPct?: number
}): TwentyFiveYearCashflowSummary {
  const {
    solarOnlyAnnualSavingsUsd,
    totalAnnualSavingsUsd,
    annualSolarKwh = 0,
    annualLoadKwh = 0,
    annualTrueUpCreditUsd = 0,
    annualVppCreditUsd = 0,
    netUpfrontCostUsd,
    batteryGrossUsd,
    panelSpec,
    batterySpec,
    batteryUnits,
    utilityInflationPct = 2.5,
  } = params

  const utilityInflationRate = Math.max(0, Math.min(12, utilityInflationPct)) / 100
  const pvDegRate = Math.max(0, Math.min(3, panelSpec.annualDegradationPct ?? 0.5)) / 100
  const batDegRate = Math.max(0, Math.min(5, batterySpec.annualDegradationPct ?? 1.0)) / 100
  const lifespanYrs = Math.max(8, Math.min(30, Math.round(batterySpec.expectedLifespanYears ?? 15)))

  const activeVppUsd = batteryUnits > 0 ? Math.max(0, annualVppCreditUsd) : 0
  const tariffTotalSavingsUsd = totalAnnualSavingsUsd - activeVppUsd

  const yr1SolarSavings =
    batteryUnits === 0
      ? Math.max(0, tariffTotalSavingsUsd)
      : Math.max(0, solarOnlyAnnualSavingsUsd)
  const yr1BatteryIncrementalSavings =
    batteryUnits > 0 ? tariffTotalSavingsUsd - solarOnlyAnnualSavingsUsd : 0

  const hasOverproductionTrueUp =
    annualSolarKwh > annualLoadKwh && annualLoadKwh > 0 && annualTrueUpCreditUsd > 0
  const yr1TrueUpUsd = hasOverproductionTrueUp
    ? Math.min(yr1SolarSavings, Math.max(0, annualTrueUpCreditUsd))
    : 0
  const yr1RetailSolarUsd = Math.max(0, yr1SolarSavings - yr1TrueUpUsd)
  const surplusYr1Kwh = Math.max(1, annualSolarKwh - annualLoadKwh)

  const computeYearStep = (yrIdx: number) => {
    const inflation = Math.pow(1 + utilityInflationRate, yrIdx)
    const pvHealth = Math.pow(1 - pvDegRate, yrIdx)
    const batAge = batteryUnits > 0 ? yrIdx % lifespanYrs : 0
    const batHealth = Math.pow(1 - batDegRate, batAge)

    let yearReplacement = 0
    if (batteryUnits > 0 && yrIdx > 0 && yrIdx % lifespanYrs === 0) {
      // Pack/module swap reuses existing conduit, gateway, subpanel & engineering (~60% of initial battery gross)
      yearReplacement = Math.round(batteryGrossUsd * 0.6)
    }

    let solarBaseVal: number
    if (hasOverproductionTrueUp) {
      const solarYrKwh = annualSolarKwh * pvHealth
      if (solarYrKwh >= annualLoadKwh) {
        // While array still exceeds 100% of annual load, degradation trims wholesale true-up surplus first
        const remainingSurplusFrac = (solarYrKwh - annualLoadKwh) / surplusYr1Kwh
        solarBaseVal = yr1RetailSolarUsd + yr1TrueUpUsd * remainingSurplusFrac
      } else {
        // Once degraded below 100% load, true-up surplus is $0 and retail offset scales down proportionally
        solarBaseVal = yr1RetailSolarUsd * (solarYrKwh / annualLoadKwh)
      }
    } else {
      solarBaseVal = yr1SolarSavings * pvHealth
    }

    // Tariff bill savings escalate with utility inflation; fixed VPP program payouts scale conservatively with battery health only
    const yearSavings =
      (solarBaseVal + yr1BatteryIncrementalSavings * batHealth) * inflation +
      activeVppUsd * batHealth
    return { yearSavings, yearReplacement, pvHealth }
  }

  let cumulativeSavings = 0
  let batteryReplacementCostUsd = 0
  let replacementYear: number | null = null
  let cumulative25YrSolarKwh = 0
  let runningNet = -netUpfrontCostUsd

  const points: YearlyCashflowPoint[] = [
    {
      year: 0,
      annualSavingsUsd: 0,
      replacementCostUsd: 0,
      netCashflowUsd: -netUpfrontCostUsd,
      cumulativeNetUsd: Math.round(runningNet),
    },
  ]

  let breakevenYears: number | null =
    netUpfrontCostUsd <= 0 && totalAnnualSavingsUsd > 0 ? 0 : null

  for (let yrIdx = 0; yrIdx < 25; yrIdx++) {
    const yearNum = yrIdx + 1
    const { yearSavings, yearReplacement, pvHealth } = computeYearStep(yrIdx)

    if (yearReplacement > 0) {
      if (replacementYear === null) replacementYear = yrIdx
      batteryReplacementCostUsd += yearReplacement
    }

    cumulativeSavings += yearSavings
    cumulative25YrSolarKwh += annualSolarKwh * pvHealth

    const prevNet = runningNet
    const netCashflow = yearSavings - yearReplacement
    runningNet += netCashflow

    if (prevNet < 0 && runningNet >= 0 && netCashflow > 0) {
      const frac = -prevNet / netCashflow
      breakevenYears = Math.round((yrIdx + frac) * 10) / 10
    } else if (runningNet < 0) {
      // If a mid-life replacement temporarily dips cumulative cashflow below $0, wait for final crossing
      breakevenYears = null
    }

    const prevRoundedCum = points[points.length - 1].cumulativeNetUsd
    const roundedCum = Math.round(runningNet)
    points.push({
      year: yearNum,
      annualSavingsUsd: Math.round(yearSavings),
      replacementCostUsd: yearReplacement,
      // Keep yearly netCashflowUsd strictly additive with cumulativeNetUsd so
      // sum(points.netCashflowUsd) === net25YrUsd with zero multi-year rounding drift.
      netCashflowUsd: roundedCum - prevRoundedCum,
      cumulativeNetUsd: roundedCum,
    })
  }

  // If the system has not broken even by Year 25, continue projecting up to 120 years so
  // users always see the actual breakeven horizon even when > 25 years!
  if (breakevenYears === null && totalAnnualSavingsUsd > 0) {
    let extNet = runningNet
    let candidateBreakeven: number | null = null
    let stableYearsSinceCross = 0
    const requiredStableSpan = batteryUnits > 0 ? lifespanYrs + 1 : 2

    for (let yrIdx = 25; yrIdx < 120; yrIdx++) {
      const { yearSavings, yearReplacement } = computeYearStep(yrIdx)
      const prevNet = extNet
      const netCashflow = yearSavings - yearReplacement
      extNet += netCashflow

      if (prevNet < 0 && extNet >= 0 && netCashflow > 0) {
        const frac = -prevNet / netCashflow
        candidateBreakeven = Math.round((yrIdx + frac) * 10) / 10
        stableYearsSinceCross = 0
      } else if (extNet < 0) {
        candidateBreakeven = null
        stableYearsSinceCross = 0
      } else if (candidateBreakeven !== null) {
        stableYearsSinceCross += 1
        if (stableYearsSinceCross >= requiredStableSpan) {
          break
        }
      }
    }
    breakevenYears = candidateBreakeven
  }

  const cumulativeSavingsUsd = Math.round(cumulativeSavings)
  const net25YrUsd = Math.round(
    cumulativeSavings - netUpfrontCostUsd - batteryReplacementCostUsd,
  )
  const totalOutlayUsd = netUpfrontCostUsd + batteryReplacementCostUsd
  const roiPct = totalOutlayUsd > 0 ? Math.round((net25YrUsd / totalOutlayUsd) * 100) : null

  // Solve annualized IRR via bisection on NPV(r) = 0
  let irrPct: number | null = null
  if (netUpfrontCostUsd > 0) {
    const npv = (rate: number): number =>
      points.reduce((sum, pt) => sum + pt.netCashflowUsd / Math.pow(1 + rate, pt.year), 0)
    const npvLow = npv(-0.15)
    const npvHigh = npv(1.5)
    if (npvLow >= 0 && npvHigh <= 0) {
      let lo = -0.15
      let hi = 1.5
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2
        if (npv(mid) > 0) {
          lo = mid
        } else {
          hi = mid
        }
      }
      irrPct = Math.round(((lo + hi) / 2) * 1000) / 10
    }
  }

  const effectiveLcoeUsdPerKwh =
    cumulative25YrSolarKwh > 100 && totalOutlayUsd > 0
      ? Math.round((totalOutlayUsd / cumulative25YrSolarKwh) * 1000) / 1000
      : null

  return {
    points,
    net25YrUsd,
    cumulativeSavingsUsd,
    batteryReplacementCostUsd,
    replacementYear,
    breakevenYears,
    roiPct,
    irrPct,
    cumulative25YrSolarKwh: Math.round(cumulative25YrSolarKwh),
    effectiveLcoeUsdPerKwh,
  }
}

export interface SensitivityScenarioSummary {
  net25YrUsd: number
  breakevenYears: number | null
  npvUsd: number
}

export interface FinancialChartPoint {
  year: number
  /** Active payment mode cumulative net cashflow (P50 base case) */
  activeNetUsd: number
  /** P10 conservative cumulative net cashflow for active mode */
  p10NetUsd: number
  /** P90 optimistic cumulative net cashflow for active mode */
  p90NetUsd: number
  /** [p10NetUsd, p90NetUsd] tuple for Recharts shaded confidence band */
  bandRange: [number, number]
  /** Cash purchase cumulative net cashflow (P50) */
  cashNetUsd: number
  /** Solar loan cumulative net cashflow (P50) */
  loanNetUsd: number
  /** Annual loan payment in this year ($0 for Cash or after loan term) */
  annualLoanPaymentUsd: number
  /** Differential retained-cash investment balance (Loan portfolio minus Cash portfolio) */
  loanVsCashWealthDeltaUsd: number
}

export interface CashVsLoanFinancialAnalysis {
  cash: TwentyFiveYearCashflowSummary & {
    npvUsd: number
    /** 25-year future value if net cash upfront had simply been invested at investmentReturnPct */
    investBaseline25YrUsd: number
    /** 25-year terminal wealth of paying cash for solar + reinvesting annual bill savings at investmentReturnPct */
    solarPortfolio25YrUsd: number
    /** Terminal wealth advantage of Cash Solar over Do-Nothing Investing */
    wealthVsInvest25YrUsd: number
  }
  loan: {
    downPaymentUsd: number
    baseFinancedUsd: number
    dealerFeeUsd: number
    initialPrincipalUsd: number
    incentivesAppliedToLoanUsd: number
    keptIncentivesCashUsd: number
    /** Remaining unpaid loan balance at the end of Year 25 when loanTermYears > 25 ($0 for <=25 yr loans) */
    remainingBalanceAtYr25Usd: number
    initialMonthlyPaymentUsd: number
    postReamortMonthlyPaymentUsd: number
    totalLoanPaymentsUsd: number
    totalLoanInterestUsd: number
    /** Total financing drag: loan interest + origination/dealer fee */
    totalFinancingCostUsd: number
    net25YrUsd: number
    breakevenYears: number | null
    roiPct: number | null
    npvUsd: number
    effectiveLcoeUsdPerKwh: number | null
    /** Cash kept invested on Day 0 instead of paying cash upfront (max(0, cashNet - downPayment)) */
    retainedCashDay0Usd: number
    /** Cumulative compound investment interest earned on retained cash while financing at investmentReturnPct */
    retainedCashInterestEarnedUsd: number
    /** 25-year terminal wealth of Financing + investing retained cash & net savings at investmentReturnPct */
    solarPortfolio25YrUsd: number
    /** Terminal wealth advantage of Financed Solar over Do-Nothing Investing */
    wealthVsInvest25YrUsd: number
  }
  comparison: {
    /** Present-value advantage of Financing over Cash at investmentReturnPct (>0 means Loan wins) */
    loanVsCashNpvDeltaUsd: number
    /** 25-year terminal wealth advantage of Financing over Cash (>0 means Loan wins) */
    loanVsCash25YrWealthDeltaUsd: number
    winner: 'loan' | 'cash' | 'tie'
    /** Investment annual return % at which Financing and Cash have identical NPV (exposes true effective APR incl. dealer fees) */
    breakEvenInvestmentReturnPct: number | null
  }
  sensitivity: {
    p10: SensitivityScenarioSummary
    p50: SensitivityScenarioSummary
    p90: SensitivityScenarioSummary
  }
  chartPoints: FinancialChartPoint[]
}

function calcMonthlyLoanPayment(principal: number, monthlyRate: number, months: number): number {
  if (principal <= 0 || months <= 0) return 0
  if (monthlyRate <= 1e-9) return principal / months
  const pow = Math.pow(1 + monthlyRate, months)
  return (principal * monthlyRate * pow) / (pow - 1)
}

function computeNpvFromFlows(flows: number[], annualRate: number): number {
  let sum = 0
  for (let yr = 0; yr < flows.length; yr++) {
    sum += flows[yr] / Math.pow(1 + annualRate, yr)
  }
  return sum
}

/**
 * Computes full Cash vs. Solar Loan financing economics (APR, term, down payment, dealer fee,
 * optional Month-18 tax-credit re-amortization), opportunity cost (NPV & 25-year terminal wealth
 * including compound interest gained on retained cash when financing), and P10–P50–P90 sensitivity bands.
 */
export function buildCashVsLoanFinancialAnalysis(params: {
  solarOnlyAnnualSavingsUsd: number
  totalAnnualSavingsUsd: number
  annualSolarKwh?: number
  annualLoadKwh?: number
  annualTrueUpCreditUsd?: number
  annualVppCreditUsd?: number
  grossUpfrontCostUsd: number
  netUpfrontCostUsd: number
  batteryGrossUsd: number
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  batteryUnits: number
  utilityInflationPct?: number
  financing?: FinancingOptions
}): CashVsLoanFinancialAnalysis {
  const {
    solarOnlyAnnualSavingsUsd,
    totalAnnualSavingsUsd,
    annualSolarKwh = 0,
    annualLoadKwh = 0,
    annualTrueUpCreditUsd = 0,
    annualVppCreditUsd = 0,
    grossUpfrontCostUsd,
    netUpfrontCostUsd,
    batteryGrossUsd,
    panelSpec,
    batterySpec,
    batteryUnits,
    utilityInflationPct = 2.5,
    financing = DEFAULT_FINANCING_OPTIONS,
  } = params

  const r = Math.max(0, Math.min(20, financing.investmentReturnPct)) / 100
  const incentivesUsd = Math.max(0, grossUpfrontCostUsd - netUpfrontCostUsd)
  const downPaymentUsd = Math.round(
    Math.max(0, Math.min(grossUpfrontCostUsd, financing.downPaymentUsd)),
  )
  const baseFinancedUsd = Math.max(0, grossUpfrontCostUsd - downPaymentUsd)
  const dealerFeeFrac = Math.max(0, Math.min(0.4, financing.dealerFeePct / 100))
  const dealerFeeUsd =
    dealerFeeFrac > 0 && baseFinancedUsd > 0
      ? Math.round(baseFinancedUsd * (dealerFeeFrac / (1 - dealerFeeFrac)))
      : 0
  const initialPrincipalUsd = baseFinancedUsd + dealerFeeUsd

  const termYears = Math.max(1, Math.min(30, Math.round(financing.loanTermYears)))
  const totalMonths = termYears * 12
  const monthlyRate = Math.max(0, Math.min(30, financing.loanAprPct)) / 100 / 12
  const reamortMonth =
    financing.applyIncentivesToLoan && incentivesUsd > 0 && initialPrincipalUsd > 0
      ? Math.min(18, totalMonths)
      : 0

  const initialMonthlyPayment =
    reamortMonth > 0
      ? calcMonthlyLoanPayment(Math.max(0, initialPrincipalUsd - incentivesUsd), monthlyRate, totalMonths)
      : calcMonthlyLoanPayment(initialPrincipalUsd, monthlyRate, totalMonths)

  let postReamortMonthlyPayment = initialMonthlyPayment
  let balance = initialPrincipalUsd
  let activeMonthlyPmt = initialMonthlyPayment
  let totalLoanPayments = 0
  let totalLoanInterest = 0
  let incentivesAppliedToLoanUsd = 0
  // If no Month-18 re-amortization happens (either user unchecked it OR 100% down payment left $0 loan principal),
  // the homeowner still receives their upfront tax credit / rebates in Year 1 rather than losing them.
  let keptIncentivesCashUsd = reamortMonth > 0 ? 0 : incentivesUsd
  let remainingBalanceAtYr25 = 0

  const annualLoanPayments = new Array<number>(Math.max(26, termYears + 1)).fill(0)
  const keptIncentivesByYear = new Array<number>(26).fill(0)
  if (reamortMonth === 0 && incentivesUsd > 0) {
    keptIncentivesByYear[1] = incentivesUsd
  }

  for (let m = 1; m <= totalMonths; m++) {
    const yr = Math.ceil(m / 12)
    let pmtThisMonth = 0
    if (balance > 1e-4) {
      const interest = balance * monthlyRate
      totalLoanInterest += interest
      const remainingBeforePmt = balance + interest
      if (m === totalMonths) {
        pmtThisMonth = remainingBeforePmt
        balance = 0
      } else if (activeMonthlyPmt >= remainingBeforePmt) {
        pmtThisMonth = remainingBeforePmt
        balance = 0
      } else {
        pmtThisMonth = activeMonthlyPmt
        balance = remainingBeforePmt - pmtThisMonth
      }
      totalLoanPayments += pmtThisMonth
      annualLoanPayments[yr] += pmtThisMonth
    }

    if (reamortMonth > 0 && m === reamortMonth) {
      const applied = Math.min(balance, incentivesUsd)
      balance -= applied
      incentivesAppliedToLoanUsd = Math.round(applied)
      const excessCash = Math.max(0, incentivesUsd - applied)
      keptIncentivesCashUsd += Math.round(excessCash)
      if (excessCash > 0) {
        const excessYr = Math.min(25, Math.ceil(m / 12))
        keptIncentivesByYear[excessYr] += excessCash
      }
      const remainingMonths = totalMonths - m
      activeMonthlyPmt =
        remainingMonths > 0 ? calcMonthlyLoanPayment(balance, monthlyRate, remainingMonths) : 0
      postReamortMonthlyPayment = activeMonthlyPmt
    }

    // Record exact unpaid principal balance at the end of our 25-year horizon (for 26–30 yr loans)
    if (m === 300 && totalMonths > 300) {
      remainingBalanceAtYr25 = balance
    }
  }

  // Helper to evaluate Cash & Loan trajectories under any sensitivity scenario (P10 / P50 / P90)
  const evaluateScenario = (opts: {
    savingsScale: number
    inflationPct: number
    pvDegPct: number
  }) => {
    const cashSummary = buildTwentyFiveYearCashflow({
      solarOnlyAnnualSavingsUsd: solarOnlyAnnualSavingsUsd * opts.savingsScale,
      totalAnnualSavingsUsd: totalAnnualSavingsUsd * opts.savingsScale,
      annualSolarKwh: annualSolarKwh * opts.savingsScale,
      annualLoadKwh,
      annualTrueUpCreditUsd: annualTrueUpCreditUsd * opts.savingsScale,
      annualVppCreditUsd,
      netUpfrontCostUsd,
      batteryGrossUsd,
      panelSpec: { ...panelSpec, annualDegradationPct: opts.pvDegPct },
      batterySpec,
      batteryUnits,
      utilityInflationPct: opts.inflationPct,
    })

    const cashFlows = cashSummary.points.map((p) => p.netCashflowUsd)
    const cashNpvUsd = Math.round(computeNpvFromFlows(cashFlows, r))

    const loanFlows: number[] = new Array<number>(26).fill(0)
    const loanCumNet: number[] = new Array<number>(26).fill(0)
    loanFlows[0] = -downPaymentUsd
    loanCumNet[0] = -downPaymentUsd
    let runLoan = -downPaymentUsd
    let runLoanOperational = -downPaymentUsd
    const yr1LoanNet =
      cashSummary.points[1].annualSavingsUsd -
      cashSummary.points[1].replacementCostUsd -
      annualLoanPayments[1] +
      keptIncentivesByYear[1]
    let loanBreakevenYears: number | null = downPaymentUsd <= 0 && yr1LoanNet >= 0 ? 0 : null

    for (let yr = 1; yr <= ANALYSIS_HORIZON_YEARS; yr++) {
      const basePt = cashSummary.points[yr]
      const opCf =
        basePt.annualSavingsUsd -
        basePt.replacementCostUsd -
        annualLoanPayments[yr] +
        keptIncentivesByYear[yr]
      // For 26–30 yr loans, account for remaining unpaid principal liability at the end of Year 25
      // so 25-yr net profit, NPV, and wealth comparisons never treat unpaid principal as free savings.
      const horizonCf =
        yr === ANALYSIS_HORIZON_YEARS && remainingBalanceAtYr25 > 0
          ? opCf - remainingBalanceAtYr25
          : opCf
      const prevOp = runLoanOperational
      runLoanOperational += opCf
      runLoan += horizonCf
      loanFlows[yr] = horizonCf
      loanCumNet[yr] = Math.round(runLoan)
      if (prevOp < 0 && runLoanOperational >= 0 && opCf > 0) {
        loanBreakevenYears = Math.round((yr - 1 + -prevOp / opCf) * 10) / 10
      } else if (runLoanOperational < 0) {
        loanBreakevenYears = null
      }
    }

    // Extend past Year 25 if loan hasn't crossed $0 yet (including any Yr 26–30 payments & battery swaps)
    if (loanBreakevenYears === null && totalAnnualSavingsUsd * opts.savingsScale > 0) {
      const lastSavings = cashSummary.points[25].annualSavingsUsd
      const infl = 1 + Math.max(0, opts.inflationPct) / 100
      const pvDeg = 1 - Math.max(0, opts.pvDegPct) / 100
      const lifespanYrs = Math.max(8, Math.min(30, Math.round(batterySpec.expectedLifespanYears ?? 15)))
      const requiredStableSpan = batteryUnits > 0 ? lifespanYrs + 1 : 2
      let extLoan = runLoanOperational
      let candidateBreakeven: number | null = null
      let stableYearsSinceCross = 0
      for (let yr = 26; yr <= 120; yr++) {
        const yrIdx = yr - 1
        const estSav = lastSavings * Math.pow(infl * pvDeg, yr - 25)
        const yrRepl =
          batteryUnits > 0 && yrIdx % lifespanYrs === 0 ? Math.round(batteryGrossUsd * 0.6) : 0
        const yrLoanPmt = yr < annualLoanPayments.length ? annualLoanPayments[yr] : 0
        const cf = estSav - yrRepl - yrLoanPmt
        const prev = extLoan
        extLoan += cf
        if (prev < 0 && extLoan >= 0 && cf > 0) {
          candidateBreakeven = Math.round((yr - 1 + -prev / cf) * 10) / 10
          stableYearsSinceCross = 0
        } else if (extLoan < 0) {
          candidateBreakeven = null
          stableYearsSinceCross = 0
        } else if (candidateBreakeven !== null) {
          stableYearsSinceCross += 1
          if (stableYearsSinceCross >= requiredStableSpan) break
        }
      }
      loanBreakevenYears = candidateBreakeven
    }

    const loanNpvUsd = Math.round(computeNpvFromFlows(loanFlows, r))
    return {
      cashSummary,
      cashFlows,
      cashNpvUsd,
      loanFlows,
      loanCumNet,
      loanNet25YrUsd: Math.round(runLoan),
      loanBreakevenYears,
      loanNpvUsd,
    }
  }

  const p50 = evaluateScenario({
    savingsScale: 1.0,
    inflationPct: utilityInflationPct,
    pvDegPct: panelSpec.annualDegradationPct,
  })
  const p10 = evaluateScenario({
    savingsScale: 0.92,
    inflationPct: Math.max(0, utilityInflationPct - 1.5),
    pvDegPct: Math.min(2.5, panelSpec.annualDegradationPct + 0.25),
  })
  const p90 = evaluateScenario({
    savingsScale: 1.08,
    inflationPct: Math.min(10, utilityInflationPct + 1.5),
    pvDegPct: Math.max(0.2, panelSpec.annualDegradationPct - 0.15),
  })

  // Apples-to-apples 25-year wealth & retained-cash investment interest simulation
  const startingCapital = Math.max(netUpfrontCostUsd, downPaymentUsd)
  const investBaseline25YrUsd = Math.round(
    startingCapital * Math.pow(1 + r, ANALYSIS_HORIZON_YEARS),
  )
  let cashPortfolio = startingCapital - netUpfrontCostUsd
  let loanPortfolio = startingCapital - downPaymentUsd
  const retainedCashDay0Usd = Math.max(0, netUpfrontCostUsd - downPaymentUsd)
  let diffRetainedAccount = netUpfrontCostUsd - downPaymentUsd
  let retainedCashInterestEarned = 0
  const wealthDeltaByYear: number[] = [Math.round(loanPortfolio - cashPortfolio)]

  for (let yr = 1; yr <= ANALYSIS_HORIZON_YEARS; yr++) {
    cashPortfolio = cashPortfolio * (1 + r) + p50.cashFlows[yr]
    loanPortfolio = loanPortfolio * (1 + r) + p50.loanFlows[yr]

    if (diffRetainedAccount > 0) {
      retainedCashInterestEarned += diffRetainedAccount * r
    }
    const yr25Payoff = yr === ANALYSIS_HORIZON_YEARS ? remainingBalanceAtYr25 : 0
    diffRetainedAccount =
      diffRetainedAccount * (1 + r) - annualLoanPayments[yr] - yr25Payoff + keptIncentivesByYear[yr]
    wealthDeltaByYear.push(Math.round(loanPortfolio - cashPortfolio))
  }

  const cashPortfolio25YrUsd = Math.round(cashPortfolio)
  const loanPortfolio25YrUsd = Math.round(loanPortfolio)
  const loanVsCashNpvDeltaUsd = p50.loanNpvUsd - p50.cashNpvUsd
  const loanVsCash25YrWealthDeltaUsd = loanPortfolio25YrUsd - cashPortfolio25YrUsd

  // Solve exact break-even alternative investment return where NPV(loan) === NPV(cash)
  let breakEvenInvestmentReturnPct: number | null = null
  if (initialPrincipalUsd > 0 && retainedCashDay0Usd > 0) {
    const diffFlows = p50.loanFlows.map((lf, yr) => lf - p50.cashFlows[yr])
    const fLow = computeNpvFromFlows(diffFlows, 0)
    const fHigh = computeNpvFromFlows(diffFlows, 0.4)
    if (fLow <= 0 && fHigh >= 0) {
      let lo = 0
      let hi = 0.4
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2
        if (computeNpvFromFlows(diffFlows, mid) < 0) lo = mid
        else hi = mid
      }
      breakEvenInvestmentReturnPct = Math.round(((lo + hi) / 2) * 1000) / 10
    } else if (fLow > 0) {
      breakEvenInvestmentReturnPct = 0
    }
  }

  const loanPaymentsWithin25Yrs =
    annualLoanPayments.slice(1, 26).reduce((s, v) => s + v, 0) + remainingBalanceAtYr25
  const loanTotalOutlayUsd =
    downPaymentUsd +
    loanPaymentsWithin25Yrs -
    keptIncentivesCashUsd +
    p50.cashSummary.batteryReplacementCostUsd
  const loanRoiPct =
    loanTotalOutlayUsd > 0 ? Math.round((p50.loanNet25YrUsd / loanTotalOutlayUsd) * 100) : null
  const loanLcoe =
    p50.cashSummary.cumulative25YrSolarKwh > 100 && loanTotalOutlayUsd > 0
      ? Math.round((loanTotalOutlayUsd / p50.cashSummary.cumulative25YrSolarKwh) * 1000) / 1000
      : null

  const activeIsLoan = financing.mode === 'loan'
  const chartPoints: FinancialChartPoint[] = Array.from({ length: 26 }, (_, yr) => {
    const cashVal = p50.cashSummary.points[yr].cumulativeNetUsd
    const loanVal = p50.loanCumNet[yr]
    const p10Val = activeIsLoan ? p10.loanCumNet[yr] : p10.cashSummary.points[yr].cumulativeNetUsd
    const p50Val = activeIsLoan ? loanVal : cashVal
    const p90Val = activeIsLoan ? p90.loanCumNet[yr] : p90.cashSummary.points[yr].cumulativeNetUsd
    const low = Math.min(p10Val, p90Val)
    const high = Math.max(p10Val, p90Val)
    return {
      year: yr,
      activeNetUsd: p50Val,
      p10NetUsd: p10Val,
      p90NetUsd: p90Val,
      bandRange: [low, high],
      cashNetUsd: cashVal,
      loanNetUsd: loanVal,
      annualLoanPaymentUsd: Math.round(annualLoanPayments[yr]),
      loanVsCashWealthDeltaUsd: wealthDeltaByYear[yr],
    }
  })

  const winner: 'loan' | 'cash' | 'tie' =
    Math.abs(loanVsCashNpvDeltaUsd) < 250
      ? 'tie'
      : loanVsCashNpvDeltaUsd > 0
        ? 'loan'
        : 'cash'

  return {
    cash: {
      ...p50.cashSummary,
      npvUsd: p50.cashNpvUsd,
      investBaseline25YrUsd,
      solarPortfolio25YrUsd: cashPortfolio25YrUsd,
      wealthVsInvest25YrUsd: cashPortfolio25YrUsd - investBaseline25YrUsd,
    },
    loan: {
      downPaymentUsd,
      baseFinancedUsd,
      dealerFeeUsd,
      initialPrincipalUsd,
      incentivesAppliedToLoanUsd,
      keptIncentivesCashUsd,
      remainingBalanceAtYr25Usd: Math.round(remainingBalanceAtYr25),
      initialMonthlyPaymentUsd: Math.round(initialMonthlyPayment),
      postReamortMonthlyPaymentUsd: Math.round(postReamortMonthlyPayment),
      totalLoanPaymentsUsd: Math.round(totalLoanPayments),
      totalLoanInterestUsd: Math.round(totalLoanInterest),
      totalFinancingCostUsd: Math.round(totalLoanInterest + dealerFeeUsd),
      net25YrUsd: p50.loanNet25YrUsd,
      breakevenYears: p50.loanBreakevenYears,
      roiPct: loanRoiPct,
      npvUsd: p50.loanNpvUsd,
      effectiveLcoeUsdPerKwh: loanLcoe,
      retainedCashDay0Usd,
      retainedCashInterestEarnedUsd: Math.round(retainedCashInterestEarned),
      solarPortfolio25YrUsd: loanPortfolio25YrUsd,
      wealthVsInvest25YrUsd: loanPortfolio25YrUsd - investBaseline25YrUsd,
    },
    comparison: {
      loanVsCashNpvDeltaUsd,
      loanVsCash25YrWealthDeltaUsd,
      winner,
      breakEvenInvestmentReturnPct,
    },
    sensitivity: {
      p10: {
        net25YrUsd: activeIsLoan ? p10.loanNet25YrUsd : p10.cashSummary.net25YrUsd,
        breakevenYears: activeIsLoan ? p10.loanBreakevenYears : p10.cashSummary.breakevenYears,
        npvUsd: activeIsLoan ? p10.loanNpvUsd : p10.cashNpvUsd,
      },
      p50: {
        net25YrUsd: activeIsLoan ? p50.loanNet25YrUsd : p50.cashSummary.net25YrUsd,
        breakevenYears: activeIsLoan ? p50.loanBreakevenYears : p50.cashSummary.breakevenYears,
        npvUsd: activeIsLoan ? p50.loanNpvUsd : p50.cashNpvUsd,
      },
      p90: {
        net25YrUsd: activeIsLoan ? p90.loanNet25YrUsd : p90.cashSummary.net25YrUsd,
        breakevenYears: activeIsLoan ? p90.loanBreakevenYears : p90.cashSummary.breakevenYears,
        npvUsd: activeIsLoan ? p90.loanNpvUsd : p90.cashNpvUsd,
      },
    },
    chartPoints,
  }
}

/**
 * Computes 25-year cumulative net savings incorporating:
 *  - 2.5%/yr utility rate escalation
 *  - Annual PV panel output degradation (`panelSpec.annualDegradationPct`, default 0.5%/yr)
 *  - Annual battery usable capacity fade (`batterySpec.annualDegradationPct`, default 1.0%/yr)
 *  - Mid-life battery pack replacement when `batterySpec.expectedLifespanYears < 25`
 *    (~60% of initial installed battery cost for cell/pack replacement reusing gateway, wiring & permitting)
 */
export function computeTwentyFiveYearNetSavings(params: {
  solarOnlyAnnualSavingsUsd: number
  totalAnnualSavingsUsd: number
  annualSolarKwh?: number
  annualLoadKwh?: number
  annualTrueUpCreditUsd?: number
  annualVppCreditUsd?: number
  netUpfrontCostUsd: number
  batteryGrossUsd: number
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  batteryUnits: number
  utilityInflationPct?: number
}): {
  net25YrUsd: number
  cumulativeSavingsUsd: number
  batteryReplacementCostUsd: number
  replacementYear: number | null
  breakevenYears: number | null
} {
  const {
    net25YrUsd,
    cumulativeSavingsUsd,
    batteryReplacementCostUsd,
    replacementYear,
    breakevenYears,
  } = buildTwentyFiveYearCashflow(params)
  return {
    net25YrUsd,
    cumulativeSavingsUsd,
    batteryReplacementCostUsd,
    replacementYear,
    breakevenYears,
  }
}

/**
 * Estimates the right-sized number of battery modules (1..batterySpec.maxUnits) for a home
 * based on its daily energy demand, peak-month load, high-draw appliances, and backup reserve.
 */
export function estimateRecommendedBatteryUnits(params: {
  monthlyUsageKwh: number[]
  householdProfile: HouseholdProfile
  batterySpec: BatterySpec
  importedLoad?: ImportedLoadTelemetry | null
}): number {
  const { monthlyUsageKwh, householdProfile, batterySpec, importedLoad } = params
  const annualKwh = monthlyUsageKwh.reduce((s, v) => s + Math.max(0, v), 0)
  const avgDailyKwh = annualKwh / 365
  const peakMonthDailyKwh = Math.max(...monthlyUsageKwh, 0) / 30
  const moduleKwh = Math.max(2, batterySpec.usableCapacityKwh)

  if (!householdProfile.wantsBatteryBackup) {
    const targetCycleKwh = avgDailyKwh * 0.42
    const needed = Math.ceil(targetCycleKwh / moduleKwh)
    return Math.max(1, Math.min(batterySpec.maxUnits, needed))
  }

  const resolvedSingle = resolveBatteryBackupReserve({
    householdProfile,
    monthlyUsageKwh,
    totalBatteryCapacityKwh: moduleKwh,
    importedLoad,
  })
  const targetReserveKwh = resolvedSingle.targetReserveKwh
  // Minimum modules required so the requested outage buffer fits inside <= 80% of total bank capacity
  const minUnitsForBackup =
    targetReserveKwh > 0 ? Math.ceil(targetReserveKwh / Math.max(1, moduleKwh * 0.8)) : 1

  // Reserve room for evening TOU shifting alongside the dedicated outage buffer
  const targetCycleKwh = Math.max(6, Math.min(avgDailyKwh * 0.35, peakMonthDailyKwh * 0.35))
  let needed = Math.max(
    minUnitsForBackup,
    Math.ceil((targetReserveKwh + targetCycleKwh) / moduleKwh),
  )

  if (avgDailyKwh >= 45 && needed < 2) {
    needed = 2
  }

  return Math.max(1, Math.min(batterySpec.maxUnits, needed))
}

function getMaxPanelsForBatteryConfig(params: {
  totalRoofPanels: number
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  batteryUnits: number
}): number {
  const { totalRoofPanels, panelSpec, batterySpec, batteryUnits } = params
  if (batteryUnits <= 0) {
    // Solar-only uses string/microinverters and is limited only by usable roof capacity
    return totalRoofPanels
  }
  const { maxSolarDcKw } = getEffectiveBatteryPowerLimits(batterySpec, batteryUnits)
  const maxByInverter = Math.floor((maxSolarDcKw * 1000) / panelSpec.wattageW)
  return Math.min(totalRoofPanels, maxByInverter)
}

function buildOptionSummary(params: {
  label: string
  evaluation: RatePlanEvaluation
  solarOnlyBestAnnualBillUsd: number
  baselineBillUsd: number
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  taxCreditPct: number
  solarFlatRebateUsd?: number
  batteryFlatRebateUsd?: number
  annualBatteryVppCreditUsd?: number
  utilityInflationPct?: number
}): SystemOptionSummary {
  const {
    label,
    evaluation,
    solarOnlyBestAnnualBillUsd,
    baselineBillUsd,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd = 0,
    batteryFlatRebateUsd = 0,
    annualBatteryVppCreditUsd = 0,
    utilityInflationPct = 2.5,
  } = params

  const { grossUsd, netUsd, batteryGrossUsd } = estimateSystemCosts({
    panelCount: evaluation.panelCount,
    panelSpec,
    batteryUnits: evaluation.batteryUnits,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
  })

  const vppCreditTotalUsd =
    evaluation.batteryUnits > 0 ? evaluation.batteryUnits * Math.max(0, annualBatteryVppCreditUsd) : 0
  const effectiveAnnualBillUsd =
    Math.round((evaluation.annualTotalBillUsd - vppCreditTotalUsd) * 100) / 100
  const annualSavings =
    Math.round((baselineBillUsd - effectiveAnnualBillUsd) * 100) / 100
  const solarOnlySavings = Math.max(0, baselineBillUsd - solarOnlyBestAnnualBillUsd)
  const payback =
    annualSavings > 1 && netUsd > 0
      ? Math.round((netUsd / annualSavings) * 10) / 10
      : netUsd === 0 && annualSavings > 0
        ? 0
        : null

  const { net25YrUsd, breakevenYears } = computeTwentyFiveYearNetSavings({
    solarOnlyAnnualSavingsUsd: solarOnlySavings,
    totalAnnualSavingsUsd: annualSavings,
    annualSolarKwh: evaluation.annualSolarKwh,
    annualLoadKwh: evaluation.annualLoadKwh,
    annualTrueUpCreditUsd: evaluation.annualTrueUpCreditUsd,
    annualVppCreditUsd: vppCreditTotalUsd,
    netUpfrontCostUsd: netUsd,
    batteryGrossUsd,
    panelSpec,
    batterySpec,
    batteryUnits: evaluation.batteryUnits,
    utilityInflationPct,
  })

  return {
    label,
    panelCount: evaluation.panelCount,
    systemSizeKw: evaluation.systemSizeKw,
    batteryUnits: evaluation.batteryUnits,
    batteryCapacityKwh: evaluation.batteryCapacityKwh,
    ratePlanId: evaluation.ratePlanId,
    ratePlanCode: evaluation.ratePlanCode,
    ratePlanName: evaluation.ratePlanName,
    annualBillUsd: effectiveAnnualBillUsd,
    annualSavingsVsCurrentUsd: annualSavings,
    estimatedGrossCostUsd: grossUsd,
    estimatedNetCostUsd: netUsd,
    simplePaybackYears: payback,
    breakevenYears,
    twentyFiveYearNetSavingsUsd: net25YrUsd,
    solarOffsetPct: evaluation.solarOffsetPct,
    evaluation,
  }
}

/**
 * Computes an objective, physics- and tariff-grounded solar + home battery sizing
 * recommendation across every rate plan offered by the user's electrical service provider,
 * explicitly returning BOTH a Solar-Only option and a right-sized Solar + Battery option.
 */
export function computeSystemRecommendation(params: {
  provider: UtilityProvider
  currentRatePlanId: string
  rankedPlanes: RoofPlaneAnalysis[]
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  siteWeather?: SiteWeatherProfile
  importedLoad?: ImportedLoadTelemetry | null
  taxCreditPct: number
  solarFlatRebateUsd?: number
  batteryFlatRebateUsd?: number
  annualBatteryVppCreditUsd?: number
  utilityInflationPct?: number
  gridMode?: GridConnectionMode
  overridePanelCount?: number | null
  overrideBatteryUnits?: number | null
  overrideRatePlanId?: string | null
}): SystemRecommendation {
  const {
    provider,
    currentRatePlanId,
    rankedPlanes,
    panelSpec,
    batterySpec,
    householdProfile,
    monthlyUsageKwh,
    climate,
    siteWeather,
    importedLoad,
    taxCreditPct,
    solarFlatRebateUsd = 0,
    batteryFlatRebateUsd = 0,
    annualBatteryVppCreditUsd = 0,
    utilityInflationPct = 2.5,
    gridMode = 'grid-tied',
    overridePanelCount,
    overrideBatteryUnits,
    overrideRatePlanId,
  } = params

  const isOffGrid = gridMode === 'off-grid'
  const isZeroExport = gridMode === 'zero-export'
  const isNetBilling = gridMode === 'net-billing'
  const hasAvoidedCostExport =
    isNetBilling || provider.ratePlans.some((p) => p.netMetering.mode === 'avoided-cost-instant')
  const effectiveVppPerUnitUsd = isOffGrid ? 0 : Math.max(0, annualBatteryVppCreditUsd)
  const maxBatteryUnits = isOffGrid
    ? Math.max(batterySpec.maxUnits, OFF_GRID_MAX_BATTERY_UNITS)
    : batterySpec.maxUnits

  const plans = provider.ratePlans
  const currentPlan = plans.find((p) => p.id === currentRatePlanId) ?? plans[0]
  const activePlans = isOffGrid ? [currentPlan] : plans

  // 1. Baseline (No Solar, No Battery) across all rate plans (evaluated grid-tied for bill reference)
  const baselineByPlan = plans.map((plan) =>
    cachedEvaluateRatePlan({
      plan,
      rankedPlanes,
      panelSpec,
      panelCount: 0,
      batterySpec,
      batteryUnits: 0,
      householdProfile,
      monthlyUsageKwh,
      climate,
      siteWeather,
      importedLoad,
      gridMode: 'grid-tied',
      skipStormCharts: true,
    }),
  )
  const baselineCurrent =
    baselineByPlan.find((e) => e.ratePlanId === currentPlan.id) ?? baselineByPlan[0]
  const bestBaseline = [...baselineByPlan].sort(
    (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
  )[0]

  // 2. Usable roof capacity (prefer planes with fitnessScore >= 60%, fall back to all if none)
  const viablePlanes = rankedPlanes.filter((p) => p.fitnessScorePct >= 60 && p.maxPanels > 0)
  const planesForSizing = viablePlanes.length > 0 ? viablePlanes : rankedPlanes
  const totalViablePanels = planesForSizing.reduce((sum, p) => sum + p.maxPanels, 0)
  const totalPhysicalPanels = rankedPlanes.reduce((sum, p) => sum + p.maxPanels, 0)
  const annualLoadKwh = monthlyUsageKwh.reduce((s, v) => s + Math.max(0, v), 0)

  // Estimate panel count needed to hit ~100% annual offset on viable planes
  let cumulativeKwh = 0
  let panelsFor100Pct = 0
  for (const plane of planesForSizing) {
    if (plane.annualKwhPerPanel <= 0) continue
    for (let i = 0; i < plane.maxPanels; i++) {
      if (cumulativeKwh >= annualLoadKwh * 1.02) break
      cumulativeKwh += plane.annualKwhPerPanel
      panelsFor100Pct += 1
    }
  }

  // 3. Estimate right-sized battery module count (1..maxUnits) for the Solar + Battery option
  const estimatedStorageUnits = estimateRecommendedBatteryUnits({
    monthlyUsageKwh,
    householdProfile,
    batterySpec,
    importedLoad,
  })

  const maxPanelsSingleInverter = Math.floor((batterySpec.maxSolarDcKw * 1000) / panelSpec.wattageW)
  const defaultMaxDcPanels = getMaxPanelsForBatteryConfig({
    totalRoofPanels: totalViablePanels,
    panelSpec,
    batterySpec,
    batteryUnits: isOffGrid
      ? maxBatteryUnits
      : householdProfile.wantsBatteryBackup
        ? estimatedStorageUnits
        : 0,
  })
  const autoPanelCount = Math.min(totalViablePanels, Math.max(0, panelsFor100Pct), defaultMaxDcPanels)

  let bestAutoPanelCount = autoPanelCount
  let bestAutoBatteryUnits = isOffGrid
    ? Math.max(2, estimatedStorageUnits)
    : householdProfile.wantsBatteryBackup
      ? estimatedStorageUnits
      : 0
  let optionAPanelCount = autoPanelCount
  let optionABatteryUnits = 0
  let optionBPanelCount = autoPanelCount
  let bestAutoStorageUnits = estimatedStorageUnits
  let autoRecommendedOption: 'solar-only' | 'solar-plus-battery' =
    bestAutoBatteryUnits > 0 ? 'solar-plus-battery' : 'solar-only'

  if (isOffGrid) {
    // Off-Grid sizing: explore 1..maxBatteryUnits and winter-capable PV arrays (filling best roof planes first,
    // spilling onto secondary enabled planes only if needed to meet minimum off-grid daily demand).
    const offGridMaxRoofPanels = Math.max(totalViablePanels, totalPhysicalPanels)
    const offGridBatteryCounts = Array.from({ length: maxBatteryUnits }, (_, i) => i + 1)
    const rawOffGridPanels =
      offGridMaxRoofPanels === 0
        ? [0]
        : [
            Math.max(1, Math.round(panelsFor100Pct * 0.9)),
            Math.max(1, panelsFor100Pct),
            Math.min(offGridMaxRoofPanels, Math.max(1, Math.round(panelsFor100Pct * 1.2))),
            Math.min(offGridMaxRoofPanels, Math.max(1, Math.round(panelsFor100Pct * 1.45))),
            Math.min(offGridMaxRoofPanels, Math.max(1, Math.round(panelsFor100Pct * 1.75))),
            Math.min(offGridMaxRoofPanels, Math.max(1, Math.round(panelsFor100Pct * 2.15))),
            Math.min(offGridMaxRoofPanels, Math.max(1, Math.round(panelsFor100Pct * 2.6))),
            totalViablePanels,
            offGridMaxRoofPanels,
          ]
    const offGridCandidatePanels = Array.from(new Set(rawOffGridPanels)).filter(
      (n) => offGridMaxRoofPanels === 0 || (n > 0 && n <= offGridMaxRoofPanels),
    )

    interface OffGridCandidate {
      panelCount: number
      batteryUnits: number
      evalRes: RatePlanEvaluation
      tco25YrUsd: number
      /** Worst single-day unmet kWh across all 12 months' standard weekdays & Sundays */
      maxStandardDayUnmetKwh: number
      /** Number of months (0..12) with effectively zero (< 0.05 kWh) standard-day unmet load */
      standardDaysMetMonths: number
      /** True when every standard day of the year (including morning post-discharge) has 0 unmet load */
      meetsAllStandardDays: boolean
    }

    const candidates: OffGridCandidate[] = []
    for (const bUnits of offGridBatteryCounts) {
      const maxAllowed = getMaxPanelsForBatteryConfig({
        totalRoofPanels: offGridMaxRoofPanels,
        panelSpec,
        batterySpec,
        batteryUnits: bUnits,
      })
      const panelSet = new Set(
        offGridCandidatePanels.map((p) => (offGridMaxRoofPanels > 0 ? Math.min(p, maxAllowed) : 0)),
      )
      for (const pCount of panelSet) {
        if (offGridMaxRoofPanels > 0 && pCount <= 0) continue
        const evalRes = cachedEvaluateRatePlan({
          plan: currentPlan,
          rankedPlanes,
          panelSpec,
          panelCount: pCount,
          batterySpec,
          batteryUnits: bUnits,
          householdProfile,
          monthlyUsageKwh,
          climate,
          siteWeather,
          importedLoad,
          gridMode: 'off-grid',
          skipStormCharts: true,
        })
        const { netUsd, batteryGrossUsd } = estimateSystemCosts({
          panelCount: pCount,
          panelSpec,
          batteryUnits: bUnits,
          batterySpec,
          taxCreditPct,
          solarFlatRebateUsd,
          batteryFlatRebateUsd,
        })
        const lifespanYrs = Math.max(
          8,
          Math.min(30, Math.round(batterySpec.expectedLifespanYears ?? 15)),
        )
        const replacementCount = Math.floor(24 / lifespanYrs)
        const replacementUsd = Math.round(batteryGrossUsd * 0.6) * replacementCount
        const genFuel25YrUsd = evalRes.annualUnmetLoadKwh * OFF_GRID_GENERATOR_COST_PER_KWH * 25
        const tco25YrUsd = netUsd + replacementUsd + genFuel25YrUsd

        let maxStandardDayUnmetKwh = 0
        let standardDaysMetMonths = 0
        for (const m of evalRes.months) {
          const wdUnmet = m.weekdayHourly.reduce((s, h) => s + h.unmetLoadKw, 0)
          const sunUnmet = m.sundayHourly.reduce((s, h) => s + h.unmetLoadKw, 0)
          const worstDayUnmet = Math.max(wdUnmet, sunUnmet)
          if (worstDayUnmet > maxStandardDayUnmetKwh) {
            maxStandardDayUnmetKwh = worstDayUnmet
          }
          if (worstDayUnmet < 0.05) {
            standardDaysMetMonths += 1
          }
        }
        const meetsAllStandardDays = maxStandardDayUnmetKwh < 0.05

        candidates.push({
          panelCount: pCount,
          batteryUnits: bUnits,
          evalRes,
          tco25YrUsd,
          maxStandardDayUnmetKwh,
          standardDaysMetMonths,
          meetsAllStandardDays,
        })
      }
    }

    if (candidates.length > 0) {
      // 1. Compute Option B ("High-Autonomy Off-Grid") FIRST — the auto-recommended default:
      // Sizes panels & batteries up to eliminate standard-day unmet load (including early-morning
      // post-discharge hours) AND cover multi-day winter storms with minimal generator runtime.
      const standardMetCandidates = candidates.filter((c) => c.meetsAllStandardDays)
      const idealHighPool = standardMetCandidates.filter(
        (c) => c.evalRes.autonomyPct >= 97 && c.evalRes.worstMonthAutonomyPct >= 90,
      )
      const strongHighPool = standardMetCandidates.filter(
        (c) => c.evalRes.autonomyPct >= 95 && c.evalRes.worstMonthAutonomyPct >= 82,
      )

      let bestOptionB: OffGridCandidate
      if (idealHighPool.length > 0) {
        bestOptionB = [...idealHighPool].sort((a, b) => a.tco25YrUsd - b.tco25YrUsd)[0]
      } else if (strongHighPool.length > 0) {
        bestOptionB = [...strongHighPool].sort(
          (a, b) =>
            b.evalRes.autonomyPct - a.evalRes.autonomyPct ||
            b.evalRes.worstMonthAutonomyPct - a.evalRes.worstMonthAutonomyPct ||
            a.tco25YrUsd - b.tco25YrUsd,
        )[0]
      } else if (standardMetCandidates.length > 0) {
        bestOptionB = [...standardMetCandidates].sort(
          (a, b) =>
            b.evalRes.autonomyPct - a.evalRes.autonomyPct ||
            b.evalRes.worstMonthAutonomyPct - a.evalRes.worstMonthAutonomyPct ||
            a.evalRes.annualUnmetLoadKwh - b.evalRes.annualUnmetLoadKwh ||
            a.tco25YrUsd - b.tco25YrUsd,
        )[0]
      } else {
        bestOptionB = [...candidates].sort(
          (a, b) =>
            b.evalRes.autonomyPct - a.evalRes.autonomyPct ||
            b.evalRes.worstMonthAutonomyPct - a.evalRes.worstMonthAutonomyPct ||
            a.maxStandardDayUnmetKwh - b.maxStandardDayUnmetKwh ||
            a.tco25YrUsd - b.tco25YrUsd,
        )[0]
      }

      // 2. Compute Option A ("Generator-Assisted Off-Grid") SECOND as a genuinely leaner-storage option:
      // Uses strictly fewer batteries than Option B (when Option B >= 2 modules) to cut upfront battery
      // capital cost while keeping strong non-winter coverage and relying on a backup generator in winter.
      let bestOptionA: OffGridCandidate = bestOptionB
      if (bestOptionB.batteryUnits >= 2) {
        const targetLeanCap = Math.max(
          1,
          Math.min(bestOptionB.batteryUnits - 1, Math.ceil(bestOptionB.batteryUnits * 0.6)),
        )
        const strictlyLeaner = candidates.filter((c) => c.batteryUnits < bestOptionB.batteryUnits)
        const preferredLeaner = strictlyLeaner.filter((c) => c.batteryUnits <= targetLeanCap)

        const pickBestGenAssisted = (pool: OffGridCandidate[]): OffGridCandidate | undefined => {
          const solidPool = pool.filter(
            (c) => c.evalRes.autonomyPct >= 82 && c.standardDaysMetMonths >= 8,
          )
          if (solidPool.length > 0) {
            return [...solidPool].sort((a, b) => a.tco25YrUsd - b.tco25YrUsd)[0]
          }
          const viablePool = pool.filter((c) => c.evalRes.autonomyPct >= 75)
          if (viablePool.length > 0) {
            return [...viablePool].sort((a, b) => a.tco25YrUsd - b.tco25YrUsd)[0]
          }
          return undefined
        }

        bestOptionA =
          pickBestGenAssisted(preferredLeaner) ??
          pickBestGenAssisted(strictlyLeaner) ??
          [...(preferredLeaner.length > 0 ? preferredLeaner : strictlyLeaner)].sort(
            (a, b) => b.evalRes.autonomyPct - a.evalRes.autonomyPct || a.tco25YrUsd - b.tco25YrUsd,
          )[0] ??
          bestOptionB
      } else {
        // Option B only needed 1 battery: offer a smaller-array generator-assisted option if available
        const leanerArray = candidates.filter(
          (c) => c.panelCount < bestOptionB.panelCount && c.evalRes.autonomyPct >= 75,
        )
        if (leanerArray.length > 0) {
          bestOptionA = [...leanerArray].sort((a, b) => a.tco25YrUsd - b.tco25YrUsd)[0]
        }
      }

      optionAPanelCount = bestOptionA.panelCount
      optionABatteryUnits = bestOptionA.batteryUnits
      optionBPanelCount = bestOptionB.panelCount
      bestAutoStorageUnits = bestOptionB.batteryUnits

      // Default to High-Autonomy Off-Grid so the initial simulation meets daily & winter needs first
      autoRecommendedOption = 'solar-plus-battery'
      bestAutoPanelCount = bestOptionB.panelCount
      bestAutoBatteryUnits = bestOptionB.batteryUnits
    }
  } else {
    // Grid-Tied, Net Billing & Zero-Export optimization:
    // Minimize breakeven years (with a narrow 0.4-yr tie-breaker favoring stronger 25-yr net savings
    // so full right-sized arrays win over partial arrays with identical payback). Size Option A
    // (Solar Only, 0 batteries) and Option B (Solar + Battery, >= 1 battery) independently.
    const unconstrained100PctPanels = Math.min(totalViablePanels, Math.max(0, panelsFor100Pct))
    const resolvedTargetForBackup = resolveBatteryBackupReserve({
      householdProfile,
      monthlyUsageKwh,
      totalBatteryCapacityKwh: batterySpec.usableCapacityKwh,
      importedLoad,
    })
    const minBackupUnitsNeeded =
      householdProfile.wantsBatteryBackup && resolvedTargetForBackup.targetReserveKwh > 0
        ? Math.min(
            maxBatteryUnits,
            Math.max(
              1,
              Math.ceil(
                resolvedTargetForBackup.targetReserveKwh /
                  Math.max(1, batterySpec.usableCapacityKwh * 0.8),
              ),
            ),
          )
        : 1

    const candidateBatteryCounts = Array.from(
      new Set([
        0,
        1,
        minBackupUnitsNeeded,
        ...(isZeroExport || hasAvoidedCostExport ? [2] : []),
        estimatedStorageUnits,
        Math.min(maxBatteryUnits, estimatedStorageUnits + 1),
      ]),
    ).filter((u) => u <= maxBatteryUnits)

    const candidatePanels =
      totalViablePanels === 0
        ? [0]
        : Array.from(
            new Set([
              unconstrained100PctPanels,
              autoPanelCount,
              Math.min(unconstrained100PctPanels, maxPanelsSingleInverter),
              Math.max(1, Math.round(unconstrained100PctPanels * 0.6)),
              Math.max(1, Math.round(unconstrained100PctPanels * 0.75)),
              ...(isZeroExport || hasAvoidedCostExport
                ? [
                    Math.max(1, Math.round(unconstrained100PctPanels * 0.25)),
                    Math.max(1, Math.round(unconstrained100PctPanels * 0.35)),
                    Math.max(1, Math.round(unconstrained100PctPanels * 0.5)),
                    Math.max(1, Math.round(unconstrained100PctPanels * 0.65)),
                    Math.max(1, Math.round(unconstrained100PctPanels * 0.8)),
                  ]
                : []),
              Math.max(1, Math.round(unconstrained100PctPanels * 0.9)),
              Math.min(totalViablePanels, Math.round(unconstrained100PctPanels * 1.08)),
            ]),
          ).filter((n) => n > 0)

    interface GridCandidate {
      panelCount: number
      batteryUnits: number
      breakevenYears: number | null
      net25YrUsd: number
      solarOffsetPct: number
      tieBreakScore: number
      meetsBackupTarget: boolean
    }

    const zeroBatCandidates: GridCandidate[] = []
    const storageCandidates: GridCandidate[] = []

    for (const pCount of candidatePanels) {
      // Evaluate 0-battery bill once per plan and reuse for bUnits === 0 (avoids duplicate 365-day runs!)
      const zeroBatEvalByPlan = new Map<string, RatePlanEvaluation>()
      let bestZeroBatBill = Infinity
      for (const plan of activePlans) {
        const evalZero = cachedEvaluateRatePlan({
          plan,
          rankedPlanes: planesForSizing,
          panelSpec,
          panelCount: pCount,
          batterySpec,
          batteryUnits: 0,
          householdProfile,
          monthlyUsageKwh,
          climate,
          siteWeather,
          importedLoad,
          gridMode,
          skipChartCurves: true,
        })
        zeroBatEvalByPlan.set(plan.id, evalZero)
        if (evalZero.annualTotalBillUsd < bestZeroBatBill) {
          bestZeroBatBill = evalZero.annualTotalBillUsd
        }
      }

      for (const bUnits of candidateBatteryCounts) {
        const maxAllowedForConfig = getMaxPanelsForBatteryConfig({
          totalRoofPanels: totalViablePanels,
          panelSpec,
          batterySpec,
          batteryUnits: bUnits,
        })
        if (pCount > maxAllowedForConfig && totalViablePanels > 0) continue

        for (const plan of activePlans) {
          const evalRes =
            bUnits === 0
              ? zeroBatEvalByPlan.get(plan.id)!
              : cachedEvaluateRatePlan({
                  plan,
                  rankedPlanes: planesForSizing,
                  panelSpec,
                  panelCount: pCount,
                  batterySpec,
                  batteryUnits: bUnits,
                  householdProfile,
                  monthlyUsageKwh,
                  climate,
                  siteWeather,
                  importedLoad,
                  gridMode,
                  skipChartCurves: true,
                })

          const vppCandUsd = bUnits > 0 ? bUnits * effectiveVppPerUnitUsd : 0
          const annualSavings = Math.max(
            0,
            baselineCurrent.annualTotalBillUsd - (evalRes.annualTotalBillUsd - vppCandUsd),
          )
          const solarOnlySavings = Math.max(
            0,
            baselineCurrent.annualTotalBillUsd - bestZeroBatBill,
          )
          const { netUsd, batteryGrossUsd } = estimateSystemCosts({
            panelCount: pCount,
            panelSpec,
            batteryUnits: bUnits,
            batterySpec,
            taxCreditPct,
            solarFlatRebateUsd,
            batteryFlatRebateUsd,
          })

          const { net25YrUsd, breakevenYears } = computeTwentyFiveYearNetSavings({
            solarOnlyAnnualSavingsUsd: solarOnlySavings,
            totalAnnualSavingsUsd: annualSavings,
            annualSolarKwh: evalRes.annualSolarKwh,
            annualLoadKwh: evalRes.annualLoadKwh,
            annualTrueUpCreditUsd: evalRes.annualTrueUpCreditUsd,
            annualVppCreditUsd: vppCandUsd,
            netUpfrontCostUsd: netUsd,
            batteryGrossUsd,
            panelSpec,
            batterySpec,
            batteryUnits: bUnits,
            utilityInflationPct,
          })

          const overSizePenalty =
            evalRes.solarOffsetPct > 112 ? (evalRes.solarOffsetPct - 112) * 150 : 0
          const backupAlignmentBonus =
            householdProfile.wantsBatteryBackup && bUnits === estimatedStorageUnits ? 1500 : 0
          const cand: GridCandidate = {
            panelCount: pCount,
            batteryUnits: bUnits,
            breakevenYears,
            net25YrUsd,
            solarOffsetPct: evalRes.solarOffsetPct,
            tieBreakScore: net25YrUsd + backupAlignmentBonus - overSizePenalty,
            meetsBackupTarget: !householdProfile.wantsBatteryBackup || bUnits >= minBackupUnitsNeeded,
          }

          if (bUnits === 0) {
            zeroBatCandidates.push(cand)
          } else {
            storageCandidates.push(cand)
          }
        }
      }
    }

    const pickFastestBreakeven = (pool: GridCandidate[]): GridCandidate | null => {
      if (pool.length === 0) return null
      const breaking = pool.filter((c) => c.breakevenYears !== null)
      if (breaking.length === 0) {
        return [...pool].sort((a, b) => b.tieBreakScore - a.tieBreakScore)[0]
      }
      const minBrk = Math.min(...breaking.map((c) => c.breakevenYears as number))
      // Among candidates within 0.4 yrs of the fastest breakeven, prefer higher lifetime net savings
      const nearBest = breaking.filter((c) => (c.breakevenYears as number) <= minBrk + 0.4)
      return [...nearBest].sort(
        (a, b) =>
          b.tieBreakScore - a.tieBreakScore ||
          (a.breakevenYears as number) - (b.breakevenYears as number),
      )[0]
    }

    const bestZeroBatCand = pickFastestBreakeven(zeroBatCandidates)
    const eligibleStoragePool =
      householdProfile.wantsBatteryBackup && storageCandidates.some((c) => c.meetsBackupTarget)
        ? storageCandidates.filter((c) => c.meetsBackupTarget)
        : storageCandidates
    const bestStorageCand = pickFastestBreakeven(eligibleStoragePool)

    optionAPanelCount = bestZeroBatCand ? bestZeroBatCand.panelCount : autoPanelCount
    optionABatteryUnits = 0
    bestAutoStorageUnits = bestStorageCand ? bestStorageCand.batteryUnits : estimatedStorageUnits
    optionBPanelCount = Math.min(
      bestStorageCand ? bestStorageCand.panelCount : autoPanelCount,
      getMaxPanelsForBatteryConfig({
        totalRoofPanels: totalPhysicalPanels,
        panelSpec,
        batterySpec,
        batteryUnits: bestAutoStorageUnits,
      }),
    )

    // When battery backup is NOT desired, minimize breakeven cost: recommend Solar Only unless
    // Solar + Battery genuinely achieves a strictly faster breakeven (e.g. NEM 3.0 / Zero-Export).
    const storageBreaksEvenFaster =
      bestStorageCand !== null &&
      bestStorageCand.breakevenYears !== null &&
      bestStorageCand.net25YrUsd > 0 &&
      (bestZeroBatCand === null ||
        bestZeroBatCand.breakevenYears === null ||
        bestStorageCand.breakevenYears < bestZeroBatCand.breakevenYears - 0.3)

    const preferStorage =
      totalViablePanels > 0 &&
      (householdProfile.wantsBatteryBackup || storageBreaksEvenFaster)
    if (preferStorage) {
      autoRecommendedOption = 'solar-plus-battery'
      bestAutoPanelCount = optionBPanelCount
      bestAutoBatteryUnits = bestAutoStorageUnits
    } else {
      autoRecommendedOption = 'solar-only'
      bestAutoPanelCount = optionAPanelCount
      bestAutoBatteryUnits = 0
    }
  }

  const minAllowedBatteryUnits = isOffGrid ? 1 : 0
  const finalBatteryUnits =
    overrideBatteryUnits !== null && overrideBatteryUnits !== undefined
      ? Math.max(minAllowedBatteryUnits, Math.min(maxBatteryUnits, overrideBatteryUnits))
      : bestAutoBatteryUnits

  const maxPanelsForActiveBattery = getMaxPanelsForBatteryConfig({
    totalRoofPanels: totalPhysicalPanels,
    panelSpec,
    batterySpec,
    batteryUnits: finalBatteryUnits,
  })

  const finalPanelCount =
    overridePanelCount !== null && overridePanelCount !== undefined
      ? Math.max(0, Math.min(maxPanelsForActiveBattery, overridePanelCount))
      : Math.min(bestAutoPanelCount, maxPanelsForActiveBattery)

  // 4. Evaluate stable auto-sized Option A and Option B
  const autoSolarOnlyByPlan = activePlans.map((plan) =>
    cachedEvaluateRatePlan({
      plan,
      rankedPlanes,
      panelSpec,
      panelCount: optionAPanelCount,
      batterySpec,
      batteryUnits: optionABatteryUnits,
      householdProfile,
      monthlyUsageKwh,
      climate,
      siteWeather,
      importedLoad,
      gridMode,
    }),
  )
  const bestSolarOnlyEval = [...autoSolarOnlyByPlan].sort(
    (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
  )[0]

  const autoSolarPlusBatteryByPlan = activePlans.map((plan) =>
    cachedEvaluateRatePlan({
      plan,
      rankedPlanes,
      panelSpec,
      panelCount: optionBPanelCount,
      batterySpec,
      batteryUnits: bestAutoStorageUnits,
      householdProfile,
      monthlyUsageKwh,
      climate,
      siteWeather,
      importedLoad,
      gridMode,
    }),
  )
  const bestSolarPlusBatteryEval = [...autoSolarPlusBatteryByPlan].sort(
    (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
  )[0]

  const solarOnlyOption = buildOptionSummary({
    label: isOffGrid
      ? `Generator-Assisted (${optionABatteryUnits}× Battery)`
      : 'Solar Only',
    evaluation: bestSolarOnlyEval,
    solarOnlyBestAnnualBillUsd: bestSolarOnlyEval.annualTotalBillUsd,
    baselineBillUsd: baselineCurrent.annualTotalBillUsd,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
    annualBatteryVppCreditUsd: effectiveVppPerUnitUsd,
    utilityInflationPct,
  })

  const solarPlusBatteryOption = buildOptionSummary({
    label: isOffGrid
      ? `High-Autonomy (${bestAutoStorageUnits}× Battery)`
      : `Solar + ${bestAutoStorageUnits}× Battery`,
    evaluation: bestSolarPlusBatteryEval,
    solarOnlyBestAnnualBillUsd: bestSolarOnlyEval.annualTotalBillUsd,
    baselineBillUsd: baselineCurrent.annualTotalBillUsd,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
    annualBatteryVppCreditUsd: effectiveVppPerUnitUsd,
    utilityInflationPct,
  })

  // Active simulated evaluations for the currently selected configuration
  const solarOnlyByPlan =
    isOffGrid || finalPanelCount === optionAPanelCount
      ? autoSolarOnlyByPlan
      : activePlans.map((plan) =>
          cachedEvaluateRatePlan({
            plan,
            rankedPlanes,
            panelSpec,
            panelCount: finalPanelCount,
            batterySpec,
            batteryUnits: 0,
            householdProfile,
            monthlyUsageKwh,
            climate,
            siteWeather,
            importedLoad,
            gridMode,
          }),
        )

  const bestActiveSolarOnlyBill = [...solarOnlyByPlan].sort(
    (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
  )[0].annualTotalBillUsd

  const tableBatteryUnits = finalBatteryUnits > 0 ? finalBatteryUnits : bestAutoStorageUnits
  const tableBatteryPanels = Math.min(
    finalPanelCount,
    getMaxPanelsForBatteryConfig({
      totalRoofPanels: totalPhysicalPanels,
      panelSpec,
      batterySpec,
      batteryUnits: tableBatteryUnits,
    }),
  )
  const solarPlusBatteryByPlan =
    tableBatteryPanels === optionBPanelCount && tableBatteryUnits === bestAutoStorageUnits
      ? autoSolarPlusBatteryByPlan
      : activePlans.map((plan) =>
          cachedEvaluateRatePlan({
            plan,
            rankedPlanes,
            panelSpec,
            panelCount: tableBatteryPanels,
            batterySpec,
            batteryUnits: tableBatteryUnits,
            householdProfile,
            monthlyUsageKwh,
            climate,
            siteWeather,
            importedLoad,
            gridMode,
          }),
        )

  const activeByPlan =
    finalBatteryUnits === 0 && !isOffGrid ? solarOnlyByPlan : solarPlusBatteryByPlan

  const bestActiveByBill = [...activeByPlan].sort(
    (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
  )[0]

  const selectedRecommended =
    (!isOffGrid && overrideRatePlanId
      ? activeByPlan.find((e) => e.ratePlanId === overrideRatePlanId)
      : undefined) ?? bestActiveByBill

  const selectedPlanObj =
    plans.find((p) => p.id === selectedRecommended.ratePlanId) ?? plans[0]

  const { grossUsd, netUsd, batteryGrossUsd } = estimateSystemCosts({
    panelCount: selectedRecommended.panelCount,
    panelSpec,
    batteryUnits: finalBatteryUnits,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
  })

  const activeVppCreditUsd =
    finalBatteryUnits > 0 ? finalBatteryUnits * effectiveVppPerUnitUsd : 0
  const effectiveSelectedAnnualBillUsd = isOffGrid
    ? 0
    : Math.round((selectedRecommended.annualTotalBillUsd - activeVppCreditUsd) * 100) / 100

  const annualSavingsVsCurrentUsd = isOffGrid
    ? 0
    : Math.round((baselineCurrent.annualTotalBillUsd - effectiveSelectedAnnualBillUsd) * 100) /
      100
  const optionBVppCreditUsd = bestAutoStorageUnits * effectiveVppPerUnitUsd
  const annualSavingsFromBatteryUsd = isOffGrid
    ? 0
    : Math.round(
        (bestSolarOnlyEval.annualTotalBillUsd -
          (bestSolarPlusBatteryEval.annualTotalBillUsd - optionBVppCreditUsd)) *
          100,
      ) / 100

  const simplePaybackYears =
    !isOffGrid && annualSavingsVsCurrentUsd > 1 && netUsd > 0
      ? Math.round((netUsd / annualSavingsVsCurrentUsd) * 10) / 10
      : !isOffGrid && netUsd === 0 && annualSavingsVsCurrentUsd > 0
        ? 0
        : null

  const { net25YrUsd: twentyFiveYearNetSavingsUsd, breakevenYears } = isOffGrid
    ? { net25YrUsd: 0, breakevenYears: null }
    : computeTwentyFiveYearNetSavings({
        solarOnlyAnnualSavingsUsd: Math.max(
          0,
          baselineCurrent.annualTotalBillUsd - bestActiveSolarOnlyBill,
        ),
        totalAnnualSavingsUsd: annualSavingsVsCurrentUsd,
        annualSolarKwh: selectedRecommended.annualSolarKwh,
        annualLoadKwh: selectedRecommended.annualLoadKwh,
        annualTrueUpCreditUsd: selectedRecommended.annualTrueUpCreditUsd,
        annualVppCreditUsd: activeVppCreditUsd,
        netUpfrontCostUsd: netUsd,
        batteryGrossUsd,
        panelSpec,
        batterySpec,
        batteryUnits: finalBatteryUnits,
        utilityInflationPct,
      })

  const { allocations } = buildAggregatedSolarMatrix(rankedPlanes, selectedRecommended.panelCount)

  let weightedFitness = 0
  if (selectedRecommended.panelCount > 0) {
    let totalAssigned = 0
    for (const alloc of allocations) {
      const plane = rankedPlanes.find((p) => p.planeId === alloc.planeId)
      if (plane && alloc.panelCount > 0) {
        weightedFitness += plane.fitnessScorePct * alloc.panelCount
        totalAssigned += alloc.panelCount
      }
    }
    weightedFitness = totalAssigned > 0 ? Math.round(weightedFitness / totalAssigned) : 0
  } else if (rankedPlanes.length > 0) {
    weightedFitness = rankedPlanes[0].fitnessScorePct
  }

  let verdictTitle = 'Draw a roof plane to run the assessment'
  let verdictSummary =
    'Locate your property on the map and outline one or more roof surfaces to model sun exposure, panel layout, battery dispatch, and utility bill impact.'
  const honestInsights: string[] = []

  if (rankedPlanes.length > 0 && totalPhysicalPanels === 0) {
    verdictTitle = 'Roof planes are too small for standard panels'
    verdictSummary =
      'No panels fit inside the drawn roof polygons after setbacks. Try outlining larger roof sections, reducing setbacks, or evaluating a ground-mounted array.'
  } else if (rankedPlanes.length > 0) {
    if (isOffGrid) {
      if (selectedRecommended.autonomyPct >= 96) {
        verdictTitle = 'High-autonomy off-grid system achievable'
      } else if (selectedRecommended.autonomyPct >= 85) {
        verdictTitle = 'Viable off-grid site with seasonal backup generator'
      } else {
        verdictTitle = 'Roof area limits full off-grid winter autonomy'
      }
      verdictSummary = `In Standalone Off-Grid mode, this ${selectedRecommended.systemSizeKw} kW solar + ${selectedRecommended.batteryCapacityKwh} kWh (${finalBatteryUnits}× module) system achieves ${selectedRecommended.autonomyPct}% annual energy autonomy (${selectedRecommended.worstMonthName}: ${selectedRecommended.worstMonthAutonomyPct}%), with ~${selectedRecommended.winterDaysOfAutonomy} days of winter battery autonomy and ~${selectedRecommended.annualUnmetLoadKwh.toLocaleString()} kWh/yr requiring a backup generator.`

      const genFuelAnnualUsd = Math.round(
        selectedRecommended.annualUnmetLoadKwh * OFF_GRID_GENERATOR_COST_PER_KWH,
      )
      const activeWorstStandardDayUnmetKwh = Math.max(
        ...selectedRecommended.months.map((m) =>
          Math.max(
            m.weekdayHourly.reduce((s, h) => s + h.unmetLoadKw, 0),
            m.sundayHourly.reduce((s, h) => s + h.unmetLoadKw, 0),
          ),
        ),
        0,
      )
      honestInsights.push(
        `Off-Grid reliability: Your active configuration covers ${selectedRecommended.autonomyPct}% of annual demand (${selectedRecommended.worstMonthName} is the tightest month at ${selectedRecommended.worstMonthAutonomyPct}% under sequential 2-day cloudy storm modeling). The remaining ~${selectedRecommended.annualUnmetLoadKwh.toLocaleString()} kWh/yr can be supplied by a backup propane/gas generator (~$${genFuelAnnualUsd.toLocaleString()}/yr fuel & wear at $${OFF_GRID_GENERATOR_COST_PER_KWH.toFixed(2)}/kWh).`,
      )

      if (activeWorstStandardDayUnmetKwh >= 0.05) {
        const cappedByInverterDc =
          batterySpec.expansionArchitecture === 'dc-expansion' &&
          selectedRecommended.panelCount >= maxPanelsForActiveBattery &&
          totalPhysicalPanels > maxPanelsForActiveBattery
        const cappedByRoof = selectedRecommended.panelCount >= totalPhysicalPanels
        honestInsights.push(
          `Standard-day shortfall detected (${activeWorstStandardDayUnmetKwh.toFixed(1)} kWh/day peak deficit): ${
            cappedByInverterDc
              ? `Your drawn roof can hold more panels (${totalPhysicalPanels}), but a single hybrid inverter caps solar at ${batterySpec.maxSolarDcKw} kW — switch Step 05 to "Stacked Full Inverter + Battery Units" to unlock more winter PV capacity.`
              : cappedByRoof
                ? `Your drawn roof planes are maxed out at ${totalPhysicalPanels} panels (${selectedRecommended.systemSizeKw} kW). Adding more roof/ground-mount area or battery modules is required to eliminate daily winter generator draw.`
                : `Increase battery modules or panel count in the fine-tuning controls below to carry overnight and early-morning loads without daily generator runtime.`
          }`,
        )
      }

      if (selectedRecommended.annualCurtailedSolarKwh > 200) {
        honestInsights.push(
          `Seasonal summer surplus: Because off-grid arrays are sized for low winter sun, ~${selectedRecommended.annualCurtailedSolarKwh.toLocaleString()} kWh/yr of midday summer solar is curtailed once batteries reach 100% SoC. This surplus can be put to work with smart dump loads (electric water heating, EV charging, or well pumping).`,
        )
      }
    } else if (isNetBilling) {
      if (weightedFitness >= 85) {
        verdictTitle = 'Net Billing (NEM 3.0) — self-consumption & battery storage drive payback'
      } else if (weightedFitness >= 70) {
        verdictTitle = 'Net Billing viable — right-size array & storage carefully'
      } else {
        verdictTitle = 'Challenging roof geometry under Net Billing avoided-cost exports'
      }
      verdictSummary = `Under Net Billing (instant avoided-cost export / NEM 3.0), exported solar is credited immediately at wholesale avoided cost (~$${selectedPlanObj.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh) rather than 1:1 retail rollover. Storing midday solar in ${solarPlusBatteryOption.batteryCapacityKwh} kWh of battery capacity (${bestAutoStorageUnits} module${bestAutoStorageUnits > 1 ? 's' : ''}) avoids low-value exports and offsets expensive evening imports.`
    } else if (isZeroExport) {
      if (weightedFitness >= 85) {
        verdictTitle = 'Zero-Export viable — battery storage unlocks TOU value'
      } else if (weightedFitness >= 70) {
        verdictTitle = 'Zero-Export mode — battery sizing & TOU rates are key'
      } else {
        verdictTitle = 'Challenging roof geometry under Zero-Export limits'
      }
      verdictSummary = `Under Zero-Export (Non-Export) operation, your inverter throttles excess solar so 0 kWh flows to ${provider.shortName}'s grid. Without summer net-metering credit rollover into winter, pairing ${solarPlusBatteryOption.systemSizeKw} kW of solar with ${solarPlusBatteryOption.batteryCapacityKwh} kWh of storage (${bestAutoStorageUnits} module${bestAutoStorageUnits > 1 ? 's' : ''}) captures midday surplus and maximizes TOU off-peak arbitrage.`
    } else if (weightedFitness >= 85 && (solarOnlyOption.simplePaybackYears ?? 99) <= 13) {
      verdictTitle = 'Strong candidate for rooftop solar'
      verdictSummary = `Your roof captures ${weightedFitness}% of the maximum available sun for your latitude. Compare the Solar-Only (${solarOnlyOption.systemSizeKw} kW) and Solar + Battery (${solarPlusBatteryOption.systemSizeKw} kW + ${solarPlusBatteryOption.batteryCapacityKwh} kWh across ${bestAutoStorageUnits} module${
        bestAutoStorageUnits > 1 ? 's' : ''
      }) options below.`
    } else if (weightedFitness >= 70) {
      verdictTitle = 'Viable property — rate plan and battery sizing matter'
      verdictSummary = `Your roof captures ${weightedFitness}% of optimal sun exposure. Review both the Solar-Only and Solar + Battery economics below under ${provider.shortName}'s rate schedules.`
    } else {
      verdictTitle = 'Challenging roof geometry or shading'
      verdictSummary = `Roof orientation or shading limits yield to ${weightedFitness}% of an unshaded ideal roof. Compare conservative quotes or consider a ground-mounted system before committing.`
    }

    if (!isOffGrid && plans.length > 1) {
      const sortedBase = [...baselineByPlan].sort(
        (a, b) => a.annualTotalBillUsd - b.annualTotalBillUsd,
      )
      const diff =
        sortedBase[sortedBase.length - 1].annualTotalBillUsd - sortedBase[0].annualTotalBillUsd
      if (diff > 60 && sortedBase[0].ratePlanId !== currentPlan.id) {
        honestInsights.push(
          `Even without installing solar, switching from ${currentPlan.code} to ${sortedBase[0].ratePlanCode} saves an estimated ~$${Math.round(
            baselineCurrent.annualTotalBillUsd - sortedBase[0].annualTotalBillUsd,
          )}/yr for your household load profile.`,
        )
      }
    }

    if (!isOffGrid) {
      const resolvedOptBReserve = resolveBatteryBackupReserve({
        householdProfile,
        monthlyUsageKwh,
        totalBatteryCapacityKwh: solarPlusBatteryOption.batteryCapacityKwh,
        importedLoad,
      })
      honestInsights.push(
        `Based on your ${annualLoadKwh.toLocaleString()} kWh/yr home consumption${
          resolvedOptBReserve.enabled
            ? ` and ${resolvedOptBReserve.summaryLabel} outage backup target`
            : ' (with no dedicated outage backup reserve — sized strictly to minimize breakeven)'
        }, the Solar + Battery option uses ${bestAutoStorageUnits} battery module${
          bestAutoStorageUnits > 1 ? 's' : ''
        } (${solarPlusBatteryOption.batteryCapacityKwh} kWh total), adding ~$${Math.max(
          0,
          Math.round(annualSavingsFromBatteryUsd),
        )}/yr in Year-1 bill reduction over solar-only.`,
      )
    }

    if (isNetBilling || selectedPlanObj.netMetering.mode === 'avoided-cost-instant') {
      honestInsights.push(
        `Net Billing (instant avoided-cost export): Excess solar exported to ${provider.shortName} is valued immediately at ~$${selectedPlanObj.netMetering.avoidedCostRatePerKwh.toFixed(
          3,
        )}/kWh${
          selectedPlanObj.netMetering.nonBypassableChargePerKwh
            ? ` (with $${selectedPlanObj.netMetering.nonBypassableChargePerKwh.toFixed(
                3,
              )}/kWh non-bypassable import charges)`
            : ''
        }. Shifting daytime loads (EV, laundry) or adding battery storage directly increases self-consumption value compared to selling midday surplus.`,
      )
    }

    if (isZeroExport) {
      honestInsights.push(
        `Zero-Export curtailment: This configuration curtails ~${selectedRecommended.annualCurtailedSolarKwh.toLocaleString()} kWh/yr of potential midday solar because grid export is disabled. Because you cannot bank summer kWh credits for winter, Time-of-Use rates + battery storage typically outperform flat rates by letting the battery pre-charge at cheap off-peak rates on cloudy winter days.`,
      )
    }

    if (importedLoad) {
      const measuredMoCount = importedLoad.measuredMonths.filter(Boolean).length
      if (measuredMoCount === 12) {
        honestInsights.push(
          `Direct meter telemetry replay: All 12 months were simulated directly from your imported ${importedLoad.sourceLabel} (${importedLoad.intervalMinutes}-min intervals, ${importedLoad.dateRangeStartIso} to ${importedLoad.dateRangeEndIso}), capturing your real hourly load shapes and sub-hourly peak demand bursts.`,
        )
      } else if (measuredMoCount > 0) {
        honestInsights.push(
          `Hybrid meter telemetry: ${measuredMoCount} of 12 months replayed directly from your imported ${importedLoad.sourceLabel} (${importedLoad.intervalMinutes}-min intervals), with the remaining ${12 - measuredMoCount} months extrapolated from your Step 01 household profile.`,
        )
      }
    }

    if (
      selectedRecommended.batteryUnits > 0 &&
      ((selectedRecommended.annualBatteryStandbyKwh ?? 0) +
        (selectedRecommended.annualBatteryHeaterKwh ?? 0)) >=
        100
    ) {
      const standbyKwh = Math.round(selectedRecommended.annualBatteryStandbyKwh ?? 0)
      const heaterKwh = Math.round(selectedRecommended.annualBatteryHeaterKwh ?? 0)
      const deratePct = selectedRecommended.worstMonthThermalDeratePct ?? 0
      const locLabel =
        batterySpec.installationLocation === 'outdoor'
          ? 'outdoor wall'
          : batterySpec.installationLocation === 'indoor-conditioned'
            ? 'conditioned indoor'
            : 'unconditioned garage'
      honestInsights.push(
        `Battery standby & thermal overhead (${locLabel}): Continuous inverter idle draw uses ~${standbyKwh.toLocaleString()} kWh/yr${
          heaterKwh >= 10
            ? ` plus ~${heaterKwh.toLocaleString()} kWh/yr for cold-weather LFP cell heating (peak winter usable capacity derated ~${deratePct.toFixed(0)}%)`
            : deratePct >= 4
              ? ` (peak winter usable capacity derated ~${deratePct.toFixed(0)}% in cold weather)`
              : ''
        }.${
          batterySpec.installationLocation === 'outdoor' && (heaterKwh >= 120 || deratePct >= 10)
            ? ' Mounting in a garage or conditioned indoor space reduces winter thermal losses and preserves outage capacity.'
            : ''
        }`,
      )
    }

    if ((selectedRecommended.annualSnowLossPct ?? 0) >= 2.0) {
      honestInsights.push(
        `Winter snow-cover derating: Based on 8,760-hour local snowfall, temperature, and your roof pitch, winter snow accumulation reduces annual PV yield by an estimated ~${selectedRecommended.annualSnowLossPct?.toFixed(
          1,
        )}% (steeper roof faces shed snow faster after storms than low-slope roofs).`,
      )
    }

    // Multi-battery hardware architecture recommendation ('dc-expansion' vs 'stacked-inverters')
    const targetPanelsForArchCheck = isOffGrid
      ? Math.min(
          totalPhysicalPanels,
          Math.max(bestAutoPanelCount, Math.round(panelsFor100Pct * 2.6)),
        )
      : panelsFor100Pct
    const desiredSolarKw = (targetPanelsForArchCheck * panelSpec.wattageW) / 1000
    const baselineMaxPeakKw = Math.max(
      ...baselineCurrent.months.map((m) =>
        Math.max(
          m.peakDemandKw,
          ...m.weekdayHourly.map((h) => h.loadKw),
        ),
      ),
      0,
    )
    const maxRoofPanelsForArchCheck = isOffGrid ? totalPhysicalPanels : totalViablePanels
    const exceedsSingleInverterPv =
      desiredSolarKw > batterySpec.maxSolarDcKw &&
      maxRoofPanelsForArchCheck > maxPanelsSingleInverter
    const highSimultaneousDraw = baselineMaxPeakKw > batterySpec.maxDischargeKw * 0.85

    if (exceedsSingleInverterPv || (highSimultaneousDraw && Math.max(bestAutoStorageUnits, estimatedStorageUnits) >= 2)) {
      if (batterySpec.expansionArchitecture === 'dc-expansion') {
        honestInsights.push(
          `Battery hardware recommendation: Consider switching Step 05 to "Stacked Full Inverter + Battery Units" (e.g. multiple full Powerwall 3 leaders, FranklinWH aPower, or Enphase 5P). Your ${
            exceedsSingleInverterPv
              ? `~${desiredSolarKw.toFixed(1)} kW target solar array exceeds a single hybrid inverter's ${batterySpec.maxSolarDcKw} kW PV input cap`
              : `peak load (~${baselineMaxPeakKw.toFixed(1)} kW) approaches a single shared inverter's ${batterySpec.maxDischargeKw} kW continuous limit`
          }, so dedicated inverters per module unlock higher AC output and PV capacity.`,
        )
      } else {
        honestInsights.push(
          `Battery hardware check: Your "Stacked Full Inverter + Battery Units" selection is well-matched here — ${
            exceedsSingleInverterPv
              ? `supporting >${batterySpec.maxSolarDcKw} kW of solar without single-inverter clipping`
              : `handling your ~${baselineMaxPeakKw.toFixed(1)} kW peak load with linearly scaled discharge power`
          }.`,
        )
      }
    } else if (Math.max(bestAutoStorageUnits, finalBatteryUnits) >= 2) {
      if (batterySpec.expansionArchitecture === 'stacked-inverters') {
        honestInsights.push(
          `Battery hardware recommendation: Because your solar array (${selectedRecommended.systemSizeKw} kW) and peak home draw (~${baselineMaxPeakKw.toFixed(
            1,
          )} kW) fit comfortably within a single ${batterySpec.maxDischargeKw} kW / ${batterySpec.maxSolarDcKw} kW hybrid inverter, "1 Hybrid Inverter + DC Expansion Packs" (e.g. Powerwall 3 + DC Expansion) can deliver similar bill savings at lower upfront hardware cost.`,
        )
      } else {
        honestInsights.push(
          `Battery hardware check: "1 Hybrid Inverter + DC Expansion Packs" is cost-optimal for this home — your ${selectedRecommended.systemSizeKw} kW array and ~${baselineMaxPeakKw.toFixed(
            1,
          )} kW peak load fit within one ${batterySpec.maxDischargeKw} kW hybrid inverter without paying for extra inverters.`,
        )
      }
    }

    if (!isOffGrid && selectedPlanObj.demandCharge && selectedRecommended.annualDemandChargeUsd > 100) {
      const dc = selectedPlanObj.demandCharge
      const winText = formatDemandWindowLabel(dc)
      const rateText = formatDemandRateSummary(dc)
      honestInsights.push(
        `Under ${selectedPlanObj.code}, monthly peak demand charges (${winText} at ${rateText}) account for ~$${Math.round(
          selectedRecommended.annualDemandChargeUsd,
        )}/yr in this view. Battery peak-shaving or staggering heavy appliances reduces this fee directly.`,
      )
    }

    if (gridMode === 'grid-tied') {
      if (selectedPlanObj.netMetering.mode === 'separate-tou-banks') {
        const hasOnPeak = selectedPlanObj.periods.some((p) => p.tier === 'on-peak')
        if (hasOnPeak) {
          honestInsights.push(
            `${selectedPlanObj.code} tracks On-Peak and Off-Peak net metering in separate kWh banks — midday Off-Peak solar exports cannot offset evening On-Peak consumption without battery storage.`,
          )
        }
      } else if (selectedPlanObj.netMetering.mode === 'dollar-bank') {
        honestInsights.push(
          `${selectedPlanObj.code} banks net exports as retail dollar credits at the prevailing TOU tier rate, allowing midday credits to roll forward across months until annual reconciliation.`,
        )
      }

      if (selectedRecommended.solarOffsetPct > 110) {
        const trueUpMonthName = MONTH_NAMES[selectedPlanObj.netMetering.trueUpMonth] ?? 'annual'
        honestInsights.push(
          `This array generates ${selectedRecommended.solarOffsetPct}% of annual usage. Because ${provider.shortName}'s ${trueUpMonthName} reconciliation credits excess surplus at avoided cost (~$${selectedPlanObj.netMetering.avoidedCostRatePerKwh.toFixed(
            3,
          )}/kWh), oversizing beyond ~105% rarely improves return unless adding future electric loads.`,
        )
      }
    }

    if (!isOffGrid && optionBVppCreditUsd > 0) {
      honestInsights.push(
        `Includes ~$${Math.round(
          optionBVppCreditUsd,
        ).toLocaleString()}/yr in Virtual Power Plant (VPP) / utility grid-dispatch credits across ${bestAutoStorageUnits} battery module${
          bestAutoStorageUnits > 1 ? 's' : ''
        } (scaled conservatively with battery health without assuming utility-rate escalation).`,
      )
    }

    const poorPlanes = rankedPlanes.filter((p) => p.fitnessScorePct < 60)
    if (poorPlanes.length > 0) {
      honestInsights.push(
        `${poorPlanes.length} drawn roof plane${poorPlanes.length > 1 ? 's' : ''} (${poorPlanes
          .map((p) => p.planeName)
          .join(', ')}) scored below 60% solar fitness and ${
          allocations.some((a) =>
            poorPlanes.some((pp) => pp.planeId === a.planeId && a.panelCount > 0),
          )
            ? 'are only populated because you increased the manual panel count.'
            : 'were excluded from the recommended layout.'
        }`,
      )
    }
  }

  return {
    gridConnectionMode: gridMode,
    recommendedPanelCount: selectedRecommended.panelCount,
    recommendedSystemKw: selectedRecommended.systemSizeKw,
    recommendedBatteryUnits: finalBatteryUnits,
    recommendedRatePlanId: selectedRecommended.ratePlanId,
    recommendedRatePlanName: isOffGrid
      ? 'Standalone Off-Grid (No Utility)'
      : `${selectedRecommended.ratePlanCode} — ${selectedRecommended.ratePlanName}`,
    bestNoSolarRatePlanId: bestBaseline.ratePlanId,
    bestNoSolarRatePlanName: `${bestBaseline.ratePlanCode} — ${bestBaseline.ratePlanName}`,
    baselineCurrentPlanBillUsd: baselineCurrent.annualTotalBillUsd,
    baselineBestPlanBillUsd: bestBaseline.annualTotalBillUsd,
    solarOnlyBestPlanBillUsd: bestSolarOnlyEval.annualTotalBillUsd,
    recommendedAnnualBillUsd: effectiveSelectedAnnualBillUsd,
    annualSavingsVsCurrentUsd,
    annualSavingsFromBatteryUsd,
    estimatedGrossCostUsd: grossUsd,
    estimatedNetCostUsd: netUsd,
    simplePaybackYears,
    breakevenYears,
    twentyFiveYearNetSavingsUsd,
    overallFitnessScore: weightedFitness,
    verdictTitle,
    verdictSummary,
    honestInsights,
    autoRecommendedPanelCount: bestAutoPanelCount,
    autoRecommendedBatteryUnits: bestAutoBatteryUnits,
    autoRecommendedOption,
    solarOnlyOption,
    solarPlusBatteryOption,
    planeAllocations: allocations,
    evaluations: {
      baselineCurrent,
      baselineByPlan,
      solarOnlyByPlan,
      recommendedByPlan: solarPlusBatteryByPlan,
      selectedRecommended,
    },
  }
}
