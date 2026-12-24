import { describe, expect, it } from 'vitest'
import { DAYS_IN_MONTH, HOURS_PER_YEAR } from '../../config/constants'
import { GENERAL_CLIMATE_DEFAULTS, MONTH_START_DAY_INDEX } from '../../data/climate'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../../data/equipment'
import { makeStandardPlan, makeTouPlan } from '../../data/utilities/planBuilders'
import type {
  CsvColumnMapping,
  ImportedLoadTelemetry,
  RoofPlane,
  SiteWeatherProfile,
  UtilityProvider,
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
import { analyzeRoofPlanes } from '../geometry'
import {
  DEFAULT_HOUSEHOLD_PROFILE,
  estimateEssentialBackupLoadKw,
  resolveBatteryBackupReserve,
  resolveEffectiveLoadData,
} from '../loadProfile'
import { computeSystemRecommendation } from '../recommender'
import { evaluateRatePlan } from '../simulation'

// ============================================================================
// Synthetic Test Fixtures (100% synthetic, zero personal data)
// ============================================================================

function makeSyntheticSiteWeather(): SiteWeatherProfile {
  const hourlyGhiWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyDniWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyDhiWm2 = new Float32Array(HOURS_PER_YEAR)
  const hourlyTempC = new Float32Array(HOURS_PER_YEAR).fill(15)
  const hourlyWindMs = new Float32Array(HOURS_PER_YEAR).fill(2.5)
  const hourlySnowfallCm = new Float32Array(HOURS_PER_YEAR)
  const hourlySnowDepthCm = new Float32Array(HOURS_PER_YEAR)
  const dailyMeanTempC = new Float32Array(365)
  const dailyMaxTempC = new Float32Array(365)

  for (let d = 0; d < 365; d++) {
    const temp = 12 + 10 * Math.sin(((d - 90) / 365) * 2 * Math.PI)
    dailyMeanTempC[d] = temp
    dailyMaxTempC[d] = temp + 6
    for (let h = 0; h < 24; h++) {
      const idx = d * 24 + h
      if (h >= 7 && h <= 17) {
        const bell = Math.sin(((h - 6) / 12) * Math.PI)
        hourlyGhiWm2[idx] = Math.round(720 * bell)
        hourlyDniWm2[idx] = Math.round(620 * bell)
        hourlyDhiWm2[idx] = Math.round(110 * bell)
      }
      hourlyTempC[idx] = temp
    }
  }

  return {
    yearsAnalyzed: 3,
    tmySourceYears: new Array<number>(12).fill(2024),
    timezone: 'America/Denver',
    hourlyGhiWm2,
    hourlyDniWm2,
    hourlyDhiWm2,
    hourlyTempC,
    hourlyWindMs,
    hourlySnowfallCm,
    hourlySnowDepthCm,
    dailyMeanTempC,
    dailyMaxTempC,
    baselineCloudCoverPct: new Array<number>(12).fill(20),
    annualSnowfallCm: 0,
    annualAvgWindMs: 2.5,
  }
}

function makeSampleRoofPlane(): RoofPlane {
  return {
    id: 'test-south-plane',
    name: 'Test South Plane',
    points: [
      { lat: 39.7392, lng: -104.9903 },
      { lat: 39.7392, lng: -104.99015 },
      { lat: 39.73928, lng: -104.99015 },
      { lat: 39.73928, lng: -104.9903 },
    ],
    tiltDeg: 25,
    azimuthDeg: 180,
    setbackM: 0.5,
    shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
    color: '#C45514',
    enabled: true,
  }
}

/**
 * Generates a synthetic ESPI Atom XML feed for a set of calendar months at 15-min or 60-min intervals.
 */
function buildSyntheticGreenButtonXml(opts: {
  year: number
  months: number[] // 0..11
  intervalSeconds: number // 900 or 3600
  tzOffsetSeconds: number // e.g. -21600 (-6h)
  uom?: number // 72 = Wh, 38 = W
  powerOfTenMultiplier?: number
  kwhPerHourFn: (month: number, day: number, hour: number, subIndex: number) => number
  includeReceivedChannel?: boolean
  includeGasChannel?: boolean
}): string {
  const {
    year,
    months,
    intervalSeconds,
    tzOffsetSeconds,
    uom = 72,
    powerOfTenMultiplier = 0,
    kwhPerHourFn,
    includeReceivedChannel = false,
    includeGasChannel = false,
  } = opts

  const stepsPerHour = Math.round(3600 / intervalSeconds)
  const scaleMult = Math.pow(10, powerOfTenMultiplier)
  const readingsXml: string[] = []
  const receivedReadingsXml: string[] = []
  const gasReadingsXml: string[] = []

  for (const m of months) {
    const days = DAYS_IN_MONTH[m]
    for (let day = 1; day <= days; day++) {
      for (let h = 0; h < 24; h++) {
        for (let s = 0; s < stepsPerHour; s++) {
          // Local civil time -> UTC epoch = Date.UTC(local) - tzOffsetSeconds*1000
          const localMs = Date.UTC(year, m, day, h, s * (intervalSeconds / 60), 0)
          const startEpoch = Math.floor(localMs / 1000) - tzOffsetSeconds
          const kw = kwhPerHourFn(m, day, h, s)
          // For uom=72 (Wh): value * 10^mult = Wh -> kWh * 1000
          // For uom=38 (W): value * 10^mult = W -> kW * 1000
          const energyWh = kw * (intervalSeconds / 3600) * 1000
          const powerW = kw * 1000
          const rawVal = Math.round((uom === 38 ? powerW : energyWh) / scaleMult)

          readingsXml.push(
            `<espi:IntervalReading><espi:timePeriod><espi:duration>${intervalSeconds}</espi:duration><espi:start>${startEpoch}</espi:start></espi:timePeriod><espi:value>${rawVal}</espi:value></espi:IntervalReading>`,
          )
          if (includeReceivedChannel && h >= 11 && h <= 14) {
            receivedReadingsXml.push(
              `<espi:IntervalReading><espi:timePeriod><espi:duration>${intervalSeconds}</espi:duration><espi:start>${startEpoch}</espi:start></espi:timePeriod><espi:value>${Math.round(500 / scaleMult)}</espi:value></espi:IntervalReading>`,
            )
          }
          if (includeGasChannel && h === 6 && s === 0) {
            gasReadingsXml.push(
              `<espi:IntervalReading><espi:timePeriod><espi:duration>3600</espi:duration><espi:start>${startEpoch}</espi:start></espi:timePeriod><espi:value>5000</espi:value></espi:IntervalReading>`,
            )
          }
        }
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:espi="http://naesb.org/espi">
  <entry>
    <link rel="self" href="/LocalTimeParameters/1"/>
    <content>
      <espi:LocalTimeParameters>
        <espi:tzOffset>${tzOffsetSeconds}</espi:tzOffset>
      </espi:LocalTimeParameters>
    </content>
  </entry>
  <entry>
    <link rel="self" href="/ReadingType/1"/>
    <content>
      <espi:ReadingType>
        <espi:commodity>1</espi:commodity>
        <espi:flowDirection>1</espi:flowDirection>
        <espi:powerOfTenMultiplier>${powerOfTenMultiplier}</espi:powerOfTenMultiplier>
        <espi:uom>${uom}</espi:uom>
      </espi:ReadingType>
    </content>
  </entry>
  <entry>
    <link rel="self" href="/MeterReading/1"/>
    <link rel="related" href="/ReadingType/1"/>
    <link rel="related" href="/MeterReading/1/IntervalBlock"/>
    <content><espi:MeterReading/></content>
  </entry>
  <entry>
    <link rel="up" href="/MeterReading/1/IntervalBlock"/>
    <content>
      <espi:IntervalBlock>
        ${readingsXml.join('\n')}
      </espi:IntervalBlock>
    </content>
  </entry>
  ${
    includeReceivedChannel
      ? `
  <entry>
    <link rel="self" href="/ReadingType/2"/>
    <content>
      <espi:ReadingType>
        <espi:commodity>1</espi:commodity>
        <espi:flowDirection>19</espi:flowDirection>
        <espi:powerOfTenMultiplier>${powerOfTenMultiplier}</espi:powerOfTenMultiplier>
        <espi:uom>72</espi:uom>
      </espi:ReadingType>
    </content>
  </entry>
  <entry>
    <link rel="self" href="/MeterReading/2"/>
    <link rel="related" href="/ReadingType/2"/>
    <link rel="related" href="/MeterReading/2/IntervalBlock"/>
    <content><espi:MeterReading/></content>
  </entry>
  <entry>
    <link rel="up" href="/MeterReading/2/IntervalBlock"/>
    <content>
      <espi:IntervalBlock>
        ${receivedReadingsXml.join('\n')}
      </espi:IntervalBlock>
    </content>
  </entry>`
      : ''
  }
  ${
    includeGasChannel
      ? `
  <entry>
    <link rel="self" href="/ReadingType/3"/>
    <content>
      <espi:ReadingType>
        <espi:commodity>7</espi:commodity>
        <espi:flowDirection>1</espi:flowDirection>
        <espi:powerOfTenMultiplier>0</espi:powerOfTenMultiplier>
        <espi:uom>169</espi:uom>
      </espi:ReadingType>
    </content>
  </entry>
  <entry>
    <link rel="self" href="/MeterReading/3"/>
    <link rel="related" href="/ReadingType/3"/>
    <link rel="related" href="/MeterReading/3/IntervalBlock"/>
    <content><espi:MeterReading/></content>
  </entry>
  <entry>
    <link rel="up" href="/MeterReading/3/IntervalBlock"/>
    <content>
      <espi:IntervalBlock>
        ${gasReadingsXml.join('\n')}
      </espi:IntervalBlock>
    </content>
  </entry>`
      : ''
  }
</feed>`
}

/**
 * Generates a synthetic 12-month or partial-month `ImportedLoadTelemetry` via the real CSV pipeline.
 */
function buildSyntheticTelemetryViaCsv(opts: {
  year?: number
  months: number[]
  intervalMinutes?: number
  loadKwFn: (month: number, day: number, hour: number, minute: number, dow: number) => number
}): ImportedLoadTelemetry {
  const year = opts.year ?? 2025
  const intervalMin = opts.intervalMinutes ?? 60
  const lines = ['Date time,Home (kW),Solar (kW),Powerwall (kW),Grid (kW)']

  for (const m of opts.months) {
    const days = DAYS_IN_MONTH[m]
    for (let day = 1; day <= days; day++) {
      const dow = new Date(Date.UTC(year, m, day)).getUTCDay()
      for (let h = 0; h < 24; h++) {
        for (let min = 0; min < 60; min += intervalMin) {
          const loadKw = opts.loadKwFn(m, day, h, min, dow)
          const ts = `${year}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:00-06:00`
          lines.push(`${ts},${loadKw.toFixed(3)},0.000,0.000,${loadKw.toFixed(3)}`)
        }
      }
    }
  }

  const parsed = parseIntervalCsv(lines.join('\n'), 'synthetic-home-load.csv')
  expect(parsed.status).toBe('ok')
  return aggregateParsedFiles([parsed as ParsedFileResult])
}

// ============================================================================
// 1. Green Button ESPI Atom XML Parser Tests
// ============================================================================

describe('Green Button ESPI Atom XML Parsing', () => {
  it('parses 15-min ESPI Wh XML with tzOffset, powerOfTenMultiplier, and computes exact sub-hourly burst ratios', () => {
    // January 2025: 15-min intervals where hour 18 has a 6.0 kW burst in sub-interval 0 and 1.0 kW in sub-intervals 1..3
    // Hourly average in hour 18 = (6 + 1 + 1 + 1) / 4 = 2.25 kW; 15-min peak = 6.0 kW; ratio = 6/2.25 = 2.667 -> clamped to 2.2
    // All other hours steady 1.0 kW (except 1–5 AM overnight baseload 0.4 kW).
    const xml = buildSyntheticGreenButtonXml({
      year: 2025,
      months: [0],
      intervalSeconds: 900,
      tzOffsetSeconds: -21600,
      uom: 72,
      powerOfTenMultiplier: 0,
      kwhPerHourFn: (_m, _d, h, s) => {
        if (h >= 1 && h <= 5) return 0.4
        if (h === 18) return s === 0 ? 6.0 : 1.0
        return 1.0
      },
    })

    const outcome = parseIntervalFile(xml, 'utility-green-button.xml')
    expect(outcome.status).toBe('ok')
    const ok = outcome as ParsedFileResult
    expect(ok.sourceType).toBe('green-button-xml')
    expect(ok.hasSolarExportsDetected).toBe(false)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.intervalMinutes).toBe(15)
    expect(telemetry.measuredMonths[0]).toBe(true)
    expect(telemetry.measuredMonths[1]).toBe(false)
    expect(telemetry.measuredDaysByMonth[0]).toBe(31)

    // Expected daily kWh: 5 hrs * 0.4 + 1 hr * 2.25 + 18 hrs * 1.0 = 2.0 + 2.25 + 18.0 = 22.25 kWh/day
    // 31 days * 22.25 = 689.75 -> rounds to 690 kWh
    expect(telemetry.monthlyMeasuredKwh[0]).toBe(690)
    // Verify local-time alignment via tzOffset (-6h): hour 18 must hold 2.25 kW, hour 2 must hold 0.4 kW!
    expect(telemetry.weekdayProfileByMonth[0]?.[18]).toBeCloseTo(2.25, 2)
    expect(telemetry.weekdayProfileByMonth[0]?.[2]).toBeCloseTo(0.4, 2)
    expect(telemetry.overnightBaseloadKw).toBeCloseTo(0.4, 2)
    expect(telemetry.measuredPeakKwByMonth[0]).toBeCloseTo(6.0, 2)
    // Burst ratio across top 15% hours includes hour 18 (ratio 2.67) + 1.0 hours -> strictly > 1.35
    expect(telemetry.burstRatio15MinByMonth[0]).toBeGreaterThan(1.35)
    expect(telemetry.burstRatio15MinByMonth[0]).toBeLessThanOrEqual(2.2)
  })

  it('handles ESPI power readings (uom=38 Watts), powerOfTenMultiplier=-3, skips gas channels, and flags flowDirection=19 exports', () => {
    const xml = buildSyntheticGreenButtonXml({
      year: 2025,
      months: [5], // June (30 days)
      intervalSeconds: 3600,
      tzOffsetSeconds: -18000,
      uom: 38, // Watts
      powerOfTenMultiplier: -1, // tenths of a Watt -> rawVal = W * 10
      kwhPerHourFn: () => 2.0, // 2.0 kW = 48 kWh/day * 30 = 1,440 kWh
      includeReceivedChannel: true,
      includeGasChannel: true,
    })

    const outcome = parseGreenButtonXml(xml, 'multi-channel.xml')
    expect(outcome.status).toBe('ok')
    const ok = outcome as ParsedFileResult
    expect(ok.hasSolarExportsDetected).toBe(true)
    expect(ok.extraExportedKwh).toBeGreaterThan(0)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.measuredMonths[5]).toBe(true)
    // Gas channel (commodity=7) and Received channel (flowDirection=19) must NOT inflate electric consumption!
    expect(telemetry.monthlyMeasuredKwh[5]).toBe(1440)
    expect(telemetry.hasSolarExportsDetected).toBe(true)
    expect(telemetry.exportedKwhDetected).toBeGreaterThan(50)
  })

  it('returns an error cleanly for empty or malformed XML files', () => {
    const bad = parseGreenButtonXml('<feed><entry></entry></feed>', 'empty.xml')
    expect(bad.status).toBe('error')
  })
})

// ============================================================================
// 2. Utility Interval CSV & Inverter Gross Home Load CSV Parser Tests
// ============================================================================

describe('Utility & Inverter Interval CSV Auto-Detection and Fallback Mapping', () => {
  it('parses PG&E-style utility CSV with preamble rows, separate Date/Start Time, and filters out Natural gas rows', () => {
    const lines = [
      'Name,Test Homeowner',
      'Address,123 Main St',
      'Account Number,0000000000',
      'Service,123456',
      '',
      'TYPE,DATE,START TIME,END TIME,USAGE,UNITS,COST,NOTES',
    ]

    for (let day = 1; day <= 20; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0')
        const nextHh = String((h + 1) % 24).padStart(2, '0')
        lines.push(`Electric usage,2025-04-${dd},${hh}:00,${nextHh}:00,1.50,kWh,$0.30,`)
      }
      // Inject Natural gas row that must be ignored
      lines.push(`Natural gas usage,2025-04-${dd},00:00,23:59,4.20,therms,$6.50,`)
    }

    const res = parseIntervalFile('\uFEFF' + lines.join('\n'), 'pge-export.csv')
    expect(res.status).toBe('ok')
    const ok = res as ParsedFileResult
    expect(ok.sourceType).toBe('utility-csv')
    expect(ok.readings.length).toBe(20 * 24)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.measuredMonths[3]).toBe(true) // April (20 >= 14 days)
    expect(telemetry.measuredDaysByMonth[3]).toBe(20)
    // 1.5 kW * 24h * 30 days = 1,080 kWh (missing 10 days cleanly filled by measured profile)
    expect(telemetry.monthlyMeasuredKwh[3]).toBe(1080)
  })

  it('auto-detects Tesla Powerwall Home (kW) gross load CSV and does not warn on negative Grid (kW) exports', () => {
    const lines = ['Date time,Home (kW),Solar (kW),Powerwall (kW),Grid (kW)']
    for (let day = 1; day <= 15; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0')
        for (let min = 0; min < 60; min += 5) {
          const mm = String(min).padStart(2, '0')
          const homeKw = h >= 17 && h <= 20 ? 2.5 : 0.8
          const solarKw = h >= 9 && h <= 15 ? 4.5 : 0.0
          const gridKw = homeKw - solarKw // Negative midday grid export!
          lines.push(
            `2025-07-${dd}T${hh}:${mm}:00-06:00,${homeKw.toFixed(3)},${solarKw.toFixed(3)},0.000,${gridKw.toFixed(3)}`,
          )
        }
      }
    }

    const res = parseIntervalCsv(lines.join('\n'), 'powerwall-data-07-2025.csv')
    expect(res.status).toBe('ok')
    const ok = res as ParsedFileResult
    expect(ok.sourceType).toBe('inverter-csv')
    expect(ok.sourceLabel).toBe('Tesla Powerwall Home Load CSV')
    expect(ok.hasSolarExportsDetected).toBe(false)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.intervalMinutes).toBe(5)
    expect(telemetry.measuredMonths[6]).toBe(true) // July
    expect(telemetry.hasSolarExportsDetected).toBe(false)
    // Daily kWh = 4 hrs * 2.5 + 20 hrs * 0.8 = 10 + 16 = 26 kWh/day * 31 days = 806 kWh
    expect(telemetry.monthlyMeasuredKwh[6]).toBe(806)
    expect(telemetry.weekdayProfileByMonth[6]?.[18]).toBeCloseTo(2.5, 2)
    expect(telemetry.weekdayProfileByMonth[6]?.[3]).toBeCloseTo(0.8, 2)
  })

  it('auto-detects Enphase Energy Consumed (Wh) CSV and converts Wh to kWh accurately', () => {
    const lines = [
      'Date/Time,Energy Produced (Wh),Energy Consumed (Wh),Exported to Grid (Wh),Imported from Grid (Wh)',
    ]
    for (let day = 1; day <= 16; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0')
        for (const min of ['00', '15', '30', '45']) {
          lines.push(`08/${dd}/2025 ${hh}:${min},1200,250,950,0`)
        }
      }
    }

    const res = parseIntervalCsv(lines.join('\n'), 'enphase-august.csv')
    expect(res.status).toBe('ok')
    const ok = res as ParsedFileResult
    expect(ok.sourceType).toBe('inverter-csv')
    expect(ok.sourceLabel).toBe('Enphase Consumption CSV')
    expect(ok.hasSolarExportsDetected).toBe(false)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.intervalMinutes).toBe(15)
    expect(telemetry.measuredMonths[7]).toBe(true) // August
    // 250 Wh per 15 min = 1.0 kW -> 24 kWh/day * 31 = 744 kWh
    expect(telemetry.monthlyMeasuredKwh[7]).toBe(744)
  })

  it('detects and clamps negative utility net-metered readings plus explicit Export/Received columns', () => {
    const lines = ['Timestamp,Delivered (kWh),Received (kWh)']
    for (let day = 1; day <= 15; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0')
        const delivered = h >= 10 && h <= 14 ? -0.5 : 1.0
        const received = h >= 10 && h <= 14 ? 1.2 : 0.0
        lines.push(`2025-05-${dd} ${hh}:00,${delivered},${received}`)
      }
    }

    const res = parseIntervalCsv(lines.join('\n'), 'net-metered-utility.csv')
    expect(res.status).toBe('ok')
    const ok = res as ParsedFileResult
    expect(ok.hasSolarExportsDetected).toBe(true)

    const telemetry = aggregateParsedFiles([ok])
    expect(telemetry.hasSolarExportsDetected).toBe(true)
    expect(telemetry.clampedExportIntervals).toBe(15 * 5)
    expect(telemetry.exportedKwhDetected).toBeGreaterThan(100)
    // Clamped 5 midday hours to 0, 19 hours at 1.0 kW = 19 kWh/day * 31 = 589 kWh
    expect(telemetry.monthlyMeasuredKwh[4]).toBe(589)
  })

  it('returns needs-mapping for unrecognized CSV headers and parses cleanly with custom CsvColumnMapping', () => {
    const lines = ['Stamp,FooVal,BarNotes']
    for (let day = 1; day <= 16; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 0; h < 24; h++) {
        const hh = String(h).padStart(2, '0')
        lines.push(`2025-09-${dd} ${hh}:00,1250,ok`)
      }
    }
    const rawCsv = lines.join('\n')

    const initial = parseIntervalCsv(rawCsv, 'mystery.csv')
    expect(initial.status).toBe('needs-mapping')
    if (initial.status !== 'needs-mapping') return
    expect(initial.headers).toEqual(['Stamp', 'FooVal', 'BarNotes'])
    expect(initial.previewRows.length).toBe(3)

    const mapping: CsvColumnMapping = {
      dateColumnIndex: 0,
      timeColumnIndex: null,
      valueColumnIndex: 1,
      units: 'wh',
      headerRowIndex: 0,
    }
    const mapped = parseIntervalCsv(rawCsv, 'mystery.csv', mapping)
    expect(mapped.status).toBe('ok')
    const telemetry = aggregateParsedFiles([mapped as ParsedFileResult])
    expect(telemetry.sourceType).toBe('custom-csv')
    expect(telemetry.measuredMonths[8]).toBe(true) // Sep: 1.25 kWh * 24 * 30 = 900 kWh
    expect(telemetry.monthlyMeasuredKwh[8]).toBe(900)
  })
})

// ============================================================================
// 3. Deduplication, Leap Day, Multi-File Merging & Day-of-Week Preservation
// ============================================================================

describe('Multi-File Deduplication, Leap Year Handling, and Incremental Merging', () => {
  it('deduplicates overlapping timestamps, skips Feb 29 cleanly, enforces >=14 day threshold, and merges incrementally', () => {
    // Leap year 2024 Feb (29 days) + partial Mar (only 10 days -> must NOT be marked measured)
    const linesA = ['Date time,Home (kW),Solar (kW),Grid (kW)']
    for (let day = 1; day <= 29; day++) {
      for (let h = 0; h < 24; h++) {
        linesA.push(
          `2024-02-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-06:00,1.0,0,1.0`,
        )
      }
    }
    for (let day = 1; day <= 10; day++) {
      for (let h = 0; h < 24; h++) {
        linesA.push(
          `2024-03-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00-06:00,1.0,0,1.0`,
        )
      }
    }

    const parsedA = parseIntervalCsv(linesA.join('\n'), 'feb-and-partial-mar.csv')
    expect(parsedA.status).toBe('ok')
    // Pass duplicate copy of parsedA to verify deduplication never double-counts!
    const telA = aggregateParsedFiles([parsedA as ParsedFileResult, parsedA as ParsedFileResult])
    expect(telA.hourlyLoadKw8760).toHaveLength(HOURS_PER_YEAR)
    expect(telA.measuredMonths[1]).toBe(true) // Feb (28 non-leap days)
    expect(telA.monthlyMeasuredKwh[1]).toBe(28 * 24) // Exactly 672 kWh (not 2x, not 29 days)
    expect(telA.measuredMonths[2]).toBe(false) // Mar only had 10 days < 14

    // Merge a second file covering March (full 31 days at 2.0 kW)
    const telMar = buildSyntheticTelemetryViaCsv({
      year: 2024,
      months: [2],
      loadKwFn: () => 2.0,
    })
    const merged = mergeImportedLoadTelemetry(telA, telMar)
    expect(merged.measuredMonths[1]).toBe(true)
    expect(merged.measuredMonths[2]).toBe(true)
    expect(merged.monthlyMeasuredKwh[1]).toBe(672)
    expect(merged.monthlyMeasuredKwh[2]).toBe(31 * 48)
    expect(merged.fileNames).toContain('feb-and-partial-mar.csv')
    expect(merged.fileNames).toContain('synthetic-home-load.csv')
    // Verify real 2024-02-01 (Thursday = 4) and 2024-03-01 (Friday = 5) day-of-week preserved
    expect(merged.dayOfWeekByDay365?.[MONTH_START_DAY_INDEX[1]]).toBe(4)
    expect(merged.dayOfWeekByDay365?.[MONTH_START_DAY_INDEX[2]]).toBe(5)
  })
})

// ============================================================================
// 4. Partial-Year Extrapolation, Overrides & Outage Backup Calibration
// ============================================================================

describe('Effective Load Resolution & Outage Backup Calibration', () => {
  it('scales partial-year missing months using Step 01 seasonal ratio, respects Step 04 overrides on missing months, and locks measured months', () => {
    // Import only summer/fall (Jul–Dec) at 2.0 kW constant (~1,440–1,488 kWh/mo)
    const partialTel = buildSyntheticTelemetryViaCsv({
      months: [6, 7, 8, 9, 10, 11],
      loadKwFn: () => 2.0,
    })

    const gasProfile = { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'gas-propane' as const }
    const hpProfile = { ...DEFAULT_HOUSEHOLD_PROFILE, heating: 'electric-heat-pump' as const }

    const resGas = resolveEffectiveLoadData({
      householdProfile: gasProfile,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: partialTel,
    })
    expect(resGas.isPartialYearImported).toBe(true)
    expect(resGas.isFullYearImported).toBe(false)
    expect(resGas.measuredMonthCount).toBe(6)
    expect(resGas.extrapolationScale).toBeGreaterThan(1.0)
    expect(resGas.extrapolationScale).toBeLessThanOrEqual(3.0)
    expect(resGas.monthlySourceByMonth[0]).toBe('extrapolated')
    expect(resGas.monthlySourceByMonth[6]).toBe('imported')
    expect(resGas.monthlyUsageKwh[6]).toBe(31 * 48)

    // Switching Step 01 to electric heat pump increases extrapolated winter (Jan) load relative to summer
    const resHp = resolveEffectiveLoadData({
      householdProfile: hpProfile,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: partialTel,
    })
    expect(resHp.monthlyUsageKwh[0]).toBeGreaterThan(resGas.monthlyUsageKwh[0])
    // Measured July stays strictly locked regardless of Step 01 heating toggle
    expect(resHp.monthlyUsageKwh[6]).toBe(resGas.monthlyUsageKwh[6])

    // Manual override on unmeasured Jan applies, while override on measured Jul is ignored
    const overrides = new Array<number | null>(12).fill(null)
    overrides[0] = 1750
    overrides[6] = 9999
    const resOverride = resolveEffectiveLoadData({
      householdProfile: gasProfile,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: partialTel,
      customMonthlyOverridesByMonth: overrides,
    })
    expect(resOverride.monthlyUsageKwh[0]).toBe(1750)
    expect(resOverride.monthlySourceByMonth[0]).toBe('manual')
    expect(resOverride.monthlyUsageKwh[6]).toBe(31 * 48) // Still locked!
    expect(resOverride.monthlySourceByMonth[6]).toBe('imported')
  })

  it('calibrates outage backup essential load from measured overnight baseload on full-year imports (independent of hidden Step 01 appliances)', () => {
    const fullYearTel = buildSyntheticTelemetryViaCsv({
      months: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      loadKwFn: (_m, _d, h) => (h >= 1 && h <= 5 ? 0.55 : h >= 17 && h <= 20 ? 2.4 : 1.1),
    })

    const minimalProfile = {
      ...DEFAULT_HOUSEHOLD_PROFILE,
      wantsBatteryBackup: true,
      batteryBackupMode: 'hours' as const,
      batteryBackupHours: 10,
      hasHotTubOrSpa: false,
      hasSauna: false,
      evCount: 0,
    }
    const heavyApplianceProfile = {
      ...minimalProfile,
      hasHotTubOrSpa: true,
      hasSauna: true,
      evCount: 2,
    }

    const resolvedFull = resolveEffectiveLoadData({
      householdProfile: minimalProfile,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: fullYearTel,
    })
    expect(resolvedFull.isFullYearImported).toBe(true)

    const kwMinimal = estimateEssentialBackupLoadKw(
      minimalProfile,
      resolvedFull.monthlyUsageKwh,
      fullYearTel,
    )
    const kwHeavy = estimateEssentialBackupLoadKw(
      heavyApplianceProfile,
      resolvedFull.monthlyUsageKwh,
      fullYearTel,
    )

    // Full-year imported calibration must be identical regardless of hidden Step 01 luxury checkboxes!
    expect(kwMinimal).toBe(kwHeavy)
    expect(kwMinimal).toBeGreaterThanOrEqual(0.55)
    expect(kwMinimal).toBeLessThan(1.3)

    const reserve = resolveBatteryBackupReserve({
      householdProfile: minimalProfile,
      monthlyUsageKwh: resolvedFull.monthlyUsageKwh,
      totalBatteryCapacityKwh: 13.5,
      importedLoad: fullYearTel,
    })
    expect(reserve.enabled).toBe(true)
    expect(reserve.essentialLoadKw).toBe(kwMinimal)
    expect(reserve.targetReserveKwh).toBeCloseTo(kwMinimal * 10, 1)
  })
})

// ============================================================================
// 5. Simulation Engine (8,760-Hr Replay, Sub-Hourly Demand, Day-of-Week) & Cache
// ============================================================================

describe('Simulation Engine 8,760-Hr Replay, Demand Bursts & Recommender Cache', () => {
  it('replays exact 8,760-hr load without synthetic dailyLoadMult distortion and applies measured 15-min burst ratio to demand charges', () => {
    const siteWeather = makeSyntheticSiteWeather()
    const panelSpec = SOLAR_PANEL_PRESETS[0]
    const batterySpec = BATTERY_CATALOG[0]
    const rankedPlanes = analyzeRoofPlanes({
      planes: [makeSampleRoofPlane()],
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
      inverterEfficiency: batterySpec.inverterEfficiency,
      siteWeather,
    })

    // Create 15-min telemetry for all 12 months with a sharp 15-min burst at 6 PM (hour 18):
    // sub-interval 0 = 6.0 kW, sub-intervals 1..3 = 1.0 kW -> hourly avg = 2.25 kW, burst ratio > 1.35
    const telemetry = buildSyntheticTelemetryViaCsv({
      year: 2025,
      months: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      intervalMinutes: 15,
      loadKwFn: (_m, _d, h, min) => {
        if (h === 18) return min === 0 ? 6.0 : 1.0
        if (h >= 1 && h <= 5) return 0.4
        return 1.0
      },
    })

    const resolved = resolveEffectiveLoadData({
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: telemetry,
    })

    const demandPlan15m = makeStandardPlan({
      id: 'demand-15m',
      code: 'D-15',
      name: '15-Min Peak Demand Plan',
      summary: 'Test 15-min demand billing',
      base: 20,
      rate: 0.12,
      demandRate: 10.0,
      demandStart: 16,
      demandEnd: 21,
      demandDays: [1, 2, 3, 4, 5],
      demandIntervalMinutes: 15,
    })
    const demandPlan60m = makeStandardPlan({
      id: 'demand-60m',
      code: 'D-60',
      name: '60-Min Peak Demand Plan',
      summary: 'Test 60-min demand billing',
      base: 20,
      rate: 0.12,
      demandRate: 10.0,
      demandStart: 16,
      demandEnd: 21,
      demandDays: [1, 2, 3, 4, 5],
      demandIntervalMinutes: 60,
    })

    const eval15m = evaluateRatePlan({
      plan: demandPlan15m,
      rankedPlanes,
      panelSpec,
      panelCount: 0,
      batterySpec,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: resolved.monthlyUsageKwh,
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: telemetry,
    })
    const eval60m = evaluateRatePlan({
      plan: demandPlan60m,
      rankedPlanes,
      panelSpec,
      panelCount: 0,
      batterySpec,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: resolved.monthlyUsageKwh,
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: telemetry,
    })

    // Exact monthly load conservation (Jan = 689.75 kWh -> 690)
    expect(eval60m.months[0].homeLoadKwh).toBeCloseTo(690, 0)
    // 60-min peak demand on steady hourly 2.25 kW load = 2.25 kW
    expect(eval60m.months[0].peakDemandKw).toBeCloseTo(2.25, 2)
    // 15-min peak demand scales by measured burstRatio15MinByMonth[0]
    expect(eval15m.months[0].peakDemandKw).toBeCloseTo(
      2.25 * telemetry.burstRatio15MinByMonth[0],
      1,
    )
    expect(eval15m.annualTotalBillUsd).toBeGreaterThan(eval60m.annualTotalBillUsd)

    // Verify parametric fallback (no siteWeather) also runs cleanly with importedLoad
    const evalParametric = evaluateRatePlan({
      plan: demandPlan60m,
      rankedPlanes,
      panelSpec,
      panelCount: 10,
      batterySpec,
      batteryUnits: 1,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: resolved.monthlyUsageKwh,
      climate: GENERAL_CLIMATE_DEFAULTS,
      importedLoad: telemetry,
    })
    expect(evalParametric.months[0].homeLoadKwh).toBeCloseTo(690, 0)
    expect(Number.isFinite(evalParametric.annualTotalBillUsd)).toBe(true)
  })

  it('preserves real calendar weekday/weekend alignment on TOU tariffs and invalidates recommender cache when telemetry changes', () => {
    const siteWeather = makeSyntheticSiteWeather()
    const panelSpec = SOLAR_PANEL_PRESETS[0]
    const batterySpec = BATTERY_CATALOG[0]
    const rankedPlanes = analyzeRoofPlanes({
      planes: [makeSampleRoofPlane()],
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      panelSpec,
      climate: GENERAL_CLIMATE_DEFAULTS,
      inverterEfficiency: batterySpec.inverterEfficiency,
      siteWeather,
    })

    const touPlan = makeTouPlan({
      id: 'tou-weekday-peak',
      code: 'TOU',
      name: 'Weekday Evening TOU',
      summary: 'Expensive Mon–Fri 4–9 PM, cheap weekends',
      base: 15,
      onPeak: 0.45,
      offPeak: 0.1,
      peakDays: [1, 2, 3, 4, 5],
      peakWindows: [{ startHour: 16, endHour: 21 }],
    })

    // Telemetry A: Heavy 5 kW evening draw ONLY on real calendar weekends (Sat/Sun)
    const weekendHeavyTel = buildSyntheticTelemetryViaCsv({
      year: 2025,
      months: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      loadKwFn: (_m, _d, h, _min, dow) => {
        const isWeekend = dow === 0 || dow === 6
        if (isWeekend && h >= 16 && h < 21) return 5.0
        return 0.8
      },
    })

    // Telemetry B: Heavy 5 kW evening draw ONLY on real calendar weekdays (Tue/Wed -> same ~2/7 days frequency)
    const weekdayHeavyTel = buildSyntheticTelemetryViaCsv({
      year: 2025,
      months: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      loadKwFn: (_m, _d, h, _min, dow) => {
        const isTueWed = dow === 2 || dow === 3
        if (isTueWed && h >= 16 && h < 21) return 5.0
        return 0.8
      },
    })

    const evalWeekendHeavy = evaluateRatePlan({
      plan: touPlan,
      rankedPlanes,
      panelSpec,
      panelCount: 0,
      batterySpec,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: weekendHeavyTel.monthlyMeasuredKwh.map((v) => v ?? 800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: weekendHeavyTel,
    })
    const evalWeekdayHeavy = evaluateRatePlan({
      plan: touPlan,
      rankedPlanes,
      panelSpec,
      panelCount: 0,
      batterySpec,
      batteryUnits: 0,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: weekdayHeavyTel.monthlyMeasuredKwh.map((v) => v ?? 800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: weekdayHeavyTel,
    })

    // Identical annual energy (~9,200 kWh), yet weekday evening peaks cost far more than weekend peaks!
    expect(Math.abs(evalWeekendHeavy.annualLoadKwh - evalWeekdayHeavy.annualLoadKwh)).toBeLessThan(150)
    expect(evalWeekdayHeavy.annualTotalBillUsd).toBeGreaterThan(
      evalWeekendHeavy.annualTotalBillUsd + 400,
    )

    // Verify recommender cache invalidates when importedLoad switches between weekendHeavy & weekdayHeavy
    const provider: UtilityProvider = {
      id: 'test-utility',
      name: 'Test Electric Utility',
      shortName: 'TestUtil',
      region: 'Test Region',
      state: 'CO',
      defaultLocation: { lat: 39.74, lng: -104.99 },
      defaultElevationM: 1600,
      ratePlans: [touPlan],
    }

    const recA = computeSystemRecommendation({
      provider,
      currentRatePlanId: touPlan.id,
      rankedPlanes,
      panelSpec,
      batterySpec,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: weekendHeavyTel.monthlyMeasuredKwh.map((v) => v ?? 800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: weekendHeavyTel,
      taxCreditPct: 0,
    })
    const recB = computeSystemRecommendation({
      provider,
      currentRatePlanId: touPlan.id,
      rankedPlanes,
      panelSpec,
      batterySpec,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      monthlyUsageKwh: weekdayHeavyTel.monthlyMeasuredKwh.map((v) => v ?? 800),
      climate: GENERAL_CLIMATE_DEFAULTS,
      siteWeather,
      importedLoad: weekdayHeavyTel,
      taxCreditPct: 0,
    })

    expect(recB.baselineCurrentPlanBillUsd).toBeGreaterThan(recA.baselineCurrentPlanBillUsd + 400)
    expect(recB.honestInsights.some((s) => s.includes('Direct meter telemetry replay'))).toBe(true)
  })
})

// ============================================================================
// 6. Session Persistence Round-Trip & Sanitization Tests
// ============================================================================

describe('Session Persistence for Imported Telemetry & Partial Overrides', () => {
  it('round-trips compact & pretty JSON sessions with ImportedLoadTelemetry and rejects corrupted telemetry safely', () => {
    const partialTel = buildSyntheticTelemetryViaCsv({
      months: [6, 7, 8],
      intervalMinutes: 15,
      loadKwFn: (_m, _d, h) => (h >= 17 && h <= 20 ? 2.2 : 0.7),
    })

    const overrides: Array<number | null> = [
      1100,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      1250,
    ]

    const sessionPayload = {
      location: { lat: 39.74, lng: -104.99 },
      addressLabel: 'Test Site',
      elevationM: 1600,
      planes: [makeSampleRoofPlane()],
      activeProviderId: 'custom-generic',
      userManuallyPickedProvider: false,
      currentRatePlanId: 'generic-flat',
      gridConnectionMode: 'grid-tied' as const,
      householdProfile: DEFAULT_HOUSEHOLD_PROFILE,
      importedLoad: partialTel,
      monthlyUsageKwh: new Array<number>(12).fill(850),
      usageCustomized: false,
      customMonthlyOverridesByMonth: overrides,
      customClimate: null,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      batterySpec: BATTERY_CATALOG[0],
      taxCreditPct: 0,
      solarFlatRebateUsd: 0,
      batteryFlatRebateUsd: 0,
      annualBatteryVppCreditUsd: 0,
      utilityEscalationPct: 3.0,
      overridePanelCount: null,
      overrideBatteryUnits: null,
      overrideRatePlanId: null,
    }

    const compactJson = serializeSession(sessionPayload, true)
    // Compact JSON must stay lean (~40-65 KB, well below browser 5 MB localStorage quota)
    expect(compactJson.length).toBeLessThan(120_000)

    const restored = parseSessionJson(compactJson)
    expect(restored).not.toBeNull()
    expect(restored?.importedLoad).not.toBeNull()
    expect(restored?.importedLoad?.measuredMonths).toEqual(partialTel.measuredMonths)
    expect(restored?.importedLoad?.hourlyLoadKw8760).toHaveLength(HOURS_PER_YEAR)
    expect(restored?.importedLoad?.dayOfWeekByDay365).toHaveLength(365)
    expect(restored?.importedLoad?.intervalMinutes).toBe(15)
    expect(restored?.customMonthlyOverridesByMonth).toEqual(overrides)

    // Corrupted hourlyLoadKw8760 length -> safely sanitized to null without breaking entire session!
    const mutated = JSON.parse(compactJson)
    mutated.importedLoad.hourlyLoadKw8760 = [1, 2, 3]
    const restoredCorrupt = parseSessionJson(JSON.stringify(mutated))
    expect(restoredCorrupt).not.toBeNull()
    expect(restoredCorrupt?.importedLoad).toBeNull()
  })
})

// ============================================================================
// 7. Code Review Regression & Boundary Edge-Case Tests
// ============================================================================

describe('Parser Edge Cases: 24:00 Rollover, ESPI DST & Link Order, Partial Days, Demand Column Exclusion', () => {
  it('rolls 24:00 timestamps forward to the next calendar day (including year boundary) without overwriting hour 0', () => {
    const lines = ['Date,Start Time,Usage (kWh)']
    // 15 days in Jan 2025: hour 00:00 = 0.5 kWh, hours 01:00..23:00 = 1.0 kWh, and 2024-12-31 24:00 = 0.5 kWh
    lines.push('2024-12-31,24:00,0.5')
    for (let day = 1; day <= 15; day++) {
      const dd = String(day).padStart(2, '0')
      for (let h = 1; h < 24; h++) {
        lines.push(`2025-01-${dd},${String(h).padStart(2, '0')}:00,1.0`)
      }
      if (day < 15) {
        // 24:00 of day N must roll into 00:00 of day N+1, NOT overwrite 00:00 of day N!
        lines.push(`2025-01-${dd},24:00,0.5`)
      }
    }

    const res = parseIntervalCsv(lines.join('\n'), 'rollover-2400.csv')
    expect(res.status).toBe('ok')
    const tel = aggregateParsedFiles([res as ParsedFileResult])
    expect(tel.measuredMonths[0]).toBe(true)
    // Hour 0 average must be 0.5 kW (from 24:00 rollover) and hour 12 must be 1.0 kW
    expect(tel.weekdayProfileByMonth[0]?.[0]).toBeCloseTo(0.5, 2)
    expect(tel.weekdayProfileByMonth[0]?.[12]).toBeCloseTo(1.0, 2)
  })

  it('handles ESPI XML with href-before-rel link attributes and summer dstOffset=3600 alignment', () => {
    // July 2025 (US DST active): tzOffset = -25200 (MST -7h), dstOffset = 3600 -> effective MDT (-6h)
    // Put a 4.0 kW spike at local MDT 18:00 (UTC = 00:00 next day = Date.UTC(2025,6,day,18) - (-21600*1000))
    const readingsXml: string[] = []
    const gasXml: string[] = []
    for (let day = 1; day <= 15; day++) {
      for (let h = 0; h < 24; h++) {
        const localMdtMs = Date.UTC(2025, 6, day, h, 0, 0)
        const utcStartSec = Math.floor(localMdtMs / 1000) - (-25200 + 3600)
        const valWh = h === 18 ? 4000 : 1000
        readingsXml.push(
          `<IntervalReading><timePeriod><duration>3600</duration><start>${utcStartSec}</start></timePeriod><value>${valWh}</value></IntervalReading>`,
        )
        if (h === 8) {
          gasXml.push(
            `<IntervalReading><timePeriod><duration>3600</duration><start>${utcStartSec}</start></timePeriod><value>9000</value></IntervalReading>`,
          )
        }
      }
    }

    // Notice href appears BEFORE rel on every <link> tag!
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <link href="/LocalTimeParameters/1" rel="self"/>
    <content><LocalTimeParameters><tzOffset>-25200</tzOffset><dstOffset>3600</dstOffset></LocalTimeParameters></content>
  </entry>
  <entry>
    <link href="/ReadingType/elec" rel="self"/>
    <content><ReadingType><commodity>1</commodity><flowDirection>1</flowDirection><powerOfTenMultiplier>0</powerOfTenMultiplier><uom>72</uom></ReadingType></content>
  </entry>
  <entry>
    <link href="/MeterReading/elec" rel="self"/>
    <link href="/ReadingType/elec" rel="related"/>
    <content><MeterReading/></content>
  </entry>
  <entry>
    <link href="/MeterReading/elec/IntervalBlock" rel="up"/>
    <content><IntervalBlock>${readingsXml.join('')}</IntervalBlock></content>
  </entry>
  <entry>
    <link href="/ReadingType/gas" rel="self"/>
    <content><ReadingType><commodity>7</commodity><flowDirection>1</flowDirection><powerOfTenMultiplier>0</powerOfTenMultiplier><uom>169</uom></ReadingType></content>
  </entry>
  <entry>
    <link href="/MeterReading/gas" rel="self"/>
    <link href="/ReadingType/gas" rel="related"/>
    <content><MeterReading/></content>
  </entry>
  <entry>
    <link href="/MeterReading/gas/IntervalBlock" rel="up"/>
    <content><IntervalBlock>${gasXml.join('')}</IntervalBlock></content>
  </entry>
</feed>`

    const parsed = parseGreenButtonXml(xml, 'dst-href-first.xml')
    expect(parsed.status).toBe('ok')
    const tel = aggregateParsedFiles([parsed as ParsedFileResult])
    expect(tel.measuredMonths[6]).toBe(true)
    // 4.0 kW spike must land on hour 18 (MDT), NOT hour 17 (MST), and gas channel must be excluded!
    expect(tel.weekdayProfileByMonth[6]?.[18]).toBeCloseTo(4.0, 2)
    expect(tel.weekdayProfileByMonth[6]?.[17]).toBeCloseTo(1.0, 2)
    expect(tel.weekdayProfileByMonth[6]?.[8]).toBeCloseTo(1.0, 2)
  })

  it('fills missing hours on partial days cleanly without zero-holes and excludes Demand (kW) columns when Usage (kWh) is present', () => {
    const lines = ['Date,Start Time,Demand (kW),Usage (kWh)']
    for (let day = 1; day <= 15; day++) {
      const dd = String(day).padStart(2, '0')
      // Day 1 starts at 12:00 noon (only 12 hours present); days 2..15 have all 24 hours at 2.0 kWh (demand col has 9.5 kW)
      const startH = day === 1 ? 12 : 0
      for (let h = startH; h < 24; h++) {
        lines.push(`2025-10-${dd},${String(h).padStart(2, '0')}:00,9.50,2.00`)
      }
    }

    const res = parseIntervalCsv(lines.join('\n'), 'demand-and-usage.csv')
    expect(res.status).toBe('ok')
    const tel = aggregateParsedFiles([res as ParsedFileResult])
    expect(tel.measuredMonths[9]).toBe(true) // October
    // Must pick Usage (kWh) = 2.0, NOT Demand (kW) = 9.5!
    // AND missing hours 0..11 on Day 1 must be filled with 2.0 kW (NOT 0.0 kW)!
    expect(tel.weekdayProfileByMonth[9]?.[3]).toBeCloseTo(2.0, 2)
    expect(tel.hourlyLoadKw8760[MONTH_START_DAY_INDEX[9] * 24 + 3]).toBeCloseTo(2.0, 2)
    expect(tel.monthlyMeasuredKwh[9]).toBe(31 * 48) // 1,488 kWh exact!
  })
})

