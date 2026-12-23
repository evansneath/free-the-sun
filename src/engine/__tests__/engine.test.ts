import { describe, expect, it, vi } from 'vitest'
import {
  buildSiteWeatherFromOpenMeteoArchive,
  DAYS_IN_MONTH,
  deriveEffectiveSolarCloudPct,
  GENERAL_CLIMATE_DEFAULTS,
  MONTH_START_DAY_INDEX,
} from '../../data/climate'
import { BATTERY_CATALOG, MONTHLY_USAGE_PRESETS, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import {
  ALL_US_STATE_CODES,
  ALL_US_UTILITY_PROVIDERS,
  CUSTOM_GENERIC_PROVIDER,
  extractUsStateCodeFromAddress,
  findNearestUtilityProvider,
} from '../../data/utilities'
import { formatDemandWindowLabel } from '../../data/utilities/planBuilders'
import {
  createNetBillingRatePlan,
  DEFAULT_UTILITY_PROVIDERS,
  validateUtilityProviderCatalog,
} from '../../data/utilities/registry'

const COLORADO_UTILITY_PROVIDERS = [
  ...ALL_US_UTILITY_PROVIDERS.filter((p) => p.state === 'CO'),
  CUSTOM_GENERIC_PROVIDER,
]
import type { MonthlyClimateData, RoofPlane, SiteWeatherProfile } from '../../types/models'
import {
  expandRuralStreetAbbreviations,
  haversineDistanceMeters,
  matchesRequestedState,
  parseAddressQuery,
  searchAddressNominatim,
} from '../../utils/geocoding'
import { parseSessionJson, serializeSession } from '../../utils/sessionStorage'
import { analyzeRoofPlanes, computePolygonAreaM2, inferAzimuthFromPolygon, packPanelsOnRoofPlane } from '../geometry'
import {
  buildHourlyEvChargingKw,
  buildHourlyLoadProfile,
  computeEvEnergySummary,
  createDefaultEvVehicle,
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateMonthlyUsageFromProfile,
  getMonthlyHourlyLoadKw,
} from '../loadProfile'
import {
  buildCashVsLoanFinancialAnalysis,
  buildTwentyFiveYearCashflow,
  computeSystemRecommendation,
  computeTwentyFiveYearNetSavings,
  DEFAULT_FINANCING_OPTIONS,
  estimateSystemCosts,
} from '../recommender'
import {
  buildWeatherCoupledDailyLoadMultipliers,
  computeTieredEnergyCost,
  evaluateRatePlan,
  getEffectiveBatteryPowerLimits,
  getRatePeriodForHour,
} from '../simulation'
import {
  civilHourToLocalSolarHour,
  computeCosAngleOfIncidence,
  computeFaimanCellTempC,
  computeMonthlyHourlyPanelOutputKw,
  computeSolarPosition,
  getUtcOffsetHoursForDayOfYear,
  simulateHourlySnowTransmittance8760,
} from '../solar'

describe('Solar Geometry & Irradiance Engine', () => {
  it('computes accurate solar noon altitude at 39.74°N', () => {
    // Summer solstice (day 172): solar noon altitude ≈ 90 - 39.74 + 23.44 ≈ 73.7°
    const summerNoon = computeSolarPosition(39.74, 172, 12.0)
    expect(summerNoon.altitudeDeg).toBeGreaterThan(72.0)
    expect(summerNoon.altitudeDeg).toBeLessThan(75.5)
    expect(summerNoon.azimuthDeg).toBeCloseTo(180, 0)

    // Winter solstice (day 355): solar noon altitude ≈ 90 - 39.74 - 23.44 ≈ 26.8°
    const winterNoon = computeSolarPosition(39.74, 355, 12.0)
    expect(winterNoon.altitudeDeg).toBeGreaterThan(25.5)
    expect(winterNoon.altitudeDeg).toBeLessThan(28.5)
  })

  it('produces significantly more energy on an unshaded south-facing roof than a north-facing roof', () => {
    const panel = SOLAR_PANEL_PRESETS[0]
    const unshaded = { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 }

    const south = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7392,
      elevationM: 1609,
      roofTiltDeg: 26.6,
      roofAzimuthDeg: 180,
      shade: unshaded,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const north = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7392,
      elevationM: 1609,
      roofTiltDeg: 26.6,
      roofAzimuthDeg: 0,
      shade: unshaded,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const southSpecific = south.annualKwh / (panel.wattageW / 1000)
    expect(southSpecific).toBeGreaterThan(1400)
    expect(southSpecific).toBeLessThan(1950)
    expect(south.annualKwh).toBeGreaterThan(north.annualKwh * 1.55)
  })

  it('reduces output when afternoon west shade is applied to a west-facing roof', () => {
    const panel = SOLAR_PANEL_PRESETS[0]
    const clear = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7392,
      elevationM: 1609,
      roofTiltDeg: 26.6,
      roofAzimuthDeg: 255,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const shaded = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7392,
      elevationM: 1609,
      roofTiltDeg: 26.6,
      roofAzimuthDeg: 255,
      shade: { overallPct: 5, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 75 },
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    expect(shaded.annualKwh).toBeLessThan(clear.annualKwh * 0.8)
    expect(shaded.effectiveShadeLossPct).toBeGreaterThan(20)
  })

  it('angle of incidence is 1.0 when sun rays are normal to roof', () => {
    const cos = computeCosAngleOfIncidence(
      { altitudeDeg: 60, azimuthDeg: 180, zenithDeg: 30 },
      30,
      180,
    )
    expect(cos).toBeCloseTo(1.0, 5)
  })
})

describe('Roof Geometry & Panel Packing Engine', () => {
  it('computes accurate polygon area, auto-azimuth, and packs physical solar panels inside', () => {
    const lat0 = 39.7392
    const lng0 = -104.9903
    const dLat = 6 / 111320
    const dLng = 14 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    const points = [
      { lat: lat0, lng: lng0 },
      { lat: lat0, lng: lng0 + dLng },
      { lat: lat0 + dLat, lng: lng0 + dLng },
      { lat: lat0 + dLat, lng: lng0 },
    ]

    const area = computePolygonAreaM2(points)
    expect(area).toBeGreaterThan(80)
    expect(area).toBeLessThan(88)
    expect(inferAzimuthFromPolygon(points)).toBeCloseTo(180, 0)

    const plane: RoofPlane = {
      id: 'south-main',
      name: 'Main South Plane',
      points,
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const analyses = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      elevationM: 1609,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    expect(analyses).toHaveLength(1)
    expect(analyses[0].maxPanels).toBeGreaterThanOrEqual(24)
    expect(analyses[0].maxPanels).toBeLessThanOrEqual(45)
    expect(analyses[0].fitnessScorePct).toBeGreaterThanOrEqual(95)
  })

  it('adjusts packed physical panel count when panel dimensions change', () => {
    const lat0 = 39.7392
    const lng0 = -104.9903
    const dLat = 6 / 111320
    const dLng = 12 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    const plane: RoofPlane = {
      id: 'size-test',
      name: 'Test Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const compact400 = SOLAR_PANEL_PRESETS.find((p) => p.wattageW === 400)!
    const large500 = SOLAR_PANEL_PRESETS.find((p) => p.wattageW === 500)!

    const compactResult = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      elevationM: 1609,
      panelSpec: compact400,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const largeResult = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      elevationM: 1609,
      panelSpec: large500,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    expect(compactResult[0].maxPanels).toBeGreaterThan(largeResult[0].maxPanels)
  })
})

describe('Utility Catalog, Battery Dispatch & Billing Engine', () => {
  const battery = BATTERY_CATALOG[0]
  const panelSpec = SOLAR_PANEL_PRESETS[0]
  const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
  const core = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'core-co')!
  const lpea = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'lpea-co')!

  it('includes comprehensive Colorado utilities and auto-matches nearest utility by coordinates', () => {
    expect(COLORADO_UTILITY_PROVIDERS.length).toBeGreaterThanOrEqual(35)

    const nearDenver = findNearestUtilityProvider(
      { lat: 39.74, lng: -104.99 },
      COLORADO_UTILITY_PROVIDERS,
    )
    expect(nearDenver?.id).toBe('xcel-co')

    const nearSprings = findNearestUtilityProvider(
      { lat: 38.83, lng: -104.82 },
      COLORADO_UTILITY_PROVIDERS,
    )
    expect(nearSprings?.id).toBe('csu-co')

    const outsideColorado = findNearestUtilityProvider(
      { lat: 34.05, lng: -118.24 },
      COLORADO_UTILITY_PROVIDERS,
    )
    expect(outsideColorado?.id).toBe('custom-generic')
  })

  it('correctly resolves seasonal TOU periods for Xcel Energy RE-TOU', () => {
    const retou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    expect(retou.monthlyBaseChargeUsd).toBeCloseTo(7.1, 2)
    // July (month 6) Wednesday 6 PM (18) -> Summer On-Peak ($0.275 effective incl. riders)
    const sumPeak = getRatePeriodForHour(retou, 6, 3, 18)
    expect(sumPeak.tier).toBe('on-peak')
    expect(sumPeak.energyRatePerKwh).toBeCloseTo(0.275, 3)

    // January (month 0) Wednesday 6 PM (18) -> Winter On-Peak ($0.236 effective incl. riders)
    const winPeak = getRatePeriodForHour(retou, 0, 3, 18)
    expect(winPeak.tier).toBe('on-peak')
    expect(winPeak.energyRatePerKwh).toBeCloseTo(0.236, 3)

    // July Sunday 6 PM -> Summer Off-Peak ($0.102 effective incl. riders)
    const sunOff = getRatePeriodForHour(retou, 6, 0, 18)
    expect(sunOff.tier).toBe('off-peak')
    expect(sunOff.energyRatePerKwh).toBeCloseTo(0.102, 3)
  })

  it('passes full Colorado utility catalog integrity, 2026 tariff structure, and JSON validation checks', () => {
    expect(validateUtilityProviderCatalog(COLORADO_UTILITY_PROVIDERS)).not.toBeNull()
    expect(validateUtilityProviderCatalog([])).toBeNull()
    expect(validateUtilityProviderCatalog([{ id: 'bad', ratePlans: [] }])).toBeNull()
    expect(
      validateUtilityProviderCatalog([
        {
          ...xcel,
          ratePlans: [{ ...xcel.ratePlans[0], monthlyBaseChargeUsd: -5 }],
        },
      ]),
    ).toBeNull()

    const seenProvIds = new Set<string>()
    const seenPlanIds = new Set<string>()

    for (const prov of COLORADO_UTILITY_PROVIDERS) {
      expect(seenProvIds.has(prov.id)).toBe(false)
      seenProvIds.add(prov.id)
      expect(prov.ratePlans.length).toBeGreaterThanOrEqual(1)

      if (prov.state === 'CO') {
        expect(prov.defaultLocation.lat).toBeGreaterThanOrEqual(36.9)
        expect(prov.defaultLocation.lat).toBeLessThanOrEqual(41.1)
        expect(prov.defaultLocation.lng).toBeGreaterThanOrEqual(-109.1)
        expect(prov.defaultLocation.lng).toBeLessThanOrEqual(-102.0)
      }

      const defaultCount = prov.ratePlans.filter((p) => p.isDefault).length
      expect(defaultCount).toBeLessThanOrEqual(1)

      for (const plan of prov.ratePlans) {
        expect(seenPlanIds.has(plan.id)).toBe(false)
        seenPlanIds.add(plan.id)

        const seenPeriodIds = new Set<string>()
        for (const period of plan.periods) {
          expect(seenPeriodIds.has(period.id)).toBe(false)
          seenPeriodIds.add(period.id)
          expect(period.energyRatePerKwh).toBeGreaterThan(0)
        }

        // Every month (0..11), dayOfWeek (0..6), and hour (0..23) must resolve to a valid rate period
        for (let m = 0; m < 12; m++) {
          for (const dow of [0, 3, 6]) {
            for (const hr of [0, 7, 12, 16, 18, 21, 23]) {
              const p = getRatePeriodForHour(plan, m, dow, hr)
              expect(p).toBeDefined()
              expect(p.energyRatePerKwh).toBeGreaterThan(0)
            }
          }
        }
      }
    }

    // Spot-check key 2026 Colorado tariff updates
    const csu = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'csu-co')!
    expect(csu.ratePlans.filter((p) => p.isDefault)).toHaveLength(1)
    expect(csu.ratePlans[0].code).toBe('Rate ETR')
    expect(getRatePeriodForHour(csu.ratePlans[0], 6, 3, 18).energyRatePerKwh).toBeCloseTo(0.333, 3)
    expect(getRatePeriodForHour(csu.ratePlans[0], 0, 3, 18).energyRatePerKwh).toBeCloseTo(0.188, 3)

    const mvea = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'mvea-co')!
    expect(mvea.ratePlans[0].demandCharge?.daysOfWeek).toEqual([1, 2, 3, 4, 5])
    expect(formatDemandWindowLabel(mvea.ratePlans[0].demandCharge!)).toBe('All hours M–F')

    const dmea = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'dmea-co')!
    expect(dmea.ratePlans).toHaveLength(1)
    expect(dmea.ratePlans[0].monthlyBaseChargeUsd).toBe(37)

    const gvp = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'grand-valley-co')!
    expect(gvp.ratePlans).toHaveLength(1)
    expect(gvp.ratePlans[0].code).toBe('Rate GS-TOU/D')
    expect(formatDemandWindowLabel(gvp.ratePlans[0].demandCharge!)).toBe('24/7')

    const longmont = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'longmont-co')!
    expect(getRatePeriodForHour(longmont.ratePlans[0], 5, 3, 12).energyRatePerKwh).toBeCloseTo(0.114, 3) // June = Non-Summer
    expect(getRatePeriodForHour(longmont.ratePlans[0], 9, 3, 12).energyRatePerKwh).toBeCloseTo(0.128, 3) // Oct = Summer
  })

  it('does not collide in the physics LRU cache for symmetric East vs West planes in parametric mode', () => {
    const lat0 = 39.74
    const lng0 = -104.99
    const dLat = 7 / 111320
    const dLng = 14 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const makeSymmetricPlane = (azimuthDeg: number): RoofPlane => ({
      id: 'same-plane-id',
      name: 'Rotated Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    })

    const eastRanked = analyzeRoofPlanes({
      planes: [makeSymmetricPlane(90)],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const westRanked = analyzeRoofPlanes({
      planes: [makeSymmetricPlane(270)],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const eastRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: 'xcel-retou',
      rankedPlanes: eastRanked,
      panelSpec,
      batterySpec: battery,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      overridePanelCount: 14,
      overrideBatteryUnits: 0,
      overrideRatePlanId: 'xcel-retou',
    })
    const westRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: 'xcel-retou',
      rankedPlanes: westRanked,
      panelSpec,
      batterySpec: battery,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      overridePanelCount: 14,
      overrideBatteryUnits: 0,
      overrideRatePlanId: 'xcel-retou',
    })

    const eastJuly = eastRec.evaluations.selectedRecommended.months[6].weekdayHourly
    const westJuly = westRec.evaluations.selectedRecommended.months[6].weekdayHourly
    // East roof must peak strongly in morning (9 AM), West roof strongly in late afternoon (4 PM)
    expect(eastJuly[9].solarKw).toBeGreaterThan(westJuly[9].solarKw * 1.4)
    expect(westJuly[16].solarKw).toBeGreaterThan(eastJuly[16].solarKw * 1.4)
  })

  it('home battery module slashes peak demand charges on demand-billed utilities & TOU bills', () => {
    const lat0 = 39.3722
    const lng0 = -104.8561
    const dLat = 6.5 / 111320
    const dLng = 15 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    const southPlane: RoofPlane = {
      id: 'south-1',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 5, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const ranked = analyzeRoofPlanes({
      planes: [southPlane],
      latitudeDeg: lat0,
      elevationM: 1897,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth
    const coreStd = core.ratePlans[0]

    const coreSolarOnly = evaluateRatePlan({
      plan: coreStd,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 15,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const coreWithBattery = evaluateRatePlan({
      plan: coreStd,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 15,
      batterySpec: battery,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    expect(coreWithBattery.annualDemandChargeUsd).toBeLessThan(
      coreSolarOnly.annualDemandChargeUsd * 0.4,
    )
    expect(coreWithBattery.annualTotalBillUsd).toBeLessThan(coreSolarOnly.annualTotalBillUsd)

    const rec = computeSystemRecommendation({
      provider: core,
      currentRatePlanId: coreStd.id,
      rankedPlanes: ranked,
      panelSpec,
      batterySpec: battery,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
    })
    expect(rec.recommendedPanelCount).toBeGreaterThan(8)
    expect(rec.annualSavingsVsCurrentUsd).toBeGreaterThan(700)
    expect(rec.overallFitnessScore).toBeGreaterThan(85)
  })

  it('enforces separate On-Peak / Off-Peak net metering banks & annual surplus buyback', () => {
    const rtou = lpea.ratePlans.find((p) => p.id === 'lpea-rtou15')!
    const lat0 = 37.2753
    const lng0 = -107.8801
    const dLat = 6.5 / 111320
    const dLng = 15 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    const southPlane: RoofPlane = {
      id: 'south-rtou',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const ranked = analyzeRoofPlanes({
      planes: [southPlane],
      latitudeDeg: lat0,
      elevationM: 1985,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const rtouOversized = evaluateRatePlan({
      plan: rtou,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 28,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    expect(rtouOversized.solarOffsetPct).toBeGreaterThan(150)
    expect(rtouOversized.annualEnergyChargeUsd).toBeGreaterThan(300)
    expect(rtouOversized.months[3].trueUpCreditUsd).toBeGreaterThan(100)
  })

  it('keeps Solar + Battery option count consistent when toggling to Solar Only simulation', () => {
    const lat0 = 39.42
    const lng0 = -104.86
    const dLat = 8 / 111320
    const dLng = 16 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    const southPlane: RoofPlane = {
      id: 'south-large',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const ranked = analyzeRoofPlanes({
      planes: [southPlane],
      latitudeDeg: lat0,
      elevationM: 1897,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    // Large usage profile where heuristic estimatedStorageUnits (3) differs from economic optimum (1)
    const highUsage = MONTHLY_USAGE_PRESETS[0].kwhByMonth.map((v) => v * 2.2)
    const baseArgs = {
      provider: core,
      currentRatePlanId: core.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec,
      batterySpec: battery,
      householdProfile: { ...DEFAULT_HOUSEHOLD_PROFILE, wantsBatteryBackup: true, batteryReservePct: 20 },
      monthlyUsageKwh: highUsage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
    }

    const autoRec = computeSystemRecommendation(baseArgs)
    const solarOnlySim = computeSystemRecommendation({
      ...baseArgs,
      overrideBatteryUnits: 0,
      overrideRatePlanId: autoRec.solarOnlyOption.ratePlanId,
    })
    const threeBatterySim = computeSystemRecommendation({
      ...baseArgs,
      overrideBatteryUnits: 3,
    })

    expect(autoRec.autoRecommendedOption).toBe('solar-plus-battery')
    expect(autoRec.solarPlusBatteryOption.batteryUnits).toBe(autoRec.autoRecommendedBatteryUnits)
    expect(solarOnlySim.solarPlusBatteryOption.batteryUnits).toBe(
      autoRec.solarPlusBatteryOption.batteryUnits,
    )
    expect(solarOnlySim.evaluations.recommendedByPlan[0].batteryUnits).toBe(
      autoRec.solarPlusBatteryOption.batteryUnits,
    )
    expect(threeBatterySim.solarPlusBatteryOption.batteryUnits).toBe(
      autoRec.solarPlusBatteryOption.batteryUnits,
    )
    expect(threeBatterySim.evaluations.selectedRecommended.batteryUnits).toBe(3)
  })

  it('applies flat solar and battery credits selectively alongside percentage tax credits', () => {
    const solarOnlyNoRebate = estimateSystemCosts({
      panelCount: 15,
      panelSpec,
      batteryUnits: 0,
      batterySpec: battery,
      taxCreditPct: 30,
    })
    const solarOnlyWithBothRebates = estimateSystemCosts({
      panelCount: 15,
      panelSpec,
      batteryUnits: 0,
      batterySpec: battery,
      taxCreditPct: 30,
      solarFlatRebateUsd: 1000,
      batteryFlatRebateUsd: 2500,
    })
    const solarPlusBatteryNoRebate = estimateSystemCosts({
      panelCount: 15,
      panelSpec,
      batteryUnits: 1,
      batterySpec: battery,
      taxCreditPct: 30,
    })
    const solarPlusBatteryWithBothRebates = estimateSystemCosts({
      panelCount: 15,
      panelSpec,
      batteryUnits: 1,
      batterySpec: battery,
      taxCreditPct: 30,
      solarFlatRebateUsd: 1000,
      batteryFlatRebateUsd: 2500,
    })

    // Solar-only receives only the flat solar credit, not the battery credit
    expect(solarOnlyWithBothRebates.netUsd).toBe(solarOnlyNoRebate.netUsd - 1000)
    // Solar + Battery receives both flat credits
    expect(solarPlusBatteryWithBothRebates.netUsd).toBe(solarPlusBatteryNoRebate.netUsd - 3500)
  })

  it('aligns summer civil clock hours with DST true solar time and handles Southern Hemisphere azimuths', () => {
    // June 15 (DOY 162) in Denver (-104.99°W): 7:30 PM MDT (civil 19.5) ≈ 6:30 PM solar time -> sun still above horizon!
    const solarHr = civilHourToLocalSolarHour({
      civilHour: 19.5,
      dayOfYear: 162,
      latitudeDeg: 39.7392,
      longitudeDeg: -104.9903,
    })
    expect(solarHr).toBeGreaterThan(18.3)
    expect(solarHr).toBeLessThan(18.7)

    const westOutput = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7392,
      longitudeDeg: -104.9903,
      elevationM: 1609,
      roofTiltDeg: 26.6,
      roofAzimuthDeg: 270,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    // West roof in June must generate meaningful power during 7–8 PM MDT (hour 19)
    expect(westOutput.monthlyHourlyKw[5][19]).toBeGreaterThan(0.03)

    // Southern Hemisphere (Sydney -33.87°S) equinox: noon due North (0°), morning East (~90°), afternoon West (~270°)
    const sydneyNoon = computeSolarPosition(-33.87, 80, 12.0)
    const sydneyMorning = computeSolarPosition(-33.87, 80, 6.0)
    const sydneyAfternoon = computeSolarPosition(-33.87, 80, 18.0)
    expect(sydneyNoon.azimuthDeg % 360).toBeLessThan(1)
    expect(sydneyMorning.azimuthDeg).toBeCloseTo(90, 0)
    expect(sydneyAfternoon.azimuthDeg).toBeCloseTo(270, 0)
  })

  it('prevents solar panels from bridging across concave roof notches', () => {
    const lat0 = 39.74
    const lng0 = -104.99
    const mLat = 1 / 111320
    const mLng = 1 / (111320 * Math.cos((lat0 * Math.PI) / 180))

    // U-shaped roof with a deep narrow notch cut down the middle
    const notchedPlane: RoofPlane = {
      id: 'notched',
      name: 'Notched Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + 6 * mLng },
        { lat: lat0 + 5 * mLat, lng: lng0 + 6 * mLng },
        { lat: lat0 + 5 * mLat, lng: lng0 + 3.3 * mLng },
        { lat: lat0 + 0.4 * mLat, lng: lng0 + 3.3 * mLng },
        { lat: lat0 + 0.4 * mLat, lng: lng0 + 2.7 * mLng },
        { lat: lat0 + 5 * mLat, lng: lng0 + 2.7 * mLng },
        { lat: lat0 + 5 * mLat, lng: lng0 },
      ],
      tiltDeg: 0,
      azimuthDeg: 180,
      setbackM: 0.2,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const { panels } = packPanelsOnRoofPlane(notchedPlane, panelSpec, 600)
    // No panel may straddle across the x = [2.7m, 3.3m] notch above y = 0.4m
    const notchCenterLng = lng0 + 3.0 * mLng
    for (const p of panels) {
      const lngs = p.corners.map((c) => c.lng)
      const minLng = Math.min(...lngs)
      const maxLng = Math.max(...lngs)
      expect(minLng < notchCenterLng && maxLng > notchCenterLng).toBe(false)
    }
  })

  it('cycles full usable battery swing on 24/7 demand plans and prices seasonal single-bank & dollar-bank accurately', () => {
    const unitedPower = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'united-power-co')!
    const upR1 = unitedPower.ratePlans.find((p) => p.id === 'up-r1')!
    const xcelRoo = xcel.ratePlans.find((p) => p.id === 'xcel-roo')!
    const xcelRetou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!

    const lat0 = 39.98
    const lng0 = -104.82
    const dLat = 7 / 111320
    const dLng = 15 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const southPlane: RoofPlane = {
      id: 'south-up',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [southPlane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1519,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const upNoBat = evaluateRatePlan({
      plan: upR1,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const upWithBat = evaluateRatePlan({
      plan: upR1,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    // On 24/7 demand plan, battery should discharge down to ~20% reserve by morning and cut demand charges >75%
    const minJulySoc = Math.min(...upWithBat.months[6].weekdayHourly.map((h) => h.batterySocPct))
    expect(minJulySoc).toBeLessThanOrEqual(22)
    expect(upWithBat.annualDemandChargeUsd).toBeLessThan(upNoBat.annualDemandChargeUsd * 0.25)

    // Seasonal single-bank (Xcel R-OO) must bill January (winter) at $0.122/kWh, not summer $0.145/kWh
    const rooBaseline = evaluateRatePlan({
      plan: xcelRoo,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 0,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(rooBaseline.months[0].energyChargeUsd).toBeCloseTo(890 * 0.122, 0)
    expect(rooBaseline.months[6].energyChargeUsd).toBeCloseTo(960 * 0.145, 0)

    // Xcel RE-TOU uses dollar-bank rollover
    expect(xcelRetou.netMetering.mode).toBe('dollar-bank')
  })

  it('scales multi-battery power by hardware architecture and incorporates 25-year degradation & battery lifespan', () => {
    const dcLimits = getEffectiveBatteryPowerLimits(
      { ...battery, expansionArchitecture: 'dc-expansion' },
      3,
    )
    const stackedLimits = getEffectiveBatteryPowerLimits(
      { ...battery, expansionArchitecture: 'stacked-inverters' },
      3,
    )

    expect(dcLimits.maxDischargeKw).toBe(battery.maxDischargeKw)
    expect(dcLimits.maxChargeKw).toBe(battery.maxChargeWithExpansionKw)
    expect(stackedLimits.maxDischargeKw).toBeCloseTo(battery.maxDischargeKw * 3, 2)
    expect(stackedLimits.maxChargeKw).toBeCloseTo(battery.maxChargeKw * 3, 2)
    expect(stackedLimits.maxSolarDcKw).toBeCloseTo(battery.maxSolarDcKw * 3, 2)

    const noDeg25 = computeTwentyFiveYearNetSavings({
      solarOnlyAnnualSavingsUsd: 1200,
      totalAnnualSavingsUsd: 1500,
      netUpfrontCostUsd: 18000,
      batteryGrossUsd: 13500,
      panelSpec: { ...panelSpec, annualDegradationPct: 0 },
      batterySpec: { ...battery, expectedLifespanYears: 25, annualDegradationPct: 0 },
      batteryUnits: 1,
    })
    const realistic25 = computeTwentyFiveYearNetSavings({
      solarOnlyAnnualSavingsUsd: 1200,
      totalAnnualSavingsUsd: 1500,
      netUpfrontCostUsd: 18000,
      batteryGrossUsd: 13500,
      panelSpec: { ...panelSpec, annualDegradationPct: 0.5 },
      batterySpec: { ...battery, expectedLifespanYears: 15, annualDegradationPct: 1.0 },
      batteryUnits: 1,
    })

    expect(realistic25.replacementYear).toBe(15)
    expect(realistic25.batteryReplacementCostUsd).toBeGreaterThan(0)
    expect(realistic25.net25YrUsd).toBeLessThan(noDeg25.net25YrUsd - 8000)

    const cf = buildTwentyFiveYearCashflow({
      solarOnlyAnnualSavingsUsd: 2000,
      totalAnnualSavingsUsd: 2000,
      annualSolarKwh: 11000,
      netUpfrontCostUsd: 14000,
      batteryGrossUsd: 0,
      panelSpec: { ...panelSpec, annualDegradationPct: 0.5 },
      batterySpec: battery,
      batteryUnits: 0,
    })
    expect(cf.points).toHaveLength(26)
    expect(cf.points[0].cumulativeNetUsd).toBe(-14000)
    expect(cf.breakevenYears).not.toBeNull()
    expect(cf.breakevenYears!).toBeGreaterThan(6.0)
    expect(cf.breakevenYears!).toBeLessThan(7.2)
    expect(cf.irrPct).not.toBeNull()
    expect(cf.irrPct!).toBeGreaterThan(10)
    expect(cf.effectiveLcoeUsdPerKwh).not.toBeNull()
    expect(cf.effectiveLcoeUsdPerKwh!).toBeLessThan(0.08)
  })

  it('computes exact breakeven years beyond 25 years and preserves full end-of-term cash true-up payouts', () => {
    // Low-savings / high-cost scenario that breaks even after Year 25 (~31–36 yrs)
    const slowPayback = buildTwentyFiveYearCashflow({
      solarOnlyAnnualSavingsUsd: 700,
      totalAnnualSavingsUsd: 700,
      annualSolarKwh: 5000,
      annualLoadKwh: 8000,
      annualTrueUpCreditUsd: 0,
      netUpfrontCostUsd: 26000,
      batteryGrossUsd: 0,
      panelSpec: { ...panelSpec, annualDegradationPct: 0.5 },
      batterySpec: battery,
      batteryUnits: 0,
    })
    expect(slowPayback.net25YrUsd).toBeLessThan(0)
    expect(slowPayback.breakevenYears).not.toBeNull()
    expect(slowPayback.breakevenYears!).toBeGreaterThan(25)
    expect(slowPayback.breakevenYears!).toBeLessThan(40)

    // Oversized array generating large annual true-up payout: cash redemption must not be clamped to $0 in true-up month!
    const xcelRoo = xcel.ratePlans.find((p) => p.id === 'xcel-roo')!
    const lat0 = 39.74
    const lng0 = -104.99
    const dLat = 9 / 111320
    const dLng = 18 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const bigSouth: RoofPlane = {
      id: 'big-south',
      name: 'Big South',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [bigSouth],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const oversized = evaluateRatePlan({
      plan: xcelRoo,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 30,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[2].kwhByMonth, // 6,400 kWh/yr load vs ~19,000 kWh/yr solar
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const trueUpMonth = oversized.months[xcelRoo.netMetering.trueUpMonth]
    expect(trueUpMonth.trueUpCreditUsd).toBeGreaterThan(300)
    // True-up cash redemption exceeds the $11.80 monthly base charge -> negative bill (net cash check!)
    expect(trueUpMonth.totalBillUsd).toBeLessThan(-250)
    // Annual bill equation must hold without losing any true-up cash redemption to Math.max(0, ...)
    const expectedAnnual =
      oversized.annualBaseChargeUsd +
      oversized.annualEnergyChargeUsd +
      oversized.annualDemandChargeUsd -
      oversized.annualTrueUpCreditUsd
    expect(oversized.annualTotalBillUsd).toBeCloseTo(expectedAnnual, 1)
    // Monthly rollover credits should build up during summer and offset winter months
    expect(Math.max(...oversized.months.map((m) => m.endingBankKwh))).toBeGreaterThan(5000)
  })
})

describe('Climate, HVAC Load Scaling, Rural Geocoding & Shade-Aware Placement', () => {
  it('factors winter electric heating and summer afternoon AC into monthly consumption', () => {
    // High-altitude dry Colorado climate with cool nights (18°C 24h mean) but hot 31°C (88°F) July afternoons
    const mountainSummerClimate: MonthlyClimateData[] = GENERAL_CLIMATE_DEFAULTS.map((c) =>
      c.month === 6 ? { ...c, avgTempC: 18.0, avgHighTempC: 31.0, avgLowTempC: 7.0 } : c,
    )

    const acOnly = estimateMonthlyUsageFromProfile(
      {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        cooling: 'central-ac',
        heating: 'gas-propane',
      },
      mountainSummerClimate,
    )
    // July should spike significantly above shoulder month (April) due to afternoon AC demand
    expect(acOnly.annualCategories.coolingKwh).toBeGreaterThan(800)
    expect(acOnly.monthlyKwh[6]).toBeGreaterThan(acOnly.monthlyKwh[3] * 1.25)

    const heatPumpHome = estimateMonthlyUsageFromProfile(
      {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        cooling: 'none',
        heating: 'electric-heat-pump',
      },
      GENERAL_CLIMATE_DEFAULTS,
    )
    // January winter heating should be substantially higher than July with no AC
    expect(heatPumpHome.annualCategories.heatingKwh).toBeGreaterThan(2500)
    expect(heatPumpHome.monthlyKwh[0]).toBeGreaterThan(heatPumpHome.monthlyKwh[6] * 1.6)

    const resistanceHome = estimateMonthlyUsageFromProfile(
      {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        cooling: 'none',
        heating: 'electric-resistance',
      },
      GENERAL_CLIMATE_DEFAULTS,
    )
    expect(resistanceHome.monthlyKwh[0]).toBeGreaterThan(heatPumpHome.monthlyKwh[0] * 1.35)
  })

  it('derives realistic effective daytime solar cloud cover from measured shortwave radiation', () => {
    // Sunny Colorado June: measured ~7.3 kWh/m²/day vs clear-sky ~8.3 kWh/m²/day -> ~24% effective cloud cover
    const sunnyJuneCloud = deriveEffectiveSolarCloudPct(7.3, 8.3)
    expect(sunnyJuneCloud).toBeGreaterThanOrEqual(18)
    expect(sunnyJuneCloud).toBeLessThanOrEqual(32)

    // Heavy overcast winter day: measured ~1.1 kWh/m²/day vs clear-sky ~2.7 kWh/m²/day -> >70% effective cloud cover
    const overcastDecCloud = deriveEffectiveSolarCloudPct(1.1, 2.7)
    expect(overcastDecCloud).toBeGreaterThanOrEqual(70)
    expect(overcastDecCloud).toBeLessThanOrEqual(92)
  })

  it('expands rural road abbreviations and computes accurate haversine distance', () => {
    expect(expandRuralStreetAbbreviations('1240 CR 250')).toBe('1240 County Road 250')
    expect(expandRuralStreetAbbreviations('880 Co Rd 105A')).toBe('880 County Road 105A')
    expect(expandRuralStreetAbbreviations('4500 Hwy 160')).toBe('4500 Highway 160')
    expect(expandRuralStreetAbbreviations('312 SR 172')).toBe('312 State Highway 172')

    const distM = haversineDistanceMeters(
      { lat: 39.6878, lng: -104.9762 },
      { lat: 39.6978, lng: -104.9762 },
    )
    expect(distM).toBeGreaterThan(1080)
    expect(distM).toBeLessThan(1140)
  })

  it('shifts active solar panel positions away from directional shade', () => {
    const lat0 = 39.6878
    const lng0 = -104.9762
    const dLat = 10 / 111320
    const dLng = 14 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const basePlane: RoofPlane = {
      id: 'shade-bias-test',
      name: 'Shade Test Plane',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const panelSpec = SOLAR_PANEL_PRESETS[0]

    // Southern shade -> active panels (first half) should favor the northern edge
    const southShaded = packPanelsOnRoofPlane(
      { ...basePlane, shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 60, afternoonWestPct: 0 } },
      panelSpec,
      650,
    )
    const half = Math.floor(southShaded.panels.length / 2)
    expect(half).toBeGreaterThan(5)
    const avgLatFirstHalf =
      southShaded.panels.slice(0, half).reduce((s, p) => s + p.center.lat, 0) / half
    const avgLatSecondHalf =
      southShaded.panels.slice(half).reduce((s, p) => s + p.center.lat, 0) /
      (southShaded.panels.length - half)
    expect(avgLatFirstHalf).toBeGreaterThan(avgLatSecondHalf)

    // Western shade vs Eastern shade -> western shade shifts first half eastward; eastern shade shifts westward
    const westShaded = packPanelsOnRoofPlane(
      { ...basePlane, shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 65 } },
      panelSpec,
      650,
    )
    const eastShaded = packPanelsOnRoofPlane(
      { ...basePlane, shade: { overallPct: 0, morningEastPct: 65, middaySouthPct: 0, afternoonWestPct: 0 } },
      panelSpec,
      650,
    )
    const avgLngWestShaded =
      westShaded.panels.slice(0, half).reduce((s, p) => s + p.center.lng, 0) / half
    const avgLngEastShaded =
      eastShaded.panels.slice(0, half).reduce((s, p) => s + p.center.lng, 0) / half
    expect(avgLngWestShaded).toBeGreaterThan(avgLngEastShaded)
  })

  it('pre-charges right before On-Peak to prevent peak grid draw and discharges off-peak to backup reserve', () => {
    const lat0 = 39.6878
    const lng0 = -104.9762
    const dLat = 8 / 111320
    const dLng = 16 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'tou-dispatch-test',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 26.6,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 5, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    const panelSpec = SOLAR_PANEL_PRESETS[0]
    const battery = BATTERY_CATALOG[0]
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const usage = estimateMonthlyUsageFromProfile(
      DEFAULT_HOUSEHOLD_PROFILE,
      GENERAL_CLIMATE_DEFAULTS,
    ).monthlyKwh

    // 1. Dual-peak TOU (LPEA RTOU15: 6–9 AM + 5–10 PM): pre-charges right before each peak -> zero On-Peak grid import
    const lpea = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'lpea-co')!
    const rtou = lpea.ratePlans.find((p) => p.id === 'lpea-rtou15')!
    const lpeaSim = evaluateRatePlan({
      plan: rtou,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 2,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const lpeaJulyPeakImport = lpeaSim.months[6].weekdayHourly
      .filter((h) => h.rateTier === 'on-peak')
      .reduce((s, h) => s + h.gridImportKw, 0)
    expect(lpeaJulyPeakImport).toBeLessThan(0.05)

    // 2. 24/7 Demand + TOU (United Power RTD1): caps pre-charging to avoid demand spikes AND prevents On-Peak import
    const united = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'united-power-co')!
    const rtd1 = united.ratePlans.find((p) => p.id === 'up-rtd1')!
    const rtd1Sim = evaluateRatePlan({
      plan: rtd1,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 8,
      batterySpec: battery,
      batteryUnits: 2,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const rtd1JulyPeakImport = rtd1Sim.months[6].weekdayHourly
      .filter((h) => h.rateTier === 'on-peak')
      .reduce((s, h) => s + h.gridImportKw, 0)
    expect(rtd1JulyPeakImport).toBeLessThan(0.05)

    // 3. Sunny summer day with surplus solar (Xcel RE-TOU): runs down to 20% minimum backup reserve during off-peak overnight
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const retou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    const backupProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 1,
      evCharging: 'overnight' as const,
      electricCookingEvening: true,
      wantsBatteryBackup: true,
      batteryBackupMode: undefined,
      batteryReservePct: 20,
    }
    const backupUsage = estimateMonthlyUsageFromProfile(
      backupProfile,
      GENERAL_CLIMATE_DEFAULTS,
    ).monthlyKwh
    const xcelHighSolar = evaluateRatePlan({
      plan: retou,
      rankedPlanes: ranked,
      panelSpec,
      panelCount: 24,
      batterySpec: battery,
      batteryUnits: 2,
      householdProfile: backupProfile,
      monthlyUsageKwh: backupUsage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const minOffPeakSocPct = Math.min(
      ...xcelHighSolar.months[6].weekdayHourly
        .filter((h) => h.rateTier === 'off-peak')
        .map((h) => h.batterySocPct),
    )
    expect(minOffPeakSocPct).toBeCloseTo(backupProfile.batteryReservePct, 0)
  })

  it('adjusts 25-year cashflow metrics when utility rate escalation changes', () => {
    const panelSpec = SOLAR_PANEL_PRESETS[0]
    const battery = BATTERY_CATALOG[0]
    const base = {
      solarOnlyAnnualSavingsUsd: 1500,
      totalAnnualSavingsUsd: 1500,
      annualSolarKwh: 10000,
      netUpfrontCostUsd: 18000,
      batteryGrossUsd: 0,
      panelSpec,
      batterySpec: battery,
      batteryUnits: 0,
    }

    const flat = buildTwentyFiveYearCashflow({ ...base, utilityInflationPct: 0 })
    const moderate = buildTwentyFiveYearCashflow({ ...base, utilityInflationPct: 2.5 })
    const high = buildTwentyFiveYearCashflow({ ...base, utilityInflationPct: 5.0 })

    expect(moderate.net25YrUsd).toBeGreaterThan(flat.net25YrUsd + 8000)
    expect(high.net25YrUsd).toBeGreaterThan(moderate.net25YrUsd + 12000)
    expect(high.breakevenYears!).toBeLessThan(moderate.breakevenYears!)
    expect(moderate.breakevenYears!).toBeLessThan(flat.breakevenYears!)
    expect(high.irrPct!).toBeGreaterThan(moderate.irrPct!)
  })

  it('round-trips session JSON exports cleanly and rejects malformed payloads', () => {
    const raw = serializeSession({
      location: { lat: 39.6878, lng: -104.9762 },
      addressLabel: 'Platt Park, Denver, CO',
      elevationM: 1609,
      planes: [
        {
          id: 'p1',
          name: 'South Roof',
          points: [
            { lat: 39.6878, lng: -104.9762 },
            { lat: 39.6878, lng: -104.976 },
            { lat: 39.6879, lng: -104.976 },
          ],
          tiltDeg: 25,
          azimuthDeg: 180,
          setbackM: 0.45,
          shade: { overallPct: 5, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 10 },
          color: '#C45514',
          enabled: true,
        },
      ],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: true,
      currentRatePlanId: 'xcel-retou',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      usageCustomized: true,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 1000,
      batteryFlatRebateUsd: 2500,
      utilityEscalationPct: 4.0,
      overridePanelCount: 18,
      overrideBatteryUnits: 2,
      overrideRatePlanId: 'xcel-retou',
    })

    const restored = parseSessionJson(raw)
    expect(restored).not.toBeNull()
    expect(restored?.planes).toHaveLength(1)
    expect(restored?.utilityEscalationPct).toBe(4.0)
    expect(restored?.batteryFlatRebateUsd).toBe(2500)
    expect(restored?.overridePanelCount).toBe(18)

    expect(parseSessionJson('not valid json')).toBeNull()
    expect(parseSessionJson(JSON.stringify({ schemaVersion: 99 }))).toBeNull()
    expect(
      parseSessionJson(
        JSON.stringify({ schemaVersion: 1, location: { lat: 999, lng: 0 }, planes: [] }),
      ),
    ).toBeNull()
  })

  it('models dual-fuel shoulder heating, seasonal low-sun southern tree shade, and VPP battery credits', () => {
    // 1. Dual-fuel sits above gas-only in shoulder/winter months while staying far below all-electric heat pump in Jan
    const gasLoad = estimateMonthlyUsageFromProfile(
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'gas-propane', cooling: 'none', evCount: 0 },
      GENERAL_CLIMATE_DEFAULTS,
    )
    const dualLoad = estimateMonthlyUsageFromProfile(
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'dual-fuel', cooling: 'none', evCount: 0 },
      GENERAL_CLIMATE_DEFAULTS,
    )
    const hpLoad = estimateMonthlyUsageFromProfile(
      { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'electric-heat-pump', cooling: 'none', evCount: 0 },
      GENERAL_CLIMATE_DEFAULTS,
    )
    expect(dualLoad.monthlyKwh[9]).toBeGreaterThan(gasLoad.monthlyKwh[9] + 30) // October shoulder heat pump
    expect(dualLoad.monthlyKwh[0]).toBeLessThan(hpLoad.monthlyKwh[0] - 400) // January gas furnace takeover
    expect(dualLoad.annualCategories.heatingKwh).toBeLessThan(
      hpLoad.annualCategories.heatingKwh * 0.45,
    )

    // 2. Southern tree shade attenuates low winter sun far more than high summer sun
    const panel = SOLAR_PANEL_PRESETS[0]
    const unshaded = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7,
      elevationM: 1609,
      roofTiltDeg: 20,
      roofAzimuthDeg: 265,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const southTree = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.7,
      elevationM: 1609,
      roofTiltDeg: 20,
      roofAzimuthDeg: 265,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 65, afternoonWestPct: 0 },
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const juneUnshaded = unshaded.monthlyHourlyKw[5].reduce((a, b) => a + b, 0)
    const juneShaded = southTree.monthlyHourlyKw[5].reduce((a, b) => a + b, 0)
    const decUnshaded = unshaded.monthlyHourlyKw[11].reduce((a, b) => a + b, 0)
    const decShaded = southTree.monthlyHourlyKw[11].reduce((a, b) => a + b, 0)

    const juneLossFrac = 1 - juneShaded / juneUnshaded
    const decLossFrac = 1 - decShaded / decUnshaded
    expect(juneLossFrac).toBeLessThan(0.12)
    expect(decLossFrac).toBeGreaterThan(0.32)

    // 3. Annual VPP credit applies selectively to battery configurations (Option B) and not Solar-Only (Option A)
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const lat0 = 39.6878
    const lng0 = -104.9762
    const dLat = 6 / 111320
    const dLng = 14 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'vpp-test',
      name: 'South Plane',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const baseRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: panel,
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      annualBatteryVppCreditUsd: 0,
    })
    const vppRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: panel,
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      annualBatteryVppCreditUsd: 400,
    })

    expect(vppRec.solarOnlyOption.annualBillUsd).toBeCloseTo(baseRec.solarOnlyOption.annualBillUsd, 2)
    const expectedVppTotal = vppRec.solarPlusBatteryOption.batteryUnits * 400
    expect(vppRec.solarPlusBatteryOption.annualBillUsd).toBeCloseTo(
      vppRec.solarPlusBatteryOption.evaluation.annualTotalBillUsd - expectedVppTotal,
      2,
    )
    expect(vppRec.solarPlusBatteryOption.twentyFiveYearNetSavingsUsd).toBeGreaterThan(
      baseRec.solarPlusBatteryOption.twentyFiveYearNetSavingsUsd + 400 * 15,
    )
  })

  it('enforces Zero-Export curtailment (0 kWh export) and makes TOU + battery beat flat rates without rollover', () => {
    const lpea = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'lpea-co')!
    const generalPlan = lpea.ratePlans.find((p) => p.isDefault) ?? lpea.ratePlans[0]
    const touPlan = lpea.ratePlans.find((p) => p.id === 'lpea-rtou15')!
    const panel = SOLAR_PANEL_PRESETS[0]
    const battery = BATTERY_CATALOG[0]

    const lat0 = 39.7
    const lng0 = -105.0
    const dLat = 7 / 111320
    const dLng = 15 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'zero-export-test',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth
    const zeSolarOnly = evaluateRatePlan({
      plan: generalPlan,
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'zero-export',
    })
    const zeGeneralBat = evaluateRatePlan({
      plan: generalPlan,
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'zero-export',
    })
    const zeTouBat = evaluateRatePlan({
      plan: touPlan,
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 16,
      batterySpec: battery,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'zero-export',
    })

    const sumExport = (ev: typeof zeSolarOnly) =>
      ev.months.reduce((s, m) => s + m.gridExportKwh, 0)

    // Zero-Export guarantees strictly 0 kWh grid export and $0 true-up credit across all 12 months
    expect(sumExport(zeSolarOnly)).toBe(0)
    expect(zeSolarOnly.annualTrueUpCreditUsd).toBe(0)
    expect(zeSolarOnly.annualCurtailedSolarKwh).toBeGreaterThan(2000)

    // Adding a battery recaptures midday solar that was otherwise curtailed
    expect(zeGeneralBat.annualCurtailedSolarKwh).toBeLessThan(zeSolarOnly.annualCurtailedSolarKwh - 1500)
    expect(sumExport(zeGeneralBat)).toBe(0)

    // Without summer-to-winter 1:1 net metering, TOU + battery beats General flat rate + battery
    expect(sumExport(zeTouBat)).toBe(0)
    expect(zeTouBat.annualTotalBillUsd).toBeLessThan(zeGeneralBat.annualTotalBillUsd)
  })

  it('models Standalone Off-Grid autonomy across multi-day winter storms and sizes expanded battery banks', () => {
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const panel = SOLAR_PANEL_PRESETS[0]
    const battery = BATTERY_CATALOG[0]
    const lat0 = 39.7
    const lng0 = -105.0
    const dLat = 9 / 111320
    const dLng = 18 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'off-grid-test',
      name: 'Large South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 32,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth
    const og1 = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 24,
      batterySpec: battery,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'off-grid',
    })
    const og3 = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 24,
      batterySpec: battery,
      batteryUnits: 3,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'off-grid',
    })
    const og5 = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 24,
      batterySpec: battery,
      batteryUnits: 5,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'off-grid',
    })

    // Strictly zero utility bill, zero grid import, zero grid export
    for (const ev of [og1, og3, og5]) {
      expect(ev.annualTotalBillUsd).toBe(0)
      expect(ev.months.reduce((s, m) => s + m.gridImportKwh, 0)).toBe(0)
      expect(ev.months.reduce((s, m) => s + m.gridExportKwh, 0)).toBe(0)
      expect(ev.gridConnectionMode).toBe('off-grid')
    }

    // Expanding battery modules improves autonomy & winter days of autonomy and reduces unmet generator load
    expect(og3.autonomyPct).toBeGreaterThan(og1.autonomyPct)
    expect(og5.autonomyPct).toBeGreaterThanOrEqual(og3.autonomyPct)
    expect(og5.annualUnmetLoadKwh).toBeLessThan(og1.annualUnmetLoadKwh)
    expect(og5.winterDaysOfAutonomy).toBeGreaterThan(og1.winterDaysOfAutonomy * 3)

    // Recommender in Off-Grid mode sizes panels & batteries until every standard day (including early morning
    // post-discharge hours) has zero unmet/generator draw whenever physically feasible
    const rec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: panel,
      batterySpec: battery,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      gridMode: 'off-grid',
    })
    expect(rec.gridConnectionMode).toBe('off-grid')
    expect(rec.autoRecommendedOption).toBe('solar-plus-battery')
    expect(rec.recommendedBatteryUnits).toBeGreaterThanOrEqual(2)
    expect(rec.solarOnlyOption.batteryUnits).toBeGreaterThanOrEqual(1)
    expect(rec.solarOnlyOption.batteryUnits).toBeLessThan(rec.solarPlusBatteryOption.batteryUnits)
    expect(rec.solarOnlyOption.estimatedNetCostUsd).toBeLessThan(
      rec.solarPlusBatteryOption.estimatedNetCostUsd,
    )
    expect(rec.solarPlusBatteryOption.evaluation.autonomyPct).toBeGreaterThanOrEqual(
      rec.solarOnlyOption.evaluation.autonomyPct,
    )
    expect(rec.recommendedAnnualBillUsd).toBe(0)

    // Verify 0.00 kW unmet load on every hour of every standard weekday & Sunday across all 12 months
    const worstStandardDayUnmetKwh = Math.max(
      ...rec.evaluations.selectedRecommended.months.map((m) =>
        Math.max(
          m.weekdayHourly.reduce((s, h) => s + h.unmetLoadKw, 0),
          m.sundayHourly.reduce((s, h) => s + h.unmetLoadKw, 0),
        ),
      ),
    )
    expect(worstStandardDayUnmetKwh).toBeLessThan(0.05)

    // Session JSON preserves gridConnectionMode cleanly
    const serialized = serializeSession({
      location: { lat: lat0, lng: lng0 },
      addressLabel: 'Test Off-Grid Site',
      elevationM: 1609,
      planes: [plane],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'xcel-retou',
      gridConnectionMode: 'off-grid',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      usageCustomized: false,
      panelSpec: panel,
      batterySpec: battery,
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const parsed = parseSessionJson(serialized)
    expect(parsed?.gridConnectionMode).toBe('off-grid')
  })

  it('conserves multi-day Off-Grid & high-cloud energy, decouples Zero-Export Option A/B sizing, and sanitizes session specs', () => {
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const panel = SOLAR_PANEL_PRESETS[0]
    const battery = BATTERY_CATALOG[0]
    const lat0 = 39.7
    const lng0 = -105.0
    const dLat = 12 / 111320
    const dLng = 24 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const largePlane: RoofPlane = {
      id: 'conservation-test',
      name: 'Large South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 28,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }

    // 1. High-cloud (82% cloud cover) 2-regime mixture must strictly conserve monthly solar kWh (no >56% cloud inflation)
    const heavyCloudClimate: MonthlyClimateData[] = GENERAL_CLIMATE_DEFAULTS.map((c) => ({
      ...c,
      cloudCoverPct: 82,
    }))
    const cloudyRanked = analyzeRoofPlanes({
      planes: [largePlane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: panel,
      climate: heavyCloudClimate,
    })
    const expectedPhysicsAnnualSolar = cloudyRanked[0].annualKwhPerPanel * 10
    const cloudyGridEval = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: cloudyRanked,
      panelSpec: panel,
      panelCount: 10,
      batterySpec: battery,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: heavyCloudClimate,
      gridMode: 'grid-tied',
    })
    expect(Math.abs(cloudyGridEval.annualSolarKwh - expectedPhysicsAnnualSolar)).toBeLessThan(15)

    // 2. Closed cyclic Off-Grid storm conservation: when winter solar < winter load, even 8× batteries
    // cannot create phantom energy (`deliveredLoad = homeLoad - unmetLoad <= solarGeneration` in every month!)
    const undersizedOffGrid = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: cloudyRanked,
      panelSpec: panel,
      panelCount: 10,
      batterySpec: battery,
      batteryUnits: 8,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: heavyCloudClimate,
      gridMode: 'off-grid',
    })
    for (const m of undersizedOffGrid.months) {
      const metLoadKwh = m.homeLoadKwh - m.unmetLoadKwh
      expect(metLoadKwh).toBeLessThanOrEqual(m.solarGenerationKwh + 2)
      expect(m.stormWeekdayHourly).toHaveLength(24)
      expect(m.stormSundayHourly).toHaveLength(24)
    }

    // 3. Decoupled Zero-Export Option A vs Option B: Solar-Only (Option A) chooses a smaller daytime array
    // than Battery-backed Option B so Option A is not saddled with Option B's full day+night array curtailment
    const sunnyRanked = analyzeRoofPlanes({
      planes: [largePlane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: panel,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const zeRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: sunnyRanked,
      panelSpec: panel,
      batterySpec: battery,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      gridMode: 'zero-export',
    })
    expect(zeRec.solarOnlyOption.panelCount).toBeLessThan(zeRec.solarPlusBatteryOption.panelCount)

    // 4. Off-Grid hardware architecture check flags single-inverter PV cap when winter target exceeds 20 kW
    const highLoadOffGridRec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: sunnyRanked,
      panelSpec: panel,
      batterySpec: { ...battery, expansionArchitecture: 'dc-expansion' },
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth.map((v) => Math.round(v * 1.75)),
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 30,
      gridMode: 'off-grid',
    })
    expect(
      highLoadOffGridRec.honestInsights.some((s) =>
        s.includes('Stacked Full Inverter + Battery Units'),
      ),
    ).toBe(true)

    // 5. Session JSON bounds sanitization & customClimate persistence
    const customClim: MonthlyClimateData[] = GENERAL_CLIMATE_DEFAULTS.map((c) => ({
      ...c,
      cloudCoverPct: 55,
      source: 'custom',
    }))
    const rawCorruptSpecs = serializeSession({
      location: { lat: lat0, lng: lng0 },
      addressLabel: 'Sanitize Test',
      elevationM: 1609,
      planes: [largePlane],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'xcel-retou',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      usageCustomized: false,
      customClimate: customClim,
      panelSpec: { ...panel, wattageW: 0, widthMm: -100, heightMm: 10 },
      batterySpec: { ...battery, usableCapacityKwh: -5, roundTripEfficiency: 5 },
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const safeSession = parseSessionJson(rawCorruptSpecs)
    expect(safeSession).not.toBeNull()
    expect(safeSession!.panelSpec.wattageW).toBeGreaterThanOrEqual(50)
    expect(safeSession!.panelSpec.widthMm).toBeGreaterThanOrEqual(300)
    expect(safeSession!.panelSpec.heightMm).toBeGreaterThanOrEqual(300)
    expect(safeSession!.batterySpec.usableCapacityKwh).toBeGreaterThanOrEqual(1)
    expect(safeSession!.batterySpec.roundTripEfficiency).toBeLessThanOrEqual(1)
    expect(safeSession!.customClimate).toHaveLength(12)
    expect(safeSession!.customClimate![0].cloudCoverPct).toBe(55)
  })

  it('models whole-house humidifier (evaporative & steam) and whole-house dehumidifier profiles seasonally', () => {
    const baseProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'gas-propane' as const,
      cooling: 'none' as const,
      evCount: 0,
    }
    const baseUsage = estimateMonthlyUsageFromProfile(baseProfile, GENERAL_CLIMATE_DEFAULTS)
    const evapHumid = estimateMonthlyUsageFromProfile(
      { ...baseProfile, wholeHouseHumidifier: 'evaporative' },
      GENERAL_CLIMATE_DEFAULTS,
    )
    const steamHumid = estimateMonthlyUsageFromProfile(
      { ...baseProfile, wholeHouseHumidifier: 'steam' },
      GENERAL_CLIMATE_DEFAULTS,
    )
    const dehum = estimateMonthlyUsageFromProfile(
      { ...baseProfile, hasWholeHouseDehumidifier: true },
      GENERAL_CLIMATE_DEFAULTS,
    )

    // Evaporative adds light winter load (< 30 kWh in Jan), zero in summer July
    expect(evapHumid.monthlyKwh[0] - baseUsage.monthlyKwh[0]).toBeGreaterThan(5)
    expect(evapHumid.monthlyKwh[0] - baseUsage.monthlyKwh[0]).toBeLessThan(35)
    expect(evapHumid.monthlyKwh[6]).toBe(baseUsage.monthlyKwh[6])

    // Electric steam humidifier adds substantial winter load in Jan/Dec and stays 0 in July
    expect(steamHumid.monthlyKwh[0] - baseUsage.monthlyKwh[0]).toBeGreaterThan(150)
    expect(steamHumid.monthlyKwh[0]).toBeGreaterThan(evapHumid.monthlyKwh[0] + 120)
    expect(steamHumid.monthlyKwh[6]).toBe(baseUsage.monthlyKwh[6])

    // Whole-house dehumidifier peaks in warm summer months (July increase >> January increase)
    const dehumJanDelta = dehum.monthlyKwh[0] - baseUsage.monthlyKwh[0]
    const dehumJulDelta = dehum.monthlyKwh[6] - baseUsage.monthlyKwh[6]
    expect(dehumJanDelta).toBeGreaterThan(15)
    expect(dehumJulDelta).toBeGreaterThan(130)
    expect(dehumJulDelta).toBeGreaterThan(dehumJanDelta * 4)

    // Hourly profile & tags reflect active humidity appliances
    const janSteamCurve = buildHourlyLoadProfile(
      { ...baseProfile, wholeHouseHumidifier: 'steam' },
      0,
    )
    const baseCurve = buildHourlyLoadProfile(baseProfile, 0)
    expect(janSteamCurve.summaryTags).toContain('Steam Humidifier')
    expect(janSteamCurve.monthlyPeakSpikeFactor).toBeGreaterThan(baseCurve.monthlyPeakSpikeFactor)

    const julDehumCurve = buildHourlyLoadProfile(
      { ...baseProfile, hasWholeHouseDehumidifier: true },
      6,
    )
    expect(julDehumCurve.summaryTags).toContain('Dehumidifier')

    // Session JSON preserves humidity profiles and defaults missing fields on legacy exports
    const serialized = serializeSession({
      location: { lat: 39.7, lng: -105.0 },
      addressLabel: 'Humidity Profile Test',
      elevationM: 1609,
      planes: [],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'xcel-retou',
      householdProfile: {
        ...baseProfile,
        wholeHouseHumidifier: 'steam',
        hasWholeHouseDehumidifier: true,
      },
      monthlyUsageKwh: steamHumid.monthlyKwh,
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const restored = parseSessionJson(serialized)
    expect(restored?.householdProfile.wholeHouseHumidifier).toBe('steam')
    expect(restored?.householdProfile.hasWholeHouseDehumidifier).toBe(true)
  })

  it('parses US comma-separated, comma-less, rural, and international addresses accurately', () => {
    const suburban = parseAddressQuery('10607 Sample Ln, Littleton, CO 80129')
    expect(suburban.isStreetAddress).toBe(true)
    expect(suburban.street).toBe('10607 Sample Ln')
    expect(suburban.houseNumber).toBe('10607')
    expect(suburban.streetNameTokens).toEqual(['sample'])
    expect(suburban.city).toBe('Littleton')
    expect(suburban.stateCode).toBe('CO')
    expect(suburban.stateName).toBe('Colorado')
    expect(suburban.zipCode).toBe('80129')
    expect(suburban.isUsQuery).toBe(true)

    // Comma-less residential & rural queries must NOT swallow the street name into the city
    const commaLess = parseAddressQuery('10607 Sample Ln Littleton CO 80129')
    expect(commaLess.street).toBe('10607 Sample Ln')
    expect(commaLess.city).toBe('Littleton')
    expect(commaLess.stateCode).toBe('CO')
    expect(commaLess.zipCode).toBe('80129')

    const commaLessRural = parseAddressQuery('1234 CR 250 Durango CO 81301')
    expect(commaLessRural.street).toBe('1234 CR 250')
    expect(commaLessRural.expandedStreet).toBe('1234 County Road 250')
    expect(commaLessRural.city).toBe('Durango')
    expect(commaLessRural.stateCode).toBe('CO')
    expect(commaLessRural.isRuralRoad).toBe(true)

    // Multi-word US state name
    const nc = parseAddressQuery('420 Pine Dr, Raleigh, North Carolina 27601')
    expect(nc.stateCode).toBe('NC')
    expect(nc.stateName).toBe('North Carolina')
    expect(nc.zipCode).toBe('27601')

    // Trailing street suffix "Ct" without comma/ZIP must NOT be misparsed as Connecticut
    const bareCt = parseAddressQuery('100 Oak Ct')
    expect(bareCt.stateCode).toBeUndefined()
    expect(bareCt.isUsQuery).toBe(false)

    // International query must NOT force US country code
    const uk = parseAddressQuery('10 Downing Street, London, UK')
    expect(uk.isUsQuery).toBe(false)
    expect(uk.stateCode).toBeUndefined()

    // State filter rejects cross-state results
    expect(
      matchesRequestedState(
        { state: 'Colorado', isoStateCode: 'CO', countryCode: 'us', displayName: 'Littleton, CO' },
        'CO',
      ),
    ).toBe(true)
    expect(
      matchesRequestedState(
        {
          state: 'Virginia',
          isoStateCode: 'VA',
          countryCode: 'us',
          displayName: '10607 Sample Ln, Fairfax, Virginia, 22030, United States',
        },
        'CO',
      ),
    ).toBe(false)
  })

  it('constrains address fallback strictly to requested state/ZIP and rejects cross-state or wrong-street hits', async () => {
    const requestedUrls: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)

      const makeResponse = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })

      // 1. Direct query for USPS mailing city ("Littleton") vs OSM town ("Highlands Ranch") misses
      if (url.includes('nominatim.openstreetmap.org') && url.includes('Littleton')) {
        return makeResponse([])
      }

      // 2. Structured ZIP resolution locates 80129 in Douglas County, Colorado
      if (url.includes('nominatim.openstreetmap.org') && url.includes('postalcode=80129')) {
        return makeResponse([
          {
            display_name: '80129, Douglas County, Colorado, United States',
            lat: '39.5499',
            lon: '-105.0066',
            address: {
              postcode: '80129',
              county: 'Douglas County',
              state: 'Colorado',
              'ISO3166-2-lvl4': 'US-CO',
              country_code: 'us',
            },
          },
        ])
      }

      // 3. Bounded Nominatim query returns both an East Coast decoy (should be filtered!) and the true CO house
      if (url.includes('nominatim.openstreetmap.org') && url.includes('bounded=1')) {
        return makeResponse([
          {
            display_name: '10607, Sample Lane, Fairfax, Virginia, 22030, United States',
            lat: '38.8462',
            lon: '-77.3064',
            address: {
              house_number: '10607',
              road: 'Sample Lane',
              city: 'Fairfax',
              state: 'Virginia',
              'ISO3166-2-lvl4': 'US-VA',
              postcode: '22030',
              country_code: 'us',
            },
          },
          {
            display_name:
              '10607, Sample Lane, Westridge Village, Highlands Ranch, Douglas County, Colorado, 80129, United States',
            lat: '39.5246',
            lon: '-105.0168',
            address: {
              house_number: '10607',
              road: 'Sample Lane',
              town: 'Highlands Ranch',
              county: 'Douglas County',
              state: 'Colorado',
              'ISO3166-2-lvl4': 'US-CO',
              postcode: '80129',
              country_code: 'us',
            },
          },
        ])
      }

      // 4. Photon returns an unrelated same-number house ("10607 Lexington Lane") + street-level Sample Lane
      if (url.includes('photon.komoot.io')) {
        return makeResponse({
          features: [
            {
              geometry: { coordinates: [-104.8239, 39.5235] },
              properties: {
                type: 'house',
                housenumber: '10607',
                street: 'Lexington Lane',
                city: 'Parker',
                state: 'CO',
                postcode: '80134',
                countrycode: 'US',
              },
            },
            {
              geometry: { coordinates: [-105.0167, 39.5251] },
              properties: {
                type: 'street',
                name: 'Sample Lane',
                city: 'Highlands Ranch',
                state: 'Colorado',
                postcode: '80129',
                countrycode: 'US',
              },
            },
          ],
        })
      }

      return makeResponse([])
    })

    try {
      const results = await searchAddressNominatim('10607 Sample Ln, Littleton, CO 80129')
      expect(results.length).toBeGreaterThanOrEqual(1)
      expect(results[0].displayName).toContain('Highlands Ranch')
      expect(results[0].displayName).toContain('Colorado')
      expect(results[0].location.lat).toBeCloseTo(39.5246, 3)
      expect(results[0].location.lng).toBeCloseTo(-105.0168, 3)
      expect(results[0].isStreetLevel).toBe(true)

      // East Coast Virginia decoy and unrelated "Lexington Lane" house must both be excluded
      expect(results.some((r) => r.displayName.includes('Virginia'))).toBe(false)
      expect(results.some((r) => r.displayName.includes('Lexington'))).toBe(false)

      // Verify both Nominatim and Photon fallback calls enforced geographic bounding
      expect(requestedUrls.some((u) => u.includes('nominatim.openstreetmap.org') && u.includes('bounded=1'))).toBe(true)
      expect(requestedUrls.some((u) => u.includes('photon.komoot.io') && u.includes('bbox='))).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('falls back to the verified local ZIP/town center instead of jumping states when a street is unmapped', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const makeResponse = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })

      // Direct search returns a wrong-state East Coast match!
      if (url.includes('nominatim.openstreetmap.org') && url.includes('Unmapped')) {
        if (!url.includes('bounded=1')) {
          return makeResponse([
            {
              display_name: '999, Unmapped Way, Boston, Massachusetts, 02108, United States',
              lat: '42.3601',
              lon: '-71.0589',
              address: {
                house_number: '999',
                road: 'Unmapped Way',
                city: 'Boston',
                state: 'Massachusetts',
                'ISO3166-2-lvl4': 'US-MA',
                postcode: '02108',
                country_code: 'us',
              },
            },
          ])
        }
        return makeResponse([])
      }

      if (url.includes('nominatim.openstreetmap.org') && url.includes('postalcode=80129')) {
        return makeResponse([
          {
            display_name: '80129, Douglas County, Colorado, United States',
            lat: '39.5499',
            lon: '-105.0066',
            address: {
              postcode: '80129',
              county: 'Douglas County',
              state: 'Colorado',
              'ISO3166-2-lvl4': 'US-CO',
              country_code: 'us',
            },
          },
        ])
      }

      return makeResponse({ features: [] })
    })

    try {
      const results = await searchAddressNominatim('999 Unmapped Way, Littleton, CO 80129')
      expect(results).toHaveLength(1)
      expect(results[0].displayName).toContain('Colorado')
      expect(results[0].displayName).not.toContain('Massachusetts')
      expect(results[0].isStreetLevel).toBe(false)
      expect(results[0].location.lat).toBeCloseTo(39.5499, 3)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('8,760-Hour Weather Physics: Snow Shedding, Faiman Thermal, Timezone/DST & 365-Day Simulation', () => {
  it('computes exact political UTC offsets & solar noon across time zones and hemispheres', () => {
    // Denver MDT (summer -6) vs MST (winter -7)
    expect(getUtcOffsetHoursForDayOfYear('America/Denver', 17, 2025)).toBe(-7)
    expect(getUtcOffsetHoursForDayOfYear('America/Denver', 172, 2025)).toBe(-6)

    // Arizona stays -7 year-round (no DST)
    expect(getUtcOffsetHoursForDayOfYear('America/Phoenix', 17, 2025)).toBe(-7)
    expect(getUtcOffsetHoursForDayOfYear('America/Phoenix', 172, 2025)).toBe(-7)

    // Spain (Europe/Madrid) is UTC+2 in summer despite longitude ~-3.7° -> solar noon ~14:16 CEST!
    expect(getUtcOffsetHoursForDayOfYear('Europe/Madrid', 172, 2025)).toBe(2)
    const madridSolarAt1415 = civilHourToLocalSolarHour({
      civilHour: 14.25,
      dayOfYear: 172,
      latitudeDeg: 40.42,
      longitudeDeg: -3.7,
      timezone: 'Europe/Madrid',
    })
    expect(madridSolarAt1415).toBeGreaterThan(11.9)
    expect(madridSolarAt1415).toBeLessThan(12.1)

    // Southern Hemisphere: Sydney summer DST in Jan (UTC+11) vs winter in Jul (UTC+10)
    expect(getUtcOffsetHoursForDayOfYear('Australia/Sydney', 17, 2025)).toBe(11)
    expect(getUtcOffsetHoursForDayOfYear('Australia/Sydney', 198, 2025)).toBe(10)
    const sydneyJanNoon = civilHourToLocalSolarHour({
      civilHour: 13.08,
      dayOfYear: 17,
      latitudeDeg: -33.87,
      longitudeDeg: 151.21,
      timezone: 'Australia/Sydney',
    })
    expect(sydneyJanNoon).toBeGreaterThan(11.85)
    expect(sydneyJanNoon).toBeLessThan(12.15)
  })

  it('models wind-cooled Faiman cell temperature and tilt-dependent snow shedding accurately', () => {
    // Calm hot roof heats far above breezy roof at identical ambient temperature & POA
    const calmHotCell = computeFaimanCellTempC(35, 950, 0.4, 'roof-flush')
    const breezyCell = computeFaimanCellTempC(35, 950, 6.0, 'roof-flush')
    const openRackCell = computeFaimanCellTempC(35, 950, 6.0, 'open-rack')
    expect(calmHotCell).toBeGreaterThan(70)
    expect(calmHotCell - breezyCell).toBeGreaterThan(15)
    expect(openRackCell).toBeLessThan(breezyCell)

    // Snow shedding: inject a 20 cm winter snowstorm on Jan 10 (day 9) followed by cold sunny days
    const snow = new Float32Array(8760)
    const depth = new Float32Array(8760)
    const temp = new Float32Array(8760).fill(12)
    const poa = new Float32Array(8760)

    // Cold winter week days 8..16
    for (let d = 8; d <= 16; d++) {
      for (let h = 0; h < 24; h++) {
        const idx = d * 24 + h
        temp[idx] = h >= 11 && h <= 15 ? -1.5 : -7.0
        depth[idx] = d >= 9 ? 20 : 0
        if (d >= 10 && h >= 9 && h <= 15) {
          poa[idx] = 650 * Math.sin(((h - 8) / 8) * Math.PI)
        }
      }
    }
    // 20 cm snowfall over 5 hours on day 9 (Jan 10)
    for (let h = 2; h < 7; h++) snow[9 * 24 + h] = 4.0

    const flatTrans = simulateHourlySnowTransmittance8760({
      hourlySnowfallCm: snow,
      hourlySnowDepthCm: depth,
      hourlyTempC: temp,
      hourlyPoaWm2: poa,
      roofTiltDeg: 5,
    })
    const shallowTrans = simulateHourlySnowTransmittance8760({
      hourlySnowfallCm: snow,
      hourlySnowDepthCm: depth,
      hourlyTempC: temp,
      hourlyPoaWm2: poa,
      roofTiltDeg: 18,
    })
    const steepTrans = simulateHourlySnowTransmittance8760({
      hourlySnowfallCm: snow,
      hourlySnowDepthCm: depth,
      hourlyTempC: temp,
      hourlyPoaWm2: poa,
      roofTiltDeg: 42,
    })

    // Immediately after the storm (day 10 noon), flat & shallow roofs are snow-covered while steep roof sheds fastest
    expect(flatTrans[10 * 24 + 12]).toBeLessThan(0.25)
    expect(steepTrans[10 * 24 + 14]).toBeGreaterThan(shallowTrans[10 * 24 + 14])
    // By day 12 afternoon, steep 42° & shallow 18° roofs have shed while flat 5° roof remains snow-covered
    expect(steepTrans[12 * 24 + 14]).toBeGreaterThan(0.95)
    expect(shallowTrans[12 * 24 + 14]).toBeGreaterThan(flatTrans[12 * 24 + 14])
    // Total snow-attenuated hours across the storm week strictly decrease with steeper roof pitch
    const sumTrans = (arr: Float32Array) => {
      let s = 0
      for (let i = 9 * 24; i < 16 * 24; i++) s += arr[i]
      return s
    }
    expect(sumTrans(steepTrans)).toBeGreaterThan(sumTrans(shallowTrans))
    expect(sumTrans(shallowTrans)).toBeGreaterThan(sumTrans(flatTrans))
  })

  it('aligns Open-Meteo preceding-hour radiation + DST shift and captures diurnal cloud asymmetry & continuous 365-day simulation', () => {
    // Build a synthetic 1-year Open-Meteo archive (2025, fixed MST = UTC-7, America/Denver)
    // with clear mornings and cloudy monsoon afternoons in summer (June–Aug) + snowy Jan storm
    const times: string[] = []
    const ghi: number[] = []
    const dni: number[] = []
    const dhi: number[] = []
    const temp: number[] = []
    const wind: number[] = []
    const snow: number[] = []
    const snowDepth: number[] = []

    const startUtc = Date.UTC(2025, 0, 1, 0, 0, 0)
    for (let hr = 0; hr < 8760; hr++) {
      const dt = new Date(startUtc + hr * 3600_000)
      const iso = dt.toISOString().slice(0, 16)
      times.push(iso)
      const dayIdx = Math.floor(hr / 24)
      const stdH = hr % 24
      const monthIdx = dt.getUTCMonth()

      // Preceding-hour solar midpoint in MST is stdH - 0.5
      const solarPos = computeSolarPosition(39.74, dayIdx + 1, stdH - 0.5)
      const isSummer = monthIdx >= 5 && monthIdx <= 7
      // Summer afternoon thunderstorms (after 12:30 MST = 1:30 PM MDT): heavy cloud drop in afternoon only!
      const cloudAtten =
        dayIdx >= 10 && dayIdx <= 12
          ? 0.18 // 3-day consecutive January snowstorm!
          : isSummer && stdH >= 13
            ? 0.35
            : 0.95

      if (solarPos.altitudeDeg > 1) {
        const sinA = Math.sin((solarPos.altitudeDeg * Math.PI) / 180)
        const d = Math.max(0, 880 * sinA * cloudAtten)
        const df = Math.max(0, 95 * Math.sqrt(sinA) * (cloudAtten < 0.5 ? 1.8 : 1.0))
        dni.push(d)
        dhi.push(df)
        ghi.push(d * sinA + df)
      } else {
        dni.push(0)
        dhi.push(0)
        ghi.push(0)
      }

      const seasonalTemp = 11 - 12 * Math.cos(((dayIdx + 15) / 365) * 2 * Math.PI)
      const stormChill = dayIdx >= 10 && dayIdx <= 12 ? -10 : 0
      temp.push(seasonalTemp + stormChill + 5 * Math.sin(((stdH - 9) * Math.PI) / 12))
      wind.push(3.5)
      snow.push(dayIdx === 10 && stdH >= 3 && stdH <= 8 ? 3.5 : 0)
      snowDepth.push(dayIdx >= 10 && dayIdx <= 15 ? 0.2 : 0) // meters!
    }

    const { climate, siteWeather } = buildSiteWeatherFromOpenMeteoArchive({
      payload: {
        elevation: 1600,
        timezone: 'America/Denver',
        utc_offset_seconds: -25200,
        hourly: {
          time: times,
          shortwave_radiation: ghi,
          direct_normal_irradiance: dni,
          diffuse_radiation: dhi,
          temperature_2m: temp,
          wind_speed_10m: wind,
          snowfall: snow,
          snow_depth: snowDepth,
        },
      },
      lat: 39.74,
      lng: -104.99,
    })

    expect(siteWeather.hourlyGhiWm2.length).toBe(8760)
    expect(siteWeather.timezone).toBe('America/Denver')
    expect(siteWeather.annualSnowfallCm).toBeGreaterThan(15)
    // Verify DST shift in June (day 171): solar noon in MDT is ~13:00 civil clock -> hour 12 & 13 peak
    const junDay = 171
    expect(siteWeather.hourlyGhiWm2[junDay * 24 + 12]).toBeGreaterThan(
      siteWeather.hourlyGhiWm2[junDay * 24 + 10],
    )
    // Verify afternoon thunderstorm asymmetry: East roof outperforms West roof in summer!
    const panel = SOLAR_PANEL_PRESETS[0]
    const unshaded = { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 }
    const eastOut = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      roofTiltDeg: 22,
      roofAzimuthDeg: 90,
      shade: unshaded,
      panelSpec: panel,
      climate,
      siteWeather,
    })
    const westOut = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      roofTiltDeg: 22,
      roofAzimuthDeg: 270,
      shade: unshaded,
      panelSpec: panel,
      climate,
      siteWeather,
    })
    expect(eastOut.weatherModel).toBe('hourly-tmy-8760')
    expect(eastOut.dailyHourlyKw?.length).toBe(8760)
    expect(eastOut.annualSnowLossPct).toBeGreaterThan(0)
    const eastJuly = eastOut.monthlyHourlyKw[6].reduce((s, v) => s + v, 0)
    const westJuly = westOut.monthlyHourlyKw[6].reduce((s, v) => s + v, 0)
    expect(eastJuly).toBeGreaterThan(westJuly * 1.2)

    // Verify weather-coupled daily load multipliers strictly conserve monthly kWh and peak on cold storm days
    const hpProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'electric-heat-pump' as const,
      cooling: 'central-ac' as const,
    }
    const mults = buildWeatherCoupledDailyLoadMultipliers(hpProfile, siteWeather)
    for (let m = 0; m < 12; m++) {
      const start = MONTH_START_DAY_INDEX[m]
      const days = DAYS_IN_MONTH[m]
      let sum = 0
      for (let d = 0; d < days; d++) sum += mults[start + d]
      expect(sum).toBeCloseTo(days, 4)
    }
    // Cold blizzard day (day 11) must draw noticeably more heating load than mild Jan day (day 25)
    expect(mults[11]).toBeGreaterThan(mults[25] * 1.15)

    // Verify full 365-day continuous simulation & recommender speed + conservation
    const lat0 = 39.74
    const lng0 = -104.99
    const dLat = 10 / 111320
    const dLng = 16 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'tmy-south',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 22,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: unshaded,
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1600,
      panelSpec: panel,
      climate,
      siteWeather,
    })
    const usage = estimateMonthlyUsageFromProfile(hpProfile, climate).monthlyKwh
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const eval365 = evaluateRatePlan({
      plan: xcel.ratePlans[0],
      rankedPlanes: ranked,
      panelSpec: panel,
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      householdProfile: hpProfile,
      monthlyUsageKwh: usage,
      climate,
      siteWeather,
    })
    expect(eval365.weatherModel).toBe('hourly-tmy-8760')
    expect(eval365.annualSnowLossPct).toBeGreaterThan(0)
    // Monthly load conservation check across all 12 months
    const expectedAnnualLoad = usage.reduce((s, v) => s + v, 0)
    expect(Math.abs(eval365.annualLoadKwh - expectedAnnualLoad)).toBeLessThanOrEqual(12)
    // Verify real worst storm day captured in January has lower solar than typical January weekday
    const janTypicalSolar = eval365.months[0].weekdayHourly.reduce((s, h) => s + h.solarKw, 0)
    const janStormSolar = (eval365.months[0].stormWeekdayHourly ?? []).reduce(
      (s, h) => s + h.solarKw,
      0,
    )
    expect(janStormSolar).toBeLessThan(janTypicalSolar * 0.5)

    // Verify full computeSystemRecommendation with 8,760-hr TMY runs quickly
    const t0 = performance.now()
    const rec = computeSystemRecommendation({
      provider: xcel,
      currentRatePlanId: xcel.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: panel,
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: hpProfile,
      monthlyUsageKwh: usage,
      climate,
      siteWeather,
      taxCreditPct: 30,
    })
    const elapsedMs = performance.now() - t0
    expect(rec.evaluations.selectedRecommended.weatherModel).toBe('hourly-tmy-8760')
    expect(elapsedMs).toBeLessThan(2000)

    // Verify custom Step 04 cloud override still scales TMY irradiance cleanly
    const customCloudClimate = climate.map((c, idx) =>
      idx === 6 ? { ...c, cloudCoverPct: 80, source: 'custom' as const } : c,
    )
    const customJulyOut = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      roofTiltDeg: 22,
      roofAzimuthDeg: 180,
      shade: unshaded,
      panelSpec: panel,
      climate: customCloudClimate,
      siteWeather,
    })
    const baseSouthOut = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      roofTiltDeg: 22,
      roofAzimuthDeg: 180,
      shade: unshaded,
      panelSpec: panel,
      climate,
      siteWeather,
    })
    const customJulyKwh = customJulyOut.monthlyHourlyKw[6].reduce((s, v) => s + v, 0)
    const baseJulyKwh = baseSouthOut.monthlyHourlyKw[6].reduce((s, v) => s + v, 0)
    expect(customJulyKwh).toBeLessThan(baseJulyKwh * 0.78)
    // Suppress unused type warning
    const _checkType: SiteWeatherProfile = siteWeather
    expect(_checkType.yearsAnalyzed).toBe(1)
  })

  it('models per-EV commute miles, overhead, charger kW duration, multi-EV staggering, and session persistence', () => {
    const sedan = {
      ...createDefaultEvVehicle(1, 'overnight', 'sedan'),
      commuteMilesPerDay: 25,
      commuteDaysPerWeek: 5,
      extraMilesPerWeek: 40,
      efficiencyMiPerKwh: 3.8,
      chargingOverheadPct: 10,
      homeChargingSharePct: 90,
      chargerPowerKw: 7.2,
      startHour: 23,
    }
    const heavyPickup = {
      ...createDefaultEvVehicle(1, 'overnight', 'truck'),
      commuteMilesPerDay: 70,
      commuteDaysPerWeek: 5,
      extraMilesPerWeek: 100,
      efficiencyMiPerKwh: 2.2,
      chargingOverheadPct: 18,
      homeChargingSharePct: 95,
      chargerPowerKw: 9.6,
      startHour: 23,
    }

    const sedanSum = computeEvEnergySummary(sedan, GENERAL_CLIMATE_DEFAULTS)
    const pickupSum = computeEvEnergySummary(heavyPickup, GENERAL_CLIMATE_DEFAULTS)
    expect(pickupSum.annualHomeKwh).toBeGreaterThan(sedanSum.annualHomeKwh * 4.5)
    expect(pickupSum.weekdayChargeHours).toBeGreaterThan(sedanSum.weekdayChargeHours * 2.5)

    // Compare L2 (7.2 kW) vs L1 (1.4 kW) hourly charging shape for identical daily commute
    const l2Profile = { ...DEFAULT_HOUSEHOLD_PROFILE, evCount: 1, evVehicles: [sedan] }
    const l1Profile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 1,
      evVehicles: [{ ...sedan, chargerPowerKw: 1.4 }],
    }
    const l2Curve = buildHourlyEvChargingKw(l2Profile, 6, 22)
    const l1Curve = buildHourlyEvChargingKw(l1Profile, 6, 22)

    // Exact same daily kWh, completely different hourly kW shape!
    const sumArr = (a: number[]) => a.reduce((s, v) => s + v, 0)
    expect(sumArr(l2Curve.weekdayEvKw)).toBeCloseTo(sumArr(l1Curve.weekdayEvKw), 3)
    // L2 finishes in ~1.1 hours (hour 23 + small remainder hour 0, 0 kW at 2 AM)
    expect(l2Curve.weekdayEvKw[23]).toBeGreaterThan(5.0)
    expect(l2Curve.weekdayEvKw[2]).toBe(0)
    // L1 draws 1.4 kW continuously through 2 AM
    expect(l1Curve.weekdayEvKw[23]).toBeCloseTo(1.4, 2)
    expect(l1Curve.weekdayEvKw[2]).toBeCloseTo(1.4, 2)

    // Monthly energy conservation: (5 * sum(weekdayKw) + 2 * sum(sundayKw)) / 7 === monthlyKwh / days
    const derived = estimateMonthlyUsageFromProfile(
      { ...DEFAULT_HOUSEHOLD_PROFILE, evCount: 1, evVehicles: [heavyPickup] },
      GENERAL_CLIMATE_DEFAULTS,
    )
    const julyLoad = getMonthlyHourlyLoadKw(
      { ...DEFAULT_HOUSEHOLD_PROFILE, evCount: 1, evVehicles: [heavyPickup] },
      6,
      derived.monthlyKwh[6],
      31,
      GENERAL_CLIMATE_DEFAULTS[6].avgTempC,
    )
    const weightedAvgDaily = (5 * sumArr(julyLoad.weekdayKw) + 2 * sumArr(julyLoad.sundayKw)) / 7
    expect(weightedAvgDaily).toBeCloseTo(derived.monthlyKwh[6] / 31, 4)

    // On a 24/7 demand plan (United Power R-1), staggering 2 EVs or throttling charger kW lowers peak demand fees
    const unitedPower = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'united-power-co')!
    const upR1 = unitedPower.ratePlans[0]
    const lat0 = 39.98
    const lng0 = -104.82
    const dLat = 7 / 111320
    const dLng = 15 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'ev-demand-test',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1519,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    const overlapProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 2,
      evVehicles: [
        { ...createDefaultEvVehicle(1, 'overnight', 'suv'), startHour: 23, chargerPowerKw: 9.6 },
        { ...createDefaultEvVehicle(2, 'overnight', 'suv'), startHour: 23, chargerPowerKw: 9.6 },
      ],
    }
    const staggeredProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 2,
      evVehicles: [
        { ...createDefaultEvVehicle(1, 'overnight', 'suv'), startHour: 23, chargerPowerKw: 9.6 },
        { ...createDefaultEvVehicle(2, 'overnight', 'suv'), startHour: 2, chargerPowerKw: 9.6 },
      ],
    }
    const twoEvUsage = estimateMonthlyUsageFromProfile(overlapProfile, GENERAL_CLIMATE_DEFAULTS).monthlyKwh
    const overlapEval = evaluateRatePlan({
      plan: upR1,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: overlapProfile,
      monthlyUsageKwh: twoEvUsage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const staggeredEval = evaluateRatePlan({
      plan: upR1,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: staggeredProfile,
      monthlyUsageKwh: twoEvUsage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(staggeredEval.annualDemandChargeUsd).toBeLessThan(overlapEval.annualDemandChargeUsd * 0.65)

    // Session persistence round-trip & sanitization of evVehicles
    const json = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Denver, CO',
      elevationM: 1609,
      planes: [plane],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: true,
      currentRatePlanId: 'xcel-retou',
      householdProfile: staggeredProfile,
      monthlyUsageKwh: twoEvUsage,
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const restored = parseSessionJson(json)
    expect(restored?.householdProfile.evCount).toBe(2)
    expect(restored?.householdProfile.evVehicles).toHaveLength(2)
    expect(restored?.householdProfile.evVehicles?.[1].startHour).toBe(2)
    expect(restored?.householdProfile.evVehicles?.[0].chargerPowerKw).toBe(9.6)
  })

  it('models Net Billing (NEM 3.0 + NBC), inclining/declining block tiers, and 6-holiday TOU exemptions', () => {
    // 1. Exact inclining & declining block cost math
    const bhTiers = [
      { upToKwh: 500, ratePerKwh: 0.1436 },
      { upToKwh: null, ratePerKwh: 0.1801 },
    ]
    expect(computeTieredEnergyCost(400, 0.168, bhTiers)).toBeCloseTo(400 * 0.1436, 2)
    expect(computeTieredEnergyCost(900, 0.168, bhTiers)).toBeCloseTo(500 * 0.1436 + 400 * 0.1801, 2)
    const sieaTiers = [
      { upToKwh: 800, ratePerKwh: 0.176 },
      { upToKwh: null, ratePerKwh: 0.143 },
    ]
    expect(computeTieredEnergyCost(1000, 0.168, sieaTiers)).toBeCloseTo(800 * 0.176 + 200 * 0.143, 2)

    const lat0 = 39.74
    const lng0 = -104.99
    const dLat = 8 / 111320
    const dLng = 16 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'tariff-fidelity-south',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 25,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    // 2. Net Billing (NEM 3.0) produces higher Solar-Only bill than 1:1 net metering and rewards battery storage
    const xcel = COLORADO_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const xcelRoo = xcel.ratePlans.find((p) => p.id === 'xcel-roo')!
    const nem1to1 = evaluateRatePlan({
      plan: xcelRoo,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'grid-tied',
    })
    const netBillingSolarOnly = evaluateRatePlan({
      plan: xcelRoo,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'net-billing',
    })
    const netBillingWithBat = evaluateRatePlan({
      plan: xcelRoo,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'net-billing',
    })
    expect(netBillingSolarOnly.annualTotalBillUsd).toBeGreaterThan(nem1to1.annualTotalBillUsd + 250)
    expect(netBillingWithBat.annualTotalBillUsd).toBeLessThan(netBillingSolarOnly.annualTotalBillUsd - 200)

    // 3. Non-Bypassable Charge (NBC) under Net Billing cannot be wiped out to $0 even when export credits exceed bypassable energy
    const baseNbt = createNetBillingRatePlan('Schedule NBT')
    const surplusExportNbt = {
      ...baseNbt,
      periods: baseNbt.periods.map((p) => ({ ...p, exportRatePerKwh: 0.25 })),
    }
    const nbtWithNbc = evaluateRatePlan({
      plan: surplusExportNbt,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 24,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const nbtNoNbc = evaluateRatePlan({
      plan: {
        ...surplusExportNbt,
        netMetering: { ...surplusExportNbt.netMetering, nonBypassableChargePerKwh: 0 },
      },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 24,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(nbtNoNbc.annualEnergyChargeUsd).toBeLessThan(60)
    expect(nbtWithNbc.annualEnergyChargeUsd).toBeGreaterThan(nbtNoNbc.annualEnergyChargeUsd + 100)

    // 4. TOU 6-holiday Off-Peak exemption lowers annual bill compared to no holiday exemption
    const xcelRetou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    const withHolidays = evaluateRatePlan({
      plan: { ...xcelRetou, holidayOffPeak: true },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const withoutHolidays = evaluateRatePlan({
      plan: { ...xcelRetou, holidayOffPeak: false },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(withHolidays.annualEnergyChargeUsd).toBeLessThan(withoutHolidays.annualEnergyChargeUsd)
  })

  it('models Cash vs Solar Loan financing, retained-cash investment interest, dealer fee break-even, and P10-P90 bands', () => {
    const baseParams = {
      solarOnlyAnnualSavingsUsd: 2200,
      totalAnnualSavingsUsd: 2600,
      annualSolarKwh: 12000,
      annualLoadKwh: 11500,
      annualTrueUpCreditUsd: 25,
      annualVppCreditUsd: 0,
      grossUpfrontCostUsd: 30000,
      netUpfrontCostUsd: 21000, // 30% credit ($9,000)
      batteryGrossUsd: 13500,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      utilityInflationPct: 2.5,
    }

    // 1. Low-APR no-fee loan (5.0%) vs high investment return (9.0%) -> Financing wins via retained-cash compounding!
    const loanWins = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 5.0,
        loanTermYears: 15,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 9.0,
      },
    })
    expect(loanWins.loan.retainedCashDay0Usd).toBe(21000)
    expect(loanWins.loan.retainedCashInterestEarnedUsd).toBeGreaterThan(
      loanWins.loan.totalFinancingCostUsd,
    )
    expect(loanWins.comparison.winner).toBe('loan')
    expect(loanWins.comparison.loanVsCashNpvDeltaUsd).toBeGreaterThan(1500)
    expect(loanWins.comparison.loanVsCash25YrWealthDeltaUsd).toBeGreaterThan(10000)
    // Exact mathematical duality between terminal 25-yr wealth delta and NPV delta: ΔW / (1+r)^25 ≈ ΔNPV
    const discountedWealthDelta =
      loanWins.comparison.loanVsCash25YrWealthDeltaUsd / Math.pow(1.09, 25)
    expect(discountedWealthDelta).toBeCloseTo(loanWins.comparison.loanVsCashNpvDeltaUsd, -1)

    // 2. Same 5.0% loan when alternative investment return is only 3.0% -> Cash wins!
    const cashWinsLowReturn = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'cash',
        loanAprPct: 5.0,
        loanTermYears: 15,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 3.0,
      },
    })
    expect(cashWinsLowReturn.comparison.winner).toBe('cash')
    expect(cashWinsLowReturn.comparison.loanVsCashNpvDeltaUsd).toBeLessThan(-1000)

    // 3. Hidden 20% dealer fee on a "4.99%" loan adds $7,500 principal and raises break-even inv return sharply!
    const dealerFeeAnalysis = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 4.99,
        loanTermYears: 25,
        downPaymentUsd: 0,
        dealerFeePct: 20,
        applyIncentivesToLoan: true,
        investmentReturnPct: 6.0,
      },
    })
    expect(dealerFeeAnalysis.loan.dealerFeeUsd).toBe(7500)
    expect(dealerFeeAnalysis.comparison.breakEvenInvestmentReturnPct).not.toBeNull()
    expect(dealerFeeAnalysis.comparison.breakEvenInvestmentReturnPct!).toBeGreaterThan(7.0)
    expect(dealerFeeAnalysis.comparison.winner).toBe('cash')

    // 4. Strict P10 < P50 < P90 sensitivity ordering across 25-year net profit, NPV, and chart bands
    expect(loanWins.sensitivity.p10.net25YrUsd).toBeLessThan(loanWins.sensitivity.p50.net25YrUsd)
    expect(loanWins.sensitivity.p50.net25YrUsd).toBeLessThan(loanWins.sensitivity.p90.net25YrUsd)
    expect(loanWins.sensitivity.p10.npvUsd).toBeLessThan(loanWins.sensitivity.p50.npvUsd)
    expect(loanWins.sensitivity.p50.npvUsd).toBeLessThan(loanWins.sensitivity.p90.npvUsd)
    expect(loanWins.chartPoints).toHaveLength(26)
    expect(loanWins.chartPoints[25].bandRange[0]).toBe(loanWins.sensitivity.p10.net25YrUsd)
    expect(loanWins.chartPoints[25].bandRange[1]).toBe(loanWins.sensitivity.p90.net25YrUsd)

    // 5. Session JSON round-trip preserves net-billing mode & financingOptions
    const rawJson = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Denver, CO',
      elevationM: 1609,
      planes: [],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: true,
      currentRatePlanId: 'xcel-retou',
      gridConnectionMode: 'net-billing',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 3.0,
      financingOptions: {
        mode: 'loan',
        loanAprPct: 6.49,
        loanTermYears: 20,
        downPaymentUsd: 2500,
        dealerFeePct: 12.5,
        applyIncentivesToLoan: false,
        investmentReturnPct: 7.5,
      },
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const parsed = parseSessionJson(rawJson)
    expect(parsed?.gridConnectionMode).toBe('net-billing')
    expect(parsed?.financingOptions?.mode).toBe('loan')
    expect(parsed?.financingOptions?.dealerFeePct).toBe(12.5)
    expect(parsed?.financingOptions?.investmentReturnPct).toBe(7.5)
    expect(parsed?.financingOptions?.applyIncentivesToLoan).toBe(false)
  })

  it('accounts for Yr 26-30 unpaid principal on 30-yr loans, preserves credits at 100% down, and guards multi-period single-bank tiers', () => {
    const baseParams = {
      solarOnlyAnnualSavingsUsd: 2200,
      totalAnnualSavingsUsd: 2600,
      annualSolarKwh: 12000,
      annualLoadKwh: 11500,
      annualTrueUpCreditUsd: 25,
      annualVppCreditUsd: 0,
      grossUpfrontCostUsd: 30000,
      netUpfrontCostUsd: 21000, // $9,000 credit
      batteryGrossUsd: 13500,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      utilityInflationPct: 2.5,
    }

    // 1. 30-year solar loan vs 25-year solar loan at identical 7.0% APR (r = 5.0% < APR):
    // Unpaid Year-25 balance MUST be deducted so a 30-yr loan never gets phantom free savings!
    const loan25 = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 7.0,
        loanTermYears: 25,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 5.0,
      },
    })
    const loan30 = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 7.0,
        loanTermYears: 30,
        downPaymentUsd: 0,
        dealerFeePct: 0,
        applyIncentivesToLoan: true,
        investmentReturnPct: 5.0,
      },
    })
    expect(loan25.loan.remainingBalanceAtYr25Usd).toBe(0)
    expect(loan30.loan.remainingBalanceAtYr25Usd).toBeGreaterThan(4000)
    // Because APR (7%) > investment return (5%), stretching amortization to 30 yrs must have LOWER NPV & net profit than 25 yrs
    expect(loan30.loan.net25YrUsd).toBeLessThan(loan25.loan.net25YrUsd)
    expect(loan30.loan.npvUsd).toBeLessThan(loan25.loan.npvUsd)
    // Wealth-to-NPV duality must hold accurately even with Year-25 unpaid payoff deduction
    const discountedDelta30 =
      loan30.comparison.loanVsCash25YrWealthDeltaUsd / Math.pow(1.05, 25)
    expect(discountedDelta30).toBeCloseTo(loan30.comparison.loanVsCashNpvDeltaUsd, -1)

    // 2. 100% down payment (downPaymentUsd === grossUpfrontCostUsd) with applyIncentivesToLoan=true:
    // Must NOT lose the $9,000 tax credit when initialPrincipalUsd === 0!
    const fullDown = buildCashVsLoanFinancialAnalysis({
      ...baseParams,
      financing: {
        ...DEFAULT_FINANCING_OPTIONS,
        mode: 'loan',
        loanAprPct: 6.99,
        loanTermYears: 15,
        downPaymentUsd: 30000,
        dealerFeePct: 10,
        applyIncentivesToLoan: true,
        investmentReturnPct: 6.0,
      },
    })
    expect(fullDown.loan.initialPrincipalUsd).toBe(0)
    expect(fullDown.loan.dealerFeeUsd).toBe(0)
    expect(fullDown.loan.keptIncentivesCashUsd).toBe(9000)
    expect(fullDown.loan.net25YrUsd).toBe(fullDown.cash.net25YrUsd)

    // 3. Multi-period TOU plan under single-bank where On-Peak period has block tiers:
    // Must NOT bill Off-Peak kWh at On-Peak's tier rates!
    const xcel = COLORADO_UTILITY_PROVIDERS.find((u) => u.id === 'xcel-co')!
    const xcelRetou = xcel.ratePlans.find((p) => p.id === 'xcel-retou')!
    const singleBankTouWithPeakTiers = {
      ...xcelRetou,
      id: 'test-single-bank-tou-tiers',
      netMetering: { ...xcelRetou.netMetering, mode: 'single-bank' as const },
      periods: xcelRetou.periods.map((p) =>
        p.tier === 'on-peak'
          ? {
              ...p,
              usageTiers: [
                { upToKwh: 100, ratePerKwh: p.energyRatePerKwh },
                { upToKwh: null, ratePerKwh: p.energyRatePerKwh + 0.1 },
              ],
            }
          : p,
      ),
    }
    const singleBankTouFlat = {
      ...xcelRetou,
      id: 'test-single-bank-tou-flat',
      netMetering: { ...xcelRetou.netMetering, mode: 'single-bank' as const },
    }
    const lat0 = 39.74
    const lng0 = -104.99
    const dLat = 8 / 111320
    const dLng = 16 / (111320 * Math.cos((lat0 * Math.PI) / 180))
    const plane: RoofPlane = {
      id: 'review-south-plane',
      name: 'South Roof',
      points: [
        { lat: lat0, lng: lng0 },
        { lat: lat0, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 + dLng },
        { lat: lat0 + dLat, lng: lng0 },
      ],
      tiltDeg: 22,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const ranked = analyzeRoofPlanes({
      planes: [plane],
      latitudeDeg: lat0,
      longitudeDeg: lng0,
      elevationM: 1609,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const usage = MONTHLY_USAGE_PRESETS[1].kwhByMonth

    const resTiered = evaluateRatePlan({
      plan: singleBankTouWithPeakTiers,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const resPlain = evaluateRatePlan({
      plan: singleBankTouFlat,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    // Adding +$0.10/kWh ONLY above 100 kWh/mo of On-Peak should raise the bill moderately (< $500/yr),
    // NOT by $2,000+ from mistakenly billing all Off-Peak usage through the On-Peak period's tiers!
    expect(resTiered.annualEnergyChargeUsd).toBeGreaterThan(resPlain.annualEnergyChargeUsd)
    expect(resTiered.annualEnergyChargeUsd - resPlain.annualEnergyChargeUsd).toBeLessThan(500)

    // 4. Dollar-bank plan with inclining block tiers: solar exports within the month should offset
    // Tier-2 imports first so net consumption below Tier-1 cap isn't billed at Tier-2 penalty rates
    const dollarBankTieredPlan = {
      ...xcelRetou,
      id: 'test-dollar-bank-tiered-flat',
      isTou: false,
      netMetering: { ...xcelRetou.netMetering, mode: 'dollar-bank' as const },
      periods: [
        {
          id: 'all-hours',
          name: 'Inclining Block',
          tier: 'flat' as const,
          energyRatePerKwh: 0.1,
          usageTiers: [
            { upToKwh: 400, ratePerKwh: 0.1 },
            { upToKwh: null, ratePerKwh: 0.25 },
          ],
          startHour: 0,
          endHour: 24,
          color: '#4B5563',
        },
      ],
    }
    const dbSolar = evaluateRatePlan({
      plan: dollarBankTieredPlan,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 8,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: Array(12).fill(700),
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const sbSolar = evaluateRatePlan({
      plan: {
        ...dollarBankTieredPlan,
        id: 'test-single-bank-tiered-flat',
        netMetering: { ...dollarBankTieredPlan.netMetering, mode: 'single-bank' as const },
      },
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 8,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: Array(12).fill(700),
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const dbNoSolar = evaluateRatePlan({
      plan: dollarBankTieredPlan,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 0,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: Array(12).fill(700),
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    // Without solar: ~700 kWh/mo -> 400*$0.10 + 300*$0.25 ≈ $115/mo (~$1,380/yr).
    // With 8 panels under flat inclining tiers, dollar-bank and single-bank must closely match
    // (same-month solar exports offset Tier-2 imports first rather than billing gross imports at Tier-2).
    expect(dbNoSolar.annualEnergyChargeUsd).toBeGreaterThan(1350)
    expect(dbNoSolar.annualEnergyChargeUsd).toBeLessThan(1400)
    expect(Math.abs(dbSolar.annualEnergyChargeUsd - sbSolar.annualEnergyChargeUsd)).toBeLessThan(25)
  })

  it('covers all 50 US states + DC with valid tariffs, state-aware border geo-matching, and nationwide simulation accuracy', () => {
    expect(DEFAULT_UTILITY_PROVIDERS).toBe(ALL_US_UTILITY_PROVIDERS)
    expect(ALL_US_UTILITY_PROVIDERS.length).toBeGreaterThanOrEqual(145)
    expect(validateUtilityProviderCatalog(ALL_US_UTILITY_PROVIDERS)).not.toBeNull()

    // 1. Every single one of the 50 US states + DC (51 jurisdictions) has at least 1 real provider
    const coveredStates = new Set(
      ALL_US_UTILITY_PROVIDERS.filter((p) => p.id !== 'custom-generic').map((p) => p.state),
    )
    for (const stateCode of ALL_US_STATE_CODES) {
      expect(coveredStates.has(stateCode), `Missing utility provider for state ${stateCode}`).toBe(
        true,
      )
    }

    // 2. Global integrity: unique provider IDs, unique plan IDs, <=1 default plan per provider,
    // valid 12-month x 24-hour period resolution on weekday & Sunday for EVERY plan nationwide!
    const provIds = new Set<string>()
    const planIds = new Set<string>()
    for (const prov of ALL_US_UTILITY_PROVIDERS) {
      expect(provIds.has(prov.id), `Duplicate provider ID: ${prov.id}`).toBe(false)
      provIds.add(prov.id)
      expect(prov.ratePlans.length).toBeGreaterThan(0)
      const defaultCount = prov.ratePlans.filter((p) => p.isDefault).length
      expect(defaultCount, `${prov.id} has multiple default plans`).toBeLessThanOrEqual(1)

      for (const plan of prov.ratePlans) {
        expect(planIds.has(plan.id), `Duplicate plan ID: ${plan.id}`).toBe(false)
        planIds.add(plan.id)
        for (let m = 0; m < 12; m++) {
          for (const dow of [0, 3]) {
            for (let h = 0; h < 24; h++) {
              const resolved = getRatePeriodForHour(plan, m, dow, h)
              expect(resolved, `${prov.id}/${plan.id} failed resolution at m=${m} h=${h}`).toBeDefined()
              expect(resolved.energyRatePerKwh).toBeGreaterThanOrEqual(0)
            }
          }
        }
      }
    }

    // 3. Address state extraction & border-city state-aware geo-matching (no cross-state bleed or foreign street false positives)
    expect(extractUsStateCodeFromAddress('Sample Residential Site (Denver, CO)')).toBe('CO')
    expect(extractUsStateCodeFromAddress('Phoenix, AZ 85004')).toBe('AZ')
    expect(extractUsStateCodeFromAddress('Charleston, Kanawha County, West Virginia, United States')).toBe('WV')
    expect(extractUsStateCodeFromAddress('Richmond, Virginia, USA')).toBe('VA')
    expect(extractUsStateCodeFromAddress('Washington, DC 20001')).toBe('DC')
    expect(extractUsStateCodeFromAddress('London, United Kingdom')).toBeUndefined()
    expect(extractUsStateCodeFromAddress('123 Washington Ave, Toronto, Canada')).toBeUndefined()
    expect(extractUsStateCodeFromAddress('789 Georgia St, Vancouver, BC, Canada')).toBeUndefined()
    expect(extractUsStateCodeFromAddress('123 Washington Ave')).toBeUndefined()

    // Ensure every tiered plan syncs energyRatePerKwh === Tier 1 and 7-day peak plans don't falsely advertise holidayOffPeak
    for (const prov of ALL_US_UTILITY_PROVIDERS) {
      for (const pl of prov.ratePlans) {
        for (const per of pl.periods) {
          if (per.usageTiers && per.usageTiers.length > 0) {
            expect(per.energyRatePerKwh).toBeCloseTo(per.usageTiers[0].ratePerKwh, 5)
          }
        }
        const hasSundayPeak = pl.periods.some((per) =>
          per.windows?.some((w) => w.daysOfWeek.includes(0)),
        )
        if (hasSundayPeak) {
          expect(
            Boolean(pl.holidayOffPeak),
            `${prov.id}/${pl.id} has 7-day peak windows and should not claim holidayOffPeak`,
          ).toBe(false)
        }
      }
    }

    // Vancouver WA is directly across the river from Portland OR -> must match Clark PUD (WA), NOT PGE (OR)
    const vancouverWa = findNearestUtilityProvider(
      { lat: 45.6387, lng: -122.6615 },
      ALL_US_UTILITY_PROVIDERS,
      'Vancouver, WA 98660',
    )
    expect(vancouverWa?.id).toBe('clark-pud-wa')

    // Jersey City NJ is across the Hudson from Manhattan -> must match PSE&G NJ, NOT ConEd NY
    const jerseyCityNj = findNearestUtilityProvider(
      { lat: 40.7178, lng: -74.0431 },
      ALL_US_UTILITY_PROVIDERS,
      'Jersey City, NJ 07302',
    )
    expect(jerseyCityNj?.id).toBe('pseg-nj')

    // Kansas City KS is on the state line with Kansas City MO -> must match Evergy KS
    const kansasCityKs = findNearestUtilityProvider(
      { lat: 39.1141, lng: -94.6275 },
      ALL_US_UTILITY_PROVIDERS,
      'Kansas City, KS 66101',
    )
    expect(kansasCityKs?.id).toBe('evergy-ks')

    // Alaska, Hawaii, and International fallback
    expect(
      findNearestUtilityProvider({ lat: 61.2181, lng: -149.9003 }, ALL_US_UTILITY_PROVIDERS)?.id,
    ).toBe('chugach-ak')
    expect(
      findNearestUtilityProvider({ lat: 21.3069, lng: -157.8583 }, ALL_US_UTILITY_PROVIDERS)?.id,
    ).toBe('heco-hi')
    expect(
      findNearestUtilityProvider(
        { lat: 51.5074, lng: -0.1278 },
        ALL_US_UTILITY_PROVIDERS,
        'London, United Kingdom',
      )?.id,
    ).toBe('custom-generic')

    // 4. Live billing check on PG&E California NEM 3.0 (native Net Billing) + battery arbitrage
    const pge = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'pge-ca')!
    const pgeEelec = pge.ratePlans.find((p) => p.id === 'pge-eelec')!
    const latCa = 37.77
    const lngCa = -122.42
    const dLat = 8 / 111320
    const dLng = 16 / (111320 * Math.cos((latCa * Math.PI) / 180))
    const caPlane: RoofPlane = {
      id: 'ca-south-roof',
      name: 'South Roof',
      points: [
        { lat: latCa, lng: lngCa },
        { lat: latCa, lng: lngCa + dLng },
        { lat: latCa + dLat, lng: lngCa + dLng },
        { lat: latCa + dLat, lng: lngCa },
      ],
      tiltDeg: 22,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const caRanked = analyzeRoofPlanes({
      planes: [caPlane],
      latitudeDeg: latCa,
      longitudeDeg: lngCa,
      elevationM: 20,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const caSolarOnly = evaluateRatePlan({
      plan: pgeEelec,
      rankedPlanes: caRanked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'grid-tied', // Native NEM 3.0 avoided-cost-instant must engage automatically!
    })
    const caWithBat = evaluateRatePlan({
      plan: pgeEelec,
      rankedPlanes: caRanked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 16,
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: MONTHLY_USAGE_PRESETS[0].kwhByMonth,
      climate: GENERAL_CLIMATE_DEFAULTS,
      gridMode: 'grid-tied',
    })
    expect(caWithBat.annualTotalBillUsd).toBeLessThan(caSolarOnly.annualTotalBillUsd - 600)
  })
})
