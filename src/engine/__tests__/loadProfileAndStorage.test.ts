import { describe, expect, it } from 'vitest'
import { GENERAL_CLIMATE_DEFAULTS } from '../../data/climate'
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
  HouseholdProfile,
  HumidifierType,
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
  computeEvEnergySummary,
  createDefaultEvVehicle,
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateMonthlyUsageFromProfile,
  getEffectiveEvVehicles,
  getEvColdWeatherMultiplier,
  getMonthlyHourlyLoadKw,
  inferEvScheduleFromStartHour,
  resolveBatteryBackupReserve,
} from '../loadProfile'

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
})
