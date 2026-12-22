import type {
  MonthlyClimateData,
  ShadeProfile,
  SiteWeatherProfile,
  SolarPanelSpec,
} from '../types/models'

const DEG2RAD = Math.PI / 180
const RAD2DEG = 180 / Math.PI

/** Klein's standard representative day-of-year for each calendar month (Jan..Dec) */
export const REPRESENTATIVE_DAYS_OF_YEAR = [17, 47, 75, 105, 135, 162, 198, 228, 258, 288, 318, 344]

const DAYS_IN_MONTH_LOCAL = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

export interface SolarPosition {
  /** Degrees above horizon (-90 to +90) */
  altitudeDeg: number
  /** Degrees clockwise from True North (0=N, 90=E, 180=S, 270=W) */
  azimuthDeg: number
  /** Solar zenith angle in degrees (90 - altitude) */
  zenithDeg: number
}

// Memoized per-IANA-timezone 365-day UTC offset tables (hours, e.g. -7 winter / -6 summer for America/Denver)
const timezoneOffsetCache = new Map<string, Float32Array>()

function parseShortGmtOffsetHours(label: string): number | undefined {
  const trimmed = label.trim()
  if (trimmed === 'GMT' || trimmed === 'UTC') return 0
  const m = trimmed.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/i)
  if (!m) return undefined
  const sign = m[1] === '-' ? -1 : 1
  const hrs = Number(m[2])
  const mins = m[3] ? Number(m[3]) : 0
  return sign * (hrs + mins / 60)
}

/**
 * Computes the exact political UTC offset (in hours, including local Daylight Saving Time
 * transitions in both Northern and Southern Hemispheres and half-hour zones) for a given IANA
 * timezone and 1-based day-of-year (1..365) using the runtime's built-in `Intl.DateTimeFormat`.
 */
export function getUtcOffsetHoursForDayOfYear(
  timezone: string | undefined,
  dayOfYear: number,
  referenceYear = 2025,
): number | undefined {
  if (!timezone) return undefined
  const safeYear =
    Number.isFinite(referenceYear) && referenceYear >= 1970 && referenceYear <= 2100
      ? Math.round(referenceYear)
      : 2025
  const cacheKey = `${timezone}:${safeYear}`
  let table = timezoneOffsetCache.get(cacheKey)

  if (!table) {
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        timeZoneName: 'shortOffset',
      })
      table = new Float32Array(365)
      for (let d = 0; d < 365; d++) {
        // Sample at 12:00 UTC of day d to avoid 2 AM transition-edge ambiguity on DST switch days
        const utcDate = new Date(Date.UTC(safeYear, 0, 1 + d, 12, 0, 0))
        const parts = fmt.formatToParts(utcDate)
        const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value
        const parsed = tzPart ? parseShortGmtOffsetHours(tzPart) : undefined
        if (parsed === undefined) return undefined
        table[d] = parsed
      }
      timezoneOffsetCache.set(cacheKey, table)
    } catch {
      return undefined
    }
  }

  const idx = Math.max(0, Math.min(364, Math.round(dayOfYear) - 1))
  return table[idx]
}

/**
 * Evaluates the meteorological cloud transmittance curve `T(c) = 1 - 0.42c - 0.33c²`.
 */
export function cloudCoverToTransmittance(cloudCoverPct: number): number {
  const c = Math.min(1, Math.max(0, cloudCoverPct / 100))
  return Math.max(0.22, 1 - 0.42 * c - 0.33 * c * c)
}

/**
 * Converts local civil clock time (0..24, including political timezone offset & DST where observed)
 * into True Local Solar Time using Spencer's (1971) Equation of Time and exact site longitude.
 */
export function civilHourToLocalSolarHour(params: {
  civilHour: number
  dayOfYear: number
  latitudeDeg?: number
  longitudeDeg?: number
  observesDst?: boolean
  /** Optional IANA timezone identifier (e.g. "America/Denver", "Europe/Madrid", "Australia/Sydney") */
  timezone?: string
  /** Optional explicit political UTC offset in hours on `dayOfYear` (overrides timezone/heuristic) */
  utcOffsetHours?: number
}): number {
  const {
    civilHour,
    dayOfYear,
    latitudeDeg = 39.74,
    longitudeDeg,
    observesDst,
    timezone,
    utcOffsetHours,
  } = params

  const gamma = (2 * Math.PI * (dayOfYear - 1)) / 365
  // Spencer (1971) Equation of Time in minutes
  const eotMinutes =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma))

  const resolvedUtcOffset =
    utcOffsetHours ?? getUtcOffsetHoursForDayOfYear(timezone, dayOfYear)

  if (resolvedUtcOffset !== undefined && longitudeDeg !== undefined) {
    // Exact political timezone + DST conversion:
    // Local Solar Time = Civil Clock Time + (Longitude / 15) - UTC_Offset + EoT/60
    return civilHour + longitudeDeg / 15 - resolvedUtcOffset + eotMinutes / 60
  }

  // Fallback when IANA timezone is unavailable (offline / synthetic tests):
  // Longitude correction relative to nearest 15° standard meridian
  const lngOffsetHours =
    longitudeDeg !== undefined
      ? (longitudeDeg - Math.round(longitudeDeg / 15) * 15) / 15
      : 0

  // Excludes Arizona (approx 31.3°–37.0°N, -114.85° to -109.05°W) when coordinates fall there
  const inArizonaNoDst =
    longitudeDeg !== undefined &&
    latitudeDeg >= 31.3 &&
    latitudeDeg < 37.0 &&
    longitudeDeg >= -114.85 &&
    longitudeDeg < -109.05

  let dstOffsetHours = 0
  if (latitudeDeg >= 0) {
    // Northern Hemisphere mid-latitude DST (~2nd Sun Mar DOY 70 to ~1st Sun Nov DOY 308)
    const useDst = observesDst ?? (latitudeDeg >= 18 && !inArizonaNoDst)
    dstOffsetHours = useDst && dayOfYear >= 70 && dayOfYear <= 308 ? 1 : 0
  } else {
    // Southern Hemisphere mid-latitude DST (~1st Sun Oct DOY 278 to ~1st Sun Apr DOY 95)
    const useDst = observesDst ?? latitudeDeg <= -18
    dstOffsetHours = useDst && (dayOfYear >= 278 || dayOfYear <= 95) ? 1 : 0
  }

  return civilHour - dstOffsetHours + lngOffsetHours + eotMinutes / 60
}

/**
 * Computes accurate solar altitude and azimuth using Spencer's Fourier equations
 * for solar declination and singularity-free two-argument atan2 spherical trigonometry.
 * `localSolarHour` is fractional hour in true local solar time (12.0 = solar noon).
 */
export function computeSolarPosition(
  latitudeDeg: number,
  dayOfYear: number,
  localSolarHour: number,
): SolarPosition {
  // Fractional year gamma (radians)
  const gamma = (2 * Math.PI * (dayOfYear - 1)) / 365

  // Solar declination angle (radians) — Spencer (1971)
  const declRad =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma)

  // Hour angle in radians (negative morning, 0 solar noon, positive afternoon)
  const hourAngleDeg = (localSolarHour - 12) * 15
  const hourAngleRad = hourAngleDeg * DEG2RAD
  const latRad = latitudeDeg * DEG2RAD

  // Solar elevation / altitude
  const sinAlt =
    Math.sin(latRad) * Math.sin(declRad) +
    Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad)
  const clampedSinAlt = Math.max(-1, Math.min(1, sinAlt))
  const altRad = Math.asin(clampedSinAlt)
  const altitudeDeg = altRad * RAD2DEG
  const zenithDeg = 90 - altitudeDeg

  // Singularity-free solar azimuth clockwise from True North (0=N, 90=E, 180=S, 270=W)
  // Exact across both Northern & Southern hemispheres, tropics, and poles
  const sinAz = -Math.cos(declRad) * Math.sin(hourAngleRad)
  const cosAz =
    Math.sin(declRad) * Math.cos(latRad) -
    Math.cos(declRad) * Math.sin(latRad) * Math.cos(hourAngleRad)
  const azimuthDeg = (((Math.atan2(sinAz, cosAz) * RAD2DEG) % 360) + 360) % 360

  return {
    altitudeDeg,
    azimuthDeg,
    zenithDeg,
  }
}

// LRU cache of precomputed 8,760-hour site solar geometry (depends ONLY on lat/lng/timezone)
const siteSun8760Cache = new Map<string, SolarPosition[]>()

/**
 * Precomputes all 8,760 hourly SolarPositions (365 days × 24 local civil clock hours) for a site
 * (cached per site coordinates & timezone so tilt/azimuth/shade/panel edits reuse geometry instantly).
 */
export function precomputeSiteSolarPositions8760(params: {
  latitudeDeg: number
  longitudeDeg?: number
  timezone?: string
}): SolarPosition[] {
  const { latitudeDeg, longitudeDeg, timezone } = params
  const cacheKey = `${latitudeDeg.toFixed(4)}:${longitudeDeg !== undefined ? longitudeDeg.toFixed(4) : 'none'}:${timezone ?? 'auto'}`
  const cached = siteSun8760Cache.get(cacheKey)
  if (cached) return cached

  const positions = new Array<SolarPosition>(8760)
  for (let d = 0; d < 365; d++) {
    const dayOfYear = d + 1
    const utcOffsetHours = getUtcOffsetHoursForDayOfYear(timezone, dayOfYear)
    for (let h = 0; h < 24; h++) {
      const solarHour = civilHourToLocalSolarHour({
        civilHour: h + 0.5,
        dayOfYear,
        latitudeDeg,
        longitudeDeg,
        timezone,
        utcOffsetHours,
      })
      positions[d * 24 + h] = computeSolarPosition(latitudeDeg, dayOfYear, solarHour)
    }
  }
  if (siteSun8760Cache.size >= 6) {
    const oldest = siteSun8760Cache.keys().next().value
    if (oldest) siteSun8760Cache.delete(oldest)
  }
  siteSun8760Cache.set(cacheKey, positions)
  return positions
}

/**
 * Computes cosine of the 3D angle of incidence (AOI) between the incoming sun ray
 * and the surface normal of a roof plane with tilt `tiltDeg` and facing `azimuthDeg`.
 */
export function computeCosAngleOfIncidence(
  sun: SolarPosition,
  roofTiltDeg: number,
  roofAzimuthDeg: number,
): number {
  if (sun.altitudeDeg <= 0) return 0
  const altRad = sun.altitudeDeg * DEG2RAD
  const tiltRad = roofTiltDeg * DEG2RAD
  const azDiffRad = (sun.azimuthDeg - roofAzimuthDeg) * DEG2RAD

  const cosTheta =
    Math.sin(altRad) * Math.cos(tiltRad) +
    Math.cos(altRad) * Math.sin(tiltRad) * Math.cos(azDiffRad)

  return Math.max(0, cosTheta)
}

/**
 * Directional horizon & obstruction shading attenuation factor (0..1) where 1 = unshaded.
 */
export function computeShadeTransmittance(
  sun: SolarPosition,
  shade: ShadeProfile,
): { beamFactor: number; diffuseFactor: number } {
  const overallFrac = Math.min(0.85, Math.max(0, shade.overallPct / 100))
  let directionalBlock = 0

  if (sun.altitudeDeg > 0) {
    const az = sun.azimuthDeg
    const alt = sun.altitudeDeg

    // Smooth cosine directional lobes (half-width 78°) so SE/SW low-sun tracks blend naturally
    // without discontinuous step jumps at 140° or 220° (critical for Oct–Mar afternoon tree shadows).
    const lobeWeight = (centerAz: number, halfWidthDeg: number): number => {
      let diff = Math.abs(az - centerAz)
      if (diff > 180) diff = 360 - diff
      if (diff >= halfWidthDeg) return 0
      return Math.cos(((diff / halfWidthDeg) * Math.PI) / 2)
    }

    // Horizon-elevation altitude curves:
    // High summer sun (>66°) clears nearby southern trees, whereas low autumn/winter sun (<34°) is heavily blocked.
    const southAltWeight = Math.max(0.08, Math.min(1, (68 - alt) / 36))
    const eastWestAltWeight = Math.max(0.25, Math.min(1, (68 - alt) / 38))

    const eastPct = Math.min(100, Math.max(0, shade.morningEastPct))
    const southPct = Math.min(100, Math.max(0, shade.middaySouthPct))
    const westPct = Math.min(100, Math.max(0, shade.afternoonWestPct))

    const eastBlock = (eastPct / 100) * lobeWeight(95, 78) * eastWestAltWeight
    const southBlock = (southPct / 100) * lobeWeight(180, 78) * southAltWeight
    const westBlock = (westPct / 100) * lobeWeight(265, 78) * eastWestAltWeight

    // Combine overlapping directional obstructions multiplicatively (independent horizon blockers)
    directionalBlock = Math.min(1, Math.max(0, 1 - (1 - eastBlock) * (1 - southBlock) * (1 - westBlock)))
  }

  const beamFactor = Math.min(1, Math.max(0.05, (1 - overallFrac) * (1 - Math.min(0.95, directionalBlock))))
  // Diffuse sky light is only partially attenuated by directional trees/buildings
  const diffuseFactor = Math.min(
    1,
    Math.max(0.2, 1 - overallFrac * 0.55 - directionalBlock * 0.25),
  )

  return { beamFactor, diffuseFactor }
}

/**
 * Faiman (2008) / IEC 61853 wind-cooled PV cell temperature model (°C).
 * Captures both hot stagnant-air roof heating and breezy high-altitude convective cooling.
 * Flush rooftop mounting uses `U0 = 23.0, U1 = 4.5` with rooftop boundary-layer wind factor `0.85`.
 */
export function computeFaimanCellTempC(
  ambientTempC: number,
  poaWm2: number,
  windSpeed10mMs = 2.0,
  mounting: 'roof-flush' | 'open-rack' = 'roof-flush',
): number {
  if (poaWm2 <= 0) return ambientTempC
  const clampedWind = Math.max(0, Math.min(25, windSpeed10mMs))
  const u0 = mounting === 'open-rack' ? 25.0 : 23.0
  const u1 = mounting === 'open-rack' ? 6.84 : 4.5
  const effectiveWind = mounting === 'open-rack' ? clampedWind : clampedWind * 0.85
  return ambientTempC + poaWm2 / (u0 + u1 * effectiveWind)
}

/**
 * Transposes horizontal/normal irradiance components (GHI, DNI, DHI in W/m²) onto a tilted roof
 * plane using 3D angle-of-incidence, ASHRAE glass Fresnel IAM, Hay-Davies anisotropic circumsolar
 * + isotropic sky diffuse, snow-depth-aware ground albedo, and directional tree/horizon shading.
 */
export function computePoaFromIrradianceComponents(params: {
  sun: SolarPosition
  dayOfYear: number
  ghiWm2: number
  dniWm2: number
  dhiWm2: number
  roofTiltDeg: number
  roofAzimuthDeg: number
  avgTempC: number
  groundSnowDepthCm?: number
  shade: ShadeProfile
}): {
  poaWm2: number
  unshadedPoaWm2: number
} {
  const {
    sun,
    dayOfYear,
    ghiWm2,
    dniWm2,
    dhiWm2,
    roofTiltDeg,
    roofAzimuthDeg,
    avgTempC,
    groundSnowDepthCm = 0,
    shade,
  } = params

  if (ghiWm2 <= 0.1 && dniWm2 <= 0.1 && dhiWm2 <= 0.1) {
    return { poaWm2: 0, unshadedPoaWm2: 0 }
  }

  const tiltRad = roofTiltDeg * DEG2RAD
  const skyViewFactor = (1 + Math.cos(tiltRad)) / 2
  const diffuseIam = 0.97
  const albedo = groundSnowDepthCm >= 2 ? 0.55 : avgTempC <= 1.5 ? 0.34 : 0.2
  const groundPoa = Math.max(0, ghiWm2) * albedo * ((1 - Math.cos(tiltRad)) / 2) * diffuseIam

  // Twilight guard: near sunrise/sunset (altitude <= 1°), treat residual measured flux as pure isotropic diffuse
  if (sun.altitudeDeg <= 1.0) {
    const twilightDiffuse = Math.max(0, dhiWm2 > 0 ? dhiWm2 : ghiWm2) * skyViewFactor * diffuseIam
    const unshadedPoaWm2 = Math.max(0, twilightDiffuse + groundPoa)
    const { diffuseFactor } = computeShadeTransmittance(sun, shade)
    return {
      poaWm2: unshadedPoaWm2 * diffuseFactor,
      unshadedPoaWm2,
    }
  }

  const b = (2 * Math.PI * (dayOfYear - 3)) / 365
  const i0 = 1361 * (1 + 0.033 * Math.cos(b))
  const sinAlt = Math.sin(sun.altitudeDeg * DEG2RAD)

  const cosTheta = computeCosAngleOfIncidence(sun, roofTiltDeg, roofAzimuthDeg)
  const beamIam = cosTheta > 0.05 ? Math.max(0, 1 - 0.05 * (1 / cosTheta - 1)) : 0

  // Direct beam on tilted roof (including angle-dependent glass reflection IAM)
  const beamPoaUnshaded = Math.max(0, dniWm2) * cosTheta * beamIam

  // Hay-Davies circumsolar + isotropic sky diffuse model (clamped rb guards low-sun artifacts)
  const anisotropyIndex = Math.min(0.85, Math.max(0, dniWm2) / i0)
  const rb = cosTheta / Math.max(0.12, sinAlt)
  const diffusePoaUnshaded =
    Math.max(0, dhiWm2) *
    (anisotropyIndex * Math.min(2.2, rb) * beamIam +
      (1 - anisotropyIndex) * skyViewFactor * diffuseIam)

  const unshadedPoaWm2 = Math.max(0, beamPoaUnshaded + diffusePoaUnshaded + groundPoa)
  const { beamFactor, diffuseFactor } = computeShadeTransmittance(sun, shade)
  const poaWm2 = Math.max(
    0,
    beamPoaUnshaded * beamFactor + diffusePoaUnshaded * diffuseFactor + groundPoa * diffuseFactor,
  )

  return { poaWm2, unshadedPoaWm2 }
}

/**
 * Calculates Plane-of-Array (POA) irradiance (W/m²) at a specific hour using clear-sky
 * Meinel/ASHRAE + Kasten-Young elevation air mass + Kasten-Czeplak cloud attenuation.
 * Used for clear-sky reference derivation and offline/parametric mode when hourly TMY data isn't loaded.
 */
export function computeHourlyPoaIrradiance(params: {
  latitudeDeg: number
  longitudeDeg?: number
  elevationM: number
  dayOfYear: number
  hour: number // 0..23 local civil clock hour (evaluated at midpoint hour + 0.5)
  roofTiltDeg: number
  roofAzimuthDeg: number
  cloudCoverPct: number
  avgTempC: number
  shade: ShadeProfile
  timezone?: string
  utcOffsetHours?: number
}): {
  poaWm2: number
  unshadedPoaWm2: number
  ghiWm2: number
  sun: SolarPosition
} {
  const {
    latitudeDeg,
    longitudeDeg,
    elevationM,
    dayOfYear,
    hour,
    roofTiltDeg,
    roofAzimuthDeg,
    cloudCoverPct,
    avgTempC,
    shade,
    timezone,
    utcOffsetHours,
  } = params

  // Convert civil clock midpoint (hour + 0.5) to true local solar hour (accounting for political TZ, DST, longitude & EoT)
  const solarHour = civilHourToLocalSolarHour({
    civilHour: hour + 0.5,
    dayOfYear,
    latitudeDeg,
    longitudeDeg,
    timezone,
    utcOffsetHours,
  })
  const sun = computeSolarPosition(latitudeDeg, dayOfYear, solarHour)

  if (sun.altitudeDeg <= 1.0) {
    return { poaWm2: 0, unshadedPoaWm2: 0, ghiWm2: 0, sun }
  }

  // Extraterrestrial normal irradiance (W/m²) with orbital eccentricity (perihelion ~Jan 3)
  const b = (2 * Math.PI * (dayOfYear - 3)) / 365
  const i0 = 1361 * (1 + 0.033 * Math.cos(b))

  // Kasten-Young (1989) relative air mass
  const alt = sun.altitudeDeg
  const sinAlt = Math.sin(alt * DEG2RAD)
  const amSeaLevel = 1 / (sinAlt + 0.50572 * Math.pow(alt + 6.07995, -1.6364))
  // Pressure/elevation correction (e.g. ~2000m elevation -> pressure ratio ~0.79)
  const pressureRatio = Math.exp(-Math.max(0, elevationM) / 8434)
  const am = Math.max(0.65, amSeaLevel * pressureRatio)

  // Clear-sky DNI (Meinel clear-sky model with typical atmospheric aerosol/water-vapor factor 0.94)
  const clearDni = 0.94 * i0 * Math.pow(0.7, Math.pow(am, 0.678))
  // ASHRAE-style clear-sky diffuse horizontal irradiance: Rayleigh sky scatter stays substantial at low sun angles
  const clearDhi = clearDni * (0.092 + 0.028 * pressureRatio) * Math.pow(sinAlt, 0.25)
  const clearGhi = clearDni * sinAlt + clearDhi

  // Meteorological monthly-average cloud cover transmittance (calibrated to NREL TMY3 / NASA POWER)
  const cloudFrac = Math.min(1, Math.max(0, cloudCoverPct / 100))
  const cloudTransmittance = cloudCoverToTransmittance(cloudCoverPct)
  const ghiWm2 = clearGhi * cloudTransmittance

  // Separate GHI into Beam (DNI) and Diffuse (DHI): seamlessly matches clearDhi at 0% cloud and rises to ~92% overcast
  const clearSkyDiffuseFrac = clearGhi > 0 ? Math.min(0.65, clearDhi / clearGhi) : 0.12
  const diffuseFraction = Math.min(
    0.94,
    clearSkyDiffuseFrac + (0.92 - clearSkyDiffuseFrac) * Math.pow(cloudFrac, 1.75),
  )
  const dhiWm2 = ghiWm2 * diffuseFraction
  const dniWm2 = sinAlt > 0.02 ? Math.max(0, (ghiWm2 - dhiWm2) / sinAlt) : 0

  const { poaWm2, unshadedPoaWm2 } = computePoaFromIrradianceComponents({
    sun,
    dayOfYear,
    ghiWm2,
    dniWm2,
    dhiWm2,
    roofTiltDeg,
    roofAzimuthDeg,
    avgTempC,
    shade,
  })

  return { poaWm2, unshadedPoaWm2, ghiWm2, sun }
}

/**
 * Marion / Townsend tilt-dependent rooftop snow-cover accumulation & shedding model across 8,760 hours.
 * Tracks snow depth sitting on glass solar modules (`panelSnowCm`) with:
 *  - Tilt-dependent snow catch (`cos(tilt)`), zero catch >= 65°
 *  - Glass-interface radiative + ambient melt-slide criterion (`tempC + POA / 80 > 0`) scaled by `sin(tilt)^1.35`
 *  - Pure thermal + radiative melting for flat/shallow roofs
 *  - Continuous late-December warm-up pass so Jan 1 enters with realistic snowpack state
 *
 * Returns an 8,760-element `Float32Array` of optical snow transmittance factors in `[0.05, 1.0]`.
 */
export function simulateHourlySnowTransmittance8760(params: {
  hourlySnowfallCm: Float32Array
  hourlySnowDepthCm: Float32Array
  hourlyTempC: Float32Array
  hourlyPoaWm2: Float32Array
  roofTiltDeg: number
}): Float32Array {
  const { hourlySnowfallCm, hourlySnowDepthCm, hourlyTempC, hourlyPoaWm2, roofTiltDeg } = params
  const transmittance = new Float32Array(8760)
  const clampedTilt = Math.max(0, Math.min(90, roofTiltDeg))
  const tiltRad = clampedTilt * DEG2RAD
  const sinTilt = Math.sin(tiltRad)
  const cosTilt = Math.cos(tiltRad)
  const slideSlopeFactor = sinTilt > 0.08 ? 1.55 * Math.pow(sinTilt, 1.45) : 0

  let panelSnowCm = 0

  const stepHour = (idx: number): number => {
    const snowfall = hourlySnowfallCm[idx] ?? 0
    const groundDepth = hourlySnowDepthCm[idx] ?? 0
    const tempC = hourlyTempC[idx] ?? 5
    const poaWm2 = hourlyPoaWm2[idx] ?? 0

    // 1. Accumulation on panels during snowfall
    if (snowfall > 0 && clampedTilt < 65) {
      const stickFrac = tempC > 2.5 ? 0.12 : cosTilt
      panelSnowCm += snowfall * stickFrac
      if (panelSnowCm > 120) panelSnowCm = 120
    }

    // 2. Glass-interface sliding & thermal/solar melting
    if (panelSnowCm > 0) {
      const meltDrive = tempC + poaWm2 / 85
      let lossCm = 0

      if (meltDrive > 0 && slideSlopeFactor > 0) {
        // Steep glass modules shed snow rapidly once meltwater lubricates the glass interface
        lossCm += slideSlopeFactor * Math.min(4.5, meltDrive)
      }
      if (tempC > 0.5) {
        lossCm += 0.32 * (tempC - 0.5)
      }
      if (meltDrive > 1.0 && poaWm2 > 20) {
        // Fresh white snow reflects ~82% of sunlight below freezing; wet snow above 0°C melts faster
        const radMeltCoeff = tempC > 0 ? 0.0012 : 0.00045
        lossCm += radMeltCoeff * poaWm2
      }
      // If surrounding ground has completely melted bare in warm air, panels clear quickly
      if (groundDepth <= 0.1 && tempC > 2.0) {
        lossCm += 1.2
      }

      panelSnowCm = Math.max(0, panelSnowCm - lossCm)
    }

    return panelSnowCm <= 0.2 ? 1.0 : Math.max(0.05, Math.exp(-0.55 * panelSnowCm))
  }

  // 14-day late-December warm-up so Jan 1 begins with continuous winter snowpack state
  const warmupStart = 8760 - 14 * 24
  for (let i = warmupStart; i < 8760; i++) {
    stepHour(i)
  }

  for (let i = 0; i < 8760; i++) {
    transmittance[i] = stepHour(i)
  }

  return transmittance
}

/**
 * Computes hourly AC output (kW) for a single solar panel mounted on a specific roof plane,
 * incorporating wind-cooled Faiman cell temperature, directional shade, snow-cover shedding,
 * and inverter/system losses.
 *
 * When `siteWeather` (8,760-hour Open-Meteo TMY) is provided, simulates all 365 days × 24 hours
 * using real measured GHI/DNI/DHI, ambient temperature, wind speed, snowfall, snow depth, and
 * exact political timezone alignment; otherwise falls back cleanly to the 12-month parametric model.
 */
export function computeMonthlyHourlyPanelOutputKw(params: {
  latitudeDeg: number
  longitudeDeg?: number
  elevationM: number
  roofTiltDeg: number
  roofAzimuthDeg: number
  shade: ShadeProfile
  panelSpec: SolarPanelSpec
  climate: MonthlyClimateData[]
  inverterEfficiency?: number
  siteWeather?: SiteWeatherProfile
  precomputedSun8760?: SolarPosition[]
}): {
  monthlyHourlyKw: number[][]
  dailyHourlyKw?: Float32Array
  annualKwh: number
  unshadedAnnualKwh: number
  effectiveShadeLossPct: number
  annualSnowLossPct: number
  weatherModel: 'hourly-tmy-8760' | 'monthly-parametric'
} {
  const {
    latitudeDeg,
    longitudeDeg,
    elevationM,
    roofTiltDeg,
    roofAzimuthDeg,
    shade,
    panelSpec,
    climate,
    inverterEfficiency = 0.975, // Hybrid solar-to-grid inverter efficiency
    siteWeather,
    precomputedSun8760,
  } = params

  // Standard PVWatts-aligned non-inverter DC losses: soiling (2%), mismatch/wiring (4%), LID/nameplate/availability (4.5%)
  const dcSystemDerate = 0.895
  const panelKwStc = panelSpec.wattageW / 1000
  const tempCoeff = panelSpec.tempCoeffPctPerC / 100 // e.g. -0.0034

  // =========================================================================
  // HIGH-FIDELITY 8,760-HOUR TMY MODE (Open-Meteo Hourly DNI/DHI/Wind/Snow)
  // =========================================================================
  if (siteWeather && siteWeather.hourlyGhiWm2.length === 8760) {
    const sun8760 =
      precomputedSun8760 && precomputedSun8760.length === 8760
        ? precomputedSun8760
        : precomputeSiteSolarPositions8760({
            latitudeDeg,
            longitudeDeg,
            timezone: siteWeather.timezone,
          })

    // Honor any user Step 04 custom cloud-cover overrides by scaling that month's irradiance smoothly
    const monthIrrScale = new Float32Array(12)
    for (let m = 0; m < 12; m++) {
      if (climate[m]?.source === 'custom') {
        const baseCloud = siteWeather.baselineCloudCoverPct[m] ?? climate[m].cloudCoverPct
        const ratio =
          cloudCoverToTransmittance(climate[m].cloudCoverPct) /
          Math.max(0.22, cloudCoverToTransmittance(baseCloud))
        monthIrrScale[m] = Math.max(0.25, Math.min(2.2, ratio))
      } else {
        monthIrrScale[m] = 1.0
      }
    }

    const hourlyPoa = new Float32Array(8760)
    const hourlyUnshadedPoa = new Float32Array(8760)

    // Precompute plane trigonometry & shade constants once outside the 8,760-hour inner loop
    const tiltRad = roofTiltDeg * DEG2RAD
    const cosTilt = Math.cos(tiltRad)
    const sinTilt = Math.sin(tiltRad)
    const skyViewFactor = (1 + cosTilt) * 0.5
    const groundViewFactor = (1 - cosTilt) * 0.5
    const diffuseIam = 0.97
    const overallFrac = Math.min(0.85, Math.max(0, shade.overallPct / 100))
    const eastFrac = shade.morningEastPct / 100
    const southFrac = shade.middaySouthPct / 100
    const westFrac = shade.afternoonWestPct / 100
    const hasDirectionalShade = eastFrac > 0 || southFrac > 0 || westFrac > 0
    const hasAnyShade = overallFrac > 0 || hasDirectionalShade

    const ghiArr = siteWeather.hourlyGhiWm2
    const dniArr = siteWeather.hourlyDniWm2
    const dhiArr = siteWeather.hourlyDhiWm2
    const tempArr = siteWeather.hourlyTempC
    const snowDepthArr = siteWeather.hourlySnowDepthCm

    let dayCursor = 0
    for (let m = 0; m < 12; m++) {
      const days = DAYS_IN_MONTH_LOCAL[m]
      const irrScale = monthIrrScale[m]
      for (let d = 0; d < days; d++) {
        const dayOfYear = dayCursor + 1
        const i0 = 1361 * (1 + 0.033 * Math.cos((2 * Math.PI * (dayOfYear - 3)) / 365))
        const dayBase = dayCursor * 24

        for (let h = 0; h < 24; h++) {
          const idx = dayBase + h
          const ghi = ghiArr[idx] * irrScale
          const dni = dniArr[idx] * irrScale
          const dhi = dhiArr[idx] * irrScale
          if (ghi <= 0.1 && dni <= 0.1 && dhi <= 0.1) continue

          const sun = sun8760[idx]
          const alt = sun.altitudeDeg
          const albedo = snowDepthArr[idx] >= 2 ? 0.55 : tempArr[idx] <= 1.5 ? 0.34 : 0.2
          const groundPoa = (ghi > 0 ? ghi : 0) * albedo * groundViewFactor * diffuseIam

          let beamPoaUnshaded = 0
          let diffusePoaUnshaded = 0

          if (alt <= 1.0) {
            diffusePoaUnshaded = (dhi > 0 ? dhi : ghi > 0 ? ghi : 0) * skyViewFactor * diffuseIam
          } else {
            const altRad = alt * DEG2RAD
            const sinAlt = Math.sin(altRad)
            const cosAlt = Math.cos(altRad)
            const cosTheta = Math.max(
              0,
              sinAlt * cosTilt + cosAlt * sinTilt * Math.cos((sun.azimuthDeg - roofAzimuthDeg) * DEG2RAD),
            )
            const beamIam = cosTheta > 0.05 ? Math.max(0, 1 - 0.05 * (1 / cosTheta - 1)) : 0
            const posDni = dni > 0 ? dni : 0
            const posDhi = dhi > 0 ? dhi : 0
            beamPoaUnshaded = posDni * cosTheta * beamIam
            const anisotropy = Math.min(0.85, posDni / i0)
            const rb = Math.min(2.2, cosTheta / Math.max(0.12, sinAlt))
            diffusePoaUnshaded =
              posDhi * (anisotropy * rb * beamIam + (1 - anisotropy) * skyViewFactor * diffuseIam)
          }

          const unshadedPoa = Math.max(0, beamPoaUnshaded + diffusePoaUnshaded + groundPoa)
          hourlyUnshadedPoa[idx] = unshadedPoa

          if (!hasAnyShade) {
            hourlyPoa[idx] = unshadedPoa
          } else {
            let directionalBlock = 0
            if (hasDirectionalShade && alt > 0) {
              const az = sun.azimuthDeg
              let eastBlock = 0
              let southBlock = 0
              let westBlock = 0
              const ewAltWeight = Math.max(0.25, Math.min(1, (68 - alt) / 38))
              if (eastFrac > 0) {
                let diff = Math.abs(az - 95)
                if (diff > 180) diff = 360 - diff
                if (diff < 78) eastBlock = eastFrac * Math.cos(((diff / 78) * Math.PI) / 2) * ewAltWeight
              }
              if (southFrac > 0) {
                let diff = Math.abs(az - 180)
                if (diff > 180) diff = 360 - diff
                if (diff < 78) {
                  const sAltWeight = Math.max(0.08, Math.min(1, (68 - alt) / 36))
                  southBlock = southFrac * Math.cos(((diff / 78) * Math.PI) / 2) * sAltWeight
                }
              }
              if (westFrac > 0) {
                let diff = Math.abs(az - 265)
                if (diff > 180) diff = 360 - diff
                if (diff < 78) westBlock = westFrac * Math.cos(((diff / 78) * Math.PI) / 2) * ewAltWeight
              }
              directionalBlock = 1 - (1 - eastBlock) * (1 - southBlock) * (1 - westBlock)
            }
            const beamFactor = Math.max(0.05, (1 - overallFrac) * (1 - Math.min(0.95, directionalBlock)))
            const diffuseFactor = Math.max(0.2, 1 - overallFrac * 0.55 - directionalBlock * 0.25)
            hourlyPoa[idx] = Math.max(
              0,
              beamPoaUnshaded * beamFactor + (diffusePoaUnshaded + groundPoa) * diffuseFactor,
            )
          }
        }
        dayCursor++
      }
    }

    const snowTrans8760 = simulateHourlySnowTransmittance8760({
      hourlySnowfallCm: siteWeather.hourlySnowfallCm,
      hourlySnowDepthCm: siteWeather.hourlySnowDepthCm,
      hourlyTempC: siteWeather.hourlyTempC,
      hourlyPoaWm2: hourlyPoa,
      roofTiltDeg,
    })

    const dailyHourlyKw = new Float32Array(8760)
    const monthlyHourlyKw: number[][] = Array.from({ length: 12 }, () =>
      new Array<number>(24).fill(0),
    )

    let annualKwh = 0
    let snowFreeAnnualKwh = 0
    let unshadedAnnualKwh = 0

    dayCursor = 0
    for (let m = 0; m < 12; m++) {
      const days = DAYS_IN_MONTH_LOCAL[m]
      const monthSums = monthlyHourlyKw[m]
      for (let d = 0; d < days; d++) {
        for (let h = 0; h < 24; h++) {
          const idx = dayCursor * 24 + h
          const poa = hourlyPoa[idx]
          const unshadedPoa = hourlyUnshadedPoa[idx]
          const ambTempC = siteWeather.hourlyTempC[idx]
          const windMs = siteWeather.hourlyWindMs[idx]
          const snowFactor = snowTrans8760[idx]

          if (poa > 0) {
            const cellTempC = computeFaimanCellTempC(ambTempC, poa, windMs, 'roof-flush')
            const tempFactor = Math.max(0.72, Math.min(1.12, 1 + tempCoeff * (cellTempC - 25)))
            const snowFreeAcKw =
              panelKwStc * (poa / 1000) * tempFactor * dcSystemDerate * inverterEfficiency
            const acKw = Math.max(0, snowFreeAcKw * snowFactor)
            dailyHourlyKw[idx] = acKw
            monthSums[h] += acKw
            annualKwh += acKw
            snowFreeAnnualKwh += Math.max(0, snowFreeAcKw)
          }

          if (unshadedPoa > 0) {
            const cellTempU = computeFaimanCellTempC(ambTempC, unshadedPoa, windMs, 'roof-flush')
            const tempFactorU = Math.max(0.72, Math.min(1.12, 1 + tempCoeff * (cellTempU - 25)))
            const unshadedKw =
              panelKwStc *
              (unshadedPoa / 1000) *
              tempFactorU *
              dcSystemDerate *
              inverterEfficiency *
              snowFactor
            unshadedAnnualKwh += Math.max(0, unshadedKw)
          }
        }
        dayCursor++
      }
      for (let h = 0; h < 24; h++) {
        monthSums[h] /= days
      }
    }

    const effectiveShadeLossPct =
      unshadedAnnualKwh > 0
        ? Math.max(0, Math.min(100, ((unshadedAnnualKwh - annualKwh) / unshadedAnnualKwh) * 100))
        : 0
    const annualSnowLossPct =
      snowFreeAnnualKwh > 0
        ? Math.max(0, Math.min(100, ((snowFreeAnnualKwh - annualKwh) / snowFreeAnnualKwh) * 100))
        : 0

    return {
      monthlyHourlyKw,
      dailyHourlyKw,
      annualKwh,
      unshadedAnnualKwh,
      effectiveShadeLossPct,
      annualSnowLossPct: Math.round(annualSnowLossPct * 10) / 10,
      weatherModel: 'hourly-tmy-8760',
    }
  }

  // =========================================================================
  // PARAMETRIC 12-MONTH FALLBACK MODE (Offline / Regional Defaults / Unit Tests)
  // =========================================================================
  const monthlyHourlyKw: number[][] = []
  let annualKwh = 0
  let unshadedAnnualKwh = 0

  for (let m = 0; m < 12; m++) {
    const dayOfYear = REPRESENTATIVE_DAYS_OF_YEAR[m]
    const monthClimate = climate[m] ?? { cloudCoverPct: 30, avgTempC: 10 }
    const hourly: number[] = new Array<number>(24).fill(0)
    const isDstMonth =
      latitudeDeg >= 0 ? dayOfYear >= 70 && dayOfYear <= 308 : dayOfYear >= 278 || dayOfYear <= 95
    const peakTempHour = isDstMonth ? 16 : 15 // Warmest ambient hour ~3 PM standard / ~4 PM DST
    const monthWindMs = monthClimate.avgWindMs ?? 2.35 // At 2.35 m/s, Faiman matches NOCT 45°C

    for (let h = 0; h < 24; h++) {
      // Diurnal temperature swing: uses actual monthly (high - low)/2 when available (default ±6°C)
      const halfSwingC =
        monthClimate.avgHighTempC !== undefined && monthClimate.avgLowTempC !== undefined
          ? Math.max(3, Math.min(12, (monthClimate.avgHighTempC - monthClimate.avgLowTempC) / 2))
          : 6.0
      const diurnalOffsetC = halfSwingC * Math.sin(((h - (peakTempHour - 6)) * Math.PI) / 12)
      const ambientTempC = monthClimate.avgTempC + diurnalOffsetC

      const { poaWm2, unshadedPoaWm2 } = computeHourlyPoaIrradiance({
        latitudeDeg,
        longitudeDeg,
        elevationM,
        dayOfYear,
        hour: h,
        roofTiltDeg,
        roofAzimuthDeg,
        cloudCoverPct: monthClimate.cloudCoverPct,
        avgTempC: monthClimate.avgTempC,
        shade,
      })

      if (poaWm2 > 0) {
        const cellTempC = computeFaimanCellTempC(ambientTempC, poaWm2, monthWindMs, 'roof-flush')
        const tempFactor = Math.max(0.72, Math.min(1.12, 1 + tempCoeff * (cellTempC - 25)))
        // Angle-dependent glass IAM is already accounted for inside poaWm2
        const acKw = panelKwStc * (poaWm2 / 1000) * tempFactor * dcSystemDerate * inverterEfficiency
        hourly[h] = Math.max(0, acKw)
        annualKwh += hourly[h] * DAYS_IN_MONTH_LOCAL[m]
      }

      if (unshadedPoaWm2 > 0) {
        const cellTempU = computeFaimanCellTempC(ambientTempC, unshadedPoaWm2, monthWindMs, 'roof-flush')
        const tempFactorU = Math.max(0.72, Math.min(1.12, 1 + tempCoeff * (cellTempU - 25)))
        const unshadedKw =
          panelKwStc * (unshadedPoaWm2 / 1000) * tempFactorU * dcSystemDerate * inverterEfficiency
        unshadedAnnualKwh += Math.max(0, unshadedKw) * DAYS_IN_MONTH_LOCAL[m]
      }
    }

    monthlyHourlyKw.push(hourly)
  }

  const effectiveShadeLossPct =
    unshadedAnnualKwh > 0
      ? Math.max(0, Math.min(100, ((unshadedAnnualKwh - annualKwh) / unshadedAnnualKwh) * 100))
      : 0

  return {
    monthlyHourlyKw,
    annualKwh,
    unshadedAnnualKwh,
    effectiveShadeLossPct,
    annualSnowLossPct: 0,
    weatherModel: 'monthly-parametric',
  }
}

/**
 * Generates sun-track curves for Summer Solstice (Jun 21), Equinox (Mar 21),
 * and Winter Solstice (Dec 21) for the Sun Path Diagram UI.
 */
export function generateSeasonalSunPaths(latitudeDeg: number): {
  summer: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }>
  equinox: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }>
  winter: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }>
} {
  const sample = (dayOfYear: number) => {
    const pts: Array<{ hour: number; azimuthDeg: number; altitudeDeg: number }> = []
    for (let h = 4; h <= 20; h += 0.5) {
      const pos = computeSolarPosition(latitudeDeg, dayOfYear, h)
      if (pos.altitudeDeg > 0) {
        pts.push({
          hour: h,
          azimuthDeg: Math.round(pos.azimuthDeg * 10) / 10,
          altitudeDeg: Math.round(pos.altitudeDeg * 10) / 10,
        })
      }
    }
    return pts
  }

  return {
    summer: sample(172), // June 21
    equinox: sample(80), // March 21
    winter: sample(355), // Dec 21
  }
}

export function azimuthToCardinal(azimuthDeg: number): string {
  const norm = ((azimuthDeg % 360) + 360) % 360
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']
  return dirs[Math.round(norm / 22.5) % 16]
}
