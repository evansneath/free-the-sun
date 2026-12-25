import { Info, Printer, RotateCcw } from 'lucide-react'
import React, { useCallback, useMemo, useState } from 'react'
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Rectangle,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ANALYSIS_HORIZON_YEARS, MAX_TAX_CREDIT_PCT } from '../config/constants'
import { MONTH_NAMES } from '../data/climate'
import {
  buildCashVsLoanFinancialAnalysis,
  DEFAULT_FINANCING_OPTIONS,
  estimateSystemCosts,
  OFF_GRID_GENERATOR_COST_PER_KWH,
  OFF_GRID_MAX_BATTERY_UNITS,
  SOLAR_LOAN_PRESETS,
} from '../engine/recommender'
import { getDemandRateForMonth, getEffectiveBatteryPowerLimits } from '../engine/simulation'
import { GlossaryTerm } from './GlossaryTerm'
import { InfoTooltip } from './InfoTooltip'
import { NumericInput } from './NumericInput'
import { OutageSurvivalCard } from './OutageSurvivalCard'
import type {
  BatterySpec,
  FinancingOptions,
  GridConnectionMode,
  HouseholdProfile,
  ImportedLoadTelemetry,
  MonthlyClimateData,
  RatePlan,
  RoofPlaneAnalysis,
  SolarPanelSpec,
  SystemOptionSummary,
  SystemRecommendation,
} from '../types/models'

interface RecommendationDashboardProps {
  recommendation: SystemRecommendation
  ratePlans: RatePlan[]
  rankedPlanes: RoofPlaneAnalysis[]
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  importedLoad?: ImportedLoadTelemetry | null
  gridMode: GridConnectionMode
  onChangeGridMode: (mode: GridConnectionMode) => void
  taxCreditPct: number
  solarFlatRebateUsd: number
  batteryFlatRebateUsd: number
  annualBatteryVppCreditUsd: number
  utilityEscalationPct: number
  onChangeUtilityEscalationPct: (pct: number) => void
  financingOptions?: FinancingOptions
  onChangeFinancingOptions?: (next: FinancingOptions) => void
  onPrintSummary: () => void
  isCustomOverride: boolean
  onOverridePanels: (count: number | null) => void
  onOverrideBatteries: (units: number | null) => void
  onOverrideRatePlan: (planId: string | null) => void
  onResetOverrides: () => void
}

const OptionComparisonCard: React.FC<{
  option: SystemOptionSummary
  subtitle: string
  gridMode: GridConnectionMode
  baselineBillUsd: number
  taxCreditPct: number
  flatRebateUsd: number
  lifecycleNote: string
  isRecommended?: boolean
  isActiveInSim: boolean
  extraNote?: string
  onInspect: () => void
}> = ({
  option,
  subtitle,
  gridMode,
  baselineBillUsd,
  taxCreditPct,
  flatRebateUsd,
  lifecycleNote,
  isRecommended = false,
  isActiveInSim,
  extraNote,
  onInspect,
}) => {
  const isOffGrid = gridMode === 'off-grid'
  const estGenFuelAnnualUsd = Math.round(
    option.evaluation.annualUnmetLoadKwh * OFF_GRID_GENERATOR_COST_PER_KWH,
  )
  const incentiveSummary =
    taxCreditPct > 0 && flatRebateUsd > 0
      ? `${taxCreditPct}% + $${flatRebateUsd.toLocaleString()} credit`
      : taxCreditPct > 0
        ? `${taxCreditPct}% credit`
        : flatRebateUsd > 0
          ? `$${flatRebateUsd.toLocaleString()} rebate`
          : 'no incentives'

  return (
  <div
    className={`rounded-md border p-5 flex flex-col justify-between gap-4 transition-colors ${
      isActiveInSim
        ? 'bg-white border-[#171917] ring-1 ring-[#171917]'
        : 'bg-[#FAF9F6] border-[#D9D4C9]'
    }`}
  >
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono-num uppercase tracking-wider text-[#5A5F5A]">
              {subtitle}
            </span>
            {isRecommended && (
              <span className="px-1.5 py-0.5 rounded bg-[#C45514]/12 text-[#C45514] text-[10px] font-mono-num font-semibold uppercase tracking-wider">
                Recommended
              </span>
            )}
          </div>
          <h4 className="text-base font-semibold text-[#171917] mt-0.5">
            {option.systemSizeKw} kW Solar
            {option.batteryUnits > 0
              ? ` + ${option.batteryUnits}× Battery (${option.batteryCapacityKwh} kWh)`
              : ' Only'}
          </h4>
        </div>
        <button
          type="button"
          disabled={isActiveInSim}
          onClick={onInspect}
          className={`px-2.5 py-1 rounded text-[11px] font-mono-num border shrink-0 ${
            isActiveInSim
              ? 'bg-[#171917] text-[#F5F3EE] border-[#171917] cursor-default'
              : 'bg-white text-[#171917] border-[#C8C3B8] hover:border-[#171917] cursor-pointer'
          }`}
        >
          {isActiveInSim ? 'In Simulation' : 'Simulate This'}
        </button>
      </div>

      {isOffGrid ? (
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-2 border-t border-[#E6E2D8] text-xs font-mono-num">
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Annual Autonomy</div>
            <div
              className={`font-semibold ${
                option.evaluation.autonomyPct >= 95
                  ? 'text-[#1B5E3A]'
                  : option.evaluation.autonomyPct >= 85
                    ? 'text-[#171917]'
                    : 'text-[#B45309]'
              }`}
            >
              {option.evaluation.autonomyPct}% of load
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Worst Month (2-Day Storm)</div>
            <div className="font-semibold text-[#171917]">
              {option.evaluation.worstMonthName}: {option.evaluation.worstMonthAutonomyPct}%
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Winter Battery Storage</div>
            <div className="font-semibold text-[#171917]">
              ~{option.evaluation.winterDaysOfAutonomy} days
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Backup Generator Est.</div>
            <div className="font-semibold text-[#9F2323]">
              {option.evaluation.annualUnmetLoadKwh.toLocaleString()} kWh/yr (~$
              {estGenFuelAnnualUsd.toLocaleString()}/yr)
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">
              Est. Net Cost ({incentiveSummary})
            </div>
            <div className="font-semibold text-[#171917]">
              ${option.estimatedNetCostUsd.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Panels / Summer Curtailed</div>
            <div className="font-semibold text-[#171917]">
              {option.panelCount} panels · {option.evaluation.annualCurtailedSolarKwh.toLocaleString()} kWh
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-2 border-t border-[#E6E2D8] text-xs font-mono-num">
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Best Rate Plan</div>
            <div className="font-semibold text-[#171917] truncate">{option.ratePlanCode}</div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">
              {gridMode === 'zero-export' ? 'Panels / Delivered Offset' : 'Panels / Offset'}
            </div>
            <div className="font-semibold text-[#171917]">
              {option.panelCount} panels · {option.solarOffsetPct}%
              {gridMode === 'zero-export' ? ' used' : ''}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Projected Annual Bill</div>
            <div className="font-semibold text-[#1B5E3A]">
              {option.annualBillUsd < 0
                ? `-$${Math.abs(Math.round(option.annualBillUsd)).toLocaleString()}/yr credit`
                : `$${Math.round(option.annualBillUsd).toLocaleString()}/yr`}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">
              Annual Savings (vs ${Math.round(baselineBillUsd).toLocaleString()})
            </div>
            <div className="font-semibold text-[#1B5E3A]">
              ${Math.round(option.annualSavingsVsCurrentUsd).toLocaleString()}/yr
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">
              Est. Net Cost ({incentiveSummary})
            </div>
            <div className="font-semibold text-[#171917]">
              ${option.estimatedNetCostUsd.toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">
              Breakeven / 25-Yr Net ({lifecycleNote})
            </div>
            <div className="font-semibold text-[#171917]">
              {option.breakevenYears !== null
                ? `${option.breakevenYears} yrs`
                : option.simplePaybackYears !== null
                  ? `${option.simplePaybackYears} yrs`
                  : 'Never'}{' '}
              ·{' '}
              <span
                className={
                  option.twentyFiveYearNetSavingsUsd >= 0 ? 'text-[#1B5E3A]' : 'text-[#9F2323]'
                }
              >
                {option.twentyFiveYearNetSavingsUsd >= 0 ? '+' : '-'}$
                {Math.abs(option.twentyFiveYearNetSavingsUsd).toLocaleString()}
              </span>
            </div>
          </div>
        </div>
      )}

      {extraNote && <p className="text-[11px] text-[#5A5F5A] leading-relaxed pt-1">{extraNote}</p>}
    </div>
  </div>
  )
}

export const RecommendationDashboard: React.FC<RecommendationDashboardProps> = React.memo(({
  recommendation,
  ratePlans,
  rankedPlanes,
  panelSpec,
  batterySpec,
  householdProfile,
  monthlyUsageKwh,
  climate,
  importedLoad = null,
  gridMode,
  onChangeGridMode,
  taxCreditPct,
  solarFlatRebateUsd,
  batteryFlatRebateUsd,
  annualBatteryVppCreditUsd,
  utilityEscalationPct,
  onChangeUtilityEscalationPct,
  financingOptions = DEFAULT_FINANCING_OPTIONS,
  onChangeFinancingOptions,
  onPrintSummary,
  isCustomOverride,
  onOverridePanels,
  onOverrideBatteries,
  onOverrideRatePlan,
  onResetOverrides,
}) => {
  const isOffGrid = gridMode === 'off-grid'
  const isZeroExport = gridMode === 'zero-export'
  const [simMonth, setSimMonth] = useState<number>(6)
  const [simDayType, setSimDayType] = useState<'weekday' | 'sunday'>('weekday')
  const [simWeatherMode, setSimWeatherMode] = useState<'typical' | 'storm'>('typical')
  const [showLoanEditor, setShowLoanEditor] = useState<boolean>(false)

  const updateFinancing = (patch: Partial<FinancingOptions>) => {
    onChangeFinancingOptions?.({ ...financingOptions, ...patch })
  }

  const handleSimulateOneBattery = useCallback(
    () => onOverrideBatteries(1),
    [onOverrideBatteries],
  )

  const totalRoofCapacityPanels = useMemo(
    () => rankedPlanes.reduce((s, p) => s + p.maxPanels, 0),
    [rankedPlanes],
  )

  const activeEval = recommendation.evaluations.selectedRecommended
  const activePlan = ratePlans.find((p) => p.id === activeEval.ratePlanId) ?? ratePlans[0]
  const isNetBilling =
    !isOffGrid &&
    !isZeroExport &&
    (gridMode === 'net-billing' || activePlan.netMetering.mode === 'avoided-cost-instant')
  const monthSim = activeEval.months[simMonth] ?? activeEval.months[0]
  const useStormSeries = isOffGrid && simWeatherMode === 'storm'
  const hourlySeries =
    simDayType === 'weekday'
      ? useStormSeries && monthSim.stormWeekdayHourly
        ? monthSim.stormWeekdayHourly
        : monthSim.weekdayHourly
      : useStormSeries && monthSim.stormSundayHourly
        ? monthSim.stormSundayHourly
        : monthSim.sundayHourly

  const formatHourTick = (h: number) => {
    const wrapped = ((Math.round(h) % 24) + 24) % 24
    if (wrapped === 0) return '12 AM'
    if (wrapped === 12) return '12 PM'
    return wrapped < 12 ? `${wrapped} AM` : `${wrapped - 12} PM`
  }

  const dayChartData = useMemo(() => {
    const basePoints = hourlySeries.map((pt, idx) => {
      const nextTick = formatHourTick(idx + 1)
      return {
        hourNum: idx,
        hour: `${pt.label} – ${nextTick}`,
        rateLabel: isOffGrid
          ? 'Standalone Off-Grid'
          : `${pt.ratePeriodName} ($${pt.energyRatePerKwh.toFixed(3)}/kWh)`,
        solarKw: Number(pt.solarKw.toFixed(2)),
        loadKw: Number(pt.loadKw.toFixed(2)),
        parasiticLoadKw: Number((pt.parasiticLoadKw ?? 0).toFixed(3)),
        batteryFlowKw: Number(pt.batteryFlowKw.toFixed(2)) as number | null,
        batteryFlowDisplayKw: Number(pt.batteryFlowKw.toFixed(2)),
        batteryDischargeKw: pt.batteryFlowKw < 0 ? Number((-pt.batteryFlowKw).toFixed(2)) : 0,
        batteryChargeKw: pt.batteryFlowKw > 0 ? Number(pt.batteryFlowKw.toFixed(2)) : 0,
        gridImportKw: Number(pt.gridImportKw.toFixed(2)),
        gridExportKw: Number(pt.gridExportKw.toFixed(2)),
        curtailedSolarKw: Number(pt.curtailedSolarKw.toFixed(2)),
        unmetLoadKw: Number(pt.unmetLoadKw.toFixed(2)),
        socPct: Math.round(pt.batterySocPct),
      }
    })
    if (basePoints.length === 0) return basePoints
    const first = basePoints[0]
    const last = basePoints[basePoints.length - 1]
    // Append closing hour 24 (12 AM next day) so continuous lines (load, solar, grid, SoC)
    // wrap seamlessly from 11 PM -> 12 AM across midnight, while keeping batteryFlowKw null
    // so no phantom 25th bar overhangs past 12 AM.
    return [
      ...basePoints,
      {
        ...first,
        hourNum: 24,
        hour: `${first.hour} (next day)`,
        batteryFlowKw: null,
        socPct: useStormSeries ? last.socPct : first.socPct,
      },
    ]
  }, [hourlySeries, isOffGrid, useStormSeries])

  const rateBands = useMemo(() => {
    if (isOffGrid || hourlySeries.length === 0) return []

    const formatRate = (rate: number) => {
      const fixed3 = rate.toFixed(3)
      return fixed3.endsWith('0') ? `$${rate.toFixed(2)}` : `$${fixed3}`
    }

    const hasWindowedDemand = Boolean(
      activePlan.demandCharge &&
        (activePlan.demandCharge.seasonalOverrides?.some((o) => o.windows && o.windows.length > 0) ||
          !(activePlan.demandCharge.startHour === 0 && activePlan.demandCharge.endHour === 24)),
    )

    type BandKind = 'peak' | 'mid-peak' | 'off-peak' | 'flat'
    const classifyHour = (pt: (typeof hourlySeries)[number]): {
      key: string
      kind: BandKind
      rate: number
      isDemand: boolean
      isSuperOffPeak: boolean
    } => {
      const isWindowedDemandHour = hasWindowedDemand && pt.isDemandWindow
      const isSuperOffPeak = /super/i.test(pt.ratePeriodName)
      if (pt.rateTier === 'on-peak' || isWindowedDemandHour) {
        return {
          key: `peak|${pt.rateTier}|${pt.energyRatePerKwh}|${isWindowedDemandHour}`,
          kind: 'peak',
          rate: pt.energyRatePerKwh,
          isDemand: isWindowedDemandHour,
          isSuperOffPeak: false,
        }
      }
      if (pt.rateTier === 'mid-peak') {
        return {
          key: `mid|${pt.energyRatePerKwh}`,
          kind: 'mid-peak',
          rate: pt.energyRatePerKwh,
          isDemand: false,
          isSuperOffPeak: false,
        }
      }
      if (pt.rateTier === 'off-peak' || hasWindowedDemand) {
        return {
          key: `off|${pt.energyRatePerKwh}|${isSuperOffPeak ? 's' : ''}`,
          kind: 'off-peak',
          rate: pt.energyRatePerKwh,
          isDemand: false,
          isSuperOffPeak,
        }
      }
      return {
        key: `flat|${pt.energyRatePerKwh}`,
        kind: 'flat',
        rate: pt.energyRatePerKwh,
        isDemand: false,
        isSuperOffPeak: false,
      }
    }

    const bands: Array<{
      x1: number
      x2: number
      label: string
      fill: string
      fillOpacity: number
      labelFill: string
    }> = []

    let runStart = 0
    let current = classifyHour(hourlySeries[0])

    const pushRun = (startIdx: number, endIdx: number, meta: ReturnType<typeof classifyHour>) => {
      const spanHours = endIdx - startIdx + 1
      const x1 = startIdx
      const x2 = Math.min(hourlySeries.length, endIdx + 1)
      const rateStr = formatRate(meta.rate)
      const isAllDay = startIdx === 0 && endIdx === hourlySeries.length - 1

      let label = ''
      if (meta.kind === 'peak') {
        if (meta.isDemand && activePlan.demandCharge) {
          const dRate = `$${getDemandRateForMonth(activePlan.demandCharge, simMonth).toFixed(2)}/kW`
          if (hourlySeries[startIdx].rateTier === 'on-peak') {
            label = spanHours >= 6 ? `On-Peak (${rateStr}) + ${dRate}` : `On-Peak + ${dRate}`
          } else {
            label = spanHours >= 6 ? `Peak Demand (${dRate} · ${rateStr})` : `Peak (${dRate})`
          }
        } else {
          label = spanHours >= 4 ? `On-Peak (${rateStr}/kWh)` : `On-Peak (${rateStr})`
        }
      } else if (meta.kind === 'mid-peak') {
        label = spanHours >= 4 ? `Mid-Peak (${rateStr}/kWh)` : `Mid-Peak (${rateStr})`
      } else if (meta.kind === 'off-peak') {
        const offTitle = meta.isSuperOffPeak ? 'Super Off-Peak' : 'Off-Peak'
        if (isAllDay) {
          label = `${offTitle} All Day (${rateStr}/kWh)`
        } else if (spanHours >= 5) {
          label = `${offTitle} (${rateStr}/kWh)`
        } else if (spanHours >= 3) {
          label = offTitle
        } else {
          // Very narrow trailing 1–2 hr Off-Peak strip: keep shading without colliding text
          label = ''
        }
      } else {
        label = isAllDay
          ? `Flat Rate (${rateStr}/kWh)`
          : spanHours >= 4
            ? `Flat (${rateStr}/kWh)`
            : ''
      }

      const fill =
        meta.kind === 'peak'
          ? '#9F2323'
          : meta.kind === 'mid-peak'
            ? '#B45309'
            : meta.kind === 'off-peak'
              ? '#1B5E3A'
              : '#5A5F5A'
      const fillOpacity =
        meta.kind === 'peak' ? 0.1 : meta.kind === 'mid-peak' ? 0.08 : 0.055
      const labelFill =
        meta.kind === 'peak'
          ? '#9F2323'
          : meta.kind === 'mid-peak'
            ? '#B45309'
            : meta.kind === 'off-peak'
              ? '#1B5E3A'
              : '#5A5F5A'

      bands.push({ x1, x2, label, fill, fillOpacity, labelFill })
    }

    for (let h = 1; h < hourlySeries.length; h++) {
      const next = classifyHour(hourlySeries[h])
      if (next.key !== current.key) {
        pushRun(runStart, h - 1, current)
        runStart = h
        current = next
      }
    }
    pushRun(runStart, hourlySeries.length - 1, current)

    return bands
  }, [activePlan, hourlySeries, isOffGrid, simMonth])

  // Live Estimated Net Cost & 25-Year Financial Roundup for the ACTIVE simulated configuration
  const activeCostBreakdown = useMemo(() => {
    const solarGrossUsd = Math.round(
      activeEval.panelCount * panelSpec.wattageW * panelSpec.installedCostPerWatt,
    )
    const { grossUsd, netUsd, batteryGrossUsd } = estimateSystemCosts({
      panelCount: activeEval.panelCount,
      panelSpec,
      batteryUnits: activeEval.batteryUnits,
      batterySpec,
      taxCreditPct,
      solarFlatRebateUsd,
      batteryFlatRebateUsd,
    })
    const pctCreditUsd = Math.round(
      grossUsd * (Math.max(0, Math.min(MAX_TAX_CREDIT_PCT, taxCreditPct)) / 100),
    )
    const appliedSolarFlatUsd = activeEval.panelCount > 0 ? Math.max(0, solarFlatRebateUsd) : 0
    const appliedBatteryFlatUsd = activeEval.batteryUnits > 0 ? Math.max(0, batteryFlatRebateUsd) : 0
    const totalIncentivesUsd = Math.max(0, grossUsd - netUsd)

    return {
      solarGrossUsd,
      batteryGrossUsd,
      grossUsd,
      pctCreditUsd,
      appliedSolarFlatUsd,
      appliedBatteryFlatUsd,
      totalIncentivesUsd,
      netUsd,
    }
  }, [
    activeEval.panelCount,
    activeEval.batteryUnits,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
  ])

  const financialAnalysis = useMemo(() => {
    const activeSolarOnlyBestBill =
      recommendation.evaluations.solarOnlyByPlan.length > 0
        ? Math.min(...recommendation.evaluations.solarOnlyByPlan.map((e) => e.annualTotalBillUsd))
        : recommendation.solarOnlyBestPlanBillUsd
    const solarOnlySavingsUsd = Math.max(
      0,
      recommendation.baselineCurrentPlanBillUsd - activeSolarOnlyBestBill,
    )
    const activeVppUsd =
      !isOffGrid && activeEval.batteryUnits > 0
        ? activeEval.batteryUnits * Math.max(0, annualBatteryVppCreditUsd)
        : 0
    return buildCashVsLoanFinancialAnalysis({
      solarOnlyAnnualSavingsUsd: solarOnlySavingsUsd,
      totalAnnualSavingsUsd: recommendation.annualSavingsVsCurrentUsd,
      annualSolarKwh: activeEval.annualSolarKwh,
      annualLoadKwh: activeEval.annualLoadKwh,
      annualTrueUpCreditUsd: activeEval.annualTrueUpCreditUsd,
      annualVppCreditUsd: activeVppUsd,
      grossUpfrontCostUsd: activeCostBreakdown.grossUsd,
      netUpfrontCostUsd: activeCostBreakdown.netUsd,
      batteryGrossUsd: activeCostBreakdown.batteryGrossUsd,
      panelSpec,
      batterySpec,
      batteryUnits: activeEval.batteryUnits,
      utilityInflationPct: utilityEscalationPct,
      financing: financingOptions,
    })
  }, [
    recommendation.evaluations.solarOnlyByPlan,
    recommendation.solarOnlyBestPlanBillUsd,
    recommendation.baselineCurrentPlanBillUsd,
    recommendation.annualSavingsVsCurrentUsd,
    activeEval.annualSolarKwh,
    activeEval.annualLoadKwh,
    activeEval.annualTrueUpCreditUsd,
    activeEval.batteryUnits,
    activeCostBreakdown.grossUsd,
    activeCostBreakdown.netUsd,
    activeCostBreakdown.batteryGrossUsd,
    panelSpec,
    batterySpec,
    annualBatteryVppCreditUsd,
    utilityEscalationPct,
    financingOptions,
    isOffGrid,
  ])
  const activeCashflow = financialAnalysis.cash
  const activeIsLoan = financingOptions.mode === 'loan'

  const netMeteringStats = useMemo(() => {
    const peakBankKwh = activeEval.months.reduce((m, x) => Math.max(m, x.endingBankKwh), 0)
    const peakBankUsd = activeEval.months.reduce((m, x) => Math.max(m, x.endingBankUsd), 0)
    const annualRolloverAppliedUsd = activeEval.months.reduce(
      (s, x) => s + x.rolloverCreditAppliedUsd,
      0,
    )
    const effectiveNetBilling =
      isNetBilling || activePlan.netMetering.mode === 'avoided-cost-instant'
    const modeLabel = effectiveNetBilling
      ? 'Net Billing (Instant Avoided-Cost / NEM 3.0)'
      : activePlan.netMetering.mode === 'dollar-bank'
        ? 'TOU Dollar Credit Bank'
        : activePlan.netMetering.mode === 'separate-tou-banks'
          ? 'Separate TOU kWh Banks'
          : '1:1 kWh Rollover Bank'
    return {
      peakBankKwh,
      peakBankUsd,
      annualRolloverAppliedUsd,
      modeLabel,
      effectiveNetBilling,
      trueUpMonthName: MONTH_NAMES[activePlan.netMetering.trueUpMonth] ?? 'Dec',
      usesDollarBank:
        effectiveNetBilling || activePlan.netMetering.mode === 'dollar-bank',
    }
  }, [activeEval.months, activePlan.netMetering, isNetBilling])

  const currentEffectiveUtilityRate =
    activeEval.annualLoadKwh > 0
      ? recommendation.baselineCurrentPlanBillUsd / activeEval.annualLoadKwh
      : 0
  const billReductionPct =
    recommendation.baselineCurrentPlanBillUsd > 0
      ? Math.round(
          (recommendation.annualSavingsVsCurrentUsd / recommendation.baselineCurrentPlanBillUsd) *
            100,
        )
      : 0

  const hasCurtailedMonths = activeEval.annualCurtailedSolarKwh > 0
  const monthlyChartData = useMemo(
    () =>
      activeEval.months.map((m) => ({
        month: m.monthName,
        solarKwh: m.solarGenerationKwh,
        curtailedKwh: m.curtailedSolarKwh,
        loadKwh: m.homeLoadKwh,
        cloudPct: m.cloudCoverPct,
        billUsd: m.totalBillUsd,
      })),
    [activeEval],
  )

  const activePowerLimits = getEffectiveBatteryPowerLimits(batterySpec, activeEval.batteryUnits)
  const maxPanelsByInverter = Number.isFinite(activePowerLimits.maxSolarDcKw)
    ? Math.floor((activePowerLimits.maxSolarDcKw * 1000) / panelSpec.wattageW)
    : totalRoofCapacityPanels
  const maxPanelsSlider = Math.max(
    1,
    Math.min(totalRoofCapacityPanels, maxPanelsByInverter),
  )

  const { solarOnlyOption, solarPlusBatteryOption } = recommendation
  const extraBatterySavings = Math.round(
    solarOnlyOption.annualBillUsd - solarPlusBatteryOption.annualBillUsd,
  )

  const batteryButtonOptions = isOffGrid
    ? Array.from(
        { length: Math.max(batterySpec.maxUnits, OFF_GRID_MAX_BATTERY_UNITS) },
        (_, i) => i + 1,
      )
    : Array.from({ length: batterySpec.maxUnits + 1 }, (_, i) => i)

  const offGridGenAnnualUsd = Math.round(
    activeEval.annualUnmetLoadKwh * OFF_GRID_GENERATOR_COST_PER_KWH,
  )
  const offGridGen25YrUsd = offGridGenAnnualUsd * 25
  const offGrid25YrTcoUsd =
    activeCostBreakdown.netUsd + activeCashflow.batteryReplacementCostUsd + offGridGen25YrUsd

  return (
    <div className="space-y-6">
      {/* 1. Honest Suitability Verdict */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono-num uppercase tracking-wider text-[#5A5F5A]">
              Roof Solar Fitness:{' '}
              <strong className="text-[#171917]">{recommendation.overallFitnessScore}/100</strong>
            </span>
            {isZeroExport && (
              <span className="px-2 py-0.5 rounded bg-[#FEF7EC] border border-[#B45309]/30 text-[#92400E] text-[10px] font-mono-num font-semibold uppercase tracking-wider">
                <GlossaryTerm id="zero-export">Zero-Export Mode</GlossaryTerm>
              </span>
            )}
            {isOffGrid && (
              <span className="px-2 py-0.5 rounded bg-[#171917] text-[#F5F3EE] text-[10px] font-mono-num font-semibold uppercase tracking-wider">
                <GlossaryTerm id="off-grid" inverse>
                  Off-Grid Standalone
                </GlossaryTerm>
              </span>
            )}
            {activeEval.weatherModel === 'hourly-tmy-8760' && (
              <span className="px-2 py-0.5 rounded bg-[#EEF6F0] border border-[#1B5E3A]/25 text-[#1B5E3A] text-[10px] font-mono-num font-semibold uppercase tracking-wider">
                8,760-hr <GlossaryTerm id="tmy">TMY</GlossaryTerm>
              </span>
            )}
            {(activeEval.annualSnowLossPct ?? 0) >= 0.5 && (
              <span
                title="Estimated annual solar yield lost to winter roof snow cover based on local snowfall, ambient temperature, solar melt drive, and roof pitch"
                className="px-2 py-0.5 rounded bg-[#F5F3EE] border border-[#D9D4C9] text-[#5A5F5A] text-[10px] font-mono-num font-medium"
              >
                Snow loss: -{activeEval.annualSnowLossPct?.toFixed(1)}%
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {isCustomOverride && (
              <button
                type="button"
                onClick={onResetOverrides}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#C45514] hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset to auto-sized recommendation
              </button>
            )}
            <button
              type="button"
              onClick={onPrintSummary}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#171917] bg-[#171917] hover:bg-[#2F3437] text-[#F5F3EE] text-xs font-medium transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / Save PDF Summary
            </button>
          </div>
        </div>

        <h3 className="text-xl sm:text-2xl font-semibold text-[#171917] tracking-tight">
          {recommendation.verdictTitle}
        </h3>
        <p className="text-sm text-[#5A5F5A] leading-relaxed max-w-3xl sm:min-h-[3.75rem]">
          {recommendation.verdictSummary}
        </p>

        {recommendation.honestInsights.length > 0 && (
          <div className="rounded border border-[#E6E2D8] bg-[#FAF9F6] px-4 py-3 sm:min-h-[196px]">
            <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] mb-2">
              Key Findings &amp; Notes ({recommendation.honestInsights.length})
            </div>
            <ul className="space-y-2">
              {recommendation.honestInsights.map((insight, idx) => (
                <li
                  key={idx}
                  className="text-xs text-[#171917] leading-relaxed pl-3.5 relative before:content-['—'] before:absolute before:left-0 before:text-[#868B84]"
                >
                  {insight}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* 2. Dual Side-by-Side Assessment */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <OptionComparisonCard
          option={solarOnlyOption}
          gridMode={gridMode}
          subtitle={
            isOffGrid
              ? `Option A · Generator-Assisted (${solarOnlyOption.batteryUnits}× Battery)`
              : 'Option A · Solar Only'
          }
          baselineBillUsd={recommendation.baselineCurrentPlanBillUsd}
          taxCreditPct={taxCreditPct}
          flatRebateUsd={
            (solarOnlyOption.panelCount > 0 ? solarFlatRebateUsd : 0) +
            (solarOnlyOption.batteryUnits > 0 ? batteryFlatRebateUsd : 0)
          }
          lifecycleNote={`${panelSpec.annualDegradationPct}%/yr PV deg`}
          isRecommended={recommendation.autoRecommendedOption === 'solar-only'}
          isActiveInSim={
            activeEval.batteryUnits === solarOnlyOption.batteryUnits &&
            activeEval.panelCount === solarOnlyOption.panelCount &&
            (isOffGrid || activeEval.ratePlanId === solarOnlyOption.ratePlanId)
          }
          extraNote={
            isOffGrid
              ? `Leaner battery bank (${solarOnlyOption.batteryCapacityKwh} kWh)${
                  solarPlusBatteryOption.estimatedNetCostUsd > solarOnlyOption.estimatedNetCostUsd
                    ? ` saving ~$${(
                        solarPlusBatteryOption.estimatedNetCostUsd -
                        solarOnlyOption.estimatedNetCostUsd
                      ).toLocaleString()} upfront vs. High-Autonomy`
                    : ''
                }, relying on a backup propane/gas generator during deep winter mornings and multi-day cloudy storms.`
              : isZeroExport
                ? `Under Zero-Export, excess midday solar (~${solarOnlyOption.evaluation.annualCurtailedSolarKwh.toLocaleString()} kWh/yr) is curtailed because grid export is disabled.`
                : isNetBilling
                  ? `Under Net Billing (NEM 3.0), midday grid exports earn low wholesale avoided-cost credits (~$${activePlan.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh) rather than 1:1 retail rollover.`
                  : 'Lowest upfront cost and typically shortest payback when grid outages are rare. Remaining peak demand or evening TOU charges remain exposed to utility rates.'
          }
          onInspect={() => {
            if (recommendation.autoRecommendedOption === 'solar-only') {
              onResetOverrides()
            } else {
              onOverridePanels(solarOnlyOption.panelCount)
              onOverrideBatteries(solarOnlyOption.batteryUnits)
              onOverrideRatePlan(isOffGrid ? null : solarOnlyOption.ratePlanId)
            }
          }}
        />

        <OptionComparisonCard
          option={solarPlusBatteryOption}
          gridMode={gridMode}
          subtitle={
            isOffGrid
              ? `Option B · High-Autonomy (${solarPlusBatteryOption.batteryUnits}× Battery)`
              : `Option B · Solar + Sized Battery (${solarPlusBatteryOption.batteryUnits} module${
                  solarPlusBatteryOption.batteryUnits > 1 ? 's' : ''
                })`
          }
          baselineBillUsd={recommendation.baselineCurrentPlanBillUsd}
          taxCreditPct={taxCreditPct}
          flatRebateUsd={
            (solarPlusBatteryOption.panelCount > 0 ? solarFlatRebateUsd : 0) +
            (solarPlusBatteryOption.batteryUnits > 0 ? batteryFlatRebateUsd : 0)
          }
          lifecycleNote={
            batterySpec.expectedLifespanYears < 25
              ? `${panelSpec.annualDegradationPct}%/yr deg, Yr-${batterySpec.expectedLifespanYears} bat swap`
              : `${panelSpec.annualDegradationPct}%/yr deg`
          }
          isRecommended={recommendation.autoRecommendedOption === 'solar-plus-battery'}
          isActiveInSim={
            activeEval.batteryUnits === solarPlusBatteryOption.batteryUnits &&
            activeEval.panelCount === solarPlusBatteryOption.panelCount &&
            (isOffGrid || activeEval.ratePlanId === solarPlusBatteryOption.ratePlanId)
          }
          extraNote={
            isOffGrid
              ? `Expanded winter solar + ${solarPlusBatteryOption.batteryCapacityKwh} kWh battery bank designed to carry multi-day storms with minimal backup generator runtime.`
              : isZeroExport
                ? `Captures midday surplus that would otherwise be curtailed and pre-charges during cheap off-peak TOU hours (${
                    extraBatterySavings > 0
                      ? `saves ~$${extraBatterySavings.toLocaleString()}/yr vs. solar-only`
                      : 'maximizes self-consumption & backup'
                  }).`
                : isNetBilling
                  ? `Stores midday solar that would otherwise export at low avoided-cost rates (~$${activePlan.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh) and discharges during expensive evening hours (${
                      extraBatterySavings > 0
                        ? `saves ~$${extraBatterySavings.toLocaleString()}/yr vs. solar-only`
                        : 'maximizes self-consumption & backup'
                    }).`
                  : `Sized for your household load profile (${solarPlusBatteryOption.batteryCapacityKwh} kWh total storage). ${
                    extraBatterySavings > 0
                      ? `Saves an extra ~$${extraBatterySavings.toLocaleString()}/yr vs. solar-only by shifting energy out of peak periods / shaving demand charges.`
                      : 'Provides whole-home outage protection and evening self-consumption.'
                  }`
          }
          onInspect={() => {
            if (recommendation.autoRecommendedOption === 'solar-plus-battery') {
              onResetOverrides()
            } else {
              onOverridePanels(solarPlusBatteryOption.panelCount)
              onOverrideBatteries(solarPlusBatteryOption.batteryUnits)
              onOverrideRatePlan(isOffGrid ? null : solarPlusBatteryOption.ratePlanId)
            }
          }}
        />
      </div>

      {/* 3. Interactive Sizing Controls */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Fine-Tune System Size &amp; Mode in Simulation
            </h4>
            <div className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-[11px]">
              {(
                [
                  { id: 'grid-tied', label: 'Grid-Tied' },
                  { id: 'net-billing', label: 'Net Billing' },
                  { id: 'zero-export', label: 'Zero-Export' },
                  { id: 'off-grid', label: 'Off-Grid' },
                ] as const
              ).map((modeOpt) => (
                <button
                  key={modeOpt.id}
                  type="button"
                  onClick={() => onChangeGridMode(modeOpt.id)}
                  className={`px-2 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                    gridMode === modeOpt.id
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  {modeOpt.label}
                </button>
              ))}
            </div>
          </div>
          <span className="text-xs font-mono-num text-[#5A5F5A]">
            Currently simulating:{' '}
            <strong className="text-[#171917]">
              {activeEval.systemSizeKw} kW + {activeEval.batteryUnits}× battery (
              {activeEval.batteryCapacityKwh} kWh){' '}
              {isOffGrid ? '· Off-Grid' : `on ${activeEval.ratePlanCode}`}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#5A5F5A]">Solar panels ({panelSpec.wattageW}W)</span>
              <span className="font-mono-num font-semibold text-[#171917]">
                {recommendation.recommendedPanelCount} ({recommendation.recommendedSystemKw} kW)
              </span>
            </div>
            <input
              type="range"
              min={isOffGrid && totalRoofCapacityPanels > 0 ? 1 : 0}
              max={Math.max(0, maxPanelsSlider)}
              step={1}
              disabled={totalRoofCapacityPanels === 0}
              value={recommendation.recommendedPanelCount}
              onChange={(e) => onOverridePanels(Number(e.target.value))}
              className="w-full"
            />
            <div className="flex justify-between text-[10px] font-mono-num text-[#868B84]">
              <span>{isOffGrid && totalRoofCapacityPanels > 0 ? 1 : 0}</span>
              <span>Roof max: {totalRoofCapacityPanels}</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <span className="text-[#5A5F5A]">Battery modules ({batterySpec.usableCapacityKwh} kWh ea)</span>
              <span className="font-mono-num font-semibold text-[#171917]">
                {activeEval.batteryCapacityKwh} kWh
              </span>
            </div>
            <div
              className={
                batteryButtonOptions.length > 5
                  ? 'grid grid-cols-4 sm:grid-cols-8 gap-1'
                  : 'grid gap-1'
              }
              style={
                batteryButtonOptions.length > 5
                  ? undefined
                  : { gridTemplateColumns: `repeat(${batteryButtonOptions.length}, minmax(0, 1fr))` }
              }
            >
              {batteryButtonOptions.map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => onOverrideBatteries(u)}
                  className={`py-1.5 rounded text-xs font-mono-num border transition-colors cursor-pointer ${
                    recommendation.recommendedBatteryUnits === u
                      ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                      : 'bg-[#FAF9F6] text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                  }`}
                >
                  {u === 0 ? '0' : `${u}×`}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs text-[#5A5F5A]">Simulated utility rate plan</label>
            {isOffGrid ? (
              <div className="w-full rounded border border-[#D9D4C9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-medium text-[#5A5F5A]">
                Standalone Off-Grid (No Utility)
              </div>
            ) : (
              <select
                value={activeEval.ratePlanId}
                onChange={(e) => onOverrideRatePlan(e.target.value)}
                className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-1.5 text-xs font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
              >
                {ratePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} — {p.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      </div>

      {/* 3b. Live Estimated Net Cost Breakdown (Updates with Fine-Tuning Controls) */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Estimated Net Cost — Active Simulation
            </h4>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Updates live as you adjust panel count, battery modules, equipment specs, or incentives.
            </p>
          </div>
          <span
            className={`px-2 py-0.5 rounded text-[10px] font-mono-num uppercase ${
              isCustomOverride
                ? 'bg-[#C45514]/12 text-[#C45514] font-semibold'
                : 'bg-[#FAF9F6] border border-[#D9D4C9] text-[#5A5F5A]'
            }`}
          >
            {isCustomOverride ? 'Custom Simulation' : 'Auto-Sized'}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div className="lg:col-span-8 rounded border border-[#E6E2D8] bg-[#FAF9F6] p-4 space-y-2 text-xs font-mono-num">
            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-[#5A5F5A]">
                Solar Array ({activeEval.panelCount} × {panelSpec.wattageW}W ={' '}
                {activeEval.systemSizeKw} kW @ ${panelSpec.installedCostPerWatt.toFixed(2)}/W)
              </span>
              <span className="font-medium text-[#171917]">
                ${activeCostBreakdown.solarGrossUsd.toLocaleString()}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-[#5A5F5A]">
                Battery Storage (
                {activeEval.batteryUnits > 0
                  ? `${activeEval.batteryUnits}× module · ${activeEval.batteryCapacityKwh} kWh · ${
                      batterySpec.expansionArchitecture === 'stacked-inverters'
                        ? 'stacked inverters'
                        : 'DC expansion'
                    }`
                  : 'none — solar only'}
                )
              </span>
              <span className="font-medium text-[#171917]">
                ${activeCostBreakdown.batteryGrossUsd.toLocaleString()}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E2DDD2]">
              <span className="font-sans font-semibold text-[#171917]">Gross System Cost</span>
              <span className="font-semibold text-[#171917]">
                ${activeCostBreakdown.grossUsd.toLocaleString()}
              </span>
            </div>

            {activeCostBreakdown.pctCreditUsd > 0 && (
              <div className="flex items-center justify-between gap-2 text-[#1B5E3A]">
                <span className="font-sans">Percentage Credit ({taxCreditPct}%)</span>
                <span>-${activeCostBreakdown.pctCreditUsd.toLocaleString()}</span>
              </div>
            )}

            {activeCostBreakdown.appliedSolarFlatUsd > 0 && (
              <div className="flex items-center justify-between gap-2 text-[#1B5E3A]">
                <span className="font-sans">Flat Solar Panel Credit / Rebate</span>
                <span>-${activeCostBreakdown.appliedSolarFlatUsd.toLocaleString()}</span>
              </div>
            )}

            {activeCostBreakdown.appliedBatteryFlatUsd > 0 && (
              <div className="flex items-center justify-between gap-2 text-[#1B5E3A]">
                <span className="font-sans">Flat Battery Storage Credit / Rebate</span>
                <span>-${activeCostBreakdown.appliedBatteryFlatUsd.toLocaleString()}</span>
              </div>
            )}

            {activeCostBreakdown.totalIncentivesUsd === 0 && (
              <div className="flex items-center justify-between gap-2 text-[#868B84]">
                <span className="font-sans">Incentives &amp; Rebates</span>
                <span>$0</span>
              </div>
            )}
          </div>

          <div className="lg:col-span-4 rounded border border-[#171917] bg-[#171917] text-[#F5F3EE] p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#C8C3B8]">
                Estimated Net Out-of-Pocket
              </div>
              <div className="text-2xl sm:text-3xl font-mono-num font-semibold tracking-tight mt-1">
                ${activeCostBreakdown.netUsd.toLocaleString()}
              </div>
              {activeCostBreakdown.totalIncentivesUsd > 0 && (
                <div className="text-[11px] font-mono-num text-[#7EE2A8] mt-1">
                  Saves ${activeCostBreakdown.totalIncentivesUsd.toLocaleString()} in upfront credits
                </div>
              )}
            </div>

            <div className="pt-2.5 border-t border-[#2E322E] text-[11px] font-mono-num text-[#C8C3B8] space-y-1">
              {activeEval.systemSizeKw > 0 && (
                <div className="flex justify-between">
                  <span>Effective net $/W</span>
                  <span className="text-[#F5F3EE]">
                    ${(activeCostBreakdown.netUsd / (activeEval.systemSizeKw * 1000)).toFixed(2)}/W
                  </span>
                </div>
              )}
              {activeCashflow.batteryReplacementCostUsd > 0 && activeCashflow.replacementYear && (
                <div className="flex justify-between">
                  <span>Est. Yr-{activeCashflow.replacementYear} battery swap</span>
                  <span className="text-[#F5F3EE]">
                    +${activeCashflow.batteryReplacementCostUsd.toLocaleString()}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 3c. Financial Roundup & 25-Year Breakeven Curve (or Off-Grid Autonomy Roundup) */}
      {isOffGrid ? (
        <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-5">
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
            <div className="min-w-0">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
                Off-Grid Autonomy &amp; 25-Year Lifecycle Roundup
              </h4>
              <p className="text-xs text-[#5A5F5A] mt-0.5">
                Standalone off-grid reliability modeled across clear days and consecutive 2-day cloudy winter storms, with backup propane/gas generator fuel benchmarked at{' '}
                <strong className="text-[#171917]">${OFF_GRID_GENERATOR_COST_PER_KWH.toFixed(2)}/kWh</strong>.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded bg-[#171917] text-[#F5F3EE] text-[11px] font-mono-num shrink-0">
              $0/yr Utility Bill
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono-num">
            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">
                <GlossaryTerm id="autonomy">Annual Autonomy</GlossaryTerm>
              </div>
              <div
                className={`text-lg font-semibold mt-0.5 ${
                  activeEval.autonomyPct >= 95
                    ? 'text-[#1B5E3A]'
                    : activeEval.autonomyPct >= 85
                      ? 'text-[#171917]'
                      : 'text-[#B45309]'
                }`}
              >
                {activeEval.autonomyPct}%
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                of {activeEval.annualLoadKwh.toLocaleString()} kWh/yr load
              </div>
            </div>

            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">Worst Month Autonomy</div>
              <div
                className={`text-lg font-semibold mt-0.5 ${
                  activeEval.worstMonthAutonomyPct >= 85
                    ? 'text-[#1B5E3A]'
                    : activeEval.worstMonthAutonomyPct >= 70
                      ? 'text-[#B45309]'
                      : 'text-[#9F2323]'
                }`}
              >
                {activeEval.worstMonthAutonomyPct}%
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                {activeEval.worstMonthName} (2-day storm)
              </div>
            </div>

            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">Winter Storage</div>
              <div className="text-lg font-semibold text-[#171917] mt-0.5">
                {activeEval.winterDaysOfAutonomy} days
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                {activeEval.batteryCapacityKwh} kWh usable bank
              </div>
            </div>

            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">Backup Generator</div>
              <div className="text-lg font-semibold text-[#9F2323] mt-0.5">
                {activeEval.annualUnmetLoadKwh.toLocaleString()} kWh
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                ~${offGridGenAnnualUsd.toLocaleString()}/yr fuel &amp; wear
              </div>
            </div>

            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">25-Yr Lifecycle Cost</div>
              <div className="text-lg font-semibold text-[#171917] mt-0.5">
                ${offGrid25YrTcoUsd.toLocaleString()}
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                Net + swap + 25y gen
              </div>
            </div>

            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
              <div className="text-[10px] font-sans text-[#5A5F5A]">
                <GlossaryTerm id="curtailment">Curtailed Solar</GlossaryTerm>
              </div>
              <div className="text-lg font-semibold text-[#B45309] mt-0.5">
                {activeEval.annualCurtailedSolarKwh.toLocaleString()} kWh
              </div>
              <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                Excess summer PV surplus
              </div>
            </div>
          </div>

          <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] px-4 py-3 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs font-mono-num">
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">Net Upfront System</div>
              <div className="font-semibold text-[#171917] mt-0.5">
                ${activeCostBreakdown.netUsd.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">
                Est. Mid-Life Battery Swap
              </div>
              <div className="font-semibold text-[#171917] mt-0.5">
                {activeCashflow.batteryReplacementCostUsd > 0 && activeCashflow.replacementYear
                  ? `$${activeCashflow.batteryReplacementCostUsd.toLocaleString()} (Yr ${activeCashflow.replacementYear})`
                  : '$0 within 25 yrs'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">25-Yr Backup Generator Fuel</div>
              <div className="font-semibold text-[#9F2323] mt-0.5">
                ${offGridGen25YrUsd.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">Effective 25-Yr Energy Cost</div>
              <div className="font-semibold text-[#171917] mt-0.5">
                {activeEval.annualLoadKwh > 0
                  ? `${((offGrid25YrTcoUsd / (activeEval.annualLoadKwh * 25)) * 100).toFixed(1)}¢/kWh`
                  : 'N/A'}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-5">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div className="min-w-0">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Financial Roundup &amp; Breakeven Analysis — {activeEval.ratePlanCode}
            </h4>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              25-year projection for your active simulation incorporating{' '}
              <strong className="text-[#171917]">{utilityEscalationPct.toFixed(1)}%/yr</strong>{' '}
              utility rate escalation, {panelSpec.annualDegradationPct}%/yr{' '}
              <GlossaryTerm id="degradation">solar degradation</GlossaryTerm>
              {activeEval.batteryUnits > 0 ? (
                <>
                  , {batterySpec.annualDegradationPct}%/yr{' '}
                  <GlossaryTerm id="degradation">battery fade</GlossaryTerm>
                  {batterySpec.expectedLifespanYears < 25
                    ? `, Year-${batterySpec.expectedLifespanYears} battery pack replacement`
                    : ''}
                  {annualBatteryVppCreditUsd > 0 ? (
                    <>
                      , and $
                      {(activeEval.batteryUnits * annualBatteryVppCreditUsd).toLocaleString()}/yr{' '}
                      <GlossaryTerm id="vpp">VPP</GlossaryTerm> grid credit
                    </>
                  ) : null}
                </>
              ) : null}
              .
            </p>
          </div>

          <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] px-3 py-2.5 shrink-0 md:w-72 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1">
                <span className="font-medium text-[#5A5F5A]">Utility rate escalation</span>
                <InfoTooltip
                  align="right"
                  label="How utility rate escalation affects 25-year financials"
                  text="Assumed annual percentage increase in utility electricity rates over the next 25 years. US historical averages are ~2.5%–3.5%/yr; test 0%–2% for conservative estimates or 4%–6% for higher utility inflation."
                />
              </div>
              <span className="font-mono-num font-semibold text-[#171917]">
                {utilityEscalationPct.toFixed(1)}%/yr
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={8}
              step={0.5}
              value={utilityEscalationPct}
              onChange={(e) => onChangeUtilityEscalationPct(Number(e.target.value))}
              className="w-full"
            />
            <div className="flex items-center justify-between gap-1">
              {[0, 2.5, 4, 6].map((preset) => {
                const active = Math.abs(utilityEscalationPct - preset) < 0.01
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => onChangeUtilityEscalationPct(preset)}
                    className={`flex-1 py-0.5 rounded text-[10px] font-mono-num border cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                        : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917] hover:text-[#171917]'
                    }`}
                  >
                    {preset}%
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Financing Mode Switcher + Opportunity Cost Controls */}
        <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-4 space-y-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded border border-[#C8C3B8] bg-white p-0.5 text-xs">
                {(
                  [
                    { id: 'cash', label: 'Cash Purchase' },
                    { id: 'loan', label: 'Solar Loan' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      updateFinancing({ mode: opt.id })
                      if (opt.id === 'loan') setShowLoanEditor(true)
                    }}
                    className={`px-3 py-1.5 rounded font-medium cursor-pointer transition-colors ${
                      financingOptions.mode === opt.id
                        ? 'bg-[#171917] text-[#F5F3EE]'
                        : 'text-[#5A5F5A] hover:text-[#171917]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setShowLoanEditor((v) => !v)}
                className="text-xs font-medium text-[#171917] underline hover:text-[#C45514] cursor-pointer"
              >
                {showLoanEditor ? 'Hide loan terms' : 'Edit loan terms'}
              </button>
              <span className="text-[11px] font-mono-num text-[#5A5F5A]">
                ({financingOptions.loanAprPct}% <GlossaryTerm id="apr">APR</GlossaryTerm> ·{' '}
                {financingOptions.loanTermYears} yr
                {financingOptions.dealerFeePct > 0 ? (
                  <>
                    {' '}
                    · {financingOptions.dealerFeePct}%{' '}
                    <GlossaryTerm id="dealer-fee">dealer fee</GlossaryTerm>
                  </>
                ) : (
                  ' · 0% fee'
                )}
                )
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center gap-1">
                <span className="font-medium text-[#5A5F5A]">Alternative investment return</span>
                <InfoTooltip
                  align="right"
                  label="How alternative investment return affects NPV and Cash vs Loan"
                  text="After-tax annual return you could earn by investing cash instead of paying upfront (e.g., 4.5% HYSA/bonds or 7%–9% index funds). Used both as the NPV discount rate and to calculate compound interest earned on the cash you keep invested when financing."
                />
              </div>
              <div className="flex items-center gap-1">
                {[0, 4.5, 7, 9].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => updateFinancing({ investmentReturnPct: pct })}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono-num border cursor-pointer ${
                      Math.abs(financingOptions.investmentReturnPct - pct) < 0.05
                        ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                        : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917]'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
                <div className="w-20">
                  <NumericInput
                    value={financingOptions.investmentReturnPct}
                    min={0}
                    max={15}
                    roundDecimals={1}
                    fallback={5}
                    commitMinWhenCleared
                    suffix="%"
                    onCommit={(v) => updateFinancing({ investmentReturnPct: v })}
                    className="w-full rounded border border-[#C8C3B8] bg-white px-2 py-0.5 text-xs font-mono-num font-semibold text-[#171917] focus:outline-none focus:border-[#171917]"
                  />
                </div>
              </div>
            </div>
          </div>

          {showLoanEditor && (
            <div className="pt-3 border-t border-[#E2DDD2] space-y-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-[#5A5F5A] font-medium mr-1">Loan presets:</span>
                {SOLAR_LOAN_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.note}
                    onClick={() =>
                      updateFinancing({
                        loanAprPct: preset.aprPct,
                        loanTermYears: preset.termYears,
                        dealerFeePct: preset.dealerFeePct,
                      })
                    }
                    className="px-2.5 py-1 rounded border border-[#C8C3B8] bg-white hover:border-[#171917] text-[#171917] font-mono-num cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label htmlFor="loan-apr-input" className="text-[11px] font-semibold text-[#5A5F5A]">
                    Loan <GlossaryTerm id="apr">APR</GlossaryTerm> (%)
                  </label>
                  <NumericInput
                    id="loan-apr-input"
                    value={financingOptions.loanAprPct}
                    min={0}
                    max={25}
                    roundDecimals={2}
                    fallback={6.99}
                    commitMinWhenCleared
                    suffix="%"
                    onCommit={(v) => updateFinancing({ loanAprPct: v })}
                    className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs font-mono-num font-medium text-[#171917]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="loan-term-input" className="text-[11px] font-semibold text-[#5A5F5A]">
                    Term (years)
                  </label>
                  <NumericInput
                    id="loan-term-input"
                    value={financingOptions.loanTermYears}
                    min={5}
                    max={30}
                    allowDecimal={false}
                    roundDecimals={0}
                    fallback={15}
                    suffix="yrs"
                    onCommit={(v) => updateFinancing({ loanTermYears: v })}
                    className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs font-mono-num font-medium text-[#171917]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="loan-down-input" className="text-[11px] font-semibold text-[#5A5F5A]">
                    Down payment ($)
                  </label>
                  <NumericInput
                    id="loan-down-input"
                    value={financingOptions.downPaymentUsd}
                    min={0}
                    max={Math.max(activeCostBreakdown.grossUsd || 0, 1000000)}
                    allowDecimal={false}
                    roundDecimals={0}
                    fallback={0}
                    commitMinWhenCleared
                    prefix="$"
                    onCommit={(v) => updateFinancing({ downPaymentUsd: v })}
                    className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs font-mono-num font-medium text-[#171917]"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-1">
                    <label htmlFor="loan-dealer-fee-input" className="text-[11px] font-semibold text-[#5A5F5A]">
                      <GlossaryTerm id="dealer-fee">Dealer fee</GlossaryTerm> (%)
                    </label>
                    <InfoTooltip
                      align="right"
                      label="How solar loan dealer fees work"
                      text="Many low-APR installer solar loans add a 15%–30% origination/dealer fee directly into the financed loan principal. Credit unions and HELOCs typically charge 0%."
                    />
                  </div>
                  <NumericInput
                    id="loan-dealer-fee-input"
                    value={financingOptions.dealerFeePct}
                    min={0}
                    max={35}
                    roundDecimals={1}
                    fallback={0}
                    commitMinWhenCleared
                    suffix="%"
                    onCommit={(v) => updateFinancing({ dealerFeePct: v })}
                    className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs font-mono-num font-medium text-[#171917]"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-[#171917] cursor-pointer">
                <input
                  type="checkbox"
                  checked={financingOptions.applyIncentivesToLoan}
                  onChange={(e) => updateFinancing({ applyIncentivesToLoan: e.target.checked })}
                  className="accent-[#171917]"
                />
                <span>
                  Apply upfront tax credit &amp; rebates ($
                  {activeCostBreakdown.totalIncentivesUsd.toLocaleString()}) toward loan principal at
                  Month 18 (standard solar loan{' '}
                  <GlossaryTerm id="re-amortization">re-amortization</GlossaryTerm>)
                </span>
              </label>
            </div>
          )}
        </div>

        {/* Key Financial Metrics Grid (Reflects Active Cash or Solar Loan Mode) */}
        {(() => {
          const activeBreakeven = activeIsLoan
            ? financialAnalysis.loan.breakevenYears
            : activeCashflow.breakevenYears
          const activeNet25 = activeIsLoan
            ? financialAnalysis.loan.net25YrUsd
            : activeCashflow.net25YrUsd
          const activeNpv = activeIsLoan
            ? financialAnalysis.loan.npvUsd
            : financialAnalysis.cash.npvUsd
          const activeRoi = activeIsLoan ? financialAnalysis.loan.roiPct : activeCashflow.roiPct
          const activeLcoe = activeIsLoan
            ? financialAnalysis.loan.effectiveLcoeUsdPerKwh
            : activeCashflow.effectiveLcoeUsdPerKwh
          return (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 font-mono-num">
              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="text-[10px] font-sans text-[#5A5F5A]">
                  Years to Breakeven ({activeIsLoan ? 'Loan' : 'Cash'})
                </div>
                <div
                  className={`text-lg font-semibold mt-0.5 ${
                    activeBreakeven === null
                      ? 'text-[#9F2323]'
                      : activeBreakeven > 25
                        ? 'text-[#B45309]'
                        : 'text-[#171917]'
                  }`}
                >
                  {activeBreakeven !== null ? `${activeBreakeven} yrs` : 'Never'}
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  <GlossaryTerm id="p10-p90">P90–P10</GlossaryTerm>:{' '}
                  {financialAnalysis.sensitivity.p90.breakevenYears !== null
                    ? `${financialAnalysis.sensitivity.p90.breakevenYears}y`
                    : 'Never'}{' '}
                  to{' '}
                  {financialAnalysis.sensitivity.p10.breakevenYears !== null
                    ? `${financialAnalysis.sensitivity.p10.breakevenYears}y`
                    : 'Never'}
                </div>
              </div>

              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="text-[10px] font-sans text-[#5A5F5A]">
                  {activeIsLoan ? 'Loan Payment vs. Savings' : 'Year-1 Bill Savings'}
                </div>
                <div className="text-lg font-semibold text-[#1B5E3A] mt-0.5">
                  {activeIsLoan
                    ? `$${financialAnalysis.loan.initialMonthlyPaymentUsd.toLocaleString()}/mo`
                    : `$${Math.round(recommendation.annualSavingsVsCurrentUsd).toLocaleString()}/yr`}
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  {activeIsLoan
                    ? `Yr-1 savings ~$${Math.round(recommendation.annualSavingsVsCurrentUsd / 12).toLocaleString()}/mo`
                    : `~$${Math.round(recommendation.annualSavingsVsCurrentUsd / 12).toLocaleString()}/mo (${billReductionPct}% cut)`}
                </div>
              </div>

              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="text-[10px] font-sans text-[#5A5F5A]">
                  25-Yr Net Profit ({activeIsLoan ? 'Loan' : 'Cash'})
                </div>
                <div
                  className={`text-lg font-semibold mt-0.5 ${
                    activeNet25 >= 0 ? 'text-[#1B5E3A]' : 'text-[#9F2323]'
                  }`}
                >
                  {activeNet25 >= 0 ? '+' : '-'}${Math.abs(activeNet25).toLocaleString()}
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  <GlossaryTerm id="p10-p90">P10–P90</GlossaryTerm>:{' '}
                  {financialAnalysis.sensitivity.p10.net25YrUsd >= 0 ? '+' : '-'}$
                  {Math.round(Math.abs(financialAnalysis.sensitivity.p10.net25YrUsd) / 1000)}k to{' '}
                  {financialAnalysis.sensitivity.p90.net25YrUsd >= 0 ? '+' : '-'}$
                  {Math.round(Math.abs(financialAnalysis.sensitivity.p90.net25YrUsd) / 1000)}k
                </div>
              </div>

              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="flex items-center gap-1 text-[10px] font-sans text-[#5A5F5A]">
                  <span>
                    <GlossaryTerm id="npv">NPV</GlossaryTerm> (@{' '}
                    {financingOptions.investmentReturnPct.toFixed(1)}% Return)
                  </span>
                  <InfoTooltip
                    align="center"
                    label="What Net Present Value (NPV) means"
                    text={`Net Present Value translates 25 years of future bill savings and loan payments into today's dollars after accounting for what your money could earn invested at ${financingOptions.investmentReturnPct.toFixed(1)}%/yr instead. Positive (+) means solar beats that investment; $0 ties it; negative (-) means investing elsewhere comes out ahead.`}
                  />
                </div>
                <div
                  className={`text-lg font-semibold mt-0.5 ${
                    activeNpv >= 0 ? 'text-[#1B5E3A]' : 'text-[#9F2323]'
                  }`}
                >
                  {activeNpv >= 0 ? '+' : '-'}${Math.abs(activeNpv).toLocaleString()}
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  {activeIsLoan ? (
                    <>
                      25-yr <GlossaryTerm id="roi">ROI</GlossaryTerm>:{' '}
                      {activeRoi !== null ? `${activeRoi}%` : 'N/A'}
                    </>
                  ) : (
                    <>
                      <GlossaryTerm id="irr">IRR</GlossaryTerm>:{' '}
                      {activeCashflow.irrPct !== null
                        ? `${activeCashflow.irrPct.toFixed(1)}%`
                        : 'N/A'}{' '}
                      · <GlossaryTerm id="roi">ROI</GlossaryTerm> {activeRoi ?? 'N/A'}%
                    </>
                  )}
                </div>
              </div>

              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="text-[10px] font-sans text-[#5A5F5A]">
                  <GlossaryTerm id="lcoe">Effective Solar Cost</GlossaryTerm>
                </div>
                <div className="text-lg font-semibold text-[#171917] mt-0.5">
                  {activeLcoe !== null ? `${(activeLcoe * 100).toFixed(1)}¢` : 'N/A'}
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  vs {(currentEffectiveUtilityRate * 100).toFixed(1)}¢/kWh utility
                </div>
              </div>

              <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-3">
                <div className="text-[10px] font-sans text-[#5A5F5A]">25-Yr Solar Output</div>
                <div className="text-lg font-semibold text-[#C45514] mt-0.5">
                  {Math.round(activeCashflow.cumulative25YrSolarKwh / 1000).toLocaleString()} MWh
                </div>
                <div className="text-[10px] text-[#5A5F5A] mt-0.5">
                  {activeEval.solarOffsetPct}% Yr-1 offset · {activeEval.selfConsumptionPct}% self-used
                </div>
              </div>
            </div>
          )
        })()}

        {/* Side-by-Side Cash vs. Solar Loan + Retained-Cash Investment Interest Comparison */}
        <div className="rounded border border-[#D9D4C9] bg-[#FAF9F6] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h5 className="text-xs font-semibold text-[#171917]">
                Cash vs. Solar Loan — Including Investment Interest Earned on Retained Cash (@{' '}
                {financingOptions.investmentReturnPct.toFixed(1)}%/yr)
              </h5>
              <p className="text-[11px] text-[#5A5F5A] mt-0.5">
                Financing lets you keep ${financialAnalysis.loan.retainedCashDay0Usd.toLocaleString()}{' '}
                invested on Day 0 instead of paying cash upfront. Below compares loan interest &amp; fees against compound returns earned on that retained cash.
              </p>
            </div>
            <span
              className={`px-2.5 py-1 rounded text-[11px] font-mono-num font-semibold shrink-0 ${
                financialAnalysis.comparison.winner === 'loan'
                  ? 'bg-[#1D5B79]/12 text-[#1D5B79]'
                  : financialAnalysis.comparison.winner === 'cash'
                    ? 'bg-[#1B5E3A]/12 text-[#1B5E3A]'
                    : 'bg-white border border-[#C8C3B8] text-[#5A5F5A]'
              }`}
            >
              {financialAnalysis.comparison.winner === 'loan'
                ? `Financing Wins (+$${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()} 25-yr)`
                : financialAnalysis.comparison.winner === 'cash'
                  ? `Cash Wins (+$${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()} 25-yr)`
                  : 'Cash & Loan Roughly Tied'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs font-mono-num">
            <div
              className={`rounded border p-3 space-y-1.5 ${
                !activeIsLoan ? 'bg-white border-[#171917]' : 'bg-white/70 border-[#E2DDD2]'
              }`}
            >
              <div className="flex items-center justify-between font-sans">
                <span className="font-semibold text-[#171917]">Cash Purchase</span>
                <span className="text-[10px] font-mono-num text-[#5A5F5A]">0% APR · $0 fees</span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A]">Day-0 net cash outlay</span>
                <span className="text-[#171917] font-medium">
                  ${activeCostBreakdown.netUsd.toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A]">Loan interest &amp; dealer fees</span>
                <span className="text-[#171917]">$0</span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A]">25-yr nominal net profit</span>
                <span
                  className={
                    financialAnalysis.cash.net25YrUsd >= 0 ? 'text-[#1B5E3A] font-semibold' : 'text-[#9F2323]'
                  }
                >
                  {financialAnalysis.cash.net25YrUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.cash.net25YrUsd).toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-[#EAE6DD]">
                <span className="font-sans font-semibold text-[#171917] inline-flex items-center gap-1">
                  <span>Net Present Value (NPV @ {financingOptions.investmentReturnPct.toFixed(1)}%)</span>
                  <InfoTooltip
                    align="left"
                    label="Cash purchase Net Present Value"
                    text={`Value of paying cash for solar in today's dollars compared to investing that same cash at ${financingOptions.investmentReturnPct.toFixed(1)}%/yr. Positive means solar outperforms the alternative investment.`}
                  />
                </span>
                <span
                  className={
                    financialAnalysis.cash.npvUsd >= 0 ? 'text-[#1B5E3A] font-bold' : 'text-[#9F2323] font-bold'
                  }
                >
                  {financialAnalysis.cash.npvUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.cash.npvUsd).toLocaleString()}
                </span>
              </div>
            </div>

            <div
              className={`rounded border p-3 space-y-1.5 ${
                activeIsLoan ? 'bg-white border-[#171917]' : 'bg-white/70 border-[#E2DDD2]'
              }`}
            >
              <div className="flex items-center justify-between font-sans">
                <span className="font-semibold text-[#171917]">
                  Solar Loan ({financingOptions.loanAprPct}% · {financingOptions.loanTermYears} yr)
                </span>
                <span className="text-[10px] font-mono-num text-[#1D5B79] font-semibold">
                  ${financialAnalysis.loan.initialMonthlyPaymentUsd.toLocaleString()}/mo
                  {financialAnalysis.loan.postReamortMonthlyPaymentUsd !==
                  financialAnalysis.loan.initialMonthlyPaymentUsd
                    ? ` → $${financialAnalysis.loan.postReamortMonthlyPaymentUsd.toLocaleString()}/mo`
                    : ''}
                </span>
              </div>
              {financialAnalysis.loan.downPaymentUsd > 0 && (
                <div className="flex justify-between">
                  <span className="font-sans text-[#5A5F5A]">Day-0 down payment</span>
                  <span className="text-[#171917] font-medium">
                    ${financialAnalysis.loan.downPaymentUsd.toLocaleString()}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A]">
                  Loan interest{financialAnalysis.loan.dealerFeeUsd > 0 ? ' + dealer fee' : ''}
                </span>
                <span className="text-[#9F2323] font-medium">
                  -${financialAnalysis.loan.totalFinancingCostUsd.toLocaleString()}
                  {financialAnalysis.loan.dealerFeeUsd > 0
                    ? ` ($${financialAnalysis.loan.dealerFeeUsd.toLocaleString()} fee)`
                    : ''}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A] inline-flex items-center gap-1">
                  <span>
                    Interest gained on retained cash (@ {financingOptions.investmentReturnPct.toFixed(1)}%)
                  </span>
                  <InfoTooltip
                    align="right"
                    label="How retained-cash investment interest is calculated"
                    text="Compound returns earned on the cash you keep invested instead of paying upfront, as monthly loan payments are drawn down over time. The 25-year wealth delta below also reflects full compounding through Year 25."
                  />
                </span>
                <span className="text-[#1B5E3A] font-semibold">
                  +${financialAnalysis.loan.retainedCashInterestEarnedUsd.toLocaleString()}
                </span>
              </div>
              {financialAnalysis.loan.remainingBalanceAtYr25Usd > 0 && (
                <div className="flex justify-between text-[#B45309]">
                  <span className="font-sans">Unpaid balance at Yr 25 (incl. in net)</span>
                  <span>-${financialAnalysis.loan.remainingBalanceAtYr25Usd.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="font-sans text-[#5A5F5A]">25-yr nominal net profit (excl. inv.)</span>
                <span
                  className={
                    financialAnalysis.loan.net25YrUsd >= 0 ? 'text-[#1B5E3A] font-semibold' : 'text-[#9F2323]'
                  }
                >
                  {financialAnalysis.loan.net25YrUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.loan.net25YrUsd).toLocaleString()}
                </span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-[#EAE6DD]">
                <span className="font-sans font-semibold text-[#171917] inline-flex items-center gap-1">
                  <span>Net Present Value (NPV @ {financingOptions.investmentReturnPct.toFixed(1)}%)</span>
                  <InfoTooltip
                    align="right"
                    label="Solar loan Net Present Value"
                    text={`Value of financing solar in today's dollars when cash not spent upfront stays invested at ${financingOptions.investmentReturnPct.toFixed(1)}%/yr. Whichever option (Cash or Loan) has the higher NPV creates more total wealth.`}
                  />
                </span>
                <span
                  className={
                    financialAnalysis.loan.npvUsd >= 0 ? 'text-[#1B5E3A] font-bold' : 'text-[#9F2323] font-bold'
                  }
                >
                  {financialAnalysis.loan.npvUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.loan.npvUsd).toLocaleString()}
                </span>
              </div>
            </div>
          </div>

          <div className="text-[11px] text-[#5A5F5A] leading-relaxed flex flex-wrap items-center justify-between gap-2">
            <span>
              {financialAnalysis.comparison.winner === 'loan' ? (
                <>
                  Financing outperforms paying cash by{' '}
                  <strong className="font-mono-num text-[#1D5B79]">
                    +${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()}
                  </strong>{' '}
                  in 25-year wealth (
                  <strong className="font-mono-num text-[#1D5B79]">
                    +${Math.abs(financialAnalysis.comparison.loanVsCashNpvDeltaUsd).toLocaleString()} NPV
                  </strong>
                  ) because investment returns on your retained cash outpace the loan&apos;s effective borrowing cost.
                </>
              ) : financialAnalysis.comparison.winner === 'cash' ? (
                <>
                  Paying cash outperforms this loan by{' '}
                  <strong className="font-mono-num text-[#1B5E3A]">
                    +${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()}
                  </strong>{' '}
                  in 25-year wealth (
                  <strong className="font-mono-num text-[#1B5E3A]">
                    +${Math.abs(financialAnalysis.comparison.loanVsCashNpvDeltaUsd).toLocaleString()} NPV
                  </strong>
                  ) because loan interest{financialAnalysis.loan.dealerFeeUsd > 0 ? ' and the dealer fee' : ''}{' '}
                  exceed the {financingOptions.investmentReturnPct.toFixed(1)}%/yr return earned on retained cash.
                </>
              ) : (
                <>
                  Cash and financing finish nearly identical in net present value at a{' '}
                  {financingOptions.investmentReturnPct.toFixed(1)}%/yr investment return.
                </>
              )}
            </span>
            {financialAnalysis.comparison.breakEvenInvestmentReturnPct !== null && (
              <span className="font-mono-num text-[#171917] font-medium shrink-0">
                Loan breaks even vs. Cash at{' '}
                <strong className="text-[#C45514]">
                  {financialAnalysis.comparison.breakEvenInvestmentReturnPct.toFixed(1)}%/yr
                </strong>{' '}
                inv. return
              </span>
            )}
          </div>

          {/* Plain-English NPV Explainer Block */}
          <div className="rounded border border-[#E2DDD2] bg-white px-3.5 py-2.5 flex items-start gap-2.5 text-[11px] text-[#5A5F5A] leading-relaxed">
            <Info className="w-3.5 h-3.5 text-[#868B84] shrink-0 mt-0.5" aria-hidden="true" />
            <p>
              <strong className="text-[#171917]">What is Net Present Value (NPV)?</strong> Because a dollar saved 15 years from now is worth less than a dollar you could invest today, NPV converts all 25 years of future bill savings, loan payments, and battery replacements into{' '}
              <strong className="text-[#171917]">today&apos;s dollars</strong> assuming your money could otherwise earn{' '}
              <strong className="font-mono-num text-[#171917]">
                {financingOptions.investmentReturnPct.toFixed(1)}%/yr
              </strong>
              . A <strong className="text-[#1B5E3A]">positive NPV (+$)</strong> means solar beats that alternative investment by that amount in today&apos;s dollars;{' '}
              <strong className="font-mono-num text-[#171917]">$0</strong> means it breaks even with investing; a{' '}
              <strong className="text-[#9F2323]">negative NPV (-$)</strong> means investing the money elsewhere comes out ahead—and whichever option (Cash or Loan) has the higher NPV leaves you wealthier after 25 years.
            </p>
          </div>
        </div>

        {/* Net Metering Credit Rollover & Annual Cash True-Up Breakdown */}
        {isZeroExport ? (
          <div className="rounded border border-[#B45309]/30 bg-[#FEF7EC] px-4 py-3 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs font-mono-num">
            <div>
              <div className="text-[10px] font-sans text-[#78350F]">Interconnection Mode</div>
              <div className="font-sans font-semibold text-[#78350F] mt-0.5">
                Zero-Export (Non-Export)
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#78350F]">Annual Curtailed Solar</div>
              <div className="font-semibold text-[#B45309] mt-0.5">
                {activeEval.annualCurtailedSolarKwh.toLocaleString()} kWh/yr
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#78350F]">Grid Export / Rollover Credits</div>
              <div className="font-semibold text-[#78350F] mt-0.5">
                $0 (export disabled)
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#78350F]">Delivered Solar Self-Use</div>
              <div className="font-semibold text-[#1B5E3A] mt-0.5">
                {activeEval.selfConsumptionPct}% self-consumed
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] px-4 py-3 grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs font-mono-num">
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">
                Export / <GlossaryTerm id="nem">Net Metering</GlossaryTerm> Rule
              </div>
              <div className="font-sans font-semibold text-[#171917] mt-0.5">
                {netMeteringStats.modeLabel}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">Peak Monthly Rollover Bank</div>
              <div className="font-semibold text-[#171917] mt-0.5">
                {netMeteringStats.usesDollarBank
                  ? `$${Math.round(netMeteringStats.peakBankUsd).toLocaleString()} banked`
                  : `${netMeteringStats.peakBankKwh.toLocaleString()} kWh banked`}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">Credits Applied to Later Months</div>
              <div className="font-semibold text-[#1B5E3A] mt-0.5">
                ${Math.round(netMeteringStats.annualRolloverAppliedUsd).toLocaleString()}/yr offset
              </div>
            </div>
            <div>
              <div className="text-[10px] font-sans text-[#5A5F5A]">
                {netMeteringStats.trueUpMonthName}{' '}
                <GlossaryTerm id="true-up">True-Up</GlossaryTerm> (@ $
                {activePlan.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh)
              </div>
              <div className="font-semibold text-[#1B5E3A] mt-0.5">
                {activeEval.annualTrueUpCreditUsd > 0
                  ? `+$${Math.round(activeEval.annualTrueUpCreditUsd).toLocaleString()}/yr payout`
                  : '$0 (no excess at term end)'}
              </div>
            </div>
          </div>
        )}

        {/* 25-Year Cumulative Cashflow Chart with P10–P90 Sensitivity Band & Cash/Loan Overlay */}
        <div className="pt-2 border-t border-[#E6E2D8] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5A5F5A]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-medium text-[#171917]">
                Cumulative Net Cashflow (Year 0 – Year 25) · {activeIsLoan ? 'Solar Loan' : 'Cash'}{' '}
                <GlossaryTerm id="p10-p90">P10–P90 Band</GlossaryTerm>
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono-num text-[10px]">
                <span
                  className="w-3.5 h-0.5 inline-block"
                  style={{ backgroundColor: activeIsLoan ? '#1D5B79' : '#1B5E3A' }}
                />
                {activeIsLoan ? 'Loan P50' : 'Cash P50'}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono-num text-[10px]">
                <span
                  className="w-3 h-2 inline-block rounded-xs"
                  style={{
                    backgroundColor: activeIsLoan ? 'rgba(29,91,121,0.18)' : 'rgba(27,94,58,0.16)',
                  }}
                />
                P10–P90 range
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono-num text-[10px]">
                <svg width="18" height="4" viewBox="0 0 18 4" className="inline-block" aria-hidden="true">
                  <line
                    x1="0"
                    y1="2"
                    x2="18"
                    y2="2"
                    stroke={activeIsLoan ? '#1B5E3A' : '#1D5B79'}
                    strokeWidth="2"
                    strokeDasharray="6 3"
                  />
                </svg>
                {activeIsLoan ? 'Cash P50' : 'Loan P50'}
              </span>
            </div>
            <span className="font-mono-num">
              {(() => {
                const brk = activeIsLoan
                  ? financialAnalysis.loan.breakevenYears
                  : activeCashflow.breakevenYears
                return brk !== null
                  ? brk <= ANALYSIS_HORIZON_YEARS
                    ? `Crosses $0 breakeven at ~${brk} years`
                    : `Breaks even at ~${brk} years (beyond ${ANALYSIS_HORIZON_YEARS}-yr chart window)`
                  : 'Does not reach $0 breakeven with current savings'
              })()}
            </span>
          </div>
          <div className="h-56 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={financialAnalysis.chartPoints}
                margin={{ top: 10, right: 12, left: 6, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="2 3" stroke="#EAE6DD" vertical={false} />
                <XAxis
                  dataKey="year"
                  tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                  tickFormatter={(v) => `Yr ${v}`}
                  interval={4}
                  axisLine={{ stroke: '#D9D4C9' }}
                  tickLine={false}
                />
                <YAxis
                  width={56}
                  tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                  tickFormatter={(v) => {
                    const num = Number(v)
                    if (num === 0) return '$0'
                    return `${num < 0 ? '-' : ''}$${Math.round(Math.abs(num) / 1000)}k`
                  }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  content={({ active, payload, label }) => {
                    if (!active || !payload || payload.length === 0) return null
                    const pt = payload[0]?.payload as (typeof financialAnalysis.chartPoints)[number] | undefined
                    if (!pt) return null
                    const fmt = (n: number) =>
                      `${n < 0 ? '-' : '+'}$${Math.abs(n).toLocaleString()}`
                    return (
                      <div className="rounded border border-[#C8C3B8] bg-white p-2.5 text-[11px] font-mono-num shadow-sm space-y-1">
                        <div className="font-sans font-semibold text-[#171917] pb-1 border-b border-[#EAE6DD]">
                          Year {label} ({activeIsLoan ? 'Solar Loan' : 'Cash Purchase'})
                        </div>
                        <div className="flex justify-between gap-4 text-[#1B5E3A]">
                          <span>P90 Optimistic:</span>
                          <span className="font-semibold">{fmt(pt.p90NetUsd)}</span>
                        </div>
                        <div className="flex justify-between gap-4 text-[#171917]">
                          <span>P50 Expected:</span>
                          <span className="font-bold">{fmt(pt.activeNetUsd)}</span>
                        </div>
                        <div className="flex justify-between gap-4 text-[#B45309]">
                          <span>P10 Conservative:</span>
                          <span className="font-semibold">{fmt(pt.p10NetUsd)}</span>
                        </div>
                        <div
                          className={`flex justify-between gap-4 pt-1 border-t border-[#F0EDE6] font-medium ${
                            activeIsLoan ? 'text-[#1B5E3A]' : 'text-[#1D5B79]'
                          }`}
                        >
                          <span>{activeIsLoan ? 'Cash P50:' : 'Loan P50:'}</span>
                          <span>{fmt(activeIsLoan ? pt.cashNetUsd : pt.loanNetUsd)}</span>
                        </div>
                        {pt.annualLoanPaymentUsd > 0 && (
                          <div className="flex justify-between gap-4 text-[#9F2323]">
                            <span>Loan payment (Yr {label}):</span>
                            <span>-${pt.annualLoanPaymentUsd.toLocaleString()}</span>
                          </div>
                        )}
                      </div>
                    )
                  }}
                />
                <ReferenceLine y={0} stroke="#868B84" strokeWidth={1} />
                {(() => {
                  const brk = activeIsLoan
                    ? financialAnalysis.loan.breakevenYears
                    : activeCashflow.breakevenYears
                  return brk !== null && brk > 0 && brk <= ANALYSIS_HORIZON_YEARS ? (
                    <ReferenceLine
                      x={Math.round(brk)}
                      stroke={activeIsLoan ? '#1D5B79' : '#1B5E3A'}
                      strokeOpacity={0.7}
                      strokeWidth={1.2}
                      strokeDasharray="2 3"
                      label={{
                        value: `Breakeven ~${brk}y`,
                        position: 'insideTopRight',
                        fill: activeIsLoan ? '#1D5B79' : '#1B5E3A',
                        fontSize: 10,
                        fontFamily: 'IBM Plex Mono',
                      }}
                    />
                  ) : null
                })()}
                {activeCashflow.replacementYear !== null && (
                  <ReferenceLine
                    x={activeCashflow.replacementYear + 1}
                    stroke="#C45514"
                    strokeOpacity={0.75}
                    strokeWidth={1.2}
                    strokeDasharray="2 3"
                    label={{
                      value: `Bat swap`,
                      position: 'insideBottomRight',
                      fill: '#C45514',
                      fontSize: 9.5,
                      fontFamily: 'IBM Plex Mono',
                    }}
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="bandRange"
                  stroke="none"
                  fill={activeIsLoan ? '#1D5B79' : '#1B5E3A'}
                  fillOpacity={0.14}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={activeIsLoan ? 'cashNetUsd' : 'loanNetUsd'}
                  stroke={activeIsLoan ? '#1B5E3A' : '#1D5B79'}
                  strokeWidth={1.8}
                  strokeDasharray="8 4"
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey="activeNetUsd"
                  stroke={activeIsLoan ? '#1D5B79' : '#1B5E3A'}
                  strokeWidth={2.2}
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* P10 / P50 / P90 Sensitivity Band Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px] font-mono-num">
            {[
              {
                label: 'P10 Conservative',
                desc: '-8% solar · -1.5%/yr utility infl · higher deg',
                s: financialAnalysis.sensitivity.p10,
                accent: 'text-[#B45309]',
              },
              {
                label: 'P50 Base Case',
                desc: 'Modeled site weather & selected assumptions',
                s: financialAnalysis.sensitivity.p50,
                accent: 'text-[#171917]',
              },
              {
                label: 'P90 Optimistic',
                desc: '+8% solar · +1.5%/yr utility infl · lower deg',
                s: financialAnalysis.sensitivity.p90,
                accent: 'text-[#1B5E3A]',
              },
            ].map((row) => (
              <div
                key={row.label}
                className="rounded border border-[#E6E2D8] bg-[#FAF9F6] px-3 py-2 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className={`font-sans font-semibold ${row.accent}`}>
                    <GlossaryTerm id="p10-p90">{row.label}</GlossaryTerm>
                  </div>
                  <div className="font-sans text-[10px] text-[#5A5F5A] truncate">{row.desc}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`font-semibold ${row.s.net25YrUsd >= 0 ? 'text-[#1B5E3A]' : 'text-[#9F2323]'}`}>
                    {row.s.net25YrUsd >= 0 ? '+' : '-'}${Math.abs(row.s.net25YrUsd).toLocaleString()}
                  </div>
                  <div className="text-[10px] text-[#5A5F5A]">
                    NPV {row.s.npvUsd >= 0 ? '+' : '-'}${Math.abs(row.s.npvUsd).toLocaleString()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      )}

      {/* 4. Annual Rate Plan Table (Grid-Tied / Zero-Export) OR Monthly Off-Grid Autonomy Table */}
      {isOffGrid ? (
        <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-3">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Monthly Off-Grid Autonomy &amp; Backup Generator Breakdown
            </h4>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Reflects clear days and consecutive 2-day cloudy storm regimes for each month. Click any month row to inspect its hourly simulation below.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#D9D4C9] text-[11px] text-[#5A5F5A]">
                  <th className="py-2 pr-3 font-medium">Month</th>
                  <th className="py-2 px-3 font-medium text-right">Solar Delivered</th>
                  <th className="py-2 px-3 font-medium text-right">Curtailed Solar</th>
                  <th className="py-2 px-3 font-medium text-right">Home Load</th>
                  <th className="py-2 px-3 font-medium text-right">Battery Cycled</th>
                  <th className="py-2 px-3 font-medium text-right">Unmet / Generator</th>
                  <th className="py-2 pl-3 font-medium text-right">Autonomy %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE6DD] font-mono-num">
                {activeEval.months.map((m) => {
                  const mAutonomy =
                    m.homeLoadKwh > 0
                      ? Math.max(0, Math.min(100, Math.round((1 - m.unmetLoadKwh / m.homeLoadKwh) * 100)))
                      : 100
                  const isSelected = m.month === simMonth
                  return (
                    <tr
                      key={m.month}
                      onClick={() => setSimMonth(m.month)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[#171917]/8 font-semibold text-[#171917]'
                          : 'hover:bg-[#FAF9F6] text-[#171917]'
                      }`}
                    >
                      <td className="py-2 pr-3 font-sans">
                        {m.monthName}
                        {isSelected && (
                          <span className="ml-2 text-[10px] font-mono-num uppercase text-[#C45514]">
                            [Active]
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right text-[#C45514]">
                        {m.solarGenerationKwh.toLocaleString()} kWh
                      </td>
                      <td className="py-2 px-3 text-right text-[#B45309]">
                        {m.curtailedSolarKwh.toLocaleString()} kWh
                      </td>
                      <td className="py-2 px-3 text-right">
                        {m.homeLoadKwh.toLocaleString()} kWh
                      </td>
                      <td className="py-2 px-3 text-right text-[#1B5E3A]">
                        {m.batteryThroughputKwh.toLocaleString()} kWh
                      </td>
                      <td
                        className={`py-2 px-3 text-right ${
                          m.unmetLoadKwh > 0 ? 'text-[#9F2323] font-semibold' : 'text-[#5A5F5A]'
                        }`}
                      >
                        {m.unmetLoadKwh.toLocaleString()} kWh
                      </td>
                      <td
                        className={`py-2 pl-3 text-right font-semibold ${
                          mAutonomy >= 95
                            ? 'text-[#1B5E3A]'
                            : mAutonomy >= 80
                              ? 'text-[#B45309]'
                              : 'text-[#9F2323]'
                        }`}
                      >
                        {mAutonomy}%
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-3">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Annual Electricity Cost Comparison by Rate Plan
            </h4>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              {isZeroExport
                ? `Zero-Export mode: includes fixed monthly fees, time-of-use tiers, and peak demand charges with 0 kWh grid export / $0 surplus rollover${annualBatteryVppCreditUsd > 0 ? ', plus recurring VPP battery credits' : ''}. Click any Solar or Battery row to load it in the daily simulation below.`
                : `Includes fixed monthly fees, time-of-use tiers, monthly peak demand charges, net metering banks, annual surplus reconciliation${annualBatteryVppCreditUsd > 0 ? ', and recurring VPP battery credits' : ''}. Click any Solar or Battery row to load it in the daily simulation below.`}
            </p>
          </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#D9D4C9] text-[11px] text-[#5A5F5A]">
                <th className="py-2 pr-3 font-medium">Configuration &amp; Rate Plan</th>
                <th className="py-2 px-3 font-medium text-right">Fixed Base</th>
                <th className="py-2 px-3 font-medium text-right">Energy</th>
                <th className="py-2 px-3 font-medium text-right">
                  <GlossaryTerm id="demand-charge">Peak Demand</GlossaryTerm>
                </th>
                <th className="py-2 px-3 font-medium text-right">
                  <GlossaryTerm id="true-up">Surplus Credit</GlossaryTerm>
                </th>
                {annualBatteryVppCreditUsd > 0 && (
                  <th className="py-2 px-3 font-medium text-right">
                    <GlossaryTerm id="vpp">VPP Credit</GlossaryTerm>
                  </th>
                )}
                <th className="py-2 pl-3 font-medium text-right">Annual Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAE6DD] font-mono-num">
              {recommendation.evaluations.baselineByPlan.map((e) => (
                <tr key={`base-${e.ratePlanId}`} className="text-[#5A5F5A]">
                  <td className="py-2.5 pr-3 font-sans">
                    <span className="font-medium text-[#171917]">No Solar</span> · {e.ratePlanCode}
                  </td>
                  <td className="py-2.5 px-3 text-right">${Math.round(e.annualBaseChargeUsd)}</td>
                  <td className="py-2.5 px-3 text-right">${Math.round(e.annualEnergyChargeUsd)}</td>
                  <td className="py-2.5 px-3 text-right">${Math.round(e.annualDemandChargeUsd)}</td>
                  <td className="py-2.5 px-3 text-right">$0</td>
                  {annualBatteryVppCreditUsd > 0 && (
                    <td className="py-2.5 px-3 text-right">$0</td>
                  )}
                  <td className="py-2.5 pl-3 text-right font-semibold text-[#171917]">
                    ${Math.round(e.annualTotalBillUsd).toLocaleString()}
                  </td>
                </tr>
              ))}

              {recommendation.recommendedPanelCount > 0 &&
                recommendation.evaluations.solarOnlyByPlan.map((e) => {
                  const isActive =
                    activeEval.batteryUnits === 0 && e.ratePlanId === activeEval.ratePlanId
                  return (
                    <tr
                      key={`sol-${e.ratePlanId}`}
                      onClick={() => {
                        onOverrideBatteries(0)
                        onOverrideRatePlan(e.ratePlanId)
                      }}
                      className={`cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[#C45514]/10 text-[#171917] font-semibold'
                          : 'bg-[#FAF9F6] hover:bg-[#EAE6DD]/60 text-[#171917]'
                      }`}
                    >
                      <td className="py-2.5 pr-3 font-sans">
                        <span className="font-medium">Solar Only ({e.systemSizeKw} kW)</span> ·{' '}
                        <span className="text-[#5A5F5A]">{e.ratePlanCode}</span>
                        {isActive && (
                          <span className="ml-2 text-[10px] font-mono-num uppercase text-[#C45514]">
                            [Active]
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">${Math.round(e.annualBaseChargeUsd)}</td>
                      <td className="py-2.5 px-3 text-right">
                        ${Math.round(e.annualEnergyChargeUsd)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        ${Math.round(e.annualDemandChargeUsd)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#1B5E3A]">
                        -${Math.round(e.annualTrueUpCreditUsd)}
                      </td>
                      {annualBatteryVppCreditUsd > 0 && (
                        <td className="py-2.5 px-3 text-right text-[#5A5F5A]">$0</td>
                      )}
                      <td className="py-2.5 pl-3 text-right font-semibold">
                        {e.annualTotalBillUsd < 0
                          ? `-$${Math.abs(Math.round(e.annualTotalBillUsd)).toLocaleString()}`
                          : `$${Math.round(e.annualTotalBillUsd).toLocaleString()}`}
                      </td>
                    </tr>
                  )
                })}

              {(recommendation.recommendedPanelCount > 0 ||
                recommendation.recommendedBatteryUnits > 0) &&
                recommendation.evaluations.recommendedByPlan.map((e) => {
                  const isActive =
                    activeEval.batteryUnits === e.batteryUnits &&
                    e.ratePlanId === activeEval.ratePlanId
                  const vppUsd =
                    e.batteryUnits > 0 ? e.batteryUnits * Math.max(0, annualBatteryVppCreditUsd) : 0
                  const netAnnualBillUsd = e.annualTotalBillUsd - vppUsd
                  return (
                    <tr
                      key={`rec-${e.ratePlanId}`}
                      onClick={() => {
                        onOverrideBatteries(e.batteryUnits)
                        onOverrideRatePlan(e.ratePlanId)
                      }}
                      className={`cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[#1B5E3A]/10 text-[#171917] font-semibold'
                          : 'hover:bg-[#FAF9F6] text-[#171917]'
                      }`}
                    >
                      <td className="py-2.5 pr-3 font-sans">
                        <span className="font-semibold">
                          {e.panelCount > 0 ? 'Solar + ' : 'Battery Only · '}
                          {e.batteryUnits}× Battery ({e.batteryCapacityKwh} kWh)
                        </span>{' '}
                        · <span className="text-[#5A5F5A]">{e.ratePlanCode}</span>
                        {isActive && (
                          <span className="ml-2 text-[10px] font-mono-num uppercase text-[#1B5E3A]">
                            [Active]
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">${Math.round(e.annualBaseChargeUsd)}</td>
                      <td className="py-2.5 px-3 text-right">
                        ${Math.round(e.annualEnergyChargeUsd)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        ${Math.round(e.annualDemandChargeUsd)}
                      </td>
                      <td className="py-2.5 px-3 text-right text-[#1B5E3A]">
                        -${Math.round(e.annualTrueUpCreditUsd)}
                      </td>
                      {annualBatteryVppCreditUsd > 0 && (
                        <td className="py-2.5 px-3 text-right text-[#1B5E3A]">
                          -${Math.round(vppUsd).toLocaleString()}
                        </td>
                      )}
                      <td className="py-2.5 pl-3 text-right font-bold text-[#1B5E3A]">
                        {netAnnualBillUsd < 0
                          ? `-$${Math.abs(Math.round(netAnnualBillUsd)).toLocaleString()}`
                          : `$${Math.round(netAnnualBillUsd).toLocaleString()}`}
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* 5. Simulated Standard Day Chart */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              {useStormSeries
                ? activeEval.weatherModel === 'hourly-tmy-8760'
                  ? 'Worst Historical Storm Day'
                  : 'Simulated Cloudy Storm Day (Day 2)'
                : 'Simulated Standard Day'}{' '}
              — {monthSim.monthName} ({simDayType === 'weekday' ? 'Weekday' : 'Sunday'})
            </h4>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              {isOffGrid ? (
                useStormSeries ? (
                  <>
                    {activeEval.weatherModel === 'hourly-tmy-8760'
                      ? 'Hardest real weather/storm day from the 8,760-hour TMY archive in '
                      : 'Day 2 of a consecutive multi-day cloudy storm in '}
                    <strong className="text-[#171917]">Standalone Off-Grid</strong> mode — showing battery drawdown and backup generator kick-in.
                  </>
                ) : (
                  <>
                    Typical day hourly solar output, household load, curtailed surplus, and battery cycling in{' '}
                    <strong className="text-[#171917]">Standalone Off-Grid</strong> mode ({monthSim.cloudCoverPct}% avg cloud cover).
                  </>
                )
              ) : isZeroExport ? (
                <>
                  Hourly solar output, household load, grid import, curtailed solar (0 export), and battery activity under{' '}
                  <strong className="text-[#171917]">{activeEval.ratePlanCode}</strong> ({monthSim.cloudCoverPct}% avg cloud cover).
                </>
              ) : (
                <>
                  Hourly solar generation, household load, grid import/export, and battery activity under{' '}
                  <strong className="text-[#171917]">{activeEval.ratePlanCode}</strong> ({monthSim.cloudCoverPct}% avg cloud cover).
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isOffGrid && (
              <div className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setSimWeatherMode('typical')}
                  className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                    simWeatherMode === 'typical'
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  Typical Day
                </button>
                <button
                  type="button"
                  onClick={() => setSimWeatherMode('storm')}
                  className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                    simWeatherMode === 'storm'
                      ? 'bg-[#9F2323] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  Cloudy Storm Day
                </button>
              </div>
            )}
            <div className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSimDayType('weekday')}
                className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                  simDayType === 'weekday'
                    ? 'bg-[#171917] text-[#F5F3EE]'
                    : 'text-[#5A5F5A] hover:text-[#171917]'
                }`}
              >
                Weekday
              </button>
              <button
                type="button"
                onClick={() => setSimDayType('sunday')}
                className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                  simDayType === 'sunday'
                    ? 'bg-[#171917] text-[#F5F3EE]'
                    : 'text-[#5A5F5A] hover:text-[#171917]'
                }`}
              >
                Sunday
              </button>
            </div>

            <select
              value={simMonth}
              onChange={(e) => setSimMonth(Number(e.target.value))}
              className="rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-1.5 text-xs font-mono-num font-medium text-[#171917]"
            >
              {MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx}>
                  {name} ({activeEval.months[idx]?.cloudCoverPct}% cloud)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              syncId="simulated-day"
              data={dayChartData}
              margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="2 3" stroke="#EAE6DD" vertical={false} />
              {rateBands.map((b, i) => (
                <ReferenceArea
                  key={i}
                  yAxisId="kw"
                  x1={b.x1}
                  x2={b.x2}
                  fill={b.fill}
                  fillOpacity={b.fillOpacity}
                  label={
                    b.label
                      ? {
                          value: b.label,
                          position: 'insideTop',
                          fill: b.labelFill,
                          fontSize: 10,
                          fontFamily: 'IBM Plex Mono',
                        }
                      : undefined
                  }
                />
              ))}
              <XAxis
                dataKey="hourNum"
                type="number"
                domain={[0, 24]}
                ticks={[0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]}
                interval={0}
                padding={{ left: 10, right: 10 }}
                tickFormatter={formatHourTick}
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                angle={-25}
                textAnchor="end"
                height={40}
                axisLine={{ stroke: '#D9D4C9' }}
              />
              <YAxis
                yAxisId="kw"
                width={52}
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                unit=" kW"
                axisLine={false}
              />
              {activeEval.batteryUnits > 0 && (
                <YAxis
                  yAxisId="pad"
                  orientation="right"
                  width={48}
                  tick={false}
                  axisLine={false}
                  tickLine={false}
                />
              )}
              <Tooltip
                content={({ active, label }) => {
                  if (!active || label === undefined) return null
                  const idx = Math.max(0, Math.min(dayChartData.length - 1, Math.round(Number(label))))
                  const pt = dayChartData[idx]
                  if (!pt) return null
                  return (
                    <div className="rounded border border-[#C8C3B8] bg-white px-3 py-2 shadow-sm text-xs font-mono-num space-y-1">
                      <div className="font-semibold text-[#171917] border-b border-[#E6E2D8] pb-1">
                        {pt.hour} · {pt.rateLabel}
                      </div>
                      <div className="flex items-center justify-between gap-4 text-[#C45514]">
                        <span>Solar Output</span>
                        <span className="font-semibold">{pt.solarKw.toFixed(2)} kW</span>
                      </div>
                      <div className="flex items-center justify-between gap-4 text-[#171917]">
                        <span>Home Load</span>
                        <span className="font-semibold">{pt.loadKw.toFixed(2)} kW</span>
                      </div>
                      {pt.parasiticLoadKw > 0 && (
                        <div className="flex items-center justify-between gap-4 text-[#5A5F5A]">
                          <span>Battery Idle / Heat</span>
                          <span className="font-semibold">+{pt.parasiticLoadKw.toFixed(2)} kW</span>
                        </div>
                      )}
                      {isOffGrid ? (
                        <>
                          {pt.unmetLoadKw > 0 ? (
                            <div className="flex items-center justify-between gap-4 text-[#9F2323]">
                              <span>Unmet / Generator</span>
                              <span className="font-semibold">{pt.unmetLoadKw.toFixed(2)} kW</span>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-4 text-[#1B5E3A]">
                              <span>Off-Grid Status</span>
                              <span className="font-semibold">100% self-powered</span>
                            </div>
                          )}
                          {pt.curtailedSolarKw > 0 && (
                            <div className="flex items-center justify-between gap-4 text-[#B45309]">
                              <span>Curtailed Solar</span>
                              <span className="font-semibold">{pt.curtailedSolarKw.toFixed(2)} kW</span>
                            </div>
                          )}
                        </>
                      ) : isZeroExport ? (
                        <>
                          {pt.gridImportKw > 0 ? (
                            <div className="flex items-center justify-between gap-4 text-[#9F2323]">
                              <span>Grid Import</span>
                              <span className="font-semibold">{pt.gridImportKw.toFixed(2)} kW</span>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-4 text-[#1B5E3A]">
                              <span>Net Grid</span>
                              <span className="font-semibold">0.00 kW (self-powered)</span>
                            </div>
                          )}
                          {pt.curtailedSolarKw > 0 && (
                            <div className="flex items-center justify-between gap-4 text-[#B45309]">
                              <span>Curtailed Solar</span>
                              <span className="font-semibold">{pt.curtailedSolarKw.toFixed(2)} kW</span>
                            </div>
                          )}
                        </>
                      ) : pt.gridExportKw > 0 ? (
                        <div className="flex items-center justify-between gap-4 text-[#0F766E]">
                          <span>Grid Export</span>
                          <span className="font-semibold">{pt.gridExportKw.toFixed(2)} kW</span>
                        </div>
                      ) : pt.gridImportKw > 0 ? (
                        <div className="flex items-center justify-between gap-4 text-[#9F2323]">
                          <span>Grid Import</span>
                          <span className="font-semibold">{pt.gridImportKw.toFixed(2)} kW</span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-4 text-[#1B5E3A]">
                          <span>Net Grid</span>
                          <span className="font-semibold">0.00 kW (self-powered)</span>
                        </div>
                      )}
                    </div>
                  )
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '6px' }} />
              <Area
                yAxisId="kw"
                type="monotone"
                dataKey="solarKw"
                name="Solar Output (kW)"
                stroke="#C45514"
                strokeWidth={2}
                fill="#C45514"
                fillOpacity={0.18}
                isAnimationActive={false}
              />
              <Line
                yAxisId="kw"
                type="monotone"
                dataKey="loadKw"
                name="Home Load (kW)"
                stroke="#171917"
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
              {isOffGrid ? (
                <>
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="unmetLoadKw"
                    name="Unmet / Generator (kW)"
                    stroke="#9F2323"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="curtailedSolarKw"
                    name="Curtailed Solar (kW)"
                    stroke="#B45309"
                    strokeWidth={1.8}
                    strokeDasharray="2 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </>
              ) : isZeroExport ? (
                <>
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="gridImportKw"
                    name="Grid Import (kW)"
                    stroke="#9F2323"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="curtailedSolarKw"
                    name="Curtailed Solar (kW)"
                    stroke="#B45309"
                    strokeWidth={1.8}
                    strokeDasharray="2 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </>
              ) : (
                <>
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="gridImportKw"
                    name="Grid Import (kW)"
                    stroke="#9F2323"
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                  <Line
                    yAxisId="kw"
                    type="monotone"
                    dataKey="gridExportKw"
                    name="Grid Export (kW)"
                    stroke="#0F766E"
                    strokeWidth={1.8}
                    strokeDasharray="2 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                </>
              )}
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        {/* Synchronized Battery Charge (+) / Discharge (-) & State of Charge Chart */}
        {activeEval.batteryUnits > 0 && (
          <div className="pt-3 border-t border-[#E6E2D8] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#5A5F5A] uppercase tracking-wider text-[11px]">
                Battery Activity — Charge (+) / Discharge (−) &amp;{' '}
                <GlossaryTerm id="soc">State of Charge (%)</GlossaryTerm>
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-num text-[#5A5F5A]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-[2px] bg-[#1D5B79]" />
                  Charge (+kW)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-[2px] bg-[#1B5E3A]" />
                  Discharge (−kW)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3.5 border-t-2 border-dashed border-[#1B5E3A]" />
                  <GlossaryTerm id="soc">SoC (%)</GlossaryTerm>
                </span>
              </div>
            </div>

            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  syncId="simulated-day"
                  data={dayChartData}
                  margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="2 3" stroke="#EAE6DD" vertical={false} />
                  {rateBands.map((b, i) => (
                    <ReferenceArea
                      key={i}
                      yAxisId="batKw"
                      x1={b.x1}
                      x2={b.x2}
                      fill={b.fill}
                      fillOpacity={b.fillOpacity}
                    />
                  ))}
                  <ReferenceLine yAxisId="batKw" y={0} stroke="#171917" strokeWidth={1} />
                  <XAxis
                    dataKey="hourNum"
                    type="number"
                    domain={[0, 24]}
                    ticks={[0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]}
                    interval={0}
                    padding={{ left: 10, right: 10 }}
                    tickFormatter={formatHourTick}
                    tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                    angle={-25}
                    textAnchor="end"
                    height={40}
                    axisLine={{ stroke: '#D9D4C9' }}
                  />
                  <YAxis
                    yAxisId="batKw"
                    width={52}
                    tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                    unit=" kW"
                    axisLine={false}
                  />
                  <YAxis
                    yAxisId="soc"
                    orientation="right"
                    width={48}
                    domain={[0, 100]}
                    tick={{ fontSize: 10, fill: '#1B5E3A', fontFamily: 'IBM Plex Mono' }}
                    unit="%"
                    axisLine={false}
                  />
                  <Tooltip
                    content={({ active, label }) => {
                      if (!active || label === undefined) return null
                      const idx = Math.max(
                        0,
                        Math.min(dayChartData.length - 1, Math.round(Number(label))),
                      )
                      const pt = dayChartData[idx]
                      if (!pt) return null
                      const flow = pt.batteryFlowDisplayKw
                      const flowLabel =
                        flow > 0
                          ? 'Battery Charge'
                          : flow < 0
                            ? 'Battery Discharge'
                            : 'Battery Idle'
                      const flowText =
                        flow > 0
                          ? `+${flow.toFixed(2)} kW`
                          : flow < 0
                            ? `${flow.toFixed(2)} kW`
                            : '0.00 kW'
                      const flowColor =
                        flow > 0
                          ? 'text-[#1D5B79]'
                          : flow < 0
                            ? 'text-[#1B5E3A]'
                            : 'text-[#5A5F5A]'
                      return (
                        <div className="rounded border border-[#C8C3B8] bg-white px-3 py-2 shadow-sm text-xs font-mono-num space-y-1">
                          <div className="font-semibold text-[#171917] border-b border-[#E6E2D8] pb-1">
                            {pt.hour} · {pt.rateLabel}
                          </div>
                          <div className={`flex items-center justify-between gap-4 ${flowColor}`}>
                            <span>{flowLabel}</span>
                            <span className="font-semibold">{flowText}</span>
                          </div>
                          <div className="flex items-center justify-between gap-4 text-[#1B5E3A]">
                            <span>Battery SoC</span>
                            <span className="font-semibold">{pt.socPct}%</span>
                          </div>
                        </div>
                      )
                    }}
                  />
                  <Bar
                    yAxisId="batKw"
                    dataKey="batteryFlowKw"
                    name="Battery Flow"
                    barSize={14}
                    isAnimationActive={false}
                    shape={(barProps: unknown) => {
                      const { x = 0, y = 0, width = 0, height = 0, fill } = barProps as {
                        x?: number
                        y?: number
                        width?: number
                        height?: number
                        fill?: string
                      }
                      if (!height || !width) return <g />
                      // Right-justify bar starting at the exact hour tick (x + width / 2)
                      // so it sits cleanly inside [hour, hour + 1) rather than straddling two hours
                      return (
                        <Rectangle
                          x={x + width / 2}
                          y={y}
                          width={width}
                          height={height}
                          fill={fill}
                        />
                      )
                    }}
                  >
                    {dayChartData.map((entry, idx) => (
                      <Cell
                        key={`bat-${idx}`}
                        fill={(entry.batteryFlowKw ?? 0) >= 0 ? '#1D5B79' : '#1B5E3A'}
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="soc"
                    type="monotone"
                    dataKey="socPct"
                    name="Battery SoC (%)"
                    stroke="#1B5E3A"
                    strokeWidth={1.8}
                    strokeDasharray="2 2"
                    dot={false}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-3 border-t border-[#E6E2D8] font-mono-num text-xs">
          <div>
            <div className="text-[10px] text-[#5A5F5A]">{monthSim.monthName} Solar</div>
            <div className="font-semibold text-[#C45514]">
              {monthSim.solarGenerationKwh.toLocaleString()} kWh
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#5A5F5A]">{monthSim.monthName} Usage</div>
            <div className="font-semibold text-[#171917]">
              {monthSim.homeLoadKwh.toLocaleString()} kWh
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#5A5F5A]">
              {isOffGrid || isZeroExport
                ? `${monthSim.monthName} Curtailed`
                : `${monthSim.monthName} Exported`}
            </div>
            <div
              className={`font-semibold ${
                isOffGrid || isZeroExport ? 'text-[#B45309]' : 'text-[#0F766E]'
              }`}
            >
              {(isOffGrid || isZeroExport
                ? monthSim.curtailedSolarKwh
                : monthSim.gridExportKwh
              ).toLocaleString()}{' '}
              kWh
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#5A5F5A]">Battery Cycled</div>
            <div className="font-semibold text-[#1B5E3A]">
              {monthSim.batteryThroughputKwh.toLocaleString()} kWh
            </div>
          </div>
          {isOffGrid ? (
            <>
              <div>
                <div className="text-[10px] text-[#5A5F5A]">{monthSim.monthName} Unmet (Gen)</div>
                <div
                  className={`font-semibold ${
                    monthSim.unmetLoadKwh > 0 ? 'text-[#9F2323]' : 'text-[#1B5E3A]'
                  }`}
                >
                  {monthSim.unmetLoadKwh.toLocaleString()} kWh
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#5A5F5A]">{monthSim.monthName} Autonomy</div>
                <div className="font-semibold text-[#1B5E3A]">
                  {monthSim.homeLoadKwh > 0
                    ? `${Math.max(
                        0,
                        Math.min(100, Math.round((1 - monthSim.unmetLoadKwh / monthSim.homeLoadKwh) * 100)),
                      )}%`
                    : '100%'}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-[10px] text-[#5A5F5A]">Monthly Peak Grid</div>
                <div className="font-semibold text-[#171917]">{monthSim.peakDemandKw.toFixed(2)} kW</div>
              </div>
              <div>
                <div className="text-[10px] text-[#5A5F5A]">
                  Est. {monthSim.monthName} Bill
                  {monthSim.trueUpCreditUsd > 0 ? ' (incl. true-up)' : ''}
                </div>
                <div
                  className={`font-semibold ${
                    monthSim.totalBillUsd < 0 ? 'text-[#1B5E3A]' : 'text-[#171917]'
                  }`}
                >
                  {monthSim.totalBillUsd < 0
                    ? `-$${Math.abs(monthSim.totalBillUsd).toFixed(2)} credit`
                    : `$${monthSim.totalBillUsd.toFixed(2)}`}
                </div>
              </div>
            </>
          )}
        </div>

        {activeEval.batteryUnits > 0 &&
          ((activeEval.annualBatteryStandbyKwh ?? 0) > 0 ||
            (activeEval.annualBatteryHeaterKwh ?? 0) > 0 ||
            (activeEval.worstMonthThermalDeratePct ?? 0) >= 0.5) && (
            <div className="pt-2 border-t border-[#EAE6DD] flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono-num text-[#5A5F5A]">
              <span>
                {monthSim.monthName}{' '}
                <GlossaryTerm id="parasitic-draw">battery overhead</GlossaryTerm>:{' '}
                <strong className="text-[#171917]">
                  {(monthSim.batteryOverheadKwh ?? 0).toFixed(0)} kWh
                </strong>{' '}
                (annual: {(activeEval.annualBatteryStandbyKwh ?? 0).toLocaleString()} kWh idle
                {(activeEval.annualBatteryHeaterKwh ?? 0) > 0
                  ? ` + ${(activeEval.annualBatteryHeaterKwh ?? 0).toLocaleString()} kWh pack heater`
                  : ''}
                )
              </span>
              {(monthSim.thermalCapacityDeratePct ?? 0) >= 0.5 && (
                <span className="text-[#B45309]">
                  <GlossaryTerm id="thermal-derating">Cold thermal derate</GlossaryTerm>:{' '}
                  <strong>−{(monthSim.thermalCapacityDeratePct ?? 0).toFixed(1)}%</strong> usable
                  capacity in {monthSim.monthName}
                </span>
              )}
            </div>
          )}
      </div>

      {/* 6. 12-Month Solar Generation vs. Usage & Cloud Cover */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-3">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
            12-Month Solar Production vs. Household Consumption &amp; Cloud Cover
          </h4>
          <p className="text-xs text-[#5A5F5A] mt-0.5">
            Accounts for site elevation, sun track angles on your roof planes, directional shade, temperature derating, and monthly cloud averages.
          </p>
        </div>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={monthlyChartData} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <CartesianGrid strokeDasharray="2 3" stroke="#EAE6DD" vertical={false} />
              {monthlyChartData.map((m, idx) =>
                idx % 2 === 1 ? (
                  <ReferenceArea
                    key={`month-band-${m.month}`}
                    yAxisId="kwh"
                    x1={m.month}
                    x2={m.month}
                    fill="#5A5F5A"
                    fillOpacity={0.065}
                  />
                ) : null,
              )}
              <XAxis
                dataKey="month"
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                axisLine={{ stroke: '#D9D4C9' }}
              />
              <YAxis
                yAxisId="kwh"
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                axisLine={false}
              />
              <YAxis
                yAxisId="cloud"
                orientation="right"
                domain={[0, 100]}
                tick={{ fontSize: 10, fill: '#1D5B79', fontFamily: 'IBM Plex Mono' }}
                unit="%"
                axisLine={false}
              />
              <Tooltip
                contentStyle={{
                  borderRadius: '4px',
                  border: '1px solid #C8C3B8',
                  fontSize: '12px',
                  fontFamily: 'IBM Plex Mono',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
              <Bar
                yAxisId="kwh"
                dataKey="solarKwh"
                stackId="solar"
                name={hasCurtailedMonths ? 'Delivered Solar (kWh)' : 'Solar (kWh)'}
                fill="#C45514"
                isAnimationActive={false}
              />
              {hasCurtailedMonths && (
                <Bar
                  yAxisId="kwh"
                  dataKey="curtailedKwh"
                  stackId="solar"
                  name="Curtailed Solar (kWh)"
                  fill="#E8A838"
                  fillOpacity={0.62}
                  isAnimationActive={false}
                />
              )}
              <Bar
                yAxisId="kwh"
                dataKey="loadKwh"
                name="Usage (kWh)"
                fill="#2F3437"
                isAnimationActive={false}
              />
              <Line
                yAxisId="cloud"
                type="monotone"
                dataKey="cloudPct"
                name="Cloud Cover (%)"
                stroke="#1D5B79"
                strokeWidth={2}
                dot={{ r: 2.5 }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 7. Grid Outage Survival & Motor Starting Surge (LRA) Analysis */}
      <OutageSurvivalCard
        batterySpec={batterySpec}
        batteryUnits={activeEval.batteryUnits}
        rankedPlanes={rankedPlanes}
        panelCount={activeEval.panelCount}
        householdProfile={householdProfile}
        monthlyUsageKwh={monthlyUsageKwh}
        climate={climate}
        importedLoad={importedLoad}
        onSimulateOneBattery={handleSimulateOneBattery}
      />
    </div>
  )
})
