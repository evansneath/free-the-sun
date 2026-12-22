import { describe, expect, it } from 'vitest'
import {
  buildSiteWeatherFromOpenMeteoArchive,
  GENERAL_CLIMATE_DEFAULTS,
} from '../../data/climate'
import { SOLAR_PANEL_PRESETS } from '../../data/equipment'
import type { LatLng, RoofPlane } from '../../types/models'
import {
  analyzeRoofPlanes,
  computePolygonAreaM2,
  getPolygonCentroid,
  inferAzimuthFromPolygon,
  latLngToMeters,
  metersToLatLng,
  packPanelsOnRoofPlane,
} from '../geometry'
import {
  azimuthToCardinal,
  civilHourToLocalSolarHour,
  cloudCoverToTransmittance,
  computeCosAngleOfIncidence,
  computeFaimanCellTempC,
  computeHourlyPoaIrradiance,
  computeMonthlyHourlyPanelOutputKw,
  computePoaFromIrradianceComponents,
  computeShadeTransmittance,
  computeSolarPosition,
  generateSeasonalSunPaths,
  getUtcOffsetHoursForDayOfYear,
  simulateHourlySnowTransmittance8760,
} from '../solar'

function makeRectPlane(
  lat: number,
  lng: number,
  widthM: number,
  heightM: number,
  overrides: Partial<RoofPlane> = {},
): RoofPlane {
  const dLat = heightM / 111320
  const dLng = widthM / (111320 * Math.cos((lat * Math.PI) / 180))
  return {
    id: overrides.id ?? 'test-plane',
    name: overrides.name ?? 'Test Roof',
    points: [
      { lat, lng },
      { lat, lng: lng + dLng },
      { lat: lat + dLat, lng: lng + dLng },
      { lat: lat + dLat, lng },
    ],
    tiltDeg: overrides.tiltDeg ?? 25,
    azimuthDeg: overrides.azimuthDeg ?? 180,
    setbackM: overrides.setbackM ?? 0.45,
    shade: overrides.shade ?? {
      overallPct: 0,
      morningEastPct: 0,
      middaySouthPct: 0,
      afternoonWestPct: 0,
    },
    color: '#C45514',
    enabled: overrides.enabled ?? true,
  }
}

describe('Adversarial Solar Physics, Geometry & Weather Invariants', () => {
  it('handles extreme latitudes (Arctic, Tropics, Equator, Southern Hemisphere) without NaN or azimuth blowups', () => {
    const latitudes = [64.84, 47.61, 23.44, 21.31, 0.0, -21.31, -33.87, -54.8]
    const days = [1, 80, 172, 265, 355]
    const hours = [0, 3, 6, 9, 11.999, 12, 12.001, 15, 18, 21, 23.5]

    for (const lat of latitudes) {
      for (const day of days) {
        for (const hr of hours) {
          const pos = computeSolarPosition(lat, day, hr)
          expect(Number.isFinite(pos.altitudeDeg), `NaN altitude at lat=${lat} day=${day} hr=${hr}`).toBe(true)
          expect(Number.isFinite(pos.azimuthDeg), `NaN azimuth at lat=${lat} day=${day} hr=${hr}`).toBe(true)
          expect(pos.altitudeDeg).toBeGreaterThanOrEqual(-90.001)
          expect(pos.altitudeDeg).toBeLessThanOrEqual(90.001)
          expect(pos.azimuthDeg).toBeGreaterThanOrEqual(0)
          expect(pos.azimuthDeg).toBeLessThanOrEqual(360)

          const cosAoi = computeCosAngleOfIncidence(pos, 25, 180)
          expect(Number.isFinite(cosAoi)).toBe(true)
          expect(cosAoi).toBeGreaterThanOrEqual(0)
          expect(cosAoi).toBeLessThanOrEqual(1.0001)
        }
      }

      const paths = generateSeasonalSunPaths(lat)
      expect(paths.summer.length).toBeGreaterThan(0)
      expect(paths.equinox.length).toBeGreaterThan(0)
      expect(paths.winter.length).toBeGreaterThan(0)
      for (const pt of [...paths.summer, ...paths.equinox, ...paths.winter]) {
        expect(Number.isFinite(pt.altitudeDeg)).toBe(true)
        expect(Number.isFinite(pt.azimuthDeg)).toBe(true)
      }
    }

    // Hawaii (21.31°N) at June solstice solar noon: sun is slightly NORTH of zenith (~87.9° alt, azimuth near 0°/360°)
    const hiSummerNoon = computeSolarPosition(21.31, 172, 12)
    expect(hiSummerNoon.altitudeDeg).toBeGreaterThan(86)
    expect(hiSummerNoon.azimuthDeg < 15 || hiSummerNoon.azimuthDeg > 345).toBe(true)

    // Fairbanks AK (64.84°N) June solstice midnight still near horizon; noon high
    const akSummerNoon = computeSolarPosition(64.84, 172, 12)
    expect(akSummerNoon.altitudeDeg).toBeGreaterThan(45)
    expect(akSummerNoon.altitudeDeg).toBeLessThan(51)
  })

  it('keeps POA irradiance, cell temp, cloud transmittance, and azimuthToCardinal finite across boundary inputs', () => {
    // azimuthToCardinal handles negative, >360, and exact boundaries cleanly
    expect(azimuthToCardinal(0)).toBe('N')
    expect(azimuthToCardinal(360)).toBe('N')
    expect(azimuthToCardinal(-90)).toBe('W')
    expect(azimuthToCardinal(540)).toBe('S')
    expect(azimuthToCardinal(-360)).toBe('N')

    // cloudCoverToTransmittance monotonic and bounded
    const c0 = cloudCoverToTransmittance(0)
    const c50 = cloudCoverToTransmittance(50)
    const c100 = cloudCoverToTransmittance(100)
    expect(c0).toBeGreaterThan(c50)
    expect(c50).toBeGreaterThan(c100)
    expect(cloudCoverToTransmittance(-50)).toBe(c0)
    expect(cloudCoverToTransmittance(200)).toBe(c100)

    // POA from measured components: night / grazing sun / zenith sun / flat & vertical tilts / snow albedo
    const zeroShade = { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 }
    const edgeCases = [
      { sun: { altitudeDeg: -10, azimuthDeg: 180, zenithDeg: 100 }, dayOfYear: 172, ghiWm2: 0, dniWm2: 0, dhiWm2: 0, roofTiltDeg: 25, roofAzimuthDeg: 180, avgTempC: 15, shade: zeroShade },
      { sun: { altitudeDeg: 0.1, azimuthDeg: 90, zenithDeg: 89.9 }, dayOfYear: 172, ghiWm2: 15, dniWm2: 200, dhiWm2: 12, roofTiltDeg: 0, roofAzimuthDeg: 180, avgTempC: 15, shade: zeroShade },
      { sun: { altitudeDeg: 89.99, azimuthDeg: 180, zenithDeg: 0.01 }, dayOfYear: 172, ghiWm2: 1050, dniWm2: 950, dhiWm2: 100, roofTiltDeg: 0, roofAzimuthDeg: 180, avgTempC: 25, shade: zeroShade },
      { sun: { altitudeDeg: 45, azimuthDeg: 180, zenithDeg: 45 }, dayOfYear: 15, ghiWm2: 800, dniWm2: 850, dhiWm2: 120, roofTiltDeg: 90, roofAzimuthDeg: 180, avgTempC: -5, groundSnowDepthCm: 20, shade: zeroShade },
      { sun: { altitudeDeg: 45, azimuthDeg: 180, zenithDeg: 45 }, dayOfYear: 172, ghiWm2: 800, dniWm2: 0, dhiWm2: 800, roofTiltDeg: 35, roofAzimuthDeg: 0, avgTempC: 20, shade: zeroShade },
    ]
    for (const c of edgeCases) {
      const { poaWm2, unshadedPoaWm2 } = computePoaFromIrradianceComponents(c)
      expect(Number.isFinite(poaWm2)).toBe(true)
      expect(Number.isFinite(unshadedPoaWm2)).toBe(true)
      expect(poaWm2).toBeGreaterThanOrEqual(0)
      expect(poaWm2).toBeLessThan(1800)
    }

    // Faiman cell temp increases with irradiance and decreases with wind speed
    const hotCalm = computeFaimanCellTempC(35, 1000, 0.5)
    const hotWindy = computeFaimanCellTempC(35, 1000, 10)
    const nightTemp = computeFaimanCellTempC(-10, 0, 3)
    expect(hotCalm).toBeGreaterThan(hotWindy)
    expect(hotWindy).toBeGreaterThan(35)
    expect(nightTemp).toBeCloseTo(-10, 5)

    // Shade transmittance strictly bounded in [0, 1] even with >100% or negative inputs
    const extremeShade = computeShadeTransmittance(
      { altitudeDeg: 20, azimuthDeg: 180, zenithDeg: 70 },
      { overallPct: 150, morningEastPct: 150, middaySouthPct: 150, afternoonWestPct: 150 },
    )
    expect(extremeShade.beamFactor).toBeGreaterThanOrEqual(0)
    expect(extremeShade.beamFactor).toBeLessThanOrEqual(1)
    expect(extremeShade.diffuseFactor).toBeGreaterThanOrEqual(0)
    expect(extremeShade.diffuseFactor).toBeLessThanOrEqual(1)

    const negShade = computeShadeTransmittance(
      { altitudeDeg: 45, azimuthDeg: 180, zenithDeg: 45 },
      { overallPct: -50, morningEastPct: -50, middaySouthPct: -50, afternoonWestPct: -50 },
    )
    expect(negShade.beamFactor).toBeGreaterThanOrEqual(0)
    expect(negShade.beamFactor).toBeLessThanOrEqual(1)
    expect(negShade.diffuseFactor).toBeGreaterThanOrEqual(0)
    expect(negShade.diffuseFactor).toBeLessThanOrEqual(1)
  })

  it('handles degenerate, collinear, tiny, and oversized-setback roof polygons gracefully', () => {
    const origin: LatLng = { lat: 39.74, lng: -104.99 }

    // Empty / <3 point polygons must not throw or return NaN
    expect(computePolygonAreaM2([])).toBe(0)
    expect(computePolygonAreaM2([origin, { lat: 39.741, lng: -104.99 }])).toBe(0)
    expect(Number.isFinite(getPolygonCentroid([]).lat)).toBe(true)
    expect(Number.isFinite(inferAzimuthFromPolygon([]))).toBe(true)

    // Collinear 3-point polygon (zero area)
    const collinear: LatLng[] = [
      origin,
      { lat: origin.lat + 0.0001, lng: origin.lng },
      { lat: origin.lat + 0.0002, lng: origin.lng },
    ]
    expect(computePolygonAreaM2(collinear)).toBeCloseTo(0, 4)

    // latLngToMeters <-> metersToLatLng round-trip accuracy
    const pt = latLngToMeters({ lat: 39.7405, lng: -104.989 }, origin)
    const back = metersToLatLng(pt, origin)
    expect(back.lat).toBeCloseTo(39.7405, 6)
    expect(back.lng).toBeCloseTo(-104.989, 6)

    // Tiny 1m x 1m plane or huge 5m setback on 6m roof -> 0 packed panels, no crash
    const tiny = makeRectPlane(39.74, -104.99, 1, 1)
    expect(packPanelsOnRoofPlane(tiny, SOLAR_PANEL_PRESETS[0], 650).panels).toHaveLength(0)
    const hugeSetback = makeRectPlane(39.74, -104.99, 6, 6, { setbackM: 5.0 })
    expect(packPanelsOnRoofPlane(hugeSetback, SOLAR_PANEL_PRESETS[0], 650).panels).toHaveLength(0)

    // Disabled roof planes are still analyzed for display suitability, but MUST pack 0 panels
    const disabled = makeRectPlane(39.74, -104.99, 12, 8, { enabled: false })
    const analyzedDisabled = analyzeRoofPlanes({
      planes: [disabled],
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(analyzedDisabled).toHaveLength(1)
    expect(analyzedDisabled[0].maxPanels).toBe(0)

    // Flat roof (0° tilt) vs steep roof (60° tilt) both produce valid fitness scores in [0, 100]
    for (const tiltDeg of [0, 5, 30, 60, 85]) {
      const plane = makeRectPlane(39.74, -104.99, 14, 8, { tiltDeg })
      const res = analyzeRoofPlanes({
        planes: [plane],
        latitudeDeg: 39.74,
        longitudeDeg: -104.99,
        elevationM: 1600,
        panelSpec: SOLAR_PANEL_PRESETS[0],
        climate: GENERAL_CLIMATE_DEFAULTS,
      })
      expect(res).toHaveLength(1)
      expect(res[0].fitnessScorePct).toBeGreaterThanOrEqual(0)
      expect(res[0].fitnessScorePct).toBeLessThanOrEqual(100)
      expect(Number.isFinite(res[0].annualKwhPerPanel)).toBe(true)
      expect(res[0].annualKwhPerPanel).toBeGreaterThan(0)
    }
  })

  it('validates timezone/DST offsets, snow shedding bounds, and Open-Meteo archive leap-year/null resilience', () => {
    // Non-DST US states (Arizona, Hawaii) must have constant UTC offset all year!
    expect(getUtcOffsetHoursForDayOfYear('America/Phoenix', 15, 2025)).toBe(-7)
    expect(getUtcOffsetHoursForDayOfYear('America/Phoenix', 180, 2025)).toBe(-7)
    expect(getUtcOffsetHoursForDayOfYear('Pacific/Honolulu', 15, 2025)).toBe(-10)
    expect(getUtcOffsetHoursForDayOfYear('Pacific/Honolulu', 180, 2025)).toBe(-10)
    // Half-hour timezone (India +5.5) and out-of-range referenceYear guard
    expect(getUtcOffsetHoursForDayOfYear('Asia/Kolkata', 180, 2025)).toBeCloseTo(5.5, 2)
    expect(getUtcOffsetHoursForDayOfYear('America/Phoenix', 15, -50)).toBe(-7)

    // Civil-to-solar hour wraps cleanly and stays finite
    const solarHr = civilHourToLocalSolarHour({
      civilHour: 12,
      dayOfYear: 172,
      longitudeDeg: -104.99,
      latitudeDeg: 39.74,
      timezone: 'America/Denver',
    })
    expect(solarHr).toBeGreaterThan(10.5)
    expect(solarHr).toBeLessThan(12.0)

    // Snow transmittance on zero-snow and heavy-snow arrays stays strictly in [0, 1]
    const n = 8760
    const zeroSnow = simulateHourlySnowTransmittance8760({
      roofTiltDeg: 25,
      hourlySnowfallCm: new Float32Array(n),
      hourlySnowDepthCm: new Float32Array(n),
      hourlyTempC: new Float32Array(n).fill(20),
      hourlyPoaWm2: new Float32Array(n).fill(400),
    })
    expect(zeroSnow.every((v) => v === 1)).toBe(true)

    const heavySnowfall = new Float32Array(n)
    const heavyDepth = new Float32Array(n)
    const coldTemps = new Float32Array(n).fill(10)
    const poa = new Float32Array(n).fill(300)
    for (let i = 0; i < 24 * 30; i++) {
      coldTemps[i] = -6
      heavyDepth[i] = 25
      if (i % 24 === 2) heavySnowfall[i] = 3.0
    }
    const flatTrans = simulateHourlySnowTransmittance8760({
      roofTiltDeg: 5,
      hourlySnowfallCm: heavySnowfall,
      hourlySnowDepthCm: heavyDepth,
      hourlyTempC: coldTemps,
      hourlyPoaWm2: poa,
    })
    const steepTrans = simulateHourlySnowTransmittance8760({
      roofTiltDeg: 45,
      hourlySnowfallCm: heavySnowfall,
      hourlySnowDepthCm: heavyDepth,
      hourlyTempC: coldTemps,
      hourlyPoaWm2: poa,
    })
    for (let i = 0; i < n; i++) {
      expect(flatTrans[i]).toBeGreaterThanOrEqual(0)
      expect(flatTrans[i]).toBeLessThanOrEqual(1)
      expect(steepTrans[i]).toBeGreaterThanOrEqual(0)
      expect(steepTrans[i]).toBeLessThanOrEqual(1)
    }
    const avgFlatJan = flatTrans.slice(0, 720).reduce((s, v) => s + v, 0) / 720
    const avgSteepJan = steepTrans.slice(0, 720).reduce((s, v) => s + v, 0) / 720
    expect(avgSteepJan).toBeGreaterThan(avgFlatJan)
    // By summer (June), all winter snow must be completely gone (transmittance === 1)
    expect(flatTrans[155 * 24 + 12]).toBe(1)

    // Open-Meteo archive builder with leap-year Feb 29 and sparse null values produces exact 8,760 finite values
    const times: string[] = []
    const ghi: Array<number | null> = []
    const dni: Array<number | null> = []
    const dhi: Array<number | null> = []
    const temp: Array<number | null> = []
    const wind: Array<number | null> = []
    const snow: Array<number | null> = []
    const depth: Array<number | null> = []
    const startMs = Date.UTC(2024, 0, 1, 0, 0, 0) // 2024 is a leap year (366 days = 8,784 hrs)
    for (let h = 0; h < 366 * 24; h++) {
      const dt = new Date(startMs + h * 3600_000)
      const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}T${String(dt.getUTCHours()).padStart(2, '0')}:00`
      times.push(iso)
      const isNullGap = h % 500 === 7
      const hr = dt.getUTCHours()
      const rad = hr >= 7 && hr <= 17 ? Math.sin(((hr - 6) / 12) * Math.PI) * 700 : 0
      ghi.push(isNullGap ? null : rad)
      dni.push(isNullGap ? null : rad * 0.8)
      dhi.push(isNullGap ? null : rad * 0.25)
      temp.push(isNullGap ? null : -12)
      wind.push(isNullGap ? null : 3.2)
      snow.push(0)
      depth.push(0)
    }
    const built = buildSiteWeatherFromOpenMeteoArchive({
      lat: 39.74,
      lng: -104.99,
      payload: {
        elevation: 1600,
        timezone: 'America/Denver',
        utc_offset_seconds: -7 * 3600,
        hourly: {
          time: times,
          shortwave_radiation: ghi,
          direct_normal_irradiance: dni,
          diffuse_radiation: dhi,
          temperature_2m: temp,
          wind_speed_10m: wind,
          snowfall: snow,
          snow_depth: depth,
        },
      },
    })
    expect(built.siteWeather.hourlyGhiWm2.length).toBe(8760)
    expect(built.climate).toHaveLength(12)
    for (let i = 0; i < 8760; i++) {
      expect(Number.isFinite(built.siteWeather.hourlyGhiWm2[i])).toBe(true)
      expect(Number.isFinite(built.siteWeather.hourlyTempC[i])).toBe(true)
      // Single-hour null gap in sub-zero winter data must fall back to adjacent t1 (-12°C), NOT jump to +10°C!
      expect(built.siteWeather.hourlyTempC[i]).toBeLessThan(0)
    }

    // Parametric computeHourlyPoaIrradiance & computeMonthlyHourlyPanelOutputKw finite & non-negative
    const poaNoon = computeHourlyPoaIrradiance({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      dayOfYear: 172,
      hour: 12,
      roofTiltDeg: 25,
      roofAzimuthDeg: 180,
      elevationM: 1600,
      cloudCoverPct: 20,
      avgTempC: 24,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
    })
    expect(poaNoon.poaWm2).toBeGreaterThan(700)
    const panelOut = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg: 39.74,
      longitudeDeg: -104.99,
      elevationM: 1600,
      roofTiltDeg: 25,
      roofAzimuthDeg: 180,
      shade: { overallPct: 10, morningEastPct: 5, middaySouthPct: 0, afternoonWestPct: 15 },
      panelSpec: SOLAR_PANEL_PRESETS[0],
      climate: GENERAL_CLIMATE_DEFAULTS,
    })
    expect(panelOut.annualKwh).toBeGreaterThan(400)
    expect(panelOut.monthlyHourlyKw).toHaveLength(12)
  })
})
