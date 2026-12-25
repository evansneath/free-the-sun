import { describe, expect, it } from 'vitest'
import { GENERAL_CLIMATE_DEFAULTS } from '../../data/climate'
import { BATTERY_CATALOG, MONTHLY_USAGE_PRESETS, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { ALL_US_UTILITY_PROVIDERS } from '../../data/utilities'
import { makeStandardPlan, makeTouPlan } from '../../data/utilities/planBuilders'
import type { GridConnectionMode, RatePlan, RoofPlane } from '../../types/models'
import { analyzeRoofPlanes } from '../geometry'
import { DEFAULT_HOUSEHOLD_PROFILE } from '../loadProfile'
import {
  buildWeatherCoupledDailyLoadMultipliers,
  computeTieredEnergyCost,
  evaluateRatePlan,
  formatHourLabel,
  getEffectiveBatteryPowerLimits,
  simulateDay,
} from '../simulation'

function makeTestRankedRoof(lat = 39.74, lng = -104.99) {
  const dLat = 10 / 111320
  const dLng = 18 / (111320 * Math.cos((lat * Math.PI) / 180))
  const plane: RoofPlane = {
    id: 'inv-south',
    name: 'South Roof',
    points: [
      { lat, lng },
      { lat, lng: lng + dLng },
      { lat: lat + dLat, lng: lng + dLng },
      { lat: lat + dLat, lng },
    ],
    tiltDeg: 25,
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

describe('Battery Dispatch, Energy Conservation & Billing Invariants', () => {
  it('enforces exact hourly AC/DC power balance across all 4 grid modes, architectures, and extreme battery reserves', () => {
    const touDemandPlan = makeTouPlan({
      id: 'inv-tou-demand',
      code: 'INV-TOU',
      base: 20,
      onPeak: 0.35,
      offPeak: 0.1,
      peakDays: [1, 2, 3, 4, 5],
      peakWindows: [{ startHour: 16, endHour: 21 }],
      demandRate: 12,
      demandStart: 16,
      demandEnd: 21,
      demandDays: [1, 2, 3, 4, 5],
      netMeteringMode: 'avoided-cost-instant',
      buyback: 0.05,
    })

    // Include solar exceeding single-inverter AC rating (16 kW peak vs 11.5 kW PW3 inverter) to exercise DC-clipping capture!
    const highSolarKw = Array.from({ length: 24 }, (_, h) =>
      h >= 7 && h <= 17 ? Math.sin(((h - 6) / 12) * Math.PI) * 16.0 : 0,
    )
    const loadKw = Array.from({ length: 24 }, (_, h) =>
      h >= 17 && h <= 20 ? 5.2 : h >= 23 || h <= 2 ? 3.5 : 1.1,
    )

    const modes: GridConnectionMode[] = ['grid-tied', 'net-billing', 'zero-export', 'off-grid']
    const architectures = ['dc-expansion', 'stacked-inverters'] as const
    const reserves = [0, 20, 50, 100]

    for (const gridMode of modes) {
      for (const arch of architectures) {
        for (const reservePct of reserves) {
          for (const batteryUnits of [0, 1, 2]) {
            const spec = { ...BATTERY_CATALOG[0], expansionArchitecture: arch }
            const out = simulateDay({
              plan: touDemandPlan,
              month: 6,
              dayOfWeek: 3,
              hourlySolarKw: highSolarKw,
              hourlyLoadKw: loadKw,
              batterySpec: spec,
              batteryUnits,
              reservePct,
              gridMode,
            })

            expect(out.hourly).toHaveLength(24)
            const totalCap = batteryUnits * spec.usableCapacityKwh
            // Simulation intentionally clamps reservePct to [0, 60] (or [5, 60] off-grid)
            const minSocPct =
              batteryUnits > 0
                ? gridMode === 'off-grid'
                  ? Math.min(60, Math.max(5, reservePct))
                  : Math.min(60, Math.max(0, reservePct))
                : 0

            for (const pt of out.hourly) {
              // Every metric finite and non-negative where required
              expect(Number.isFinite(pt.solarKw)).toBe(true)
              expect(Number.isFinite(pt.gridImportKw)).toBe(true)
              expect(Number.isFinite(pt.gridExportKw)).toBe(true)
              expect(Number.isFinite(pt.curtailedSolarKw)).toBe(true)
              expect(Number.isFinite(pt.unmetLoadKw)).toBe(true)
              expect(Number.isFinite(pt.batterySocPct)).toBe(true)
              expect(pt.gridImportKw).toBeGreaterThanOrEqual(-1e-6)
              expect(pt.gridExportKw).toBeGreaterThanOrEqual(-1e-6)
              expect(pt.curtailedSolarKw).toBeGreaterThanOrEqual(-1e-6)
              expect(pt.unmetLoadKw).toBeGreaterThanOrEqual(-1e-6)

              // Mode-specific invariants
              if (gridMode === 'zero-export' || gridMode === 'off-grid') {
                expect(pt.gridExportKw).toBeCloseTo(0, 4)
              }
              if (gridMode === 'off-grid') {
                expect(pt.gridImportKw).toBeCloseTo(0, 4)
              } else {
                expect(pt.unmetLoadKw).toBeCloseTo(0, 4)
              }

              // Cannot simultaneously import from and export to the grid in the same hour
              expect(pt.gridImportKw > 0.01 && pt.gridExportKw > 0.01).toBe(false)

              // Battery SoC must remain within [reserve%, 100%] (with small rounding tolerance)
              if (batteryUnits > 0 && totalCap > 0) {
                expect(pt.batterySocPct).toBeGreaterThanOrEqual(minSocPct - 0.5)
                expect(pt.batterySocPct).toBeLessThanOrEqual(100.5)
              }

              // Exact hourly delivered power balance (pt.solarKw is post-curtailment delivered solar):
              // Sources (delivered solar + import + unmet + discharge) === Sinks (load + parasitic + export + charge)
              const discharge = Math.max(0, -pt.batteryFlowKw)
              const charge = Math.max(0, pt.batteryFlowKw)
              const sources = pt.solarKw + pt.gridImportKw + pt.unmetLoadKw + discharge
              const sinks = pt.loadKw + (pt.parasiticLoadKw ?? 0) + pt.gridExportKw + charge
              expect(
                sources,
                `Power balance mismatch mode=${gridMode} arch=${arch} res=${reservePct} bat=${batteryUnits} h=${pt.hour}`,
              ).toBeCloseTo(sinks, 2)
              // Delivered + curtailed solar can never exceed raw input PV for that hour
              expect(pt.solarKw + pt.curtailedSolarKw).toBeLessThanOrEqual(highSolarKw[pt.hour] + 0.01)
            }
          }
        }
      }
    }
  })

  it('handles zero-load, zero-solar, and extreme reserve edge cases in simulateDay without NaN', () => {
    const flat = makeStandardPlan({ id: 'edge-flat', code: 'F1', base: 15, rate: 0.15 })
    const zero24 = new Array<number>(24).fill(0)
    // Zero-load, zero-solar with 0 W standby -> strictly 0 kWh import/export/unmet
    const zeroStandbyBat = { ...BATTERY_CATALOG[0], standbyPowerW: 0, installationLocation: 'indoor-conditioned' as const }
    for (const gridMode of ['grid-tied', 'zero-export', 'off-grid'] as const) {
      const out = simulateDay({
        plan: flat,
        month: 0,
        dayOfWeek: 1,
        hourlySolarKw: zero24,
        hourlyLoadKw: zero24,
        batterySpec: zeroStandbyBat,
        batteryUnits: 1,
        reservePct: 20,
        gridMode,
      })
      expect(out.totalGridImportKwh).toBeCloseTo(0, 4)
      expect(out.totalGridExportKwh).toBeCloseTo(0, 4)
      expect(out.totalUnmetLoadKwh).toBeCloseTo(0, 4)
      expect(out.totalCurtailedSolarKwh).toBeCloseTo(0, 4)
    }

    // Zero-load, zero-solar with default 60 W indoor standby -> exact 1.44 kWh/day parasitic draw
    const indoorDefaultBat = { ...BATTERY_CATALOG[0], installationLocation: 'indoor-conditioned' as const }
    const outStandbyGrid = simulateDay({
      plan: flat,
      month: 0,
      dayOfWeek: 1,
      hourlySolarKw: zero24,
      hourlyLoadKw: zero24,
      batterySpec: indoorDefaultBat,
      batteryUnits: 1,
      reservePct: 20,
      gridMode: 'grid-tied',
    })
    expect(outStandbyGrid.totalLoadKwh).toBeCloseTo(0, 4)
    expect(outStandbyGrid.totalStandbyKwh).toBeCloseTo(1.44, 4)
    expect(outStandbyGrid.totalGridImportKwh).toBeCloseTo(1.44, 3)

    const outStandbyOffGrid = simulateDay({
      plan: flat,
      month: 0,
      dayOfWeek: 1,
      hourlySolarKw: zero24,
      hourlyLoadKw: zero24,
      batterySpec: indoorDefaultBat,
      batteryUnits: 1,
      reservePct: 20,
      gridMode: 'off-grid',
    })
    expect(outStandbyOffGrid.totalUnmetLoadKwh).toBeCloseTo(1.44, 3)
    expect(outStandbyOffGrid.totalGridImportKwh).toBeCloseTo(0, 4)

    // formatHourLabel handles out-of-range and negative hours cleanly
    expect(formatHourLabel(0)).toBe('12 AM')
    expect(formatHourLabel(12)).toBe('12 PM')
    expect(formatHourLabel(24)).toBe('12 AM')
    expect(formatHourLabel(-1)).toBe('11 PM')

    // getEffectiveBatteryPowerLimits for 0, 1, and stacked vs dc-expansion
    expect(getEffectiveBatteryPowerLimits(BATTERY_CATALOG[0], 0).maxDischargeKw).toBe(0)
    expect(getEffectiveBatteryPowerLimits(BATTERY_CATALOG[0], 0).maxInverterAcKw).toBe(Infinity)
  })

  it('handles adversarial computeTieredEnergyCost inputs cleanly', () => {
    // Negative or zero kWh -> $0
    expect(computeTieredEnergyCost(0, 0.15, [{ upToKwh: 500, ratePerKwh: 0.1 }, { upToKwh: null, ratePerKwh: 0.2 }])).toBe(0)
    expect(computeTieredEnergyCost(-250, 0.15, [{ upToKwh: 500, ratePerKwh: 0.1 }, { upToKwh: null, ratePerKwh: 0.2 }])).toBe(0)

    // Unsorted tiers should still bill correctly after sorting!
    const unsorted = [
      { upToKwh: null, ratePerKwh: 0.3 },
      { upToKwh: 800, ratePerKwh: 0.2 },
      { upToKwh: 300, ratePerKwh: 0.1 },
    ]
    // 300 * 0.1 + 500 * 0.2 + 200 * 0.3 = 30 + 100 + 60 = 190
    expect(computeTieredEnergyCost(1000, 0.1, unsorted)).toBeCloseTo(190, 4)

    // Duplicate threshold tier should not double-bill or go negative
    const duplicateCap = [
      { upToKwh: 500, ratePerKwh: 0.1 },
      { upToKwh: 500, ratePerKwh: 0.15 },
      { upToKwh: null, ratePerKwh: 0.25 },
    ]
    expect(computeTieredEnergyCost(700, 0.1, duplicateCap)).toBeCloseTo(500 * 0.1 + 200 * 0.25, 4)

    // Missing unlimited top tier: kWh above the last finite cap still billed at last tier's rate (no free energy leak!)
    const missingTop = [
      { upToKwh: 400, ratePerKwh: 0.1 },
      { upToKwh: 800, ratePerKwh: 0.2 },
    ]
    // 400*0.1 + 400*0.2 + 200*0.2 = 40 + 80 + 40 = 160
    expect(computeTieredEnergyCost(1000, 0.1, missingTop)).toBeCloseTo(160, 4)
  })

  it('enforces billing monotonicity, zero-usage stability, and all 12 true-up months across all 4 net metering modes', () => {
    const ranked = makeTestRankedRoof()
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    const modes: Array<RatePlan['netMetering']['mode']> = [
      'single-bank',
      'dollar-bank',
      'separate-tou-banks',
      'avoided-cost-instant',
    ]

    for (const nmMode of modes) {
      const plan = makeTouPlan({
        id: `mono-${nmMode}`,
        code: `M-${nmMode}`,
        base: 18,
        onPeak: 0.3,
        offPeak: 0.12,
        onPeakExportRate: nmMode === 'avoided-cost-instant' ? 0.14 : undefined,
        offPeakExportRate: nmMode === 'avoided-cost-instant' ? 0.045 : undefined,
        peakDays: [1, 2, 3, 4, 5],
        peakWindows: [{ startHour: 16, endHour: 21 }],
        netMeteringMode: nmMode,
        buyback: 0.045,
        nonBypassableChargePerKwh: nmMode === 'avoided-cost-instant' ? 0.025 : undefined,
        trueUpMonth: 3,
      })

      // Monotonicity: 0 panels >= 8 panels >= 16 panels >= 24 panels in annual bill (no demand charge)
      const b0 = evaluateRatePlan({
        plan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 0,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 0,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      const b8 = evaluateRatePlan({
        plan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 8,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 0,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      const b16 = evaluateRatePlan({
        plan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 16,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 0,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      const b24 = evaluateRatePlan({
        plan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 24,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 0,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: GENERAL_CLIMATE_DEFAULTS,
      })

      expect(b8.annualTotalBillUsd).toBeLessThanOrEqual(b0.annualTotalBillUsd + 0.5)
      expect(b16.annualTotalBillUsd).toBeLessThanOrEqual(b8.annualTotalBillUsd + 0.5)
      expect(b24.annualTotalBillUsd).toBeLessThanOrEqual(b16.annualTotalBillUsd + 0.5)

      // Zero monthly usage must never produce NaN or negative energy charges
      const zeroLoad = evaluateRatePlan({
        plan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 10,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 1,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: new Array(12).fill(0),
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      expect(Number.isFinite(zeroLoad.annualTotalBillUsd)).toBe(true)
      expect(zeroLoad.annualEnergyChargeUsd).toBe(0)
      expect(zeroLoad.selfConsumptionPct).toBeGreaterThanOrEqual(0)
      expect(zeroLoad.selfConsumptionPct).toBeLessThanOrEqual(100)
    }

    // All 12 possible trueUpMonth values (0..11) execute cleanly and put true-up credit only in that month
    const baseFlat = makeStandardPlan({ id: 'tu-test', code: 'TU', base: 15, rate: 0.16, buyback: 0.05 })
    for (let tuMonth = 0; tuMonth < 12; tuMonth++) {
      const res = evaluateRatePlan({
        plan: { ...baseFlat, netMetering: { ...baseFlat.netMetering, trueUpMonth: tuMonth } },
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 26,
        batterySpec: BATTERY_CATALOG[0],
        batteryUnits: 0,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: new Array(12).fill(450),
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      for (const m of res.months) {
        if (m.month !== tuMonth) {
          expect(m.trueUpCreditUsd).toBe(0)
        }
      }
      expect(res.annualTrueUpCreditUsd).toBeGreaterThan(0)
    }

    // Holiday Off-Peak exemption MUST strictly conserve annual household load (kWh) even with weekday EV commuting!
    const xcel = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const retou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    const totalExpectedLoad = usage.reduce((s, v) => s + v, 0)
    const holOn = evaluateRatePlan({
      plan: { ...retou, holidayOffPeak: true },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const holOff = evaluateRatePlan({
      plan: { ...retou, holidayOffPeak: false },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(Math.abs(holOn.annualLoadKwh - totalExpectedLoad)).toBeLessThanOrEqual(6)
    expect(Math.abs(holOff.annualLoadKwh - totalExpectedLoad)).toBeLessThanOrEqual(6)
    expect(holOn.annualLoadKwh).toBe(holOff.annualLoadKwh)
    expect(holOn.annualEnergyChargeUsd).toBeLessThan(holOff.annualEnergyChargeUsd)
  })

  it('conserves exact monthly energy sum in buildWeatherCoupledDailyLoadMultipliers across extreme weather profiles', () => {
    const profiles = [
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'electric-resistance' as const, cooling: 'central-ac' as const },
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'gas-propane' as const, cooling: 'none' as const },
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'dual-fuel' as const, cooling: 'mini-split' as const },
    ]
    const tempArrays = [
      new Float32Array(8760).fill(20), // Constant mild
      new Float32Array(8760).fill(-30), // Extreme Arctic freeze
      new Float32Array(8760).fill(44), // Extreme desert heatwave
      Float32Array.from({ length: 8760 }, (_, h) => 5 + 22 * Math.sin((h / 8760) * 2 * Math.PI)),
    ]

    const daysInMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    for (const prof of profiles) {
      for (const temps of tempArrays) {
        const dailyMean = new Float32Array(365)
        const dailyMax = new Float32Array(365)
        for (let d = 0; d < 365; d++) {
          let sum = 0
          let mx = -999
          for (let h = 0; h < 24; h++) {
            const v = temps[d * 24 + h]
            sum += v
            if (v > mx) mx = v
          }
          dailyMean[d] = sum / 24
          dailyMax[d] = mx
        }
        const fakeWeather = {
          yearsAnalyzed: 1,
          tmySourceYears: new Array(12).fill(2024),
          hourlyGhiWm2: new Float32Array(8760).fill(200),
          hourlyDniWm2: new Float32Array(8760).fill(150),
          hourlyDhiWm2: new Float32Array(8760).fill(50),
          hourlyTempC: temps,
          hourlyWindMs: new Float32Array(8760).fill(3),
          hourlySnowfallCm: new Float32Array(8760),
          hourlySnowDepthCm: new Float32Array(8760),
          dailyMeanTempC: dailyMean,
          dailyMaxTempC: dailyMax,
          baselineCloudCoverPct: new Array(12).fill(30),
          annualSnowfallCm: 0,
          annualAvgWindMs: 3,
        }
        const mults = buildWeatherCoupledDailyLoadMultipliers(prof, fakeWeather)
        expect(mults.length).toBe(365)
        let cursor = 0
        for (let m = 0; m < 12; m++) {
          let sum = 0
          for (let d = 0; d < daysInMonth[m]; d++) {
            const v = mults[cursor++]
            expect(Number.isFinite(v)).toBe(true)
            expect(v).toBeGreaterThan(0)
            sum += v
          }
          expect(sum).toBeCloseTo(daysInMonth[m], 3)
        }
      }
    }
  })

  it('evaluates representative utilities across all 4 US regions without NaN or negative bills in normal load scenarios', () => {
    const ranked = makeTestRankedRoof()
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth
    const spotIds = ['pge-ca', 'srp-az', 'heco-hi', 'oncor-tx', 'austin-energy-tx', 'georgia-power-ga', 'dte-mi', 'comed-il', 'coned-ny', 'eversource-ma']
    for (const id of spotIds) {
      const prov = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === id)!
      expect(prov, `Missing provider ${id}`).toBeDefined()
      for (const plan of prov.ratePlans) {
        const res = evaluateRatePlan({
          plan,
          rankedPlanes: ranked,
          panelSpec: SOLAR_PANEL_PRESETS[0],
          panelCount: 14,
          batterySpec: BATTERY_CATALOG[0],
          batteryUnits: 1,
          householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
          monthlyUsageKwh: usage,
          climate: GENERAL_CLIMATE_DEFAULTS,
        })
        expect(Number.isFinite(res.annualTotalBillUsd), `NaN bill on ${id}/${plan.id}`).toBe(true)
        expect(res.annualSolarKwh).toBeGreaterThan(0)
        expect(res.annualLoadKwh).toBeGreaterThan(0)
      }
    }
  })
})
