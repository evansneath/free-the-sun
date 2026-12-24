import { describe, expect, it } from 'vitest'
import {
  buildSiteWeatherFromOpenMeteoArchive,
  GENERAL_CLIMATE_DEFAULTS,
  MONTH_START_DAY_INDEX,
} from '../../data/climate'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { ALL_US_UTILITY_PROVIDERS } from '../../data/utilities'
import {
  createBlankRatePlan,
  createNetBillingRatePlan,
  validateUtilityProviderCatalog,
} from '../../data/utilities/registry'
import type {
  CoolingType,
  EvVehicleProfile,
  HeatingType,
  HomeEnvelopeEfficiency,
  HouseholdProfile,
  HumidifierType,
  MonthlyClimateData,
  OccupancyPattern,
  WaterHeaterType,
} from '../../types/models'
import {
  expandRuralStreetAbbreviations,
  isLikelyStreetAddress,
  parseAddressQuery,
} from '../../utils/geocoding'
import {
  CACHE_PREF_STORAGE_KEY,
  loadCachePreference,
  parseSessionJson,
  saveCachePreference,
  saveSessionToLocalStorage,
  serializeSession,
  SESSION_STORAGE_KEY,
} from '../../utils/sessionStorage'
import {
  buildHourlyEvChargingKw,
  buildHourlyLoadProfile,
  computeCoolingHumidityMultiplier,
  computeDehumidifierHumidityScale,
  computeDewPointC,
  computeEvEnergySummary,
  computeHeatPumpDefrostMultiplier,
  computeHumidifierHumidityScale,
  computeIndoorHeatedRhPct,
  createDefaultEvVehicle,
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateMonthlyUsageFromProfile,
  getEffectiveEvVehicles,
  getEvColdWeatherMultiplier,
  getHomeEnvelopeSpec,
  getMonthlyHourlyLoadKw,
  inferEvScheduleFromStartHour,
  resolveBatteryBackupReserve,
} from '../loadProfile'
import { buildWeatherCoupledDailyLoadMultipliers } from '../simulation'

describe('Adversarial Load Profile, EV Physics, Storage & Geocoding Tests', () => {
  it('produces finite, category-conserving monthly loads across all appliance combinations', () => {
    const heatings: HeatingType[] = [
      'gas-propane',
      'dual-fuel',
      'electric-heat-pump',
      'electric-resistance',
      'wood-solar-passive',
    ]
    const coolings: CoolingType[] = ['none', 'swamp-cooler', 'central-ac', 'mini-split']
    const waterHeaters: WaterHeaterType[] = ['gas-propane', 'electric-tank', 'heat-pump-water-heater']
    const humidifiers: HumidifierType[] = ['none', 'evaporative', 'steam']
    const occupancies: OccupancyPattern[] = [
      'work-from-home',
      'away-daytime',
      'always-home',
      'evening-shift',
    ]

    for (const heating of heatings) {
      for (const cooling of coolings) {
        const profile: HouseholdProfile = {
          ...DEFAULT_HOUSEHOLD_PROFILE,
          heating,
          cooling,
          waterHeater: waterHeaters[heatings.indexOf(heating) % waterHeaters.length],
          wholeHouseHumidifier: humidifiers[coolings.indexOf(cooling) % humidifiers.length],
          occupancy: occupancies[coolings.indexOf(cooling) % occupancies.length],
          hasHotTubOrSpa: heating === 'electric-heat-pump',
          hasSauna: cooling === 'mini-split',
          hasSteamShower: cooling === 'central-ac',
          hasWellPump: heating === 'dual-fuel',
          hasWholeHouseDehumidifier: cooling === 'swamp-cooler',
        }
        const res = estimateMonthlyUsageFromProfile(profile, GENERAL_CLIMATE_DEFAULTS)
        expect(res.monthlyKwh).toHaveLength(12)
        const monthSum = res.monthlyKwh.reduce((s, v) => s + v, 0)
        expect(res.annualTotalKwh).toBe(monthSum)
        const catSum =
          res.annualCategories.baseAndAppliancesKwh +
          res.annualCategories.heatingKwh +
          res.annualCategories.coolingKwh +
          res.annualCategories.waterHeatingKwh +
          res.annualCategories.evChargingKwh +
          res.annualCategories.specialtyLoadsKwh
        // Sum of rounded category buckets should stay within rounding tolerance of annualTotalKwh
        expect(Math.abs(catSum - res.annualTotalKwh)).toBeLessThan(60)

        for (let m = 0; m < 12; m++) {
          expect(res.monthlyKwh[m]).toBeGreaterThan(0)
          const hourly = getMonthlyHourlyLoadKw(profile, m, res.monthlyKwh[m], 30, GENERAL_CLIMATE_DEFAULTS[m].avgTempC)
          expect(hourly.weekdayKw).toHaveLength(24)
          expect(hourly.sundayKw).toHaveLength(24)
          for (let h = 0; h < 24; h++) {
            expect(Number.isFinite(hourly.weekdayKw[h])).toBe(true)
            expect(hourly.weekdayKw[h]).toBeGreaterThanOrEqual(0)
            expect(hourly.sundayKw[h]).toBeGreaterThanOrEqual(0)
          }
        }
      }
    }
  })

  it('handles extreme EV charging scenarios and low custom monthly bill (< physical EV kWh) without negative base load', () => {
    // 1. Extreme 300 mi/day commute on slow 1.4 kW Level 1 charger (>24 hrs/day overflow!)
    const extremeEv: EvVehicleProfile = {
      ...createDefaultEvVehicle(1, 'overnight', 'truck'),
      commuteMilesPerDay: 300,
      commuteDaysPerWeek: 7,
      extraMilesPerWeek: 200,
      efficiencyMiPerKwh: 2.0,
      chargerPowerKw: 1.4,
      startHour: -3, // Negative start hour wrap test
    }
    const summary = computeEvEnergySummary(extremeEv, GENERAL_CLIMATE_DEFAULTS)
    expect(summary.weekdayHomeKwh).toBeGreaterThan(100)
    const evProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 1,
      evVehicles: [extremeEv],
    }
    const evCurve = buildHourlyEvChargingKw(evProfile, 0, -10)
    const wdSum = evCurve.weekdayEvKw.reduce((s, v) => s + v, 0)
    // All overflow energy must still be conserved across the 24 hours!
    expect(wdSum).toBeCloseTo(summary.weekdayHomeKwh * getEvColdWeatherMultiplier(-10), 1)
    expect(evCurve.weekdayEvKw.every((v) => Number.isFinite(v) && v >= 0)).toBe(true)

    // 2. User enters a tiny custom monthly bill (e.g. 150 kWh/mo) while having 2 high-mileage EVs configured:
    // Monthly hourly curve MUST NOT produce negative base load or exceed total monthly kWh wildly!
    const twoEvProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      evCount: 2,
      evVehicles: [
        createDefaultEvVehicle(1, 'overnight', 'suv'),
        createDefaultEvVehicle(2, 'midday-solar', 'truck'),
      ],
    }
    const lowBillHourly = getMonthlyHourlyLoadKw(twoEvProfile, 0, 150, 31, 0)
    for (let h = 0; h < 24; h++) {
      expect(lowBillHourly.weekdayKw[h]).toBeGreaterThanOrEqual(0)
      expect(lowBillHourly.sundayKw[h]).toBeGreaterThanOrEqual(0)
      expect(lowBillHourly.weekdayEvKw[h]).toBeLessThanOrEqual(lowBillHourly.weekdayKw[h] + 1e-6)
    }
    // Total scaled daily kWh should match the user's custom 150 kWh / 31 days (~4.84 kWh/day), not ignore their bill!
    const wdDailySum = lowBillHourly.weekdayKw.reduce((s, v) => s + v, 0)
    expect(wdDailySum).toBeLessThan(150 / 31 + 2.5)

    // 3. evCount === 0 with stale evVehicles must return [] from getEffectiveEvVehicles
    expect(
      getEffectiveEvVehicles({
        ...DEFAULT_HOUSEHOLD_PROFILE,
        evCount: 0,
        evCharging: 'none',
        evVehicles: [createDefaultEvVehicle(1, 'overnight', 'sedan')],
      }),
    ).toHaveLength(0)

    // 4. Cold weather multiplier bounds and schedule inference wrap
    expect(getEvColdWeatherMultiplier(-40)).toBeLessThanOrEqual(1.4)
    expect(getEvColdWeatherMultiplier(45)).toBe(1.0)
    expect(inferEvScheduleFromStartHour(10)).toBe('midday-solar')
    expect(inferEvScheduleFromStartHour(18)).toBe('evening-peak')
    expect(inferEvScheduleFromStartHour(23)).toBe('overnight')
    expect(inferEvScheduleFromStartHour(-1)).toBe('overnight')

    // 5. buildHourlyLoadProfile weights always sum cleanly to 1.0
    const shape = buildHourlyLoadProfile(DEFAULT_HOUSEHOLD_PROFILE, 6)
    expect(shape.weekdayWeights.reduce((s, v) => s + v, 0)).toBeCloseTo(1.0, 4)
    expect(shape.sundayWeights.reduce((s, v) => s + v, 0)).toBeCloseTo(1.0, 4)
  })

  it('rejects corrupt/hostile payloads in parseSessionJson and validateUtilityProviderCatalog without throwing', () => {
    // Hostile JSON strings for parseSessionJson
    const badPayloads = [
      '',
      'not json',
      'null',
      '[]',
      '{}',
      '{"location":{"lat":"bad","lng":0}}',
      '{"location":{"lat":null,"lng":-104}}',
      '{"location":{"lat":999,"lng":-104}}',
      '{"location":{"lat":39.7,"lng":-104.9},"planes":"bad"}',
      '{"location":{"lat":39.7,"lng":-104.9},"planes":[{"id":"p1","points":[{"lat":0,"lng":0}]}]}',
    ]
    for (const raw of badPayloads) {
      expect(() => parseSessionJson(raw)).not.toThrow()
      expect(parseSessionJson(raw), `Expected null for ${raw}`).toBeNull()
    }

    // Extreme out-of-range financingOptions & numeric fields must be safely clamped on import!
    const validBase = serializeSession({
      location: { lat: 37.77, lng: -122.42 },
      addressLabel: 'San Francisco, CA',
      elevationM: 20,
      planes: [],
      activeProviderId: 'pge-ca',
      userManuallyPickedProvider: true,
      currentRatePlanId: 'pge-eelec',
      gridConnectionMode: 'net-billing',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: new Array(12).fill(800),
      usageCustomized: false,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 30,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      utilityEscalationPct: 2.5,
      financingOptions: {
        mode: 'loan',
        loanAprPct: 999,
        loanTermYears: 0,
        downPaymentUsd: -5000,
        dealerFeePct: 100,
        applyIncentivesToLoan: true,
        investmentReturnPct: -15,
      },
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    })
    const parsedExtreme = parseSessionJson(validBase)
    expect(parsedExtreme).not.toBeNull()
    expect(parsedExtreme!.financingOptions!.loanAprPct).toBeLessThanOrEqual(30)
    expect(parsedExtreme!.financingOptions!.loanTermYears).toBeGreaterThanOrEqual(1)
    expect(parsedExtreme!.financingOptions!.downPaymentUsd).toBeGreaterThanOrEqual(0)
    expect(parsedExtreme!.financingOptions!.dealerFeePct).toBeLessThanOrEqual(40)
    expect(parsedExtreme!.financingOptions!.investmentReturnPct).toBeGreaterThanOrEqual(0)

    // validateUtilityProviderCatalog rejects malformed catalogs & accepts blank/NEM 3.0 factories
    expect(validateUtilityProviderCatalog(null)).toBeNull()
    expect(validateUtilityProviderCatalog([])).toBeNull()
    expect(validateUtilityProviderCatalog([{ id: 'x', name: 'X' }])).toBeNull()
    const badWindowProv = structuredClone(ALL_US_UTILITY_PROVIDERS[0])
    badWindowProv.ratePlans[0].periods[0].windows = [{ daysOfWeek: [1], startHour: 21, endHour: 16 }] // start >= end!
    expect(validateUtilityProviderCatalog([badWindowProv])).toBeNull()

    const badModeProv = structuredClone(ALL_US_UTILITY_PROVIDERS[0])
    ;(badModeProv.ratePlans[0].netMetering as unknown as { mode: string }).mode = 'invalid-mode'
    expect(validateUtilityProviderCatalog([badModeProv])).toBeNull()

    const factoryProv = {
      ...structuredClone(ALL_US_UTILITY_PROVIDERS[0]),
      ratePlans: [createBlankRatePlan(), createNetBillingRatePlan()],
    }
    expect(validateUtilityProviderCatalog([factoryProv])).not.toBeNull()
  })

  it('parses tricky US & international geocoding edge cases accurately', () => {
    // Leading-zero New England ZIP code must NOT lose its leading zero!
    const cambridge = parseAddressQuery('100 Mass Ave, Cambridge, MA 02138')
    expect(cambridge.zipCode).toBe('02138')
    expect(cambridge.stateCode).toBe('MA')

    // ZIP+4 format
    const zipPlus4 = parseAddressQuery('90210-1234')
    expect(zipPlus4.zipCode).toBe('90210')

    // Trailing street suffix "Ct" must NOT be mistaken for Connecticut when no comma/ZIP!
    const oakCt = parseAddressQuery('100 Oak Ct')
    expect(oakCt.stateCode).toBeUndefined()
    expect(isLikelyStreetAddress('100 Oak Ct')).toBe(true)

    // Trailing "Dr" or "Ln" with comma + state code works
    const indianaAddr = parseAddressQuery('200 Elm Dr, IN 46204')
    expect(indianaAddr.stateCode).toBe('IN')
    expect(indianaAddr.zipCode).toBe('46204')

    // Empty / whitespace queries
    expect(parseAddressQuery('   ').raw).toBe('')
    expect(isLikelyStreetAddress('')).toBe(false)

    // Rural abbreviations expand cleanly
    expect(expandRuralStreetAbbreviations('1234 CR 250')).toMatch(/County Road 250/i)
    expect(expandRuralStreetAbbreviations('500 Hwy 50')).toMatch(/Highway 50/i)

    // International query does not misidentify as US
    const uk = parseAddressQuery('10 Downing St, London, United Kingdom')
    expect(uk.isUsQuery).toBe(false)
    expect(uk.stateCode).toBeUndefined()
  })

  it('preserves large backup buffer values beyond slider limits (e.g. 111 hrs / 111 kWh) and honors session cache toggle', () => {
    const usage = new Array(12).fill(900)
    const hours111Profile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'hours',
      batteryBackupHours: 111,
    }
    const resolved111Hrs = resolveBatteryBackupReserve({
      householdProfile: hours111Profile,
      monthlyUsageKwh: usage,
      totalBatteryCapacityKwh: 13.5,
    })
    expect(resolved111Hrs.targetReserveKwh).toBeCloseTo(111 * resolved111Hrs.essentialLoadKw, 0)
    expect(resolved111Hrs.exceedsBatteryCapacity).toBe(true)
    expect(resolved111Hrs.effectiveReservePct).toBeCloseTo(80, 0)

    const kwh111Profile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'kwh',
      batteryBackupKwh: 111,
    }
    const resolved111Kwh = resolveBatteryBackupReserve({
      householdProfile: kwh111Profile,
      monthlyUsageKwh: usage,
      totalBatteryCapacityKwh: 13.5,
    })
    expect(resolved111Kwh.targetReserveKwh).toBe(111)
    expect(resolved111Kwh.exceedsBatteryCapacity).toBe(true)

    // Session JSON preserves values above slider max (111 hrs / 111 kWh) while still capping overflow values
    const sessionJson = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Test',
      elevationM: 1600,
      planes: [],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'xcel-retou',
      householdProfile: hours111Profile,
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
    const parsed111 = parseSessionJson(sessionJson)
    expect(parsed111?.householdProfile.batteryBackupHours).toBe(111)

    const overflowObj = JSON.parse(sessionJson)
    overflowObj.householdProfile.batteryBackupHours = 999999
    overflowObj.householdProfile.batteryBackupKwh = 999999
    const parsedOverflow = parseSessionJson(JSON.stringify(overflowObj))
    expect(parsedOverflow?.householdProfile.batteryBackupHours).toBe(1000)
    expect(parsedOverflow?.householdProfile.batteryBackupKwh).toBe(5000)

    // Mock window.localStorage to verify cache preference toggle clears stored session when disabled
    const store = new Map<string, string>()
    const origWindow = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
        },
      },
    })
    try {
      expect(loadCachePreference()).toBe(true)
      saveSessionToLocalStorage({
        location: { lat: 39.74, lng: -104.99 },
        addressLabel: 'Test',
        elevationM: 1600,
        planes: [],
        activeProviderId: 'xcel-co',
        userManuallyPickedProvider: false,
        currentRatePlanId: 'xcel-retou',
        householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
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
      expect(store.has(SESSION_STORAGE_KEY)).toBe(true)

      saveCachePreference(false)
      expect(store.get(CACHE_PREF_STORAGE_KEY)).toBe('false')
      expect(loadCachePreference()).toBe(false)
      expect(store.has(SESSION_STORAGE_KEY)).toBe(false)

      saveCachePreference(true)
      expect(loadCachePreference()).toBe(true)
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: origWindow,
      })
    }
  })

  it('scales heating, cooling, humidifier, and dehumidifier loads monotonically across all 4 home envelope tiers and persists homeEnvelope safely', () => {
    const tiers: HomeEnvelopeEfficiency[] = [
      'drafty-older',
      'average',
      'well-insulated',
      'high-performance',
    ]
    const baseProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'electric-heat-pump',
      cooling: 'central-ac',
      wholeHouseHumidifier: 'steam',
      hasWholeHouseDehumidifier: true,
    }

    const breakdowns = tiers.map((homeEnvelope) =>
      estimateMonthlyUsageFromProfile({ ...baseProfile, homeEnvelope }, GENERAL_CLIMATE_DEFAULTS),
    )

    for (let i = 0; i < tiers.length - 1; i++) {
      expect(breakdowns[i].annualCategories.heatingKwh).toBeGreaterThan(
        breakdowns[i + 1].annualCategories.heatingKwh,
      )
      expect(breakdowns[i].annualCategories.coolingKwh).toBeGreaterThan(
        breakdowns[i + 1].annualCategories.coolingKwh,
      )
      expect(breakdowns[i].annualCategories.specialtyLoadsKwh).toBeGreaterThan(
        breakdowns[i + 1].annualCategories.specialtyLoadsKwh,
      )
      // Base plug & water heating remain unchanged by thermal envelope
      expect(breakdowns[i].annualCategories.baseAndAppliancesKwh).toBe(
        breakdowns[i + 1].annualCategories.baseAndAppliancesKwh,
      )
    }

    // Verify exact expected ratio between drafty-older (1.35x) and high-performance (0.55x) heating
    const heatRatio =
      breakdowns[0].annualCategories.heatingKwh / breakdowns[3].annualCategories.heatingKwh
    expect(heatRatio).toBeCloseTo(
      getHomeEnvelopeSpec('drafty-older').heatingMult /
        getHomeEnvelopeSpec('high-performance').heatingMult,
      2,
    )

    // Verify session persistence round-trips valid homeEnvelope and sanitizes invalid values to 'average'
    const json = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Envelope Test',
      elevationM: 1600,
      planes: [],
      activeProviderId: 'custom-generic',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'generic-flat',
      householdProfile: { ...baseProfile, homeEnvelope: 'high-performance' },
      monthlyUsageKwh: breakdowns[3].monthlyKwh,
      usageCustomized: false,
      customClimate: GENERAL_CLIMATE_DEFAULTS.map((c) => ({ ...c, avgRelativeHumidityPct: 72 })),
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
    const parsed = parseSessionJson(json)
    expect(parsed?.householdProfile.homeEnvelope).toBe('high-performance')
    expect(parsed?.customClimate?.[0].avgRelativeHumidityPct).toBe(72)

    const corrupted = JSON.parse(json)
    corrupted.householdProfile.homeEnvelope = 'unknown-tier'
    const parsedCorrupt = parseSessionJson(JSON.stringify(corrupted))
    expect(parsedCorrupt?.householdProfile.homeEnvelope).toBe('average')
  })

  it('applies psychrometric relative-humidity scaling across arid, humid Gulf, and damp marine climates', () => {
    // Verify psychrometric helper fundamentals
    expect(computeDewPointC(29, 76)).toBeCloseTo(24.3, 0)
    expect(computeDewPointC(32, 22)).toBeLessThan(10)
    // Cold dry winter air (-5°C, 50% RH) heated to 20°C drops below 20% indoor RH
    expect(computeIndoorHeatedRhPct(-5, 50)).toBeLessThan(20)
    // Damp marine winter air (6°C, 88% RH) heated to 20°C stays near 40% indoor RH
    expect(computeIndoorHeatedRhPct(6, 88)).toBeGreaterThan(38)

    // Latent cooling & defrost multipliers
    expect(computeCoolingHumidityMultiplier('central-ac', 29, 76)).toBeGreaterThan(1.2)
    expect(computeCoolingHumidityMultiplier('central-ac', 32, 22)).toBeLessThan(1.0)
    expect(computeCoolingHumidityMultiplier('swamp-cooler', 30, 75)).toBeGreaterThan(1.2)
    expect(computeHeatPumpDefrostMultiplier(1, 88)).toBeGreaterThan(1.04)
    expect(computeHeatPumpDefrostMultiplier(1, 40)).toBe(1.0)
    expect(computeHumidifierHumidityScale(-2, 45)).toBeGreaterThan(
      computeHumidifierHumidityScale(6, 88) * 5,
    )
    expect(computeDehumidifierHumidityScale(29, 76)).toBeGreaterThan(
      computeDehumidifierHumidityScale(35, 22) * 3,
    )

    // Compare identical temperatures under Arid (22% RH) vs Humid (78% RH) climates
    const makeClimateWithRh = (rhPct: number): MonthlyClimateData[] =>
      GENERAL_CLIMATE_DEFAULTS.map((c) => ({
        ...c,
        avgTempC: c.month >= 5 && c.month <= 7 ? 29 : 2,
        avgHighTempC: c.month >= 5 && c.month <= 7 ? 34 : 7,
        avgRelativeHumidityPct: rhPct,
      }))

    const aridClimate = makeClimateWithRh(22)
    const humidClimate = makeClimateWithRh(78)

    const acProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'electric-heat-pump',
      cooling: 'central-ac',
      wholeHouseHumidifier: 'none',
      hasWholeHouseDehumidifier: false,
    }
    const aridAc = estimateMonthlyUsageFromProfile(acProfile, aridClimate)
    const humidAc = estimateMonthlyUsageFromProfile(acProfile, humidClimate)
    // Humid summer has substantially higher latent AC draw AND damp winter has heat-pump defrost overhead
    expect(humidAc.annualCategories.coolingKwh).toBeGreaterThan(
      aridAc.annualCategories.coolingKwh * 1.25,
    )
    expect(humidAc.annualCategories.heatingKwh).toBeGreaterThan(
      aridAc.annualCategories.heatingKwh * 1.02,
    )

    // Humidifier draws much more in arid cold winter than damp winter
    const humidProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'gas-propane',
      cooling: 'none',
      wholeHouseHumidifier: 'steam',
    }
    const aridSteam = estimateMonthlyUsageFromProfile(humidProfile, aridClimate)
    const humidSteam = estimateMonthlyUsageFromProfile(humidProfile, humidClimate)
    expect(aridSteam.annualCategories.specialtyLoadsKwh).toBeGreaterThan(
      humidSteam.annualCategories.specialtyLoadsKwh * 2,
    )

    // Dehumidifier draws much more in humid summer than arid summer
    const dehumProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      heating: 'gas-propane',
      cooling: 'none',
      hasWholeHouseDehumidifier: true,
    }
    const aridDehum = estimateMonthlyUsageFromProfile(dehumProfile, aridClimate)
    const humidDehum = estimateMonthlyUsageFromProfile(dehumProfile, humidClimate)
    expect(humidDehum.annualCategories.specialtyLoadsKwh).toBeGreaterThan(
      aridDehum.annualCategories.specialtyLoadsKwh * 2.5,
    )
  })

  it('ingests Open-Meteo relative_humidity_2m into SiteWeatherProfile and drives energy-conserving daily latent load multipliers', () => {
    // Build a 1-year synthetic Open-Meteo archive payload where July alternates muggy (85% RH) vs dry (20% RH) days at identical 28°C
    const times: string[] = []
    const ghi: number[] = []
    const dni: number[] = []
    const dhi: number[] = []
    const temp: number[] = []
    const rh: Array<number | null> = []
    const wind: number[] = []
    const snow: number[] = []
    const snowDepth: number[] = []

    const daysIn2023 = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    for (let m = 0; m < 12; m++) {
      for (let d = 1; d <= daysIn2023[m]; d++) {
        const isJuly = m === 6
        const isMuggyDay = d % 2 === 1
        for (let hr = 0; hr < 24; hr++) {
          times.push(
            `2023-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hr).padStart(2, '0')}:00`,
          )
          ghi.push(hr >= 8 && hr <= 16 ? 500 : 0)
          dni.push(hr >= 8 && hr <= 16 ? 420 : 0)
          dhi.push(hr >= 8 && hr <= 16 ? 80 : 0)
          temp.push(isJuly ? 28 : 10)
          rh.push(isJuly ? (isMuggyDay ? 85 : 20) : 55)
          wind.push(3.0)
          snow.push(0)
          snowDepth.push(0)
        }
      }
    }

    const { climate, siteWeather } = buildSiteWeatherFromOpenMeteoArchive({
      payload: {
        elevation: 50,
        timezone: 'America/Chicago',
        utc_offset_seconds: -21600,
        hourly: {
          time: times,
          shortwave_radiation: ghi,
          direct_normal_irradiance: dni,
          diffuse_radiation: dhi,
          temperature_2m: temp,
          relative_humidity_2m: rh,
          wind_speed_10m: wind,
          snowfall: snow,
          snow_depth: snowDepth,
        },
      },
      lat: 29.76,
      lng: -95.36,
    })

    expect(siteWeather.hourlyRelativeHumidityPct).toHaveLength(8760)
    expect(siteWeather.dailyMeanRelativeHumidityPct).toHaveLength(365)
    expect(siteWeather.annualAvgRelativeHumidityPct).toBeGreaterThan(45)
    expect(climate[6].avgRelativeHumidityPct).toBeGreaterThan(45)
    expect(climate[6].avgRelativeHumidityPct).toBeLessThan(60)

    const acDehumProfile: HouseholdProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      homeEnvelope: 'drafty-older',
      cooling: 'central-ac',
      hasWholeHouseDehumidifier: true,
    }
    const mults = buildWeatherCoupledDailyLoadMultipliers(acDehumProfile, siteWeather)
    // Verify exact 1.000 monthly energy conservation across all 12 months
    for (let m = 0; m < 12; m++) {
      const start = MONTH_START_DAY_INDEX[m]
      const days = daysIn2023[m]
      let sum = 0
      for (let d = 0; d < days; d++) sum += mults[start + d]
      expect(sum / days).toBeCloseTo(1.0, 5)
    }

    // In July, muggy days (85% RH, day 3 -> index +2) must draw strictly higher daily load than dry days (20% RH, day 4 -> index +3)
    const julStart = MONTH_START_DAY_INDEX[6]
    expect(mults[julStart + 2]).toBeGreaterThan(mults[julStart + 3])
  })
})
