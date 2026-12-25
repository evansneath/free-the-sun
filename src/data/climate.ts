import { DAYS_IN_MONTH } from '../config/constants'
import {
  cloudCoverToTransmittance,
  computeHourlyPoaIrradiance,
  getUtcOffsetHoursForDayOfYear,
  REPRESENTATIVE_DAYS_OF_YEAR,
} from '../engine/solar'
import type { MonthlyClimateData, SiteWeatherProfile } from '../types/models'

export { cloudCoverToTransmittance, DAYS_IN_MONTH, getUtcOffsetHoursForDayOfYear }

export const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** Starting 0-based day-of-year index (0..364) for each calendar month (non-leap 365-day year) */
export const MONTH_START_DAY_INDEX = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]

/**
 * General Colorado Front Range / Denver baseline monthly effective daytime solar cloud cover (%)
 * and NOAA 30-year normal temperatures (°C mean / daily high / daily low).
 * Used while Open-Meteo 3-year historical site data loads or when offline.
 */
export const GENERAL_CLIMATE_DEFAULTS: MonthlyClimateData[] = [
  { month: 0, monthName: 'Jan', cloudCoverPct: 29, avgTempC: -0.5, avgHighTempC: 7.2, avgLowTempC: -8.3, avgWindMs: 3.3, avgRelativeHumidityPct: 55, snowfallCm: 20, source: 'regional-default' },
  { month: 1, monthName: 'Feb', cloudCoverPct: 31, avgTempC: 1.1, avgHighTempC: 8.3, avgLowTempC: -6.7, avgWindMs: 3.5, avgRelativeHumidityPct: 54, snowfallCm: 22, source: 'regional-default' },
  { month: 2, monthName: 'Mar', cloudCoverPct: 30, avgTempC: 5.6, avgHighTempC: 13.3, avgLowTempC: -2.2, avgWindMs: 3.9, avgRelativeHumidityPct: 52, snowfallCm: 28, source: 'regional-default' },
  { month: 3, monthName: 'Apr', cloudCoverPct: 32, avgTempC: 9.4, avgHighTempC: 17.2, avgLowTempC: 1.7, avgWindMs: 4.1, avgRelativeHumidityPct: 49, snowfallCm: 19, source: 'regional-default' },
  { month: 4, monthName: 'May', cloudCoverPct: 31, avgTempC: 14.6, avgHighTempC: 22.2, avgLowTempC: 7.2, avgWindMs: 3.7, avgRelativeHumidityPct: 52, snowfallCm: 3, source: 'regional-default' },
  { month: 5, monthName: 'Jun', cloudCoverPct: 22, avgTempC: 20.4, avgHighTempC: 28.3, avgLowTempC: 12.2, avgWindMs: 3.4, avgRelativeHumidityPct: 46, snowfallCm: 0, source: 'regional-default' },
  { month: 6, monthName: 'Jul', cloudCoverPct: 24, avgTempC: 23.6, avgHighTempC: 31.7, avgLowTempC: 15.6, avgWindMs: 3.2, avgRelativeHumidityPct: 46, snowfallCm: 0, source: 'regional-default' },
  { month: 7, monthName: 'Aug', cloudCoverPct: 24, avgTempC: 22.4, avgHighTempC: 30.6, avgLowTempC: 14.4, avgWindMs: 3.1, avgRelativeHumidityPct: 49, snowfallCm: 0, source: 'regional-default' },
  { month: 8, monthName: 'Sep', cloudCoverPct: 19, avgTempC: 17.8, avgHighTempC: 26.1, avgLowTempC: 9.4, avgWindMs: 3.2, avgRelativeHumidityPct: 48, snowfallCm: 2, source: 'regional-default' },
  { month: 9, monthName: 'Oct', cloudCoverPct: 23, avgTempC: 10.8, avgHighTempC: 18.9, avgLowTempC: 2.8, avgWindMs: 3.3, avgRelativeHumidityPct: 49, snowfallCm: 11, source: 'regional-default' },
  { month: 10, monthName: 'Nov', cloudCoverPct: 26, avgTempC: 4.4, avgHighTempC: 12.2, avgLowTempC: -3.3, avgWindMs: 3.4, avgRelativeHumidityPct: 53, snowfallCm: 21, source: 'regional-default' },
  { month: 11, monthName: 'Dec', cloudCoverPct: 28, avgTempC: -0.3, avgHighTempC: 7.2, avgLowTempC: -7.8, avgWindMs: 3.3, avgRelativeHumidityPct: 55, snowfallCm: 22, source: 'regional-default' },
]

// Multi-year Open-Meteo TMY weather synthesis helpers (timezone & transmittance imported from solar engine)

/**
 * Inverts the solar engine's cloud transmittance curve `T = 1 - 0.42*c - 0.33*c²` to recover
 * effective daytime solar-attenuating cloud cover (%) from measured daily shortwave radiation
 * vs. clear-sky GHI. This eliminates ERA5's well-known over-counting of nighttime clouds and
 * optically thin high-altitude cirrus clouds.
 */
export function deriveEffectiveSolarCloudPct(
  measuredDailyGhiKwhM2: number,
  clearSkyDailyGhiKwhM2: number,
): number {
  if (clearSkyDailyGhiKwhM2 <= 0.2) return 25
  const transmittance = Math.max(0.25, Math.min(1.0, measuredDailyGhiKwhM2 / clearSkyDailyGhiKwhM2))
  const deficit = Math.max(0, 1 - transmittance)
  const c = (-0.42 + Math.sqrt(0.42 * 0.42 + 4 * 0.33 * deficit)) / (2 * 0.33)
  return Math.round(Math.min(92, Math.max(5, c * 100)))
}

function computeClearSkyDailyGhiKwhM2(
  lat: number,
  lng: number,
  elevationM: number,
  monthIdx: number,
  timezone?: string,
): number {
  const dayOfYear = REPRESENTATIVE_DAYS_OF_YEAR[monthIdx]
  let totalWh = 0
  for (let h = 0; h < 24; h++) {
    const { ghiWm2 } = computeHourlyPoaIrradiance({
      latitudeDeg: lat,
      longitudeDeg: lng,
      elevationM,
      dayOfYear,
      hour: h,
      roofTiltDeg: 0,
      roofAzimuthDeg: 180,
      cloudCoverPct: 0,
      avgTempC: 15,
      shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
      timezone,
    })
    totalWh += ghiWm2
  }
  return totalWh / 1000
}

export interface OpenMeteoHourlyArchivePayload {
  elevation?: number
  timezone?: string
  utc_offset_seconds?: number
  hourly?: {
    time: string[]
    shortwave_radiation?: Array<number | null>
    direct_normal_irradiance?: Array<number | null>
    diffuse_radiation?: Array<number | null>
    temperature_2m?: Array<number | null>
    relative_humidity_2m?: Array<number | null>
    wind_speed_10m?: Array<number | null>
    snowfall?: Array<number | null>
    snow_depth?: Array<number | null>
  }
}

/**
 * Synthesizes a 365-day (8,760-hour) Typical Meteorological Year (TMY) `SiteWeatherProfile`
 * and 12-month `MonthlyClimateData` summary from raw multi-year Open-Meteo Archive hourly arrays.
 *
 * Key physical alignments performed here:
 *  1. Open-Meteo Archive radiation (`shortwave_radiation`, `direct_normal_irradiance`,
 *     `diffuse_radiation`) and `snowfall` are **preceding-hour** averages/sums: the value at
 *     timestamp `H:00` represents interval `[H-1, H)`. We shift them back 1 slot to index `H-1`.
 *  2. Open-Meteo Archive with `timezone=auto` returns timestamps on a **fixed standard-time**
 *     offset (`utc_offset_seconds`, no DST jumps). We apply each day's exact political DST shift
 *     (`localCivilOffsetHours - stdOffsetHours`) from the site's IANA `timezone` so all 8,760
 *     hours align natively with local utility TOU clock hours and astronomical solar positions.
 *  3. For each calendar month (Jan..Dec), selects the representative historical year whose
 *     monthly GHI is closest to the multi-year mean—preserving authentic diurnal cloud asymmetry
 *     (e.g. afternoon thunderstorms) and multi-day storm streaks without smearing them away.
 */
export function buildSiteWeatherFromOpenMeteoArchive(params: {
  payload: OpenMeteoHourlyArchivePayload
  lat: number
  lng: number
}): { climate: MonthlyClimateData[]; siteWeather: SiteWeatherProfile; elevationM?: number } {
  const { payload, lat, lng } = params
  const h = payload.hourly
  if (!h?.time?.length) {
    throw new Error('Missing Open-Meteo hourly arrays')
  }

  const n = h.time.length
  const elevationM = typeof payload.elevation === 'number' ? Math.round(payload.elevation) : 1000
  const timezone = payload.timezone
  const utcOffsetSeconds =
    typeof payload.utc_offset_seconds === 'number' ? payload.utc_offset_seconds : undefined
  const stdOffsetHours =
    utcOffsetSeconds !== undefined
      ? utcOffsetSeconds / 3600
      : Math.round(lng / 15)

  // Parse timestamps once and collect per-(year, month) buckets and 3-year monthly averages
  interface YearMonthBucket {
    year: number
    month: number
    ghiSumWh: number
    hourCount: number
    /** Indices into raw hourly arrays corresponding to each day (0..daysInMonth-1) and hour (0..23) */
    dayStartIndices: Int32Array
  }

  const buckets = new Map<string, YearMonthBucket>()
  const yearsSet = new Set<number>()

  // 3-year multi-year summary accumulators (per month 0..11)
  const ghiSumsWh = new Float64Array(12)
  const ghiDayCounts = new Int32Array(12)
  const tempSums = new Float64Array(12)
  const tempCounts = new Int32Array(12)
  const highSums = new Float64Array(12)
  const highCounts = new Int32Array(12)
  const lowSums = new Float64Array(12)
  const lowCounts = new Int32Array(12)
  const windSums = new Float64Array(12)
  const windCounts = new Int32Array(12)
  const rhSums = new Float64Array(12)
  const rhCounts = new Int32Array(12)
  const snowSumsCm = new Float64Array(12)
  const snowMonthYears = Array.from({ length: 12 }, () => new Set<number>())

  const rawGhi = h.shortwave_radiation ?? []
  const rawDni = h.direct_normal_irradiance ?? []
  const rawDhi = h.diffuse_radiation ?? []
  const rawTemp = h.temperature_2m ?? []
  const rawRh = h.relative_humidity_2m ?? []
  const rawWind = h.wind_speed_10m ?? []
  const rawSnow = h.snowfall ?? []
  const rawSnowDepth = h.snow_depth ?? []

  // Group into daily records (every 24 hours in Open-Meteo standard time)
  for (let i = 0; i + 23 < n; i += 24) {
    const tStr = h.time[i]
    if (!tStr || tStr.length < 10) continue
    const year = Number(tStr.slice(0, 4))
    const monthIdx = Number(tStr.slice(5, 7)) - 1
    const dayOfMonth = Number(tStr.slice(8, 10)) // 1..31
    if (monthIdx < 0 || monthIdx > 11 || dayOfMonth < 1 || dayOfMonth > DAYS_IN_MONTH[monthIdx]) {
      // Skip Feb 29 on leap years so every TMY year has exactly 365 days (8,760 hours)
      continue
    }

    yearsSet.add(year)
    const key = `${year}-${monthIdx}`
    let bucket = buckets.get(key)
    if (!bucket) {
      const starts = new Int32Array(DAYS_IN_MONTH[monthIdx]).fill(-1)
      bucket = { year, month: monthIdx, ghiSumWh: 0, hourCount: 0, dayStartIndices: starts }
      buckets.set(key, bucket)
    }
    bucket.dayStartIndices[dayOfMonth - 1] = i

    let dayGhiWh = 0
    let dayHasGhi = false
    let dayMaxT = -Infinity
    let dayMinT = Infinity

    for (let hr = 0; hr < 24; hr++) {
      const idx = i + hr
      // Preceding-hour radiation for [hr, hr+1) sits at idx + 1
      const radIdx = idx + 1 < n ? idx + 1 : idx
      const ghiVal = rawGhi[radIdx]
      if (typeof ghiVal === 'number' && Number.isFinite(ghiVal) && ghiVal >= 0) {
        dayGhiWh += ghiVal
        dayHasGhi = true
      }

      const tVal = rawTemp[idx]
      if (typeof tVal === 'number' && Number.isFinite(tVal)) {
        tempSums[monthIdx] += tVal
        tempCounts[monthIdx] += 1
        if (tVal > dayMaxT) dayMaxT = tVal
        if (tVal < dayMinT) dayMinT = tVal
      }

      const wVal = rawWind[idx]
      if (typeof wVal === 'number' && Number.isFinite(wVal) && wVal >= 0) {
        windSums[monthIdx] += wVal
        windCounts[monthIdx] += 1
      }

      const rhVal = rawRh[idx]
      if (typeof rhVal === 'number' && Number.isFinite(rhVal)) {
        rhSums[monthIdx] += Math.max(0, Math.min(100, rhVal))
        rhCounts[monthIdx] += 1
      }

      const sVal = rawSnow[radIdx]
      if (typeof sVal === 'number' && Number.isFinite(sVal) && sVal > 0) {
        snowSumsCm[monthIdx] += sVal
      }
    }

    snowMonthYears[monthIdx].add(year)
    if (dayHasGhi) {
      ghiSumsWh[monthIdx] += dayGhiWh
      ghiDayCounts[monthIdx] += 1
      bucket.ghiSumWh += dayGhiWh
      bucket.hourCount += 24
    }
    if (dayMaxT > -Infinity) {
      highSums[monthIdx] += dayMaxT
      highCounts[monthIdx] += 1
    }
    if (dayMinT < Infinity) {
      lowSums[monthIdx] += dayMinT
      lowCounts[monthIdx] += 1
    }
  }

  // Pick the representative (closest-to-mean GHI) historical year for each calendar month (TMY stitching)
  const tmySourceYears = new Array<number>(12).fill(0)
  const hourlyGhiWm2 = new Float32Array(8760)
  const hourlyDniWm2 = new Float32Array(8760)
  const hourlyDhiWm2 = new Float32Array(8760)
  const hourlyTempC = new Float32Array(8760)
  const hasRawRh = rhCounts.some((c) => c > 0)
  const hourlyRelativeHumidityPct = hasRawRh ? new Float32Array(8760) : undefined
  const hourlyWindMs = new Float32Array(8760)
  const hourlySnowfallCm = new Float32Array(8760)
  const hourlySnowDepthCm = new Float32Array(8760)
  const dailyMeanTempC = new Float32Array(365)
  const dailyMaxTempC = new Float32Array(365)
  const dailyMeanRelativeHumidityPct = hasRawRh ? new Float32Array(365) : undefined

  let annualSnowfallCm = 0
  let totalWindSum = 0
  let totalRhSum = 0

  for (let m = 0; m < 12; m++) {
    const days = DAYS_IN_MONTH[m]
    const monthStartDay = MONTH_START_DAY_INDEX[m]
    const meanDailyGhiWh = ghiDayCounts[m] > 0 ? ghiSumsWh[m] / ghiDayCounts[m] : 0

    // Gather complete candidate years for this month
    const candidates: YearMonthBucket[] = []
    for (const b of buckets.values()) {
      if (b.month === m && b.hourCount >= (days - 2) * 24) {
        candidates.push(b)
      }
    }
    candidates.sort((a, b) => a.year - b.year)

    let chosen = candidates[candidates.length - 1]
    if (candidates.length > 0 && meanDailyGhiWh > 0) {
      let bestErr = Infinity
      for (const cand of candidates) {
        const candDaily = cand.ghiSumWh / Math.max(1, cand.hourCount / 24)
        const err = Math.abs(candDaily - meanDailyGhiWh)
        if (err < bestErr) {
          bestErr = err
          chosen = cand
        }
      }
    }

    if (!chosen) continue
    tmySourceYears[m] = chosen.year

    // Scale TMY month irradiance slightly (clamped ±8%) if chosen month differed slightly from
    // the 3-year mean so annual TMY GHI closely tracks the full multi-year climatology while
    // preserving authentic hour-to-hour weather & storm structure!
    const chosenDailyGhiWh = chosen.ghiSumWh / Math.max(1, chosen.hourCount / 24)
    const radScale =
      meanDailyGhiWh > 50 && chosenDailyGhiWh > 50
        ? Math.max(0.92, Math.min(1.08, meanDailyGhiWh / chosenDailyGhiWh))
        : 1.0

    for (let d = 0; d < days; d++) {
      const dayOfYearIdx = monthStartDay + d // 0..364
      const rawDayStart = chosen.dayStartIndices[d]
      if (rawDayStart < 0) continue

      // Determine exact political DST shift (integer hours, typically 0 or +1) on this calendar day
      const civilOffset = getUtcOffsetHoursForDayOfYear(timezone, dayOfYearIdx + 1, chosen.year)
      const dstShiftHours =
        civilOffset !== undefined ? Math.round(civilOffset - stdOffsetHours) : 0

      let dayTempSum = 0
      let dayTempMax = -Infinity
      let dayRhSum = 0

      for (let civilHr = 0; civilHr < 24; civilHr++) {
        // Local civil hour `civilHr` corresponds to standard-time hour `stdHr = civilHr - dstShiftHours`
        const rawStdIdx = Math.max(0, Math.min(n - 1, rawDayStart + civilHr - dstShiftHours))
        // Open-Meteo archive radiation/snowfall at index k+1 covers interval [k, k+1)
        const radIdx = Math.min(n - 1, rawStdIdx + 1)
        const nextInstIdx = Math.min(n - 1, rawStdIdx + 1)

        const outIdx = dayOfYearIdx * 24 + civilHr

        const ghi = Math.max(0, (rawGhi[radIdx] ?? 0) * radScale)
        const dni = Math.max(0, (rawDni[radIdx] ?? 0) * radScale)
        const dhi = Math.max(0, (rawDhi[radIdx] ?? 0) * radScale)

        // Average instantaneous start & end of hour for midpoint temperature & wind alignment
        const t0 = rawTemp[rawStdIdx]
        const t1 = rawTemp[nextInstIdx]
        const tempC =
          typeof t0 === 'number' && typeof t1 === 'number'
            ? (t0 + t1) / 2
            : typeof t0 === 'number'
              ? t0
              : typeof t1 === 'number'
                ? t1
                : 10

        const w0 = rawWind[rawStdIdx]
        const w1 = rawWind[nextInstIdx]
        const windMs = Math.max(
          0,
          typeof w0 === 'number' && typeof w1 === 'number'
            ? (w0 + w1) / 2
            : typeof w0 === 'number'
              ? w0
              : typeof w1 === 'number'
                ? w1
                : 2.0,
        )

        if (hourlyRelativeHumidityPct) {
          const rh0 = rawRh[rawStdIdx]
          const rh1 = rawRh[nextInstIdx]
          const fallbackRh = GENERAL_CLIMATE_DEFAULTS[m]?.avgRelativeHumidityPct ?? 50
          const rhPct = Math.max(
            0,
            Math.min(
              100,
              typeof rh0 === 'number' && typeof rh1 === 'number'
                ? (rh0 + rh1) / 2
                : typeof rh0 === 'number'
                  ? rh0
                  : typeof rh1 === 'number'
                    ? rh1
                    : fallbackRh,
            ),
          )
          hourlyRelativeHumidityPct[outIdx] = rhPct
          dayRhSum += rhPct
          totalRhSum += rhPct
        }

        const snowCm = Math.max(0, rawSnow[radIdx] ?? 0)
        // Open-Meteo Archive returns `snow_depth` in meters -> convert to cm
        const snowDepthCm = Math.max(0, (rawSnowDepth[rawStdIdx] ?? 0) * 100)

        hourlyGhiWm2[outIdx] = ghi
        hourlyDniWm2[outIdx] = dni
        hourlyDhiWm2[outIdx] = dhi
        hourlyTempC[outIdx] = tempC
        hourlyWindMs[outIdx] = windMs
        hourlySnowfallCm[outIdx] = snowCm
        hourlySnowDepthCm[outIdx] = snowDepthCm

        dayTempSum += tempC
        if (tempC > dayTempMax) dayTempMax = tempC
        annualSnowfallCm += snowCm
        totalWindSum += windMs
      }

      dailyMeanTempC[dayOfYearIdx] = dayTempSum / 24
      dailyMaxTempC[dayOfYearIdx] = dayTempMax > -Infinity ? dayTempMax : dayTempSum / 24
      if (dailyMeanRelativeHumidityPct) {
        dailyMeanRelativeHumidityPct[dayOfYearIdx] = dayRhSum / 24
      }
    }
  }

  const baselineCloudCoverPct: number[] = []
  const climate: MonthlyClimateData[] = MONTH_NAMES.map((monthName, month) => {
    const fallback = GENERAL_CLIMATE_DEFAULTS[month]
    const avgTempC =
      tempCounts[month] > 0
        ? Math.round((tempSums[month] / tempCounts[month]) * 10) / 10
        : fallback.avgTempC
    const avgHighTempC =
      highCounts[month] > 0
        ? Math.round((highSums[month] / highCounts[month]) * 10) / 10
        : Math.round((avgTempC + 7.5) * 10) / 10
    const avgLowTempC =
      lowCounts[month] > 0
        ? Math.round((lowSums[month] / lowCounts[month]) * 10) / 10
        : Math.round((avgTempC - 7.5) * 10) / 10
    const avgWindMs =
      windCounts[month] > 0
        ? Math.round((windSums[month] / windCounts[month]) * 10) / 10
        : fallback.avgWindMs
    const avgRelativeHumidityPct =
      rhCounts[month] > 0
        ? Math.round(rhSums[month] / rhCounts[month])
        : fallback.avgRelativeHumidityPct
    const monthYearCount = Math.max(1, snowMonthYears[month].size)
    const snowfallCm = Math.round((snowSumsCm[month] / monthYearCount) * 10) / 10

    let cloudCoverPct: number
    if (ghiDayCounts[month] > 0) {
      const measuredDailyGhiKwh = ghiSumsWh[month] / ghiDayCounts[month] / 1000
      const clearSkyDailyGhiKwh = computeClearSkyDailyGhiKwhM2(
        lat,
        lng,
        elevationM,
        month,
        timezone,
      )
      cloudCoverPct = deriveEffectiveSolarCloudPct(measuredDailyGhiKwh, clearSkyDailyGhiKwh)
    } else {
      cloudCoverPct = fallback.cloudCoverPct
    }
    baselineCloudCoverPct.push(cloudCoverPct)

    return {
      month,
      monthName,
      cloudCoverPct,
      avgTempC,
      avgHighTempC,
      avgLowTempC,
      avgWindMs,
      avgRelativeHumidityPct,
      snowfallCm,
      source: 'open-meteo',
    }
  })

  const siteWeather: SiteWeatherProfile = {
    timezone,
    utcOffsetSeconds,
    yearsAnalyzed: Math.max(1, yearsSet.size),
    tmySourceYears,
    hourlyGhiWm2,
    hourlyDniWm2,
    hourlyDhiWm2,
    hourlyTempC,
    ...(hourlyRelativeHumidityPct ? { hourlyRelativeHumidityPct } : {}),
    hourlyWindMs,
    hourlySnowfallCm,
    hourlySnowDepthCm,
    dailyMeanTempC,
    dailyMaxTempC,
    ...(dailyMeanRelativeHumidityPct ? { dailyMeanRelativeHumidityPct } : {}),
    baselineCloudCoverPct,
    annualSnowfallCm: Math.round(annualSnowfallCm * 10) / 10,
    annualAvgWindMs: Math.round((totalWindSum / 8760) * 10) / 10,
    ...(hourlyRelativeHumidityPct
      ? { annualAvgRelativeHumidityPct: Math.round(totalRhSum / 8760) }
      : {}),
  }

  return {
    climate,
    siteWeather,
    elevationM: typeof payload.elevation === 'number' ? Math.round(payload.elevation) : undefined,
  }
}

// In-memory site cache (~250 KB/entry, capped at 8 sites) to avoid redundant multi-year archive fetches
const siteWeatherCache = new Map<
  string,
  { climate: MonthlyClimateData[]; siteWeather?: SiteWeatherProfile; elevationM?: number }
>()

/**
 * Fetches 3-year historical hourly solar radiation (GHI, DNI, DHI), temperature, wind speed,
 * snowfall, snow depth, and site timezone from Open-Meteo Archive API (free, no API key, CORS-enabled),
 * synthesizing an 8,760-hour Typical Meteorological Year (TMY) profile.
 * Falls back gracefully to regional monthly defaults if offline or rate-limited.
 */
export async function fetchMonthlyClimateForLocation(
  lat: number,
  lng: number,
): Promise<{
  climate: MonthlyClimateData[]
  elevationM?: number
  siteWeather?: SiteWeatherProfile
}> {
  const cacheKey = `${lat.toFixed(2)},${lng.toFixed(2)}`
  const cached = siteWeatherCache.get(cacheKey)
  if (cached) {
    return {
      climate: cached.climate.map((c) => ({ ...c })),
      elevationM: cached.elevationM,
      siteWeather: cached.siteWeather,
    }
  }

  try {
    const endYear = Math.max(2024, new Date().getFullYear() - 1)
    const startYear = endYear - 2
    const url =
      `https://archive-api.open-meteo.com/v1/archive` +
      `?latitude=${lat.toFixed(4)}&longitude=${lng.toFixed(4)}` +
      `&start_date=${startYear}-01-01&end_date=${endYear}-12-31` +
      `&hourly=shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m,relative_humidity_2m,wind_speed_10m,snowfall,snow_depth` +
      `&wind_speed_unit=ms&timezone=auto`

    const controller = new AbortController()
    const timeout = globalThis.setTimeout(() => controller.abort(), 12000)
    const response = await fetch(url, { signal: controller.signal })
    globalThis.clearTimeout(timeout)

    if (!response.ok) {
      throw new Error(`Open-Meteo HTTP ${response.status}`)
    }

    const payload = (await response.json()) as OpenMeteoHourlyArchivePayload
    const result = buildSiteWeatherFromOpenMeteoArchive({ payload, lat, lng })

    if (siteWeatherCache.size >= 8) {
      const oldestKey = siteWeatherCache.keys().next().value
      if (oldestKey) siteWeatherCache.delete(oldestKey)
    }
    siteWeatherCache.set(cacheKey, result)

    return {
      climate: result.climate.map((c) => ({ ...c })),
      elevationM: result.elevationM,
      siteWeather: result.siteWeather,
    }
  } catch {
    return {
      climate: GENERAL_CLIMATE_DEFAULTS.map((c) => ({ ...c })),
    }
  }
}
