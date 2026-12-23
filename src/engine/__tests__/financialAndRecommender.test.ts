import { describe, expect, it } from 'vitest'
import { GENERAL_CLIMATE_DEFAULTS } from '../../data/climate'
import { BATTERY_CATALOG, MONTHLY_USAGE_PRESETS, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { ALL_US_UTILITY_PROVIDERS } from '../../data/utilities'
import type { FinancingOptions, GridConnectionMode, RoofPlane } from '../../types/models'
import { analyzeRoofPlanes } from '../geometry'
import {
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateEssentialBackupLoadKw,
  resolveBatteryBackupReserve,
} from '../loadProfile'
import { evaluateRatePlan } from '../simulation'
import { parseSessionJson, serializeSession } from '../../utils/sessionStorage'
import {
  buildCashVsLoanFinancialAnalysis,
  buildTwentyFiveYearCashflow,
  computeSystemRecommendation,
  DEFAULT_FINANCING_OPTIONS,
  estimateRecommendedBatteryUnits,
  estimateSystemCosts,
} from '../recommender'

function makeTestRankedRoof(widthM = 18, heightM = 10, lat = 39.74, lng = -104.99) {
  const dLat = heightM / 111320
  const dLng = widthM / (111320 * Math.cos((lat * Math.PI) / 180))
  const plane: RoofPlane = {
    id: 'fin-south',
    name: 'South Roof',
    points: [
      { lat, lng },
      { lat, lng: lng + dLng },
      { lat: lat + dLat, lng: lng + dLng },
      { lat: lat + dLat, lng },
    ],
    tiltDeg: 24,
    azimuthDeg: 180,
    setbackM: 0.45,
    shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
    color: '#C45514',
    enabled: true,
  }
  return analyzeRoofPlanes({
    planes: [plane],
    latitudeDeg: lat,
    longitudeDeg: lng,
    elevationM: 1600,
    panelSpec: SOLAR_PANEL_PRESETS[0],
    climate: GENERAL_CLIMATE_DEFAULTS,
  })
}

describe('Adversarial Financial, Loan & Recommender Invariants', () => {
  const baseFinParams = {
    solarOnlyAnnualSavingsUsd: 2100,
    totalAnnualSavingsUsd: 2600,
    annualSolarKwh: 11500,
    annualLoadKwh: 11000,
    annualTrueUpCreditUsd: 35,
    annualVppCreditUsd: 0,
    grossUpfrontCostUsd: 32000,
    netUpfrontCostUsd: 22400, // 30% credit ($9,600)
    batteryGrossUsd: 13500,
    panelSpec: SOLAR_PANEL_PRESETS[0],
    batterySpec: BATTERY_CATALOG[0],
    batteryUnits: 1,
    utilityInflationPct: 2.5,
  }

  it('maintains exact wealth-to-NPV duality and break-even accuracy across extreme loan & investment parameters', () => {
    const scenarios: Array<Partial<FinancingOptions>> = [
      { loanAprPct: 0, loanTermYears: 15, downPaymentUsd: 0, dealerFeePct: 0, applyIncentivesToLoan: true, investmentReturnPct: 6 },
      { loanAprPct: 6.99, loanTermYears: 1, downPaymentUsd: 0, dealerFeePct: 0, applyIncentivesToLoan: true, investmentReturnPct: 5 },
      { loanAprPct: 6.99, loanTermYears: 10, downPaymentUsd: 5000, dealerFeePct: 12, applyIncentivesToLoan: true, investmentReturnPct: 8 },
      { loanAprPct: 6.99, loanTermYears: 20, downPaymentUsd: 0, dealerFeePct: 25, applyIncentivesToLoan: false, investmentReturnPct: 7 },
      { loanAprPct: 5.5, loanTermYears: 30, downPaymentUsd: 3000, dealerFeePct: 15, applyIncentivesToLoan: true, investmentReturnPct: 9 },
      { loanAprPct: 7.5, loanTermYears: 25, downPaymentUsd: 25000, dealerFeePct: 10, applyIncentivesToLoan: true, investmentReturnPct: 6 }, // Large down payment where incentives exceed Month-18 balance!
      { loanAprPct: 7.5, loanTermYears: 25, downPaymentUsd: 99999, dealerFeePct: 20, applyIncentivesToLoan: true, investmentReturnPct: 6 }, // Over-capped down payment
      { loanAprPct: 6.0, loanTermYears: 15, downPaymentUsd: 0, dealerFeePct: 99, applyIncentivesToLoan: true, investmentReturnPct: 0 }, // 0% discount rate + clamped dealer fee
      { loanAprPct: -5, loanTermYears: 0, downPaymentUsd: -1000, dealerFeePct: -10, applyIncentivesToLoan: true, investmentReturnPct: -4 }, // Out-of-bounds negatives
      { loanAprPct: 50, loanTermYears: 99, downPaymentUsd: 0, dealerFeePct: 40, applyIncentivesToLoan: false, investmentReturnPct: 35 }, // Extreme highs
    ]

    for (const sc of scenarios) {
      const fin: FinancingOptions = { ...DEFAULT_FINANCING_OPTIONS, mode: 'loan', ...sc }
      const res = buildCashVsLoanFinancialAnalysis({ ...baseFinParams, financing: fin })

      // Finite & non-NaN invariants
      expect(Number.isFinite(res.cash.npvUsd)).toBe(true)
      expect(Number.isFinite(res.loan.npvUsd)).toBe(true)
      expect(Number.isFinite(res.loan.initialMonthlyPaymentUsd)).toBe(true)
      expect(Number.isFinite(res.loan.postReamortMonthlyPaymentUsd)).toBe(true)
      expect(Number.isFinite(res.loan.retainedCashInterestEarnedUsd)).toBe(true)
      expect(Number.isFinite(res.loan.solarPortfolio25YrUsd)).toBe(true)
      expect(res.loan.downPaymentUsd).toBeGreaterThanOrEqual(0)
      expect(res.loan.downPaymentUsd).toBeLessThanOrEqual(baseFinParams.grossUpfrontCostUsd)
      expect(res.chartPoints).toHaveLength(26)

      // Chart range band always ordered low <= high
      for (const pt of res.chartPoints) {
        expect(pt.bandRange[0]).toBeLessThanOrEqual(pt.bandRange[1])
      }

      // Exact Wealth-to-NPV duality: (loanWealth - cashWealth) / (1 + r)^25 ≈ loanNpv - cashNpv
      const clampedR = Math.max(0, Math.min(20, fin.investmentReturnPct)) / 100
      const discountedWealthDelta =
        res.comparison.loanVsCash25YrWealthDeltaUsd / Math.pow(1 + clampedR, 25)
      expect(
        Math.abs(discountedWealthDelta - res.comparison.loanVsCashNpvDeltaUsd),
        `Duality violation for scenario ${JSON.stringify(sc)}`,
      ).toBeLessThan(15)

      // When r === 0, NPV MUST equal undiscounted 25-yr net profit and retained-cash interest === 0
      if (clampedR === 0) {
        expect(res.cash.npvUsd).toBeCloseTo(res.cash.net25YrUsd, 0)
        expect(res.loan.npvUsd).toBeCloseTo(res.loan.net25YrUsd, 0)
        expect(res.loan.retainedCashInterestEarnedUsd).toBe(0)
      }

      // When breakEvenInvestmentReturnPct is solved, evaluating at r* must yield ΔNPV ≈ 0!
      const rStar = res.comparison.breakEvenInvestmentReturnPct
      if (rStar !== null && rStar > 0 && rStar <= 20) {
        const atBreakEven = buildCashVsLoanFinancialAnalysis({
          ...baseFinParams,
          financing: { ...fin, investmentReturnPct: rStar },
        })
        expect(
          Math.abs(atBreakEven.comparison.loanVsCashNpvDeltaUsd),
          `Break-even r*=${rStar}% gave ΔNPV=${atBreakEven.comparison.loanVsCashNpvDeltaUsd} for ${JSON.stringify(sc)}`,
        ).toBeLessThan(200)
      }
    }
  })

  it('handles 0% promotional APR loan, 100% subsidized ($0 net cost) systems, and negative/zero savings without NaN', () => {
    // 1. 0% APR loan with $0 dealer fee: totalLoanInterest === 0, total payments === financed amount minus applied incentives
    const zeroApr = buildCashVsLoanFinancialAnalysis({
      ...baseFinParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 0,
        loanTermYears: 15,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 6,
      },
    })
    expect(zeroApr.loan.totalLoanInterestUsd).toBe(0)
    expect(zeroApr.loan.totalFinancingCostUsd).toBe(0)
    expect(zeroApr.loan.totalLoanPaymentsUsd).toBeCloseTo(baseFinParams.netUpfrontCostUsd, -1)
    expect(zeroApr.comparison.winner).toBe('loan')

    // 2. 100% subsidized system (netUpfrontCostUsd === 0, grossUpfrontCostUsd === 15000, incentives === 15000)
    const freeSystem = buildCashVsLoanFinancialAnalysis({
      ...baseFinParams,
      grossUpfrontCostUsd: 15000,
      netUpfrontCostUsd: 0,
      batteryGrossUsd: 0,
      batteryUnits: 0,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 6,
        loanTermYears: 15,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 6,
      },
    })
    expect(Number.isFinite(freeSystem.cash.npvUsd)).toBe(true)
    expect(Number.isFinite(freeSystem.loan.npvUsd)).toBe(true)
    expect(freeSystem.cash.breakevenYears).toBe(0)

    // 3. Zero / negative annual savings (e.g. heavily shaded roof or tiny output): breakeven must be null, never NaN/Infinity
    const zeroSavings = buildCashVsLoanFinancialAnalysis({
      ...baseFinParams,
      solarOnlyAnnualSavingsUsd: 0,
      totalAnnualSavingsUsd: -150,
      annualTrueUpCreditUsd: 0,
      financing: { ...DEFAULT_FINANCING_OPTIONS, mode: 'loan' },
    })
    expect(zeroSavings.cash.breakevenYears).toBeNull()
    expect(zeroSavings.loan.breakevenYears).toBeNull()
    expect(Number.isFinite(zeroSavings.cash.npvUsd)).toBe(true)
    expect(Number.isFinite(zeroSavings.loan.npvUsd)).toBe(true)
    for (const pt of zeroSavings.chartPoints) {
      expect(pt.bandRange[0]).toBeLessThanOrEqual(pt.bandRange[1])
    }

    // 4. Flat rebates exceeding gross cost clamp netUsd >= 0 and never produce negative net system cost
    const overSubsidized = estimateSystemCosts({
      panelCount: 6,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batteryUnits: 1,
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 50000,
      batteryFlatRebateUsd: 50000,
    })
    expect(overSubsidized.netUsd).toBe(0)
    expect(overSubsidized.grossUsd).toBeGreaterThan(0)

    // 5. buildTwentyFiveYearCashflow with battery lifespan < 12 (multiple replacements inside 25 years!)
    const shortLifeBat = { ...BATTERY_CATALOG[0], expectedLifespanYears: 8 }
    const cfMultiSwap = buildTwentyFiveYearCashflow({
      ...baseFinParams,
      batterySpec: shortLifeBat,
      batteryUnits: 1,
    })
    expect(cfMultiSwap.batteryReplacementCostUsd).toBeGreaterThan(Math.round(13500 * 0.6))
    expect(cfMultiSwap.points).toHaveLength(26)
  })

  it('handles empty roofs, zero usage, out-of-range overrides, and all 4 grid modes in computeSystemRecommendation', () => {
    const pge = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'pge-ca')!
    const ranked = makeTestRankedRoof()
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    // 1. Empty roof planes array -> 0 panels, no crashes or NaN
    const emptyRoofRec = computeSystemRecommendation({
      provider: pge,
      currentRatePlanId: pge.ratePlans[0].id,
      rankedPlanes: [],
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
    })
    expect(emptyRoofRec.recommendedPanelCount).toBe(0)
    expect(emptyRoofRec.planeAllocations).toHaveLength(0)
    expect(Number.isFinite(emptyRoofRec.evaluations.selectedRecommended.annualTotalBillUsd)).toBe(true)

    // 2. Out-of-bounds manual overrides (negative panels, huge panel count, invalid ratePlanId)
    const badOverrideRec = computeSystemRecommendation({
      provider: pge,
      currentRatePlanId: pge.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      overridePanelCount: 9999,
      overrideBatteryUnits: -3,
      overrideRatePlanId: 'does-not-exist',
    })
    const maxCap = ranked.reduce((s, r) => s + r.maxPanels, 0)
    expect(badOverrideRec.recommendedPanelCount).toBeLessThanOrEqual(maxCap)
    expect(badOverrideRec.recommendedBatteryUnits).toBeGreaterThanOrEqual(0)
    expect(pge.ratePlans.some((pl) => pl.id === badOverrideRec.recommendedRatePlanId)).toBe(true)

    // 3. Zero monthly usage across all 4 grid modes
    const modes: GridConnectionMode[] = ['grid-tied', 'net-billing', 'zero-export', 'off-grid']
    for (const gridMode of modes) {
      const zeroUseRec = computeSystemRecommendation({
        provider: pge,
        currentRatePlanId: pge.ratePlans[0].id,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        batterySpec: BATTERY_CATALOG[0],
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: new Array(12).fill(0),
        climate: GENERAL_CLIMATE_DEFAULTS,
        taxCreditPct: 30,
        gridMode,
      })
      expect(Number.isFinite(zeroUseRec.evaluations.selectedRecommended.annualTotalBillUsd)).toBe(true)
      const allocSum = zeroUseRec.planeAllocations.reduce((s, a) => s + a.panelCount, 0)
      expect(allocSum).toBe(zeroUseRec.recommendedPanelCount)
    }

    // 4. estimateRecommendedBatteryUnits stays within [1, maxUnits] even for 0 usage or 100% reserve
    expect(
      estimateRecommendedBatteryUnits({
        monthlyUsageKwh: new Array(12).fill(0),
        householdProfile: { ...DEFAULT_HOUSEHOLD_PROFILE, batteryReservePct: 100 },
        batterySpec: BATTERY_CATALOG[0],
      }),
    ).toBeGreaterThanOrEqual(1)
  })

  it('defaults to 0% credit & no battery backup, minimizes breakeven, and resolves load-shed hours/kWh backup buffers', () => {
    // 1. Default profile uses realistic neutral US defaults (no backup/EV/electric range, away 9-5, gas water heater)
    expect(DEFAULT_HOUSEHOLD_PROFILE.homeSizeSqFt).toBe(2000)
    expect(DEFAULT_HOUSEHOLD_PROFILE.occupancy).toBe('away-daytime')
    expect(DEFAULT_HOUSEHOLD_PROFILE.waterHeater).toBe('gas-propane')
    expect(DEFAULT_HOUSEHOLD_PROFILE.wantsBatteryBackup).toBe(false)
    expect(DEFAULT_HOUSEHOLD_PROFILE.batteryBackupMode).toBe('hours')
    expect(DEFAULT_HOUSEHOLD_PROFILE.batteryBackupHours).toBe(8)
    expect(DEFAULT_HOUSEHOLD_PROFILE.evCount).toBe(0)
    expect(DEFAULT_HOUSEHOLD_PROFILE.evCharging).toBe('none')
    expect(DEFAULT_HOUSEHOLD_PROFILE.electricCookingEvening).toBe(false)

    const ranked = makeTestRankedRoof(18, 10)
    const usage = MONTHLY_USAGE_PRESETS[1].kwhByMonth
    const xcel = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!

    // 2. With 0% tax credit and no battery backup desired on 1:1 net metering, Solar-Only wins on breakeven
    const noBackupRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 0,
    })
    expect(noBackupRec.autoRecommendedOption).toBe('solar-only')
    expect(noBackupRec.autoRecommendedBatteryUnits).toBe(0)
    expect(noBackupRec.recommendedBatteryUnits).toBe(0)

    // 3. When user explicitly opts into battery backup with 24 hrs load-shed, Solar + Battery is recommended & sized up
    const essentialKw = estimateEssentialBackupLoadKw(DEFAULT_HOUSEHOLD_PROFILE, usage)
    expect(essentialKw).toBeGreaterThan(0.25)
    expect(essentialKw).toBeLessThan(usage.reduce((s, v) => s + v, 0) / 8760)

    const resolvedHours = resolveBatteryBackupReserve({
      householdProfile: {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        wantsBatteryBackup: true,
        batteryBackupMode: 'hours',
        batteryBackupHours: 10,
      },
      monthlyUsageKwh: usage,
      totalBatteryCapacityKwh: 13.5,
    })
    expect(resolvedHours.enabled).toBe(true)
    expect(resolvedHours.targetReserveKwh).toBeCloseTo(10 * essentialKw, 1)
    expect(resolvedHours.effectiveReservePct).toBeCloseTo((resolvedHours.effectiveReserveKwh / 13.5) * 100, 0)

    // Fixed kWh buffer mode translates directly into exact SoC reserve % in evaluateRatePlan
    const kwhBackupProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'kwh' as const,
      batteryBackupKwh: 5.4, // 40% of 13.5 kWh
    }
    const resolvedKwh = resolveBatteryBackupReserve({
      householdProfile: kwhBackupProfile,
      monthlyUsageKwh: usage,
      totalBatteryCapacityKwh: 13.5,
    })
    expect(resolvedKwh.effectiveReserveKwh).toBeCloseTo(5.4, 1)
    expect(resolvedKwh.effectiveReservePct).toBeCloseTo(40, 0)

    const retou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    const simWithKwhBuffer = evaluateRatePlan({
      plan: retou,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 20,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      householdProfile: kwhBackupProfile,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const minSocPct = Math.min(
      ...simWithKwhBuffer.months[6].weekdayHourly.map((h) => h.batterySocPct),
    )
    expect(minSocPct).toBeGreaterThanOrEqual(39)

    // Large 24-hr backup target triggers Solar + Battery recommendation & scales up modules when needed
    const heavyBackupProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'hours' as const,
      batteryBackupHours: 24,
    }
    const backupRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: heavyBackupProfile,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 0,
    })
    expect(backupRec.autoRecommendedOption).toBe('solar-plus-battery')
    expect(backupRec.autoRecommendedBatteryUnits).toBeGreaterThanOrEqual(1)

    // 4. Session JSON defaults omitted taxCreditPct to 0 and preserves backup buffer mode/hours/kWh
    const serialized = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Test',
      elevationM: 1600,
      planes: [],
      activeProviderId: xcel.id,
      userManuallyPickedProvider: false,
      currentRatePlanId: xcel.ratePlans[0].id,
      householdProfile: kwhBackupProfile,
      monthlyUsageKwh: usage,
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 0,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const strippedObj = JSON.parse(serialized)
    delete strippedObj.taxCreditPct
    const reparsed = parseSessionJson(JSON.stringify(strippedObj))
    expect(reparsed).not.toBeNull()
    expect(reparsed?.taxCreditPct).toBe(0)
    expect(reparsed?.householdProfile.wantsBatteryBackup).toBe(true)
    expect(reparsed?.householdProfile.batteryBackupMode).toBe('kwh')
    expect(reparsed?.householdProfile.batteryBackupKwh).toBe(5.4)
  })
})
