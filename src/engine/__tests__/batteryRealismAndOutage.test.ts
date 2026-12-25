import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BATTERY_INSTALL_LOCATION,
  DEFAULT_BATTERY_LRA_AMPS,
  DEFAULT_BATTERY_STANDBY_W,
  HOURS_PER_YEAR,
} from '../../config/constants'
import { GENERAL_CLIMATE_DEFAULTS } from '../../data/climate'
import { BATTERY_CATALOG, MONTHLY_USAGE_PRESETS, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { ALL_US_UTILITY_PROVIDERS } from '../../data/utilities'
import { makeStandardPlan, makeTouPlan } from '../../data/utilities/planBuilders'
import type {
  BatteryInstallLocation,
  BatterySpec,
  GridConnectionMode,
  HouseholdProfile,
  MonthlyClimateData,
  RoofPlane,
  SiteWeatherProfile,
} from '../../types/models'
import { parseSessionJson, serializeSession } from '../../utils/sessionStorage'
import { analyzeRoofPlanes } from '../geometry'
import { DEFAULT_HOUSEHOLD_PROFILE } from '../loadProfile'
import { computeGridOutageSurvival } from '../outageSurvival'
import { computeSystemRecommendation } from '../recommender'
import {
  computeBatteryThermalState,
  evaluateRatePlan,
  getEffectiveBatteryPowerLimits,
  simulateDay,
} from '../simulation'

function makeSouthRoof(lat = 44.98, lng = -93.27, widthM = 16, heightM = 9): RoofPlane[] {
  const dLat = heightM / 111320
  const dLng = widthM / (111320 * Math.cos((lat * Math.PI) / 180))
  return [
    {
      id: 'bat-real-south',
      name: 'South Roof',
      points: [
        { lat, lng },
        { lat, lng: lng + dLng },
        { lat: lat + dLat, lng: lng + dLng },
        { lat: lat + dLat, lng },
      ],
      tiltDeg: 30,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    },
  ]
}

function makeColdClimate(): MonthlyClimateData[] {
  const temps = [-14, -10, -2, 7, 14, 20, 23, 21, 16, 9, 0, -9]
  return GENERAL_CLIMATE_DEFAULTS.map((c, m) => ({
    ...c,
    avgTempC: temps[m],
    avgHighTempC: temps[m] + 5,
    avgLowTempC: temps[m] - 6,
  }))
}

function makeSyntheticColdSiteWeather(climate: MonthlyClimateData[]): SiteWeatherProfile {
  const hourlyGhiWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyDniWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyDhiWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyTempC = new Float32Array(HOURS_PER_YEAR)
  const hourlyWindMs = new Float32Array(HOURS_PER_YEAR).fill(3.5)
  const hourlySnowfallCm = new Float32Array(HOURS_PER_YEAR)
  const hourlySnowDepthCm = new Float32Array(HOURS_PER_YEAR)
  const dailyMeanTempC = new Float32Array(365)
  const dailyMaxTempC = new Float32Array(365)
  const daysPerMonth = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  let dayIdx = 0
  for (let m = 0; m < 12; m++) {
    const t = climate[m].avgTempC
    for (let d = 0; d < daysPerMonth[m]; d++) {
      dailyMeanTempC[dayIdx] = t
      dailyMaxTempC[dayIdx] = t + 4
      for (let h = 0; h < 24; h++) {
        const idx = dayIdx * 24 + h
        hourlyTempC[idx] = t
        if (h >= 8 && h <= 16) {
          const bell = Math.sin(((h - 7) / 10) * Math.PI)
          hourlyGhiWm2[idx] = Math.round(550 * bell)
          hourlyDniWm2[idx] = Math.round(450 * bell)
          hourlyDhiWm2[idx] = Math.round(100 * bell)
        }
      }
      dayIdx++
    }
  }

  return {
    yearsAnalyzed: 3,
    tmySourceYears: new Array(12).fill(2024),
    timezone: 'America/Chicago',
    hourlyGhiWm2,
    hourlyDniWm2,
    hourlyDhiWm2,
    hourlyTempC,
    hourlyWindMs,
    hourlySnowfallCm,
    hourlySnowDepthCm,
    dailyMeanTempC,
    dailyMaxTempC,
    baselineCloudCoverPct: climate.map((c) => c.cloudCoverPct),
    annualSnowfallCm: 0,
    annualAvgWindMs: 3.5,
  }
}

describe('Battery Standby Parasitic Draw & Multi-Unit Scaling', () => {
  it('defaults to 60 W standby, unconditioned-garage, and 185 A LRA in equipment catalog', () => {
    const def = BATTERY_CATALOG[0]
    expect(def.standbyPowerW).toBe(DEFAULT_BATTERY_STANDBY_W)
    expect(def.standbyPowerW).toBe(60)
    expect(def.installationLocation).toBe(DEFAULT_BATTERY_INSTALL_LOCATION)
    expect(def.installationLocation).toBe('unconditioned-garage')
    expect(def.lraRatingAmps).toBe(DEFAULT_BATTERY_LRA_AMPS)
    expect(def.lraRatingAmps).toBe(185)
  })

  it('scales standby draw and LRA correctly for 0 units, 1 unit, dc-expansion, and stacked-inverters', () => {
    const dcSpec: BatterySpec = {
      ...BATTERY_CATALOG[0],
      expansionArchitecture: 'dc-expansion',
      standbyPowerW: 60,
      lraRatingAmps: 185,
    }
    const stackedSpec: BatterySpec = {
      ...dcSpec,
      expansionArchitecture: 'stacked-inverters',
    }

    // 0 units -> strictly 0 W standby & 0 A LRA
    const zero = getEffectiveBatteryPowerLimits(dcSpec, 0)
    expect(zero.standbyKw).toBe(0)
    expect(zero.maxSurgeLraAmps).toBe(0)

    // 1 unit -> exact 60 W (0.06 kW) & 185 A LRA
    const one = getEffectiveBatteryPowerLimits(dcSpec, 1)
    expect(one.standbyKw).toBeCloseTo(0.06, 5)
    expect(one.maxSurgeLraAmps).toBe(185)

    // 3 units dc-expansion -> 60 W + 2 * 10 W = 80 W (0.08 kW), LRA fixed at 185 A
    const threeDc = getEffectiveBatteryPowerLimits(dcSpec, 3)
    expect(threeDc.standbyKw).toBeCloseTo(0.08, 5)
    expect(threeDc.maxSurgeLraAmps).toBe(185)

    // 3 units stacked-inverters -> 60 W * (1 + 2 * 0.85) = 162 W (0.162 kW), LRA scales 3× = 555 A
    const threeStacked = getEffectiveBatteryPowerLimits(stackedSpec, 3)
    expect(threeStacked.standbyKw).toBeCloseTo(0.162, 5)
    expect(threeStacked.maxSurgeLraAmps).toBe(555)

    // Setting standbyPowerW = 0 yields 0 W even with multiple units
    expect(getEffectiveBatteryPowerLimits({ ...dcSpec, standbyPowerW: 0 }, 3).standbyKw).toBe(0)
    expect(getEffectiveBatteryPowerLimits({ ...stackedSpec, standbyPowerW: 0 }, 3).standbyKw).toBe(0)

    // Adversarial NaN / negative / overflow values clamp safely without NaN
    const hostile = getEffectiveBatteryPowerLimits(
      { ...dcSpec, standbyPowerW: Number.NaN, lraRatingAmps: Number.POSITIVE_INFINITY },
      2,
    )
    expect(Number.isFinite(hostile.standbyKw)).toBe(true)
    expect(hostile.standbyKw).toBeGreaterThan(0)
    expect(hostile.maxSurgeLraAmps).toBe(DEFAULT_BATTERY_LRA_AMPS)

    const neg = getEffectiveBatteryPowerLimits(
      { ...dcSpec, standbyPowerW: -50, lraRatingAmps: -100 },
      1,
    )
    expect(neg.standbyKw).toBe(0)
    expect(neg.maxSurgeLraAmps).toBe(20)
  })

  it('accounts for ~526 kWh/yr annual standby overhead without distorting pure household homeLoadKwh', () => {
    const ranked = analyzeRoofPlanes({
      planes: makeSouthRoof(),
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const plan = makeStandardPlan({ id: 'sby-flat', code: 'F1', base: 15, rate: 0.16 })
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    const indoor0W: BatterySpec = {
      ...BATTERY_CATALOG[0],
      installationLocation: 'indoor-conditioned',
      standbyPowerW: 0,
    }
    const indoor60W: BatterySpec = {
      ...BATTERY_CATALOG[0],
      installationLocation: 'indoor-conditioned',
      standbyPowerW: 60,
    }

    const res0W = evaluateRatePlan({
      plan,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 10,
      batterySpec: indoor0W,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const res60W = evaluateRatePlan({
      plan,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      panelCount: 10,
      batterySpec: indoor60W,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: GENERAL_CLIMATE_DEFAULTS,
    })

    // Pure household load MUST stay identical regardless of battery standby draw!
    expect(res60W.annualLoadKwh).toBe(res0W.annualLoadKwh)
    expect(res0W.annualBatteryStandbyKwh).toBe(0)
    expect(res60W.annualBatteryStandbyKwh).toBeCloseTo(526, -1) // 0.06 kW * 8760 hr = 525.6 kWh
    expect(res60W.annualBatteryHeaterKwh).toBe(0)
    expect(res60W.worstMonthThermalDeratePct).toBe(0)
    // Extra 526 kWh standby overhead increases annual electricity cost realistically (~$84/yr at $0.16/kWh)
    expect(res60W.annualTotalBillUsd).toBeGreaterThan(res0W.annualTotalBillUsd + 50)
  })
})

describe('Cold-Weather LFP Battery Thermal Derating & Pack Heating', () => {
  it('enforces strict monotonic ordering (indoor >= garage >= outdoor) and physical bounds across -40°C to +50°C', () => {
    const temps = [-40, -25, -15, -5, 0, 4, 8, 12, 20, 35, 50]
    for (const t of temps) {
      const indoor = computeBatteryThermalState(t, 'indoor-conditioned', 2)
      const garage = computeBatteryThermalState(t, 'unconditioned-garage', 2)
      const outdoor = computeBatteryThermalState(t, 'outdoor', 2)

      // Indoor always stays at 20°C with 100% capacity, 100% charge rate, 0 heater
      expect(indoor.effectiveTempC).toBe(20)
      expect(indoor.capacityFactor).toBe(1.0)
      expect(indoor.chargeRateFactor).toBe(1.0)
      expect(indoor.heaterKw).toBe(0)

      // Monotonicity across environments
      expect(indoor.capacityFactor).toBeGreaterThanOrEqual(garage.capacityFactor)
      expect(garage.capacityFactor).toBeGreaterThanOrEqual(outdoor.capacityFactor)
      expect(indoor.chargeRateFactor).toBeGreaterThanOrEqual(garage.chargeRateFactor)
      expect(garage.chargeRateFactor).toBeGreaterThanOrEqual(outdoor.chargeRateFactor)
      expect(outdoor.heaterKw).toBeGreaterThanOrEqual(garage.heaterKw)
      expect(garage.heaterKw).toBeGreaterThanOrEqual(indoor.heaterKw)

      // Physical bounds
      for (const st of [indoor, garage, outdoor]) {
        expect(st.capacityFactor).toBeGreaterThanOrEqual(0.75)
        expect(st.capacityFactor).toBeLessThanOrEqual(1.0)
        expect(st.chargeRateFactor).toBeGreaterThanOrEqual(0.35)
        expect(st.chargeRateFactor).toBeLessThanOrEqual(1.0)
        expect(st.heaterKw).toBeGreaterThanOrEqual(0)
        expect(st.heaterKw).toBeLessThanOrEqual(0.25 * 2 + 1e-6)
      }
    }

    // At -15°C outdoor: strong capacity derate, charge throttle, and active internal cell heater
    const deepFreezeOutdoor = computeBatteryThermalState(-15, 'outdoor', 1)
    expect(deepFreezeOutdoor.capacityFactor).toBeLessThan(0.85)
    expect(deepFreezeOutdoor.chargeRateFactor).toBeCloseTo(0.35, 2)
    expect(deepFreezeOutdoor.heaterKw).toBeCloseTo(0.2, 2) // (5 - (-15)) * 0.01 = 0.20 kW

    // 0 battery units -> no derate & 0 heater even at -30°C
    const zeroUnits = computeBatteryThermalState(-30, 'outdoor', 0)
    expect(zeroUnits.capacityFactor).toBe(1.0)
    expect(zeroUnits.heaterKw).toBe(0)

    // Adversarial NaN / Infinity ambient temps stay finite and bounded
    for (const badTemp of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const st = computeBatteryThermalState(badTemp, 'outdoor', 1)
      expect(Number.isFinite(st.effectiveTempC)).toBe(true)
      expect(Number.isFinite(st.capacityFactor)).toBe(true)
      expect(Number.isFinite(st.chargeRateFactor)).toBe(true)
      expect(Number.isFinite(st.heaterKw)).toBe(true)
    }
  })

  it('reduces off-grid winter days of autonomy and adds heater kWh in freezing outdoor climates in both 8,760-hr and parametric modes', () => {
    const coldClimate = makeColdClimate()
    const coldWeather = makeSyntheticColdSiteWeather(coldClimate)
    const planes = makeSouthRoof(44.98, -93.27)

    const rankedTmy = analyzeRoofPlanes({
      planes,
      latitudeDeg: 44.98,
      longitudeDeg: -93.27,
      elevationM: 260,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: coldClimate,
      siteWeather: coldWeather,
    })
    const rankedParam = analyzeRoofPlanes({
      planes,
      latitudeDeg: 44.98,
      longitudeDeg: -93.27,
      elevationM: 260,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: coldClimate,
    })

    const flatPlan = makeStandardPlan({ id: 'cold-flat', code: 'CF', base: 15, rate: 0.14 })
    const usage = MONTHLY_USAGE_PRESETS[0].kwhByMonth

    for (const [label, ranked, weather] of [
      ['tmy-8760', rankedTmy, coldWeather],
      ['parametric', rankedParam, undefined],
    ] as const) {
      const indoorRes = evaluateRatePlan({
        plan: flatPlan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 18,
        batterySpec: { ...BATTERY_CATALOG[0], installationLocation: 'indoor-conditioned' },
        batteryUnits: 2,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: coldClimate,
        siteWeather: weather,
        gridMode: 'off-grid',
      })
      const outdoorRes = evaluateRatePlan({
        plan: flatPlan,
        rankedPlanes: ranked,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        panelCount: 18,
        batterySpec: { ...BATTERY_CATALOG[0], installationLocation: 'outdoor' },
        batteryUnits: 2,
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
        monthlyUsageKwh: usage,
        climate: coldClimate,
        siteWeather: weather,
        gridMode: 'off-grid',
      })

      expect(indoorRes.annualBatteryHeaterKwh, label).toBe(0)
      expect(outdoorRes.annualBatteryHeaterKwh, label).toBeGreaterThan(200)
      expect(outdoorRes.worstMonthThermalDeratePct, label).toBeGreaterThan(15)
      expect(outdoorRes.winterDaysOfAutonomy, label).toBeLessThan(indoorRes.winterDaysOfAutonomy)
      expect(outdoorRes.annualUnmetLoadKwh, label).toBeGreaterThanOrEqual(
        indoorRes.annualUnmetLoadKwh,
      )
      expect(outdoorRes.months[0].gridImportKwh).toBe(0)
    }
  })

  it('maintains strict hourly power balance with active cold-weather heater and standby across all 4 grid modes', () => {
    const touPlan = makeTouPlan({
      id: 'cold-tou',
      code: 'CTOU',
      base: 20,
      onPeak: 0.32,
      offPeak: 0.1,
      peakDays: [1, 2, 3, 4, 5],
      peakWindows: [{ startHour: 16, endHour: 21 }],
    })
    const solar = Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 15 ? 4.2 : 0))
    const load = Array.from({ length: 24 }, (_, h) => (h >= 17 && h <= 20 ? 3.8 : 1.1))
    const outdoorBat: BatterySpec = {
      ...BATTERY_CATALOG[0],
      installationLocation: 'outdoor',
      standbyPowerW: 90,
    }

    for (const gridMode of ['grid-tied', 'net-billing', 'zero-export', 'off-grid'] as GridConnectionMode[]) {
      const out = simulateDay({
        plan: touPlan,
        month: 0,
        dayOfWeek: 3,
        hourlySolarKw: solar,
        hourlyLoadKw: load,
        batterySpec: outdoorBat,
        batteryUnits: 2,
        reservePct: 20,
        gridMode,
        ambientTempC: -18,
      })

      expect(out.totalHeaterKwh).toBeGreaterThan(8)
      expect(out.totalStandbyKwh).toBeGreaterThan(2)
      expect(out.thermalCapacityFactor).toBeLessThan(0.85)
      for (const pt of out.hourly) {
        const discharge = Math.max(0, -pt.batteryFlowKw)
        const charge = Math.max(0, pt.batteryFlowKw)
        const sources = pt.solarKw + pt.gridImportKw + pt.unmetLoadKw + discharge
        const sinks = pt.loadKw + (pt.parasiticLoadKw ?? 0) + pt.gridExportKw + charge
        expect(sources).toBeCloseTo(sinks, 2)
      }
    }
  })
})

describe('Grid Outage Survival & Motor Starting Surge (LRA) Engine', () => {
  const coldClimate = makeColdClimate()
  const rankedPlanes = analyzeRoofPlanes({
    planes: makeSouthRoof(44.98, -93.27),
    latitudeDeg: 44.98,
    longitudeDeg: -93.27,
    elevationM: 260,
    panelSpec: SOLAR_PANEL_PRESETS[0],
    climate: coldClimate,
  })
  const usage = MONTHLY_USAGE_PRESETS[1].kwhByMonth // 11,400 kWh/yr

  it('returns 0-hour IEEE 1547 anti-islanding outage result when batteryUnits === 0', () => {
    const res = computeGridOutageSurvival({
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 0,
      rankedPlanes,
      panelCount: 16,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      climate: coldClimate,
    })
    expect(res.hasBackupCapability).toBe(false)
    expect(res.criticalLoads.survivalHours).toBe(0)
    expect(res.wholeHome.survivalHours).toBe(0)
    expect(res.inverterContinuousKw).toBe(0)
    expect(res.inverterSurgeLraAmps).toBe(0)
    expect(res.summaryAdvisory).toMatch(/IEEE 1547/i)
  })

  it('enforces survival monotonicity across load scope, SoC, weather, and installation environment', () => {
    const backupProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'hours',
      batteryBackupHours: 10,
      cooling: 'central-ac',
      heating: 'electric-heat-pump',
    }

    const baseArgs = {
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      rankedPlanes,
      panelCount: 14,
      householdProfile: backupProfile,
      monthlyUsageKwh: usage,
      climate: coldClimate,
    }

    // 1. Critical >= Whole-Home across every season & weather combo
    for (const season of ['winter', 'summer', 'annual'] as const) {
      for (const weather of ['typical', 'cloudy-storm', 'no-solar'] as const) {
        const res = computeGridOutageSurvival({ ...baseArgs, season, weather })
        expect(res.criticalLoads.survivalHours).toBeGreaterThanOrEqual(
          res.wholeHome.survivalHours,
        )
        expect(res.criticalLoads.batteryOnlyHours).toBeGreaterThanOrEqual(
          res.wholeHome.batteryOnlyHours,
        )
      }
    }

    // 2. Storm Watch 100% >= Reserve SoC
    const reserve = computeGridOutageSurvival({
      ...baseArgs,
      season: 'winter',
      weather: 'no-solar',
      startSocMode: 'reserve',
    })
    const stormWatch = computeGridOutageSurvival({
      ...baseArgs,
      season: 'winter',
      weather: 'no-solar',
      startSocMode: 'storm-watch',
    })
    expect(stormWatch.startingSocPct).toBe(100)
    expect(stormWatch.criticalLoads.survivalHours).toBeGreaterThan(
      reserve.criticalLoads.survivalHours,
    )
    expect(stormWatch.wholeHome.survivalHours).toBeGreaterThan(reserve.wholeHome.survivalHours)

    // 3. Weather monotonicity: Typical >= Cloudy Storm >= No Solar
    const typical = computeGridOutageSurvival({
      ...baseArgs,
      season: 'winter',
      weather: 'typical',
      startSocMode: 'storm-watch',
    })
    const cloudy = computeGridOutageSurvival({
      ...baseArgs,
      season: 'winter',
      weather: 'cloudy-storm',
      startSocMode: 'storm-watch',
    })
    const noSolar = computeGridOutageSurvival({
      ...baseArgs,
      season: 'winter',
      weather: 'no-solar',
      startSocMode: 'storm-watch',
    })
    expect(typical.criticalLoads.survivalHours).toBeGreaterThanOrEqual(
      cloudy.criticalLoads.survivalHours,
    )
    expect(cloudy.criticalLoads.survivalHours).toBeGreaterThanOrEqual(
      noSolar.criticalLoads.survivalHours,
    )

    // 4. Environment monotonicity in freezing -14°C winter: Indoor >= Garage >= Outdoor
    const locs: BatteryInstallLocation[] = ['indoor-conditioned', 'unconditioned-garage', 'outdoor']
    const byLoc = locs.map((loc) =>
      computeGridOutageSurvival({
        ...baseArgs,
        batterySpec: { ...BATTERY_CATALOG[0], installationLocation: loc },
        season: 'winter',
        weather: 'no-solar',
        startSocMode: 'storm-watch',
      }),
    )
    expect(byLoc[0].criticalLoads.survivalHours).toBeGreaterThan(
      byLoc[1].criticalLoads.survivalHours,
    )
    expect(byLoc[1].criticalLoads.survivalHours).toBeGreaterThan(
      byLoc[2].criticalLoads.survivalHours,
    )
  })

  it('classifies 240V LRA motor surges, AC soft-starter relief, stacked inverters, and continuous overload trips accurately', () => {
    const bigHomeProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      homeSizeSqFt: 4200, // 5-ton AC compressor -> 150 A LRA
      cooling: 'central-ac',
      heating: 'electric-resistance',
      hasWellPump: true,
      hasHotTubOrSpa: true,
      hasSauna: true,
      hasSteamShower: true,
      evCount: 1,
      evCharging: 'overnight',
    }

    // 1. Default 185 A Powerwall 3 passes 150 A compressor (150 <= 185 * 0.9 = 166.5)
    const pw3 = computeGridOutageSurvival({
      batterySpec: BATTERY_CATALOG[0],
      batteryUnits: 1,
      rankedPlanes,
      panelCount: 16,
      householdProfile: bigHomeProfile,
      monthlyUsageKwh: usage,
      climate: coldClimate,
    })
    const pw3Ac = pw3.surgeChecks.find((c) => c.id === 'hvac-compressor')!
    expect(pw3Ac.status).toBe('pass')
    expect(pw3.surgeChecks.some((c) => c.id === 'well-pump')).toBe(true)
    expect(pw3.surgeChecks.some((c) => c.id === 'electric-resistance-heat')).toBe(true)
    expect(pw3.surgeChecks.some((c) => c.id === 'ev-charger')).toBe(true)
    expect(pw3.surgeChecks.some((c) => c.id === 'hot-tub')).toBe(true)
    expect(pw3.surgeChecks.some((c) => c.id === 'sauna')).toBe(true)
    expect(pw3.surgeChecks.some((c) => c.id === 'steam-shower')).toBe(true)

    // 2. Lower-surge 90 A inverter flags 150 A compressor as 'soft-starter' (since 150*0.35 = 53 A <= 90 A)
    const lowLraBat: BatterySpec = {
      ...BATTERY_CATALOG[0],
      lraRatingAmps: 90,
      maxDischargeKw: 5.0,
      expansionArchitecture: 'dc-expansion',
    }
    const noSoft = computeGridOutageSurvival({
      batterySpec: lowLraBat,
      batteryUnits: 2, // DC expansion keeps 90 A LRA!
      rankedPlanes,
      panelCount: 16,
      householdProfile: bigHomeProfile,
      monthlyUsageKwh: usage,
      climate: coldClimate,
      withSoftStarter: false,
    })
    expect(noSoft.inverterSurgeLraAmps).toBe(90)
    expect(noSoft.surgeChecks.find((c) => c.id === 'hvac-compressor')?.status).toBe('soft-starter')
    expect(noSoft.overallSurgeStatus).toBe('needs-soft-starter')

    // Enabling AC soft starter upgrades it to 'pass' (53 A <= 81 A)
    const withSoft = computeGridOutageSurvival({
      batterySpec: lowLraBat,
      batteryUnits: 2,
      rankedPlanes,
      panelCount: 16,
      householdProfile: bigHomeProfile,
      monthlyUsageKwh: usage,
      climate: coldClimate,
      withSoftStarter: true,
    })
    expect(withSoft.surgeChecks.find((c) => c.id === 'hvac-compressor')?.effectiveLraAmps).toBe(53)
    expect(withSoft.surgeChecks.find((c) => c.id === 'hvac-compressor')?.status).toBe('pass')
    expect(withSoft.overallSurgeStatus).toBe('pass')

    // 3. Switching 2× 90 A units to stacked-inverters doubles LRA to 180 A -> passes 150 A without soft starter!
    const stacked = computeGridOutageSurvival({
      batterySpec: { ...lowLraBat, expansionArchitecture: 'stacked-inverters' },
      batteryUnits: 2,
      rankedPlanes,
      panelCount: 16,
      householdProfile: bigHomeProfile,
      monthlyUsageKwh: usage,
      climate: coldClimate,
      withSoftStarter: false,
    })
    expect(stacked.inverterSurgeLraAmps).toBe(180)
    expect(stacked.surgeChecks.find((c) => c.id === 'hvac-compressor')?.status).toBe('pass')

    // 4. Continuous inverter overload trip: tiny 1.0 kW DC-coupled inverter against heavy whole-home usage
    const tinyInv = computeGridOutageSurvival({
      batterySpec: { ...BATTERY_CATALOG[0], maxDischargeKw: 1.0, expansionArchitecture: 'dc-expansion' },
      batteryUnits: 1,
      rankedPlanes,
      panelCount: 16,
      householdProfile: bigHomeProfile,
      monthlyUsageKwh: new Array(12).fill(3600), // ~5 kW average load >> 1.0 kW inverter!
      climate: coldClimate,
      season: 'winter',
      weather: 'typical',
      startSocMode: 'storm-watch',
    })
    expect(tinyInv.wholeHome.continuousPowerOk).toBe(false)
    expect(tinyInv.wholeHome.isIndefinite).toBe(false)
    expect(tinyInv.wholeHome.survivalHours).toBe(0)
  })

  it('handles adversarial 0 kWh usage, tiny loads, and NaN/extreme specs in computeGridOutageSurvival without breaking invariants', () => {
    for (const weirdUsage of [new Array(12).fill(0), new Array(12).fill(30)]) {
      const res = computeGridOutageSurvival({
        batterySpec: {
          ...BATTERY_CATALOG[0],
          standbyPowerW: Number.NaN,
          lraRatingAmps: Number.NaN,
        },
        batteryUnits: 1,
        rankedPlanes: [],
        panelCount: 0,
        householdProfile: { ...DEFAULT_HOUSEHOLD_PROFILE, homeSizeSqFt: Number.NaN },
        monthlyUsageKwh: weirdUsage,
        climate: coldClimate,
      })
      expect(Number.isFinite(res.criticalLoads.survivalHours)).toBe(true)
      expect(Number.isFinite(res.wholeHome.survivalHours)).toBe(true)
      // Critical load-shedding must NEVER survive fewer hours than unrestricted Whole-Home!
      expect(res.criticalLoads.survivalHours).toBeGreaterThanOrEqual(
        res.wholeHome.survivalHours,
      )
      expect(res.criticalLoads.batteryOnlyHours).toBeGreaterThanOrEqual(
        res.wholeHome.batteryOnlyHours,
      )
    }
  })

  it('invalidates recommender cache when standbyPowerW or installationLocation changes and sanitizes session persistence', () => {
    const provider = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-mn')!
    const common = {
      provider,
      currentRatePlanId: provider.ratePlans[0].id,
      rankedPlanes,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      householdProfile: { ...DEFAULT_HOUSEHOLD_PROFILE, wantsBatteryBackup: true },
      monthlyUsageKwh: usage,
      climate: coldClimate,
      taxCreditPct: 0,
      overridePanelCount: 16,
      overrideBatteryUnits: 1,
    }

    const recIndoor = computeSystemRecommendation({
      ...common,
      batterySpec: { ...BATTERY_CATALOG[0], installationLocation: 'indoor-conditioned', standbyPowerW: 0 },
    })
    const recOutdoor = computeSystemRecommendation({
      ...common,
      batterySpec: { ...BATTERY_CATALOG[0], installationLocation: 'outdoor', standbyPowerW: 120 },
    })
    expect(recOutdoor.evaluations.selectedRecommended.annualBatteryStandbyKwh).toBeGreaterThan(
      recIndoor.evaluations.selectedRecommended.annualBatteryStandbyKwh ?? 0,
    )
    expect(recOutdoor.evaluations.selectedRecommended.annualBatteryHeaterKwh).toBeGreaterThan(0)
    expect(recOutdoor.evaluations.selectedRecommended.annualTotalBillUsd).toBeGreaterThan(
      recIndoor.evaluations.selectedRecommended.annualTotalBillUsd,
    )

    // Session persistence round-trip + legacy fallback + hostile clamping
    const json = serializeSession({
      location: { lat: 44.98, lng: -93.27 },
      addressLabel: 'Test Site',
      elevationM: 260,
      planes: makeSouthRoof(),
      activeProviderId: provider.id,
      userManuallyPickedProvider: false,
      currentRatePlanId: provider.ratePlans[0].id,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: usage,
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: {
        ...BATTERY_CATALOG[0],
        standbyPowerW: 85,
        installationLocation: 'outdoor',
        lraRatingAmps: 210,
      },
      taxCreditPct: 0,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })

    const roundTrip = parseSessionJson(json)
    expect(roundTrip?.batterySpec.standbyPowerW).toBe(85)
    expect(roundTrip?.batterySpec.installationLocation).toBe('outdoor')
    expect(roundTrip?.batterySpec.lraRatingAmps).toBe(210)

    // Legacy JSON missing all 3 new fields falls back to user-approved defaults (60 W, unconditioned-garage, 185 A)
    const legacy = JSON.parse(json)
    delete legacy.batterySpec.standbyPowerW
    delete legacy.batterySpec.installationLocation
    delete legacy.batterySpec.lraRatingAmps
    const parsedLegacy = parseSessionJson(JSON.stringify(legacy))
    expect(parsedLegacy?.batterySpec.standbyPowerW).toBe(60)
    expect(parsedLegacy?.batterySpec.installationLocation).toBe('unconditioned-garage')
    expect(parsedLegacy?.batterySpec.lraRatingAmps).toBe(185)

    // Hostile out-of-range values clamp cleanly
    const hostile = JSON.parse(json)
    hostile.batterySpec.standbyPowerW = 9999
    hostile.batterySpec.installationLocation = 'space-station'
    hostile.batterySpec.lraRatingAmps = -50
    const parsedHostile = parseSessionJson(JSON.stringify(hostile))
    expect(parsedHostile?.batterySpec.standbyPowerW).toBe(250)
    expect(parsedHostile?.batterySpec.installationLocation).toBe('unconditioned-garage')
    expect(parsedHostile?.batterySpec.lraRatingAmps).toBe(20)
  })
})
