import { describe, expect, it } from 'vitest'
import { HOURS_PER_YEAR } from '../../config/constants'
import {
  buildSiteWeatherFromOpenMeteoArchive,
  GENERAL_CLIMATE_DEFAULTS,
  MONTH_START_DAY_INDEX,
} from '../../data/climate'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { GLOSSARY } from '../../data/glossary'
import {
  ALL_US_UTILITY_PROVIDERS,
  extractUsStateCodeFromAddress,
  findNearestUtilityProvider,
} from '../../data/utilities'
import type {
  CsvColumnMapping,
  HouseholdProfile,
  LatLng,
  MonthlyClimateData,
  RoofPlane,
} from '../../types/models'
import {
  aggregateParsedFiles,
  mergeImportedLoadTelemetry,
  parseGreenButtonXml,
  parseIntervalCsv,
  parseIntervalFile,
  type ParsedFileResult,
} from '../../utils/intervalDataParser'
import { parseSessionJson, serializeSession } from '../../utils/sessionStorage'
import {
  analyzeRoofPlanes,
  computePolygonAreaM2,
  latLngToMeters,
  packPanelsOnRoofPlane,
} from '../geometry'
import {
  computeCoolingHumidityMultiplier,
  computeDehumidifierHumidityScale,
  computeDewPointC,
  computeHeatPumpDefrostMultiplier,
  computeHumidifierHumidityScale,
  computeIndoorHeatedRhPct,
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateMonthlyUsageFromProfile,
  resolveBatteryBackupReserve,
} from '../loadProfile'
import { computeSystemRecommendation } from '../recommender'
import { buildWeatherCoupledDailyLoadMultipliers } from '../simulation'

function pointInPolygon2D(px: number, py: number, poly: Array<{ x: number; y: number }>): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x
    const yi = poly[i].y
    const xj = poly[j].x
    const yj = poly[j].y
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

describe('Adversarial Green Button XML & Interval CSV Parser Fuzzing', () => {
  it('safely handles truncated, malformed, zero-duration, NaN, and extreme-value Green Button XML payloads', () => {
    const hostileXmls = [
      '',
      '   ',
      '<not-closed',
      '<feed><entry><content><espi:IntervalBlock><espi:IntervalReading><espi:value>NaN</espi:value></espi:IntervalReading></espi:IntervalBlock></content></entry></feed>',
      '<feed><entry><content><espi:IntervalBlock><espi:IntervalReading><espi:timePeriod><espi:duration>0</espi:duration><espi:start>1704067200</espi:start></espi:timePeriod><espi:value>500</espi:value></espi:IntervalReading></espi:IntervalBlock></content></entry></feed>',
      '<feed><entry><content><espi:IntervalBlock><espi:IntervalReading><espi:timePeriod><espi:duration>-900</espi:duration><espi:start>-99999999</espi:start></espi:timePeriod><espi:value>Infinity</espi:value></espi:IntervalReading></espi:IntervalBlock></content></entry></feed>',
    ]
    for (const xml of hostileXmls) {
      expect(() => parseGreenButtonXml(xml, 'hostile.xml')).not.toThrow()
      const res = parseGreenButtonXml(xml, 'hostile.xml')
      expect(res.status).toBe('error')
    }
  })

  it('handles unsorted CSV rows, DST fall-back duplicate hours, 0-kW blackouts, garbage lines, and out-of-bounds custom column mappings', () => {
    // 1. Out-of-bounds CsvColumnMapping indices must return error cleanly, never crash
    const sampleCsv = 'Date,Usage (kWh)\n2025-01-01 00:00,1.2\n2025-01-01 01:00,1.1\n'
    const badMappings: CsvColumnMapping[] = [
      { dateColumnIndex: -1, timeColumnIndex: null, valueColumnIndex: 1, units: 'kwh', headerRowIndex: 0 },
      { dateColumnIndex: 0, timeColumnIndex: null, valueColumnIndex: 99, units: 'kwh', headerRowIndex: 0 },
      { dateColumnIndex: 0, timeColumnIndex: 50, valueColumnIndex: 1, units: 'kwh', headerRowIndex: 0 },
      { dateColumnIndex: 0, timeColumnIndex: null, valueColumnIndex: 1, units: 'kwh', headerRowIndex: 500 },
    ]
    for (const m of badMappings) {
      expect(() => parseIntervalCsv(sampleCsv, 'bad-map.csv', m)).not.toThrow()
      expect(parseIntervalCsv(sampleCsv, 'bad-map.csv', m).status).toBe('error')
    }

    // 2. Unsorted rows + DST Nov 2 2025 fall-back duplicate 1:00 AM + garbage rows + quoted commas + 0-kW blackout month
    const rows: string[] = [
      'Timestamp,Home (kW),Notes',
      '"2025-11-02T01:00:00-06:00",1.5,"DST fallback 1st 1AM, note"',
      '"2025-11-02T01:00:00-07:00",2.5,"DST fallback 2nd 1AM"',
      'garbage-date-row,not-a-number,"ignore me"',
      '',
      '   ',
    ]
    // Add 20 days of November in REVERSE order with 0.000 kW blackout days
    for (let day = 20; day >= 1; day--) {
      for (let h = 23; h >= 0; h--) {
        const val = day <= 5 ? 0 : 1.0
        rows.push(
          `2025-11-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-07:00,${val},ok`,
        )
      }
    }

    const parsed = parseIntervalFile(rows.join('\r\n'), 'adversarial-nov.csv')
    expect(parsed.status).toBe('ok')
    const tel = aggregateParsedFiles([parsed as ParsedFileResult])
    expect(tel.hourlyLoadKw8760).toHaveLength(HOURS_PER_YEAR)
    expect(tel.measuredMonths[10]).toBe(true)
    expect(tel.hourlyLoadKw8760.every((v) => Number.isFinite(v) && v >= 0)).toBe(true)
    expect(Number.isFinite(tel.overnightBaseloadKw)).toBe(true)
    expect(tel.overnightBaseloadKw).toBeGreaterThanOrEqual(0.15)
    expect(tel.burstRatio15MinByMonth.every((v) => Number.isFinite(v) && v >= 1.0 && v <= 2.2)).toBe(true)

    // 3. Pure 0-kW all-blackout month produces finite telemetry with zero division-by-zero
    const blackoutRows = ['Date time,Home (kW),Solar (kW),Grid (kW)']
    for (let day = 1; day <= 16; day++) {
      for (let h = 0; h < 24; h++) {
        blackoutRows.push(
          `2025-03-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-06:00,0,0,0`,
        )
      }
    }
    const pZero = parseIntervalCsv(blackoutRows.join('\n'), 'blackout.csv')
    expect(pZero.status).toBe('ok')
    const telZero = aggregateParsedFiles([pZero as ParsedFileResult])
    expect(telZero.measuredMonths[2]).toBe(true)
    expect(telZero.monthlyMeasuredKwh[2]).toBe(0)
    expect(Number.isFinite(telZero.overnightBaseloadKw)).toBe(true)

    // 4. Merging overlapping telemetry repeatedly is idempotent on monthly totals
    const m1 = mergeImportedLoadTelemetry(tel, telZero)
    const m2 = mergeImportedLoadTelemetry(m1, telZero)
    expect(m1.monthlyMeasuredKwh[10]).toBe(m2.monthlyMeasuredKwh[10])
    expect(m1.monthlyMeasuredKwh[2]).toBe(m2.monthlyMeasuredKwh[2])
    expect(m2.measuredMonths[10]).toBe(true)
    expect(m2.measuredMonths[2]).toBe(true)
  })

  it('rejects hostile/corrupt importedLoad telemetry payloads inside parseSessionJson without crashing', () => {
    const baseJson = serializeSession({
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Test',
      elevationM: 1600,
      planes: [],
      activeProviderId: 'xcel-co',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'xcel-retou',
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: new Array(12).fill(800),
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

    const badTelemetryCases: unknown[] = [
      { measuredMonths: new Array(12).fill(false), hourlyLoadKw8760: new Array(8760).fill(1) }, // 0 measured months
      { measuredMonths: new Array(12).fill(true), hourlyLoadKw8760: [1, 2, 3] }, // wrong length
      { measuredMonths: new Array(12).fill(true), hourlyLoadKw8760: new Array(8760).fill(-5) }, // negative values
      { measuredMonths: new Array(12).fill(true), hourlyLoadKw8760: new Array(8760).fill('bad') }, // non-numeric
      'not-an-object',
    ]

    for (const badTel of badTelemetryCases) {
      const obj = JSON.parse(baseJson)
      obj.importedLoad = badTel
      const parsed = parseSessionJson(JSON.stringify(obj))
      expect(parsed).not.toBeNull()
      expect(parsed!.importedLoad).toBeNull()
    }

    // Valid importedLoad with huge spikes & 100 fileNames gets cleanly clamped to <= 500 kW and <= 48 names
    const objClamped = JSON.parse(baseJson)
    objClamped.importedLoad = {
      sourceType: 'unknown-type',
      sourceLabel: 'A'.repeat(200),
      fileNames: Array.from({ length: 80 }, (_, i) => `file-${i}.csv`),
      intervalMinutes: 999,
      readingCount: 100,
      dateRangeStartIso: '2025-01-01',
      dateRangeEndIso: '2025-12-31',
      measuredMonths: new Array(12).fill(true),
      measuredDaysByMonth: new Array(12).fill(99),
      monthlyMeasuredKwh: new Array(12).fill(800),
      hourlyLoadKw8760: new Array(8760).fill(9999),
      dayOfWeekByDay365: new Array(365).fill(99), // invalid dow -> stripped
      weekdayProfileByMonth: new Array(12).fill(null),
      weekendProfileByMonth: new Array(12).fill(null),
      measuredPeakKwByMonth: new Array(12).fill(9999),
      burstRatio15MinByMonth: new Array(12).fill(99),
      burstRatio30MinByMonth: new Array(12).fill(0.2),
      overnightBaseloadKw: 999,
      hasSolarExportsDetected: false,
      clampedExportIntervals: -10,
      exportedKwhDetected: -5,
    }
    const sanitized = parseSessionJson(JSON.stringify(objClamped))
    expect(sanitized?.importedLoad).not.toBeNull()
    expect(sanitized!.importedLoad!.hourlyLoadKw8760[0]).toBe(500)
    expect(sanitized!.importedLoad!.fileNames.length).toBe(48)
    expect(sanitized!.importedLoad!.sourceLabel.length).toBe(80)
    expect(sanitized!.importedLoad!.dayOfWeekByDay365).toBeUndefined()
    expect(sanitized!.importedLoad!.burstRatio15MinByMonth[0]).toBe(2.2)
    expect(sanitized!.importedLoad!.burstRatio30MinByMonth[0]).toBe(1.0)
    expect(sanitized!.importedLoad!.overnightBaseloadKw).toBe(10)
    expect(sanitized!.importedLoad!.clampedExportIntervals).toBe(0)
  })
})

describe('Adversarial Psychrometrics, Home Envelope & Open-Meteo Humidity Fuzzing', () => {
  it('keeps all psychrometric functions finite and bounded across extreme Arctic, desert, and NaN/out-of-range inputs', () => {
    const temps = [-60, -20, 0, 15, 30, 55, 70]
    const rhs = [-50, 0, 1, 50, 100, 200]
    for (const t of temps) {
      for (const rh of rhs) {
        const dp = computeDewPointC(t, rh)
        const inRh = computeIndoorHeatedRhPct(t, rh)
        const acMult = computeCoolingHumidityMultiplier('central-ac', t, rh)
        const swampMult = computeCoolingHumidityMultiplier('swamp-cooler', t, rh)
        const defrostMult = computeHeatPumpDefrostMultiplier(t, rh)
        const humScale = computeHumidifierHumidityScale(t, rh)
        const dehumScale = computeDehumidifierHumidityScale(t, rh)

        for (const val of [dp, inRh, acMult, swampMult, defrostMult, humScale, dehumScale]) {
          expect(Number.isFinite(val), `Non-finite at T=${t}, RH=${rh}`).toBe(true)
        }
        expect(inRh).toBeGreaterThanOrEqual(0)
        expect(inRh).toBeLessThanOrEqual(100)
        expect(acMult).toBeGreaterThan(0)
        expect(swampMult).toBeGreaterThan(0)
        expect(defrostMult).toBeGreaterThanOrEqual(1.0)
        expect(humScale).toBeGreaterThanOrEqual(0)
        expect(dehumScale).toBeGreaterThanOrEqual(0)
      }
    }

    // Extreme homeSizeSqFt and zero HVAC units still produce finite positive monthly totals
    const extremeProfiles: HouseholdProfile[] = [
      { ...DEFAULT_HOUSEHOLD_PROFILE, homeSizeSqFt: 100, householdSize: 1, heatingUnits: 0, coolingUnits: 0 },
      { ...DEFAULT_HOUSEHOLD_PROFILE, homeSizeSqFt: 50000, householdSize: 20, heating: 'electric-resistance', cooling: 'central-ac', homeEnvelope: 'drafty-older' },
      { ...DEFAULT_HOUSEHOLD_PROFILE, homeSizeSqFt: 400, householdSize: 1, heating: 'electric-heat-pump', cooling: 'mini-split', homeEnvelope: 'high-performance' },
    ]
    const extremeClimates: MonthlyClimateData[][] = [
      GENERAL_CLIMATE_DEFAULTS.map((c) => ({ ...c, avgTempC: -40, avgRelativeHumidityPct: 5 })),
      GENERAL_CLIMATE_DEFAULTS.map((c) => ({ ...c, avgTempC: 48, avgRelativeHumidityPct: 98 })),
    ]
    for (const prof of extremeProfiles) {
      for (const clim of extremeClimates) {
        const out = estimateMonthlyUsageFromProfile(prof, clim)
        expect(out.monthlyKwh.every((v) => Number.isFinite(v) && v >= 0)).toBe(true)
        expect(Number.isFinite(out.annualTotalKwh)).toBe(true)
      }
    }
  })

  it('handles missing/all-null relative_humidity_2m and extreme values in Open-Meteo archive builder & preserves 1.000 daily multiplier conservation', () => {
    const daysInYear = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    const times: string[] = []
    const ghi: Array<number | null> = []
    const dni: Array<number | null> = []
    const dhi: Array<number | null> = []
    const temp: Array<number | null> = []
    const rhNulls: Array<number | null> = []
    const wind: Array<number | null> = []
    const snow: Array<number | null> = []
    const depth: Array<number | null> = []

    for (let m = 0; m < 12; m++) {
      for (let d = 1; d <= daysInYear[m]; d++) {
        for (let h = 0; h < 24; h++) {
          times.push(
            `2023-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00`,
          )
          ghi.push(h >= 8 && h <= 16 ? 400 : 0)
          dni.push(h >= 8 && h <= 16 ? 300 : 0)
          dhi.push(h >= 8 && h <= 16 ? 100 : 0)
          temp.push(m === 6 ? 32 : -5)
          rhNulls.push(null)
          wind.push(-5) // hostile negative wind
          snow.push(-2) // hostile negative snow
          depth.push(0)
        }
      }
    }

    const built = buildSiteWeatherFromOpenMeteoArchive({
      lat: 35.0,
      lng: -90.0,
      payload: {
        elevation: 100,
        timezone: 'America/Chicago',
        utc_offset_seconds: -21600,
        hourly: {
          time: times,
          shortwave_radiation: ghi,
          direct_normal_irradiance: dni,
          diffuse_radiation: dhi,
          temperature_2m: temp,
          relative_humidity_2m: rhNulls,
          wind_speed_10m: wind,
          snowfall: snow,
          snow_depth: depth,
        },
      },
    })
    expect(built.siteWeather.hourlyWindMs.every((w) => w >= 0)).toBe(true)
    expect(built.siteWeather.hourlySnowfallCm.every((s) => s >= 0)).toBe(true)
    // All-null RH should not attach bogus RH arrays
    expect(built.siteWeather.hourlyRelativeHumidityPct).toBeUndefined()

    // Inject hostile out-of-range RH into SiteWeatherProfile and verify strict monthly 1.000 conservation
    const hostileWeather = {
      ...built.siteWeather,
      dailyMeanRelativeHumidityPct: Float32Array.from({ length: 365 }, (_, d) =>
        d % 3 === 0 ? -20 : d % 3 === 1 ? 180 : Number.NaN,
      ),
    }
    const mults = buildWeatherCoupledDailyLoadMultipliers(
      {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        cooling: 'central-ac',
        heating: 'electric-heat-pump',
        wholeHouseHumidifier: 'steam',
        hasWholeHouseDehumidifier: true,
      },
      hostileWeather,
    )
    for (let m = 0; m < 12; m++) {
      const start = MONTH_START_DAY_INDEX[m]
      let sum = 0
      for (let d = 0; d < daysInYear[m]; d++) {
        const v = mults[start + d]
        expect(Number.isFinite(v)).toBe(true)
        expect(v).toBeGreaterThan(0)
        sum += v
      }
      expect(sum / daysInYear[m]).toBeCloseTo(1.0, 4)
    }
  })
})

describe('Adversarial Concave Roof Packing, Glossary, Geo-Matching & Reserve/VPP Bounds', () => {
  it('packs panels strictly inside concave L-shaped roofs and stays invariant to CW vs CCW vertex winding', () => {
    const lat = 39.74
    const lng = -104.99
    const mLat = 1 / 111320
    const mLng = 1 / (111320 * Math.cos((lat * Math.PI) / 180))
    const toLL = (x: number, y: number): LatLng => ({ lat: lat + y * mLat, lng: lng + x * mLng })

    // Concave L-shape (18m × 14m outer box with 10m × 8m upper-right cutout notch!)
    const lShapeCCW: LatLng[] = [
      toLL(0, 0),
      toLL(18, 0),
      toLL(18, 6),
      toLL(8, 6),
      toLL(8, 14),
      toLL(0, 14),
    ]
    const lShapeCW = [...lShapeCCW].reverse()

    expect(computePolygonAreaM2(lShapeCCW)).toBeCloseTo(18 * 6 + 8 * 8, 1) // 108 + 64 = 172 m²
    expect(computePolygonAreaM2(lShapeCW)).toBeCloseTo(computePolygonAreaM2(lShapeCCW), 3)

    const planeCCW: RoofPlane = {
      id: 'concave-ccw',
      name: 'Concave L CCW',
      points: lShapeCCW,
      tiltDeg: 20,
      azimuthDeg: 180,
      setbackM: 0.45,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      color: '#C45514',
      enabled: true,
    }
    const planeCW: RoofPlane = { ...planeCCW, id: 'concave-cw', points: lShapeCW }

    const packedCCW = packPanelsOnRoofPlane(planeCCW, SOLAR_PANEL_PRESETS[0], 600)
    const packedCW = packPanelsOnRoofPlane(planeCW, SOLAR_PANEL_PRESETS[0], 600)

    expect(packedCCW.panels.length).toBeGreaterThan(20)
    expect(packedCW.panels.length).toBe(packedCCW.panels.length)

    // Every corner of every packed panel MUST lie strictly inside the L-polygon (never inside the cutout notch x>8, y>6!)
    const origin = lShapeCCW[0]
    const poly2D = lShapeCCW.map((p) => latLngToMeters(p, origin))
    for (const panel of packedCCW.panels) {
      for (const corner of panel.corners) {
        const pt2D = latLngToMeters(corner, origin)
        expect(
          pointInPolygon2D(pt2D.x, pt2D.y, poly2D),
          `Panel corner (${pt2D.x.toFixed(2)}, ${pt2D.y.toFixed(2)}) escaped concave L-roof!`,
        ).toBe(true)
      }
    }

    // Duplicate consecutive vertices must not break area or packing
    const withDupVerts: RoofPlane = {
      ...planeCCW,
      points: [lShapeCCW[0], lShapeCCW[0], ...lShapeCCW.slice(1)],
    }
    expect(computePolygonAreaM2(withDupVerts.points)).toBeCloseTo(172, 1)
    expect(packPanelsOnRoofPlane(withDupVerts, SOLAR_PANEL_PRESETS[0], 600).panels.length).toBe(
      packedCCW.panels.length,
    )
  })

  it('validates glossary completeness, geo-matcher boundary coordinates, and VPP/backup-reserve bounds', () => {
    // 1. Glossary integrity including newly added battery realism terms
    const ids = Object.keys(GLOSSARY)
    expect(ids.length).toBeGreaterThan(20)
    expect(GLOSSARY['lra']).toBeDefined()
    expect(GLOSSARY['parasitic-draw']).toBeDefined()
    expect(GLOSSARY['thermal-derating']).toBeDefined()
    for (const [, entry] of Object.entries(GLOSSARY)) {
      expect(entry.title.trim().length).toBeGreaterThan(2)
      expect(entry.definition.trim().length).toBeGreaterThan(25)
    }

    // 2. Geo-matcher & state extractor adversarial inputs
    const extremeCoords: LatLng[] = [
      { lat: 90, lng: 0 },
      { lat: -90, lng: 0 },
      { lat: 21.31, lng: 179.99 },
      { lat: 21.31, lng: -179.99 },
      { lat: 51.5, lng: -0.12 }, // London
      { lat: 35.68, lng: 139.69 }, // Tokyo
    ]
    for (const loc of extremeCoords) {
      const matched = findNearestUtilityProvider(loc, ALL_US_UTILITY_PROVIDERS, '')
      expect(matched).not.toBeNull()
      expect(matched!.ratePlans.length).toBeGreaterThan(0)
    }
    expect(extractUsStateCodeFromAddress('Washington, DC 20001')).toBe('DC')
    expect(extractUsStateCodeFromAddress('Seattle, WA 98101')).toBe('WA')
    expect(extractUsStateCodeFromAddress('100 Oak La')).toBeUndefined()
    expect(extractUsStateCodeFromAddress('')).toBeUndefined()

    // 3. resolveBatteryBackupReserve adversarial inputs (0 capacity, 0 usage, negative targets)
    const zeroCapRes = resolveBatteryBackupReserve({
      householdProfile: {
        ...DEFAULT_HOUSEHOLD_PROFILE,
        wantsBatteryBackup: true,
        batteryBackupMode: 'hours',
        batteryBackupHours: -10,
      },
      monthlyUsageKwh: new Array(12).fill(0),
      totalBatteryCapacityKwh: 0,
    })
    expect(Number.isFinite(zeroCapRes.effectiveReservePct)).toBe(true)
    expect(zeroCapRes.effectiveReservePct).toBeGreaterThanOrEqual(0)
    expect(zeroCapRes.effectiveReservePct).toBeLessThanOrEqual(80)

    // 4. VPP credit MUST NOT apply in off-grid mode or when batteryUnits === 0
    const plane: RoofPlane = {
      id: 'vpp-plane',
      name: 'South',
      points: [
        { lat: 39.74, lng: -104.99 },
        { lat: 39.74, lng: -104.9898 },
        { lat: 39.7401, lng: -104.9898 },
        { lat: 39.7401, lng: -104.99 },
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
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    const prov = ALL_US_UTILITY_PROVIDERS.find((p) => p.id === 'xcel-co')!
    const offGridNoVpp = computeSystemRecommendation({
      provider: prov,
      currentRatePlanId: prov.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: new Array(12).fill(800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 0,
      annualBatteryVppCreditUsd: 0,
      gridMode: 'off-grid',
    })
    const offGridHugeVpp = computeSystemRecommendation({
      provider: prov,
      currentRatePlanId: prov.ratePlans[0].id,
      rankedPlanes: ranked,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: new Array(12).fill(800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      taxCreditPct: 0,
      annualBatteryVppCreditUsd: 2500,
      gridMode: 'off-grid',
    })
    expect(offGridHugeVpp.annualSavingsVsCurrentUsd).toBe(offGridNoVpp.annualSavingsVsCurrentUsd)
    expect(offGridHugeVpp.twentyFiveYearNetSavingsUsd).toBe(offGridNoVpp.twentyFiveYearNetSavingsUsd)
  })
})
