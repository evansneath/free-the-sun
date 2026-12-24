import { describe, expect, it } from 'vitest'
import { APP_VERSION } from '../../config/app'
import { GENERAL_CLIMATE_DEFAULTS } from '../../data/climate'
import { BATTERY_CATALOG, MONTHLY_USAGE_PRESETS, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { ALL_US_UTILITY_PROVIDERS } from '../../data/utilities'
import {
  formatDemandRateSummary,
  formatDemandWindowLabel,
  formatMonthsShort,
  formatTimeWindowsShort,
} from '../../data/utilities/planBuilders'
import { validateUtilityProviderCatalog } from '../../data/utilities/registry'
import type { RoofPlane } from '../../types/models'
import { analyzeRoofPlanes } from '../geometry'
import { DEFAULT_HOUSEHOLD_PROFILE } from '../loadProfile'
import {
  evaluateRatePlan,
  getDemandRateForMonth,
  getRatePeriodForHour,
  isDemandWindowHour,
} from '../simulation'

function findPlan(providerId: string, planId: string) {
  const prov = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === providerId)
  if (!prov) throw new Error(`Provider not found: ${providerId}`)
  const plan = prov.ratePlans.find((rp) => rp.id === planId)
  if (!plan) throw new Error(`Plan not found: ${providerId}/${planId}`)
  return { prov, plan }
}

describe('US Utility Catalog Structural Integrity & Seasonal Tariffs', () => {
  it('validates every provider and rate plan in the 50-state + DC catalog', () => {
    const validated = validateUtilityProviderCatalog(ALL_US_UTILITY_PROVIDERS)
    expect(validated).not.toBeNull()
    expect(validated!.length).toBe(ALL_US_UTILITY_PROVIDERS.length)

    const seenProvIds = new Set<string>()
    const seenPlanIds = new Set<string>()

    for (const prov of ALL_US_UTILITY_PROVIDERS) {
      expect(seenProvIds.has(prov.id)).toBe(false)
      seenProvIds.add(prov.id)
      expect(prov.ratePlans.length).toBeGreaterThan(0)

      for (const plan of prov.ratePlans) {
        expect(seenPlanIds.has(plan.id)).toBe(false)
        seenPlanIds.add(plan.id)

        const seenPeriodIds = new Set<string>()
        for (const period of plan.periods) {
          expect(seenPeriodIds.has(period.id)).toBe(false)
          seenPeriodIds.add(period.id)
          expect(period.energyRatePerKwh).toBeGreaterThanOrEqual(0)

          if (period.usageTiers && period.usageTiers.length > 0) {
            expect(period.usageTiers[0].ratePerKwh).toBeCloseTo(period.energyRatePerKwh, 6)
            let prevCap = 0
            for (let i = 0; i < period.usageTiers.length; i++) {
              const tier = period.usageTiers[i]
              if (i < period.usageTiers.length - 1) {
                expect(tier.upToKwh).toBeGreaterThan(prevCap)
                prevCap = tier.upToKwh!
              } else {
                expect(tier.upToKwh == null).toBe(true)
              }
            }
          }

          if (period.windows) {
            for (const w of period.windows) {
              expect(w.daysOfWeek.length).toBeGreaterThan(0)
              expect(w.startHour).toBeGreaterThanOrEqual(0)
              expect(w.endHour).toBeLessThanOrEqual(24)
              expect(w.startHour).toBeLessThan(w.endHour)
            }
          }
        }

        // Every month (0..11) must have exactly 1 fallback period and resolve cleanly for all 24h
        for (let m = 0; m < 12; m++) {
          const fallbacks = plan.periods.filter(
            (p) =>
              (!p.windows || p.windows.length === 0) &&
              (!p.months || p.months.length === 0 || p.months.includes(m)),
          )
          expect(fallbacks.length, `${prov.id}/${plan.id} month ${m} fallback count`).toBe(1)

          for (const dow of [0, 3, 6]) {
            for (let h = 0; h < 24; h++) {
              const resolved = getRatePeriodForHour(plan, m, dow, h)
              expect(resolved).toBeDefined()
              expect(Number.isFinite(resolved.energyRatePerKwh)).toBe(true)
            }
          }
        }

        // If seasonal demand overrides are defined, they must partition all 12 months without overlap
        if (plan.demandCharge?.seasonalOverrides && plan.demandCharge.seasonalOverrides.length > 0) {
          const covered = new Set<number>()
          for (const ov of plan.demandCharge.seasonalOverrides) {
            expect(ov.ratePerKw).toBeGreaterThanOrEqual(0)
            for (const m of ov.months) {
              expect(covered.has(m), `${plan.id} overlapping demand month ${m}`).toBe(false)
              covered.add(m)
            }
          }
          expect(covered.size, `${plan.id} seasonal demand month coverage`).toBe(12)
        }
      }
    }
  })

  it('formats seasonal month ranges (including year-wrap winter ranges) and time windows cleanly', () => {
    expect(formatMonthsShort(undefined)).toBe('All year')
    expect(formatMonthsShort([5, 6, 7, 8])).toBe('Jun–Sep')
    expect(formatMonthsShort([0, 1, 2, 3, 4, 9, 10, 11])).toBe('Oct–May')
    expect(formatMonthsShort([0, 1, 2, 3, 10, 11])).toBe('Nov–Apr')
    expect(formatMonthsShort([0, 1, 2, 11])).toBe('Dec–Mar')
    expect(formatMonthsShort([3, 4, 9, 10])).toBe('Apr–May, Oct–Nov')
    expect(
      formatTimeWindowsShort([
        { daysOfWeek: [1, 2, 3, 4, 5], startHour: 5, endHour: 9 },
        { daysOfWeek: [1, 2, 3, 4, 5], startHour: 17, endHour: 21 },
      ]),
    ).toBe('5 AM–9 AM & 5 PM–9 PM M–F')
    expect(formatTimeWindowsShort([])).toBe('All other hrs')
  })

  it('models APS Rate R-3 seasonal summer/winter demand charges and winter Super Off-Peak', () => {
    const { plan } = findPlan('aps-az', 'aps-tou-demand')
    expect(plan.demandCharge).toBeDefined()
    expect(getDemandRateForMonth(plan.demandCharge!, 6)).toBeCloseTo(19.59, 2) // July = Summer
    expect(getDemandRateForMonth(plan.demandCharge!, 0)).toBeCloseTo(13.75, 2) // Jan = Winter
    expect(formatDemandRateSummary(plan.demandCharge!)).toContain('$19.59/kW')
    expect(formatDemandRateSummary(plan.demandCharge!)).toContain('$13.75/kW')

    // Winter 10 AM–3 PM M–F is Super Off-Peak ($0.035/kWh); Summer 12 PM M–F is standard Off-Peak ($0.0594)
    expect(getRatePeriodForHour(plan, 0, 3, 12).energyRatePerKwh).toBeCloseTo(0.035, 3)
    expect(getRatePeriodForHour(plan, 6, 3, 12).energyRatePerKwh).toBeCloseTo(0.0594, 4)
  })

  it('models SRP Plan E-27 3-season demand rates and split winter demand windows', () => {
    const { plan } = findPlan('srp-az', 'srp-e27')
    expect(plan.demandCharge).toBeDefined()
    expect(getDemandRateForMonth(plan.demandCharge!, 6)).toBeCloseTo(19.9, 2) // Jul = Summer Peak
    expect(getDemandRateForMonth(plan.demandCharge!, 4)).toBeCloseTo(15.5, 2) // May = Summer
    expect(getDemandRateForMonth(plan.demandCharge!, 0)).toBeCloseTo(6.8, 2) // Jan = Winter

    // Summer demand window: 2–8 PM M–F; 7 AM is NOT demand window
    expect(isDemandWindowHour(plan, 3, 15, 6)).toBe(true)
    expect(isDemandWindowHour(plan, 3, 7, 6)).toBe(false)

    // Winter demand window: 5–9 AM & 5–9 PM M–F; 2 PM is NOT demand window in Jan!
    expect(isDemandWindowHour(plan, 3, 7, 0)).toBe(true)
    expect(isDemandWindowHour(plan, 3, 18, 0)).toBe(true)
    expect(isDemandWindowHour(plan, 3, 14, 0)).toBe(false)
    expect(isDemandWindowHour(plan, 0, 18, 0)).toBe(false) // Sunday off-peak
    expect(formatDemandWindowLabel(plan.demandCharge!)).toContain('Winter')
  })

  it('models upgraded seasonal schedules for SDG&E, PSE 307, ConEd, HECO, RI Energy, and TVA', () => {
    // SDG&E EV-TOU-5: Summer = Jun–Oct (October = month 9 is Summer!), Winter = Nov–May
    const { plan: sdge } = findPlan('sdge-ca', 'sdge-evtou5')
    expect(getRatePeriodForHour(sdge, 9, 3, 17).energyRatePerKwh).toBeCloseTo(0.802, 3) // Oct 5 PM Summer Peak
    expect(getRatePeriodForHour(sdge, 10, 3, 17).energyRatePerKwh).toBeCloseTo(0.524, 3) // Nov 5 PM Winter Peak
    expect(getRatePeriodForHour(sdge, 9, 3, 3).energyRatePerKwh).toBeCloseTo(0.131, 3) // Weekday 3 AM Super Off-Peak
    expect(getRatePeriodForHour(sdge, 9, 0, 11).energyRatePerKwh).toBeCloseTo(0.131, 3) // Sunday 11 AM Super Off-Peak

    // Puget Sound Energy Schedule 307: Winter (Oct–Mar) morning + eve peak; Summer (Apr–Sep) eve-only peak
    const { plan: pse } = findPlan('pse-wa', 'pse-wa-s307')
    expect(getRatePeriodForHour(pse, 0, 3, 8).energyRatePerKwh).toBeCloseTo(0.56, 2) // Jan 8 AM Winter Peak
    expect(getRatePeriodForHour(pse, 6, 3, 8).energyRatePerKwh).toBeCloseTo(0.135, 3) // Jul 8 AM Off-Peak
    expect(getRatePeriodForHour(pse, 6, 3, 18).energyRatePerKwh).toBeCloseTo(0.365, 3) // Jul 6 PM Summer Peak

    // ConEd SC-1 Rate III: Summer Super-Peak 2–6 PM M–F, Weekend Off-Peak all day
    const { plan: coned } = findPlan('coned-ny', 'coned-sc1-tou')
    expect(getRatePeriodForHour(coned, 6, 3, 15).energyRatePerKwh).toBeCloseTo(0.62, 2)
    expect(getRatePeriodForHour(coned, 6, 6, 15).energyRatePerKwh).toBeCloseTo(0.095, 3) // Saturday off-peak

    // Hawaiian Electric ARD TOU-R Shift & Save 1:2:3
    const { plan: heco } = findPlan('heco-hi', 'heco-shift-save')
    expect(getRatePeriodForHour(heco, 6, 3, 12).energyRatePerKwh).toBeCloseTo(0.22, 2) // Daytime
    expect(getRatePeriodForHour(heco, 6, 3, 18).energyRatePerKwh).toBeCloseTo(0.66, 2) // Evening Peak
    expect(getRatePeriodForHour(heco, 6, 3, 2).energyRatePerKwh).toBeCloseTo(0.44, 2) // Overnight

    // Rhode Island Energy: Oct–Mar winter LRS spike vs Apr–Sep summer
    const { plan: rie } = findPlan('ri-energy-ri', 'rie-a16')
    expect(getRatePeriodForHour(rie, 0, 3, 12).energyRatePerKwh).toBeGreaterThan(
      getRatePeriodForHour(rie, 6, 3, 12).energyRatePerKwh,
    )

    // TVA (NES Nashville): Summer > Winter > Transition
    const { plan: nes } = findPlan('nes-tn', 'nes-rs')
    const sumRate = getRatePeriodForHour(nes, 6, 3, 12).energyRatePerKwh
    const winRate = getRatePeriodForHour(nes, 0, 3, 12).energyRatePerKwh
    const transRate = getRatePeriodForHour(nes, 3, 3, 12).energyRatePerKwh
    expect(sumRate).toBeGreaterThan(winRate)
    expect(winRate).toBeGreaterThan(transRate)
  })

  it('simulates seasonal demand billing accurately end-to-end in evaluateRatePlan', () => {
    const samplePlane: RoofPlane = {
      id: 'p1',
      name: 'South Roof',
      points: [
        { lat: 33.4484, lng: -112.074 },
        { lat: 33.4484, lng: -112.07388 },
        { lat: 33.44848, lng: -112.07388 },
        { lat: 33.44848, lng: -112.074 },
      ],
      tiltDeg: 22,
      azimuthDeg: 180,
      setbackM: 0.5,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C85A17',
      enabled: true,
    }
    const panelSpec = SOLAR_PANEL_PRESETS[0]
    const batterySpec = BATTERY_CATALOG[0]
    const rankedPlanes = analyzeRoofPlanes({
      planes: [samplePlane],
      latitudeDeg: 33.4484,
      elevationM: 331,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const monthlyUsage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    const { plan: srpPlan } = findPlan('srp-az', 'srp-e27')
    const evalNoBat = evaluateRatePlan({
      plan: srpPlan,
      rankedPlanes,
      panelSpec,
      panelCount: 16,
      batterySpec,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: monthlyUsage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    // July demand $/kW ($19.90) vs January demand $/kW ($6.80) should produce exact rate ratios
    const jan = evalNoBat.months[0]
    const jul = evalNoBat.months[6]
    expect(jul.demandChargeUsd).toBeGreaterThan(jan.demandChargeUsd)
    expect(jul.demandChargeUsd).toBeCloseTo(jul.peakDemandKw * 19.9, 1)
    expect(jan.demandChargeUsd).toBeCloseTo(jan.peakDemandKw * 6.8, 1)
  })

  it('derives APP_VERSION strictly from package.json via Vite __APP_VERSION__ with no hardcoded drift', () => {
    expect(typeof __APP_VERSION__).toBe('string')
    expect(__APP_VERSION__).toMatch(/^\d+\.\d+\.\d+/)
    expect(APP_VERSION).toBe(`v${__APP_VERSION__}`)
    expect(APP_VERSION).not.toBe('v0.0.0-dev')
  })
})
