import React from 'react'
import {
  APP_LICENSE_SHORT,
  APP_VERSION,
  COPYRIGHT_HOLDER,
  COPYRIGHT_YEAR,
  SOURCE_REPO_URL,
} from '../config/app'
import { DEFAULT_BATTERY_INSTALL_LOCATION, MAX_TAX_CREDIT_PCT } from '../config/constants'
import {
  computeEvEnergySummary,
  getEffectiveEvVehicles,
  getHomeEnvelopeSpec,
  resolveBatteryBackupReserve,
} from '../engine/loadProfile'
import { computeGridOutageSurvival } from '../engine/outageSurvival'
import {
  buildCashVsLoanFinancialAnalysis,
  DEFAULT_FINANCING_OPTIONS,
  estimateSystemCosts,
  OFF_GRID_GENERATOR_COST_PER_KWH,
} from '../engine/recommender'
import type {
  BatterySpec,
  FinancingOptions,
  GridConnectionMode,
  HouseholdProfile,
  ImportedLoadTelemetry,
  LatLng,
  MonthlyClimateData,
  RatePlan,
  RoofPlaneAnalysis,
  SolarPanelSpec,
  SystemRecommendation,
  UtilityProvider,
} from '../types/models'

interface AssessmentPrintReportProps {
  addressLabel: string
  location: LatLng
  elevationM: number
  provider: UtilityProvider
  currentRatePlan: RatePlan
  gridMode: GridConnectionMode
  householdProfile: HouseholdProfile
  monthlyUsageKwh?: number[]
  importedLoad?: ImportedLoadTelemetry | null
  rankedPlanes: RoofPlaneAnalysis[]
  climate: MonthlyClimateData[]
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  taxCreditPct: number
  solarFlatRebateUsd: number
  batteryFlatRebateUsd: number
  annualBatteryVppCreditUsd: number
  utilityEscalationPct: number
  financingOptions?: FinancingOptions
  recommendation: SystemRecommendation
}

function cToF(c: number): number {
  return Math.round((c * 9) / 5 + 32)
}

function formatBill(usd: number): string {
  const rounded = Math.round(usd)
  return rounded < 0
    ? `-$${Math.abs(rounded).toLocaleString()} credit`
    : `$${rounded.toLocaleString()}`
}

/**
 * Clean, printer- and Save-as-PDF-ready engineering summary report.
 * Hidden on screen (`hidden print:block`) and displayed cleanly when the user invokes
 * "Print / Save PDF Summary" from Step 06.
 */
export const AssessmentPrintReport: React.FC<AssessmentPrintReportProps> = React.memo(({
  addressLabel,
  location,
  elevationM,
  provider,
  currentRatePlan,
  gridMode,
  householdProfile,
  monthlyUsageKwh,
  importedLoad = null,
  rankedPlanes,
  climate,
  panelSpec,
  batterySpec,
  taxCreditPct,
  solarFlatRebateUsd,
  batteryFlatRebateUsd,
  annualBatteryVppCreditUsd,
  utilityEscalationPct,
  financingOptions = DEFAULT_FINANCING_OPTIONS,
  recommendation,
}) => {
  const isOffGrid = gridMode === 'off-grid'
  const isZeroExport = gridMode === 'zero-export'
  const activeEval = recommendation.evaluations.selectedRecommended
  const activePlan =
    provider.ratePlans.find((p) => p.id === activeEval.ratePlanId) ?? currentRatePlan
  const isNetBilling =
    !isOffGrid &&
    !isZeroExport &&
    (gridMode === 'net-billing' || activePlan.netMetering.mode === 'avoided-cost-instant')
  const gridModeLabel = isOffGrid
    ? 'Off-Grid (Standalone)'
    : isZeroExport
      ? 'Zero-Export (Non-Export)'
      : isNetBilling
        ? 'Net Billing (NEM 3.0)'
        : 'Grid-Tied (Net Metering)'
  const offGridGenAnnualUsd = Math.round(
    activeEval.annualUnmetLoadKwh * OFF_GRID_GENERATOR_COST_PER_KWH,
  )

  const costs = estimateSystemCosts({
    panelCount: activeEval.panelCount,
    panelSpec,
    batteryUnits: activeEval.batteryUnits,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
  })
  const pctCreditUsd = Math.round(
    costs.grossUsd * (Math.max(0, Math.min(MAX_TAX_CREDIT_PCT, taxCreditPct)) / 100),
  )
  const appliedSolarFlat = activeEval.panelCount > 0 ? Math.max(0, solarFlatRebateUsd) : 0
  const appliedBatteryFlat = activeEval.batteryUnits > 0 ? Math.max(0, batteryFlatRebateUsd) : 0

  const bestSolarOnlyBill =
    recommendation.evaluations.solarOnlyByPlan.length > 0
      ? Math.min(...recommendation.evaluations.solarOnlyByPlan.map((e) => e.annualTotalBillUsd))
      : recommendation.solarOnlyBestPlanBillUsd

  const activeVppUsd =
    !isOffGrid && activeEval.batteryUnits > 0
      ? activeEval.batteryUnits * Math.max(0, annualBatteryVppCreditUsd)
      : 0

  const financialAnalysis = buildCashVsLoanFinancialAnalysis({
    solarOnlyAnnualSavingsUsd: Math.max(
      0,
      recommendation.baselineCurrentPlanBillUsd - bestSolarOnlyBill,
    ),
    totalAnnualSavingsUsd: recommendation.annualSavingsVsCurrentUsd,
    annualSolarKwh: activeEval.annualSolarKwh,
    annualLoadKwh: activeEval.annualLoadKwh,
    annualTrueUpCreditUsd: activeEval.annualTrueUpCreditUsd,
    annualVppCreditUsd: activeVppUsd,
    grossUpfrontCostUsd: costs.grossUsd,
    netUpfrontCostUsd: costs.netUsd,
    batteryGrossUsd: costs.batteryGrossUsd,
    panelSpec,
    batterySpec,
    batteryUnits: activeEval.batteryUnits,
    utilityInflationPct: utilityEscalationPct,
    financing: financingOptions,
  })
  const cashflow = financialAnalysis.cash
  const activeIsLoan = financingOptions.mode === 'loan'

  const allocByPlaneId = new Map(
    recommendation.planeAllocations.map((a) => [a.planeId, a.panelCount]),
  )

  const todayStr = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })

  const { solarOnlyOption, solarPlusBatteryOption } = recommendation
  const importedMeasuredMonths = importedLoad
    ? importedLoad.measuredMonths.filter(Boolean).length
    : 0
  const isFullYearImported = importedMeasuredMonths === 12
  const effectiveMonthlyUsage = monthlyUsageKwh ?? activeEval.months.map((m) => m.homeLoadKwh)
  const resolvedBackupReserve = resolveBatteryBackupReserve({
    householdProfile,
    monthlyUsageKwh: effectiveMonthlyUsage,
    totalBatteryCapacityKwh: activeEval.batteryCapacityKwh || batterySpec.usableCapacityKwh,
    importedLoad,
  })
  const winterOutageReserve = computeGridOutageSurvival({
    batterySpec,
    batteryUnits: activeEval.batteryUnits,
    rankedPlanes,
    panelCount: activeEval.panelCount,
    householdProfile,
    monthlyUsageKwh: effectiveMonthlyUsage,
    climate,
    importedLoad,
    season: 'winter',
    weather: 'typical',
    startSocMode: 'reserve',
    withSoftStarter: false,
  })
  const winterOutageStorm = computeGridOutageSurvival({
    batterySpec,
    batteryUnits: activeEval.batteryUnits,
    rankedPlanes,
    panelCount: activeEval.panelCount,
    householdProfile,
    monthlyUsageKwh: effectiveMonthlyUsage,
    climate,
    importedLoad,
    season: 'winter',
    weather: 'cloudy-storm',
    startSocMode: 'storm-watch',
    withSoftStarter: false,
  })
  const installLocationLabel =
    (batterySpec.installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION) === 'indoor-conditioned'
      ? 'Conditioned Indoor'
      : (batterySpec.installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION) === 'outdoor'
        ? 'Outdoor Exterior Wall'
        : 'Unconditioned Garage'
  const backupSummaryText = resolvedBackupReserve.enabled
    ? ` · Backup target: ${resolvedBackupReserve.summaryLabel}`
    : ''
  const effectiveEvs = getEffectiveEvVehicles(householdProfile)
  const evFleetSummaryText =
    effectiveEvs.length > 0
      ? (() => {
          const avgDailyMi = effectiveEvs.reduce(
            (s, ev) => s + computeEvEnergySummary(ev, climate).avgDailyMiles,
            0,
          )
          return effectiveEvs.length === 1
            ? ` · 1 EV (${Math.round(avgDailyMi)} mi/day avg, ${effectiveEvs[0].chargerPowerKw} kW)`
            : ` · ${effectiveEvs.length} EVs (${Math.round(avgDailyMi)} mi/day total)`
        })()
      : ''

  return (
    <div className="hidden print:block bg-white text-[#171917] text-[11px] leading-relaxed p-0">
      {/* Report Header */}
      <div className="border-b-2 border-[#171917] pb-3 mb-4 flex items-end justify-between gap-4">
        <div>
          <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#C45514]">
            Free The Sun ({APP_VERSION}) · Independent Solar &amp; Storage Assessment
          </div>
          <h1 className="text-xl font-bold tracking-tight text-[#171917] mt-0.5">
            Rooftop Solar &amp; Home Battery Summary Report
          </h1>
          <div className="text-[11px] text-[#5A5F5A] mt-0.5">
            {addressLabel || 'Custom Property Coordinates'} · {location.lat.toFixed(4)}°,{' '}
            {location.lng.toFixed(4)}° · Elev. {Math.round(elevationM * 3.28084).toLocaleString()} ft
          </div>
        </div>
        <div className="text-right font-mono-num text-[10px] text-[#5A5F5A] shrink-0">
          <div>Generated: {todayStr}</div>
          <div>
            Mode: <strong className="text-[#171917]">{gridModeLabel}</strong>
          </div>
          {!isOffGrid && (
            <div>
              Utility: <strong className="text-[#171917]">{provider.shortName}</strong> ({currentRatePlan.code})
            </div>
          )}
          {importedLoad && importedMeasuredMonths > 0 && (
            <div>
              Load Data:{' '}
              <strong className="text-[#171917]">
                {importedLoad.sourceLabel} ({importedMeasuredMonths}/12 mo · {importedLoad.intervalMinutes}-min)
              </strong>
            </div>
          )}
        </div>
      </div>

      {/* Verdict & Key Insights */}
      <section className="mb-4 p-3 rounded border border-[#D9D4C9] bg-[#FAF9F6] break-inside-avoid">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#171917]">{recommendation.verdictTitle}</h2>
          <span className="font-mono-num text-[10px] font-semibold px-2 py-0.5 rounded bg-[#171917] text-white">
            Roof Solar Fitness: {recommendation.overallFitnessScore}/100
          </span>
        </div>
        <p className="text-[11px] text-[#5A5F5A] mt-1">{recommendation.verdictSummary}</p>
        {recommendation.honestInsights.length > 0 && (
          <ul className="mt-2 pt-2 border-t border-[#E6E2D8] space-y-1 text-[10.5px]">
            {recommendation.honestInsights.map((insight, idx) => (
              <li key={idx}>• {insight}</li>
            ))}
          </ul>
        )}
      </section>

      {/* Active Configuration + Estimated Net Cost + Financial Roundup */}
      <section className="mb-4 grid grid-cols-2 gap-4 break-inside-avoid">
        <div className="border border-[#D9D4C9] rounded p-3 space-y-1.5">
          <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold">
            Simulated System &amp; Net Cost
          </h3>
          <div className="text-xs font-bold text-[#171917]">
            {activeEval.systemSizeKw} kW Solar ({activeEval.panelCount} × {panelSpec.wattageW}W)
            {activeEval.batteryUnits > 0
              ? ` + ${activeEval.batteryUnits}× Battery (${activeEval.batteryCapacityKwh} kWh)`
              : ' Only'}
          </div>
          <div className="text-[10.5px] text-[#5A5F5A]">
            {isOffGrid ? (
              <>
                Mode: <strong className="text-[#171917]">Standalone Off-Grid (No Utility)</strong>
              </>
            ) : (
              <>
                Simulated Rate Plan:{' '}
                <strong className="text-[#171917]">{activeEval.ratePlanCode}</strong> ({activePlan.name})
                {isZeroExport ? ' · Zero-Export' : isNetBilling ? ' · Net Billing (NEM 3.0)' : ''}
              </>
            )}
            {activeEval.batteryUnits > 1 && (
              <>
                {' · '}
                {batterySpec.expansionArchitecture === 'stacked-inverters'
                  ? 'Stacked Full Inverters'
                  : '1 Hybrid Inverter + DC Expansion'}
              </>
            )}
          </div>
          <div className="pt-1.5 border-t border-[#E6E2D8] font-mono-num text-[10.5px] space-y-0.5">
            <div className="flex justify-between">
              <span>Solar Array (${panelSpec.installedCostPerWatt.toFixed(2)}/W)</span>
              <span>${(costs.grossUsd - costs.batteryGrossUsd).toLocaleString()}</span>
            </div>
            <div className="flex justify-between">
              <span>Battery Storage ({activeEval.batteryUnits} module{activeEval.batteryUnits === 1 ? '' : 's'})</span>
              <span>${costs.batteryGrossUsd.toLocaleString()}</span>
            </div>
            <div className="flex justify-between font-semibold pt-0.5 border-t border-[#E6E2D8]">
              <span>Gross System Cost</span>
              <span>${costs.grossUsd.toLocaleString()}</span>
            </div>
            {pctCreditUsd > 0 && (
              <div className="flex justify-between text-[#1B5E3A]">
                <span>Percentage Credit ({taxCreditPct}%)</span>
                <span>-${pctCreditUsd.toLocaleString()}</span>
              </div>
            )}
            {appliedSolarFlat > 0 && (
              <div className="flex justify-between text-[#1B5E3A]">
                <span>Flat Solar Rebate</span>
                <span>-${appliedSolarFlat.toLocaleString()}</span>
              </div>
            )}
            {appliedBatteryFlat > 0 && (
              <div className="flex justify-between text-[#1B5E3A]">
                <span>Flat Battery Rebate</span>
                <span>-${appliedBatteryFlat.toLocaleString()}</span>
              </div>
            )}
            <div className="flex justify-between font-bold text-xs pt-1 border-t border-[#171917]">
              <span>Estimated Net Out-of-Pocket</span>
              <span>${costs.netUsd.toLocaleString()}</span>
            </div>
          </div>
        </div>

        <div className="border border-[#D9D4C9] rounded p-3 space-y-1.5">
          <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold">
            {isOffGrid ? 'Off-Grid Autonomy & 25-Year Lifecycle' : '25-Year Financial Roundup'}
          </h3>
          {isOffGrid ? (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono-num text-[10.5px]">
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">Annual Autonomy</div>
                <div className="font-bold text-xs text-[#1B5E3A]">{activeEval.autonomyPct}%</div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">Worst Month (2-Day Storm)</div>
                <div className="font-bold text-xs">
                  {activeEval.worstMonthName}: {activeEval.worstMonthAutonomyPct}%
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">Winter Battery Storage</div>
                <div className="font-bold text-xs">~{activeEval.winterDaysOfAutonomy} days</div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">Backup Generator Est.</div>
                <div className="font-bold text-xs text-[#9F2323]">
                  {activeEval.annualUnmetLoadKwh.toLocaleString()} kWh/yr (~$
                  {offGridGenAnnualUsd.toLocaleString()}/yr)
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">Curtailed Summer Solar</div>
                <div className="font-bold text-xs text-[#B45309]">
                  {activeEval.annualCurtailedSolarKwh.toLocaleString()} kWh/yr
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">25-Yr Lifecycle Cost</div>
                <div className="font-bold text-xs">
                  ${(costs.netUsd + cashflow.batteryReplacementCostUsd + offGridGenAnnualUsd * 25).toLocaleString()}
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-mono-num text-[10.5px]">
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  Years to Breakeven ({activeIsLoan ? 'Loan' : 'Cash'})
                </div>
                <div className="font-bold text-xs">
                  {(activeIsLoan ? financialAnalysis.loan.breakevenYears : cashflow.breakevenYears) !==
                  null
                    ? `${activeIsLoan ? financialAnalysis.loan.breakevenYears : cashflow.breakevenYears} yrs`
                    : 'Never'}
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  {activeIsLoan ? 'Est. Loan Payment' : 'Year-1 Bill Savings'}
                </div>
                <div className="font-bold text-xs text-[#1B5E3A]">
                  {activeIsLoan
                    ? `$${financialAnalysis.loan.initialMonthlyPaymentUsd.toLocaleString()}/mo (${financingOptions.loanAprPct}% · ${financingOptions.loanTermYears}y)`
                    : `$${Math.round(recommendation.annualSavingsVsCurrentUsd).toLocaleString()}/yr`}
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  25-Yr Net Profit (P10–P90)
                </div>
                <div
                  className={`font-bold text-xs ${
                    financialAnalysis.sensitivity.p50.net25YrUsd >= 0
                      ? 'text-[#1B5E3A]'
                      : 'text-[#9F2323]'
                  }`}
                >
                  {financialAnalysis.sensitivity.p50.net25YrUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.sensitivity.p50.net25YrUsd).toLocaleString()}{' '}
                  <span className="font-normal text-[9.5px] text-[#5A5F5A]">
                    ({financialAnalysis.sensitivity.p10.net25YrUsd >= 0 ? '+' : '-'}$
                    {Math.round(Math.abs(financialAnalysis.sensitivity.p10.net25YrUsd) / 1000)}k to{' '}
                    {financialAnalysis.sensitivity.p90.net25YrUsd >= 0 ? '+' : '-'}$
                    {Math.round(Math.abs(financialAnalysis.sensitivity.p90.net25YrUsd) / 1000)}k)
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  Net Present Value (NPV @ {financingOptions.investmentReturnPct.toFixed(1)}%)
                </div>
                <div
                  className={`font-bold text-xs ${
                    financialAnalysis.sensitivity.p50.npvUsd >= 0
                      ? 'text-[#1B5E3A]'
                      : 'text-[#9F2323]'
                  }`}
                >
                  {financialAnalysis.sensitivity.p50.npvUsd >= 0 ? '+' : '-'}$
                  {Math.abs(financialAnalysis.sensitivity.p50.npvUsd).toLocaleString()}
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  Cash vs. Loan (25-Yr Wealth)
                </div>
                <div className="font-bold text-xs">
                  {financialAnalysis.comparison.winner === 'loan'
                    ? `Loan +$${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()}`
                    : financialAnalysis.comparison.winner === 'cash'
                      ? `Cash +$${Math.abs(financialAnalysis.comparison.loanVsCash25YrWealthDeltaUsd).toLocaleString()}`
                      : 'Tie'}{' '}
                  <span className="font-normal text-[9.5px] text-[#5A5F5A]">
                    (Retained int: +${financialAnalysis.loan.retainedCashInterestEarnedUsd.toLocaleString()})
                  </span>
                </div>
              </div>
              <div>
                <div className="text-[9.5px] font-sans text-[#5A5F5A]">
                  {isZeroExport ? 'Curtailed Solar (Zero-Export)' : 'Effective Solar LCOE'}
                </div>
                <div
                  className={`font-bold text-xs ${isZeroExport ? 'text-[#B45309]' : 'text-[#171917]'}`}
                >
                  {isZeroExport
                    ? `${activeEval.annualCurtailedSolarKwh.toLocaleString()} kWh/yr`
                    : (activeIsLoan
                          ? financialAnalysis.loan.effectiveLcoeUsdPerKwh
                          : cashflow.effectiveLcoeUsdPerKwh) !== null
                      ? `${(((activeIsLoan ? financialAnalysis.loan.effectiveLcoeUsdPerKwh : cashflow.effectiveLcoeUsdPerKwh) ?? 0) * 100).toFixed(1)}¢/kWh`
                      : 'N/A'}
                </div>
              </div>
            </div>
          )}
          <div className="pt-1.5 border-t border-[#E6E2D8] text-[9.5px] text-[#5A5F5A]">
            Assumptions: {utilityEscalationPct.toFixed(1)}%/yr utility escalation ·{' '}
            {panelSpec.annualDegradationPct}%/yr PV degradation
            {activeEval.batteryUnits > 0
              ? ` · ${batterySpec.annualDegradationPct}%/yr battery fade${
                  cashflow.replacementYear
                    ? ` · Yr-${cashflow.replacementYear} pack swap (+$${cashflow.batteryReplacementCostUsd.toLocaleString()})`
                    : ''
                }${activeVppUsd > 0 ? ` · $${activeVppUsd.toLocaleString()}/yr VPP credit` : ''}`
              : ''}
            .{' '}
            {importedLoad && isFullYearImported ? (
              <>
                Load telemetry: {importedLoad.sourceLabel} ({importedLoad.intervalMinutes}-min
                intervals, {importedLoad.dateRangeStartIso} → {importedLoad.dateRangeEndIso}),{' '}
                {Math.round(activeEval.annualLoadKwh).toLocaleString()} kWh/yr load
                {backupSummaryText}.
              </>
            ) : (
              <>
                Home profile: {householdProfile.homeSizeSqFt.toLocaleString()} sq ft (
                {getHomeEnvelopeSpec(householdProfile.homeEnvelope).shortLabel} envelope),{' '}
                {householdProfile.householdSize} occupants,{' '}
                {Math.round(activeEval.annualLoadKwh).toLocaleString()} kWh/yr load
                {importedLoad && importedMeasuredMonths > 0
                  ? ` (${importedMeasuredMonths}/12 mo imported + Step 01 extrapolated)`
                  : ''}
                {evFleetSummaryText}
                {backupSummaryText}.
              </>
            )}
            {!isOffGrid && (
              <>
                {' '}
                NPV (Net Present Value) expresses 25 years of savings and payments in today&apos;s
                dollars relative to investing at {financingOptions.investmentReturnPct.toFixed(1)}%/yr
                (positive = beats that investment).
              </>
            )}
          </div>
        </div>
      </section>

      {/* Recommended Options Side-by-Side */}
      <section className="mb-4 break-inside-avoid">
        <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold mb-1.5">
          {isOffGrid
            ? 'Auto-Sized Off-Grid Options Comparison'
            : `Auto-Sized Options Comparison (vs. Baseline ${formatBill(recommendation.baselineCurrentPlanBillUsd)}/yr)`}
        </h3>
        {isOffGrid ? (
          <table className="w-full border-collapse border border-[#D9D4C9] text-[10.5px] font-mono-num">
            <thead>
              <tr className="bg-[#F5F3EE] text-left font-sans text-[10px] text-[#5A5F5A]">
                <th className="p-1.5 border border-[#D9D4C9]">Configuration</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Annual Autonomy</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Worst Month</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Winter Storage</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Gen Backup (kWh/yr)</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Est. Net Cost</th>
              </tr>
            </thead>
            <tbody>
              {[
                {
                  opt: solarOnlyOption,
                  prefix: 'Option A · Generator-Assisted',
                  rec: recommendation.autoRecommendedOption === 'solar-only',
                },
                {
                  opt: solarPlusBatteryOption,
                  prefix: 'Option B · High-Autonomy',
                  rec: recommendation.autoRecommendedOption === 'solar-plus-battery',
                },
              ].map(({ opt, prefix, rec }) => (
                <tr key={prefix}>
                  <td className="p-1.5 border border-[#D9D4C9] font-sans font-semibold">
                    {prefix} ({opt.systemSizeKw} kW + {opt.batteryUnits}× / {opt.batteryCapacityKwh} kWh)
                    {rec ? ' [Recommended]' : ''}
                  </td>
                  <td className="p-1.5 border border-[#D9D4C9] text-right">
                    {opt.evaluation.autonomyPct}%
                  </td>
                  <td className="p-1.5 border border-[#D9D4C9] text-right">
                    {opt.evaluation.worstMonthName}: {opt.evaluation.worstMonthAutonomyPct}%
                  </td>
                  <td className="p-1.5 border border-[#D9D4C9] text-right">
                    ~{opt.evaluation.winterDaysOfAutonomy} days
                  </td>
                  <td className="p-1.5 border border-[#D9D4C9] text-right">
                    {opt.evaluation.annualUnmetLoadKwh.toLocaleString()}
                  </td>
                  <td className="p-1.5 border border-[#D9D4C9] text-right">
                    ${opt.estimatedNetCostUsd.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse border border-[#D9D4C9] text-[10.5px] font-mono-num">
          <thead>
            <tr className="bg-[#F5F3EE] text-left font-sans text-[10px] text-[#5A5F5A]">
              <th className="p-1.5 border border-[#D9D4C9]">Configuration</th>
              <th className="p-1.5 border border-[#D9D4C9]">Best Plan</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">Offset</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">Yr-1 Bill</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">Yr-1 Savings</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">Est. Net Cost</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">Breakeven</th>
              <th className="p-1.5 border border-[#D9D4C9] text-right">25-Yr Net</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="p-1.5 border border-[#D9D4C9] font-sans font-semibold">
                Option A · Solar Only ({solarOnlyOption.systemSizeKw} kW / {solarOnlyOption.panelCount} panels)
                {recommendation.autoRecommendedOption === 'solar-only' ? ' [Recommended]' : ''}
              </td>
              <td className="p-1.5 border border-[#D9D4C9]">{solarOnlyOption.ratePlanCode}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">{solarOnlyOption.solarOffsetPct}%</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">{formatBill(solarOnlyOption.annualBillUsd)}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">${Math.round(solarOnlyOption.annualSavingsVsCurrentUsd).toLocaleString()}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">${solarOnlyOption.estimatedNetCostUsd.toLocaleString()}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">
                {solarOnlyOption.breakevenYears !== null ? `${solarOnlyOption.breakevenYears} yrs` : 'Never'}
              </td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">
                {solarOnlyOption.twentyFiveYearNetSavingsUsd >= 0 ? '+' : '-'}$
                {Math.abs(solarOnlyOption.twentyFiveYearNetSavingsUsd).toLocaleString()}
              </td>
            </tr>
            <tr>
              <td className="p-1.5 border border-[#D9D4C9] font-sans font-semibold">
                Option B · Solar + {solarPlusBatteryOption.batteryUnits}× Battery ({solarPlusBatteryOption.systemSizeKw} kW + {solarPlusBatteryOption.batteryCapacityKwh} kWh)
                {recommendation.autoRecommendedOption === 'solar-plus-battery' ? ' [Recommended]' : ''}
              </td>
              <td className="p-1.5 border border-[#D9D4C9]">{solarPlusBatteryOption.ratePlanCode}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">{solarPlusBatteryOption.solarOffsetPct}%</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">{formatBill(solarPlusBatteryOption.annualBillUsd)}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">${Math.round(solarPlusBatteryOption.annualSavingsVsCurrentUsd).toLocaleString()}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">${solarPlusBatteryOption.estimatedNetCostUsd.toLocaleString()}</td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">
                {solarPlusBatteryOption.breakevenYears !== null ? `${solarPlusBatteryOption.breakevenYears} yrs` : 'Never'}
              </td>
              <td className="p-1.5 border border-[#D9D4C9] text-right">
                {solarPlusBatteryOption.twentyFiveYearNetSavingsUsd >= 0 ? '+' : '-'}$
                {Math.abs(solarPlusBatteryOption.twentyFiveYearNetSavingsUsd).toLocaleString()}
              </td>
            </tr>
          </tbody>
        </table>
        )}
      </section>

      {/* Roof Planes Layout Summary */}
      {rankedPlanes.length > 0 && (
        <section className="mb-4 break-inside-avoid">
          <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold mb-1.5">
            Roof Plane Geometry &amp; Solar Yield (Preliminary Layout)
          </h3>
          <table className="w-full border-collapse border border-[#D9D4C9] text-[10.5px] font-mono-num">
            <thead>
              <tr className="bg-[#F5F3EE] text-left font-sans text-[10px] text-[#5A5F5A]">
                <th className="p-1.5 border border-[#D9D4C9]">Roof Plane</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Area</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Tilt / Azimuth</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Shade / Snow Loss</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Active / Max Panels</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Est. Annual Yield</th>
                <th className="p-1.5 border border-[#D9D4C9] text-right">Fitness</th>
              </tr>
            </thead>
            <tbody>
              {rankedPlanes.map((p) => {
                const activeCount = allocByPlaneId.get(p.planeId) ?? 0
                return (
                  <tr key={p.planeId}>
                    <td className="p-1.5 border border-[#D9D4C9] font-sans font-medium">{p.planeName}</td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">
                      {Math.round(p.slopedAreaM2 * 10.7639).toLocaleString()} ft²
                    </td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">
                      {p.tiltDeg.toFixed(1)}° / {Math.round(p.azimuthDeg)}°
                    </td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">
                      {p.effectiveShadeLossPct}%
                      {(p.annualSnowLossPct ?? 0) >= 0.5 ? ` / ${p.annualSnowLossPct?.toFixed(1)}%` : ''}
                    </td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">
                      {activeCount} / {p.maxPanels}
                    </td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">
                      {Math.round(activeCount * p.annualKwhPerPanel).toLocaleString()} kWh
                    </td>
                    <td className="p-1.5 border border-[#D9D4C9] text-right">{p.fitnessScorePct}/100</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}

      {/* 12-Month Solar vs. Load & Bill Table */}
      <section className="mb-4 break-inside-avoid">
        <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold mb-1.5">
          {isOffGrid
            ? '12-Month Off-Grid Production, Curtailed Surplus, Backup Generator & Autonomy'
            : `12-Month Production, Consumption, Weather & Estimated Utility Bill (${activeEval.ratePlanCode}${isZeroExport ? ' · Zero-Export' : ''})`}
        </h3>
        <table className="w-full border-collapse border border-[#D9D4C9] text-[10px] font-mono-num">
          <thead>
            <tr className="bg-[#F5F3EE] text-left font-sans text-[9.5px] text-[#5A5F5A]">
              <th className="p-1 border border-[#D9D4C9]">Month</th>
              <th className="p-1 border border-[#D9D4C9] text-right">High / Low</th>
              <th className="p-1 border border-[#D9D4C9] text-right">Solar Cloud</th>
              <th className="p-1 border border-[#D9D4C9] text-right">Load (kWh)</th>
              <th className="p-1 border border-[#D9D4C9] text-right">Solar (kWh)</th>
              {isOffGrid ? (
                <>
                  <th className="p-1 border border-[#D9D4C9] text-right">Curtailed (kWh)</th>
                  <th className="p-1 border border-[#D9D4C9] text-right">Unmet / Gen (kWh)</th>
                  <th className="p-1 border border-[#D9D4C9] text-right">Autonomy</th>
                </>
              ) : (
                <>
                  <th className="p-1 border border-[#D9D4C9] text-right">Peak kW</th>
                  <th className="p-1 border border-[#D9D4C9] text-right">
                    {isZeroExport ? 'Curtailed (kWh)' : 'True-Up Credit'}
                  </th>
                  <th className="p-1 border border-[#D9D4C9] text-right">Est. Bill</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {activeEval.months.map((m, idx) => {
              const c = climate[idx]
              const hiF = c?.avgHighTempC !== undefined ? cToF(c.avgHighTempC) : cToF((c?.avgTempC ?? 10) + 7.5)
              const loF = c?.avgLowTempC !== undefined ? cToF(c.avgLowTempC) : cToF((c?.avgTempC ?? 10) - 7.5)
              const mAutonomy =
                m.homeLoadKwh > 0
                  ? Math.max(0, Math.min(100, Math.round((1 - m.unmetLoadKwh / m.homeLoadKwh) * 100)))
                  : 100
              return (
                <tr key={m.month}>
                  <td className="p-1 border border-[#D9D4C9] font-sans font-medium">{m.monthName}</td>
                  <td className="p-1 border border-[#D9D4C9] text-right">{hiF}° / {loF}°F</td>
                  <td className="p-1 border border-[#D9D4C9] text-right">{m.cloudCoverPct}%</td>
                  <td className="p-1 border border-[#D9D4C9] text-right">{m.homeLoadKwh.toLocaleString()}</td>
                  <td className="p-1 border border-[#D9D4C9] text-right">{m.solarGenerationKwh.toLocaleString()}</td>
                  {isOffGrid ? (
                    <>
                      <td className="p-1 border border-[#D9D4C9] text-right text-[#B45309]">
                        {m.curtailedSolarKwh.toLocaleString()}
                      </td>
                      <td className="p-1 border border-[#D9D4C9] text-right text-[#9F2323]">
                        {m.unmetLoadKwh.toLocaleString()}
                      </td>
                      <td className="p-1 border border-[#D9D4C9] text-right font-semibold">
                        {mAutonomy}%
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="p-1 border border-[#D9D4C9] text-right">{m.peakDemandKw.toFixed(2)}</td>
                      <td
                        className={`p-1 border border-[#D9D4C9] text-right ${
                          isZeroExport ? 'text-[#B45309]' : 'text-[#1B5E3A]'
                        }`}
                      >
                        {isZeroExport
                          ? m.curtailedSolarKwh.toLocaleString()
                          : m.trueUpCreditUsd > 0
                            ? `-$${m.trueUpCreditUsd.toFixed(2)}`
                            : '—'}
                      </td>
                      <td className="p-1 border border-[#D9D4C9] text-right font-semibold">
                        {m.totalBillUsd < 0
                          ? `-$${Math.abs(m.totalBillUsd).toFixed(2)}`
                          : `$${m.totalBillUsd.toFixed(2)}`}
                      </td>
                    </>
                  )}
                </tr>
              )
            })}
            <tr className="bg-[#F5F3EE] font-bold">
              <td className="p-1 border border-[#D9D4C9] font-sans" colSpan={3}>
                Annual Total{!isOffGrid && activeVppUsd > 0 ? ` (incl. -$${Math.round(activeVppUsd).toLocaleString()} VPP)` : ''}
              </td>
              <td className="p-1 border border-[#D9D4C9] text-right">
                {Math.round(activeEval.annualLoadKwh).toLocaleString()}
              </td>
              <td className="p-1 border border-[#D9D4C9] text-right">
                {Math.round(activeEval.annualSolarKwh).toLocaleString()}
              </td>
              {isOffGrid ? (
                <>
                  <td className="p-1 border border-[#D9D4C9] text-right text-[#B45309]">
                    {activeEval.annualCurtailedSolarKwh.toLocaleString()}
                  </td>
                  <td className="p-1 border border-[#D9D4C9] text-right text-[#9F2323]">
                    {activeEval.annualUnmetLoadKwh.toLocaleString()}
                  </td>
                  <td className="p-1 border border-[#D9D4C9] text-right">
                    {activeEval.autonomyPct}%
                  </td>
                </>
              ) : (
                <>
                  <td className="p-1 border border-[#D9D4C9] text-right">—</td>
                  <td
                    className={`p-1 border border-[#D9D4C9] text-right ${
                      isZeroExport ? 'text-[#B45309]' : 'text-[#1B5E3A]'
                    }`}
                  >
                    {isZeroExport
                      ? activeEval.annualCurtailedSolarKwh.toLocaleString()
                      : `-$${Math.round(activeEval.annualTrueUpCreditUsd).toLocaleString()}`}
                  </td>
                  <td className="p-1 border border-[#D9D4C9] text-right">
                    {formatBill(activeEval.annualTotalBillUsd - activeVppUsd)}
                  </td>
                </>
              )}
            </tr>
          </tbody>
        </table>
      </section>

      {/* Grid Outage Survival & Battery Realism Summary */}
      <section className="mb-4 p-3 rounded border border-[#D9D4C9] bg-[#FAF9F6] break-inside-avoid space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A] font-semibold">
            Grid Outage Survival &amp; Battery Realism (Winter 6 PM Onset)
          </h3>
          {activeEval.batteryUnits > 0 && (
            <span className="text-[10px] font-mono-num text-[#5A5F5A]">
              Location: <strong className="text-[#171917]">{installLocationLabel}</strong> ·{' '}
              Inverter: <strong className="text-[#171917]">{winterOutageReserve.inverterContinuousKw} kW / {winterOutageReserve.inverterSurgeLraAmps} A LRA</strong>
            </span>
          )}
        </div>
        {!winterOutageReserve.hasBackupCapability ? (
          <p className="text-[10.5px] text-[#5A5F5A]">
            <strong>Solar-Only (0 Batteries):</strong> Grid-tied inverters shut down automatically during utility outages (IEEE 1547 anti-islanding) — 0 hrs outage backup.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2 font-mono-num text-[10px] pt-1">
              <div>
                <div className="font-sans text-[9.5px] text-[#5A5F5A]">Critical (Typical · Reserve)</div>
                <div className="font-bold text-[#171917]">
                  {winterOutageReserve.criticalLoads.isIndefinite
                    ? 'Indefinite (7+ d)'
                    : `${winterOutageReserve.criticalLoads.survivalHours.toFixed(1)} hrs`}
                </div>
              </div>
              <div>
                <div className="font-sans text-[9.5px] text-[#5A5F5A]">Whole-Home (Typical · Reserve)</div>
                <div className="font-bold text-[#171917]">
                  {winterOutageReserve.wholeHome.isIndefinite
                    ? 'Indefinite (7+ d)'
                    : `${winterOutageReserve.wholeHome.survivalHours.toFixed(1)} hrs`}
                </div>
              </div>
              <div>
                <div className="font-sans text-[9.5px] text-[#5A5F5A]">Critical (Cloudy · 100% Storm)</div>
                <div className="font-bold text-[#171917]">
                  {winterOutageStorm.criticalLoads.isIndefinite
                    ? 'Indefinite (7+ d)'
                    : `${winterOutageStorm.criticalLoads.survivalHours.toFixed(1)} hrs`}
                </div>
              </div>
              <div>
                <div className="font-sans text-[9.5px] text-[#5A5F5A]">Annual Standby / Thermal</div>
                <div className="font-bold text-[#171917]">
                  {(activeEval.annualBatteryStandbyKwh ?? 0).toLocaleString()} kWh idle
                  {(activeEval.annualBatteryHeaterKwh ?? 0) > 0
                    ? ` + ${(activeEval.annualBatteryHeaterKwh ?? 0).toLocaleString()} heat`
                    : ''}
                  {(activeEval.worstMonthThermalDeratePct ?? 0) >= 0.5
                    ? ` (−${activeEval.worstMonthThermalDeratePct}% winter cap)`
                    : ''}
                </div>
              </div>
            </div>
            <p className="text-[10px] text-[#5A5F5A] pt-1 border-t border-[#E6E2D8]">
              <strong>Motor Surge Status:</strong> {winterOutageReserve.summaryAdvisory}
            </p>
          </>
        )}
      </section>

      {/* Preliminary Engineering Disclaimer */}
      <div className="border-t border-[#D9D4C9] pt-2 text-[9.5px] text-[#5A5F5A] leading-snug space-y-1">
        <p>
          <strong>Preliminary Engineering Estimate:</strong> Panel placements, energy yields, and
          financial projections generated by Free The Sun ({APP_VERSION}) are preliminary estimates
          for homeowner comparison and educational use only. Consult a licensed solar installer,
          structural engineer, and your electric utility to verify final roof layout, fire setbacks,
          shading measurements, structural capacity, electrical service limits, and active tariff terms.
        </p>
        <p className="text-[9px] text-[#6E736D]">
          © {COPYRIGHT_YEAR} {COPYRIGHT_HOLDER} · Licensed under {APP_LICENSE_SHORT} ({SOURCE_REPO_URL})
        </p>
      </div>
    </div>
  )
})
