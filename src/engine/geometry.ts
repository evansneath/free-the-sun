import { DEG_TO_RAD, EARTH_WGS84_RADIUS_M, RAD_TO_DEG } from '../config/constants'
import type {
  LatLng,
  MonthlyClimateData,
  PlacedPanel,
  RoofPlane,
  RoofPlaneAnalysis,
  SiteWeatherProfile,
  SolarPanelSpec,
} from '../types/models'
import {
  azimuthToCardinal,
  computeMonthlyHourlyPanelOutputKw,
  precomputeSiteSolarPositions8760,
} from './solar'

const EARTH_RADIUS_M = EARTH_WGS84_RADIUS_M
const DEG2RAD = DEG_TO_RAD
const RAD2DEG = RAD_TO_DEG

export interface Point2D {
  x: number // East (meters)
  y: number // North (meters)
}

export function getPolygonCentroid(points: LatLng[]): LatLng {
  if (points.length === 0) return { lat: 0, lng: 0 }
  let avgLat = 0
  let avgLng = 0
  for (const p of points) {
    avgLat += p.lat
    avgLng += p.lng
  }
  const ref = { lat: avgLat / points.length, lng: avgLng / points.length }
  if (points.length < 3) return ref

  // Exact area-weighted shoelace centroid so extra vertices along one edge never skew the centroid
  const local = points.map((p) => latLngToMeters(p, ref))
  let twiceArea = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < local.length; i++) {
    const a = local[i]
    const b = local[(i + 1) % local.length]
    const cross = a.x * b.y - b.x * a.y
    twiceArea += cross
    cx += (a.x + b.x) * cross
    cy += (a.y + b.y) * cross
  }
  if (Math.abs(twiceArea) < 1e-6) return ref
  return metersToLatLng({ x: cx / (3 * twiceArea), y: cy / (3 * twiceArea) }, ref)
}

/** Local equirectangular tangent-plane projection centered on `origin` (accurate to <1cm at roof scale) */
export function latLngToMeters(point: LatLng, origin: LatLng): Point2D {
  const cosLat = Math.cos(origin.lat * DEG2RAD)
  const x = (point.lng - origin.lng) * DEG2RAD * EARTH_RADIUS_M * cosLat
  const y = (point.lat - origin.lat) * DEG2RAD * EARTH_RADIUS_M
  return { x, y }
}

export function metersToLatLng(pt: Point2D, origin: LatLng): LatLng {
  const cosLat = Math.cos(origin.lat * DEG2RAD)
  const lat = origin.lat + (pt.y / EARTH_RADIUS_M) * RAD2DEG
  const lng = origin.lng + (pt.x / (EARTH_RADIUS_M * cosLat)) * RAD2DEG
  return { lat, lng }
}

/** Computes polygon area in square meters using the shoelace formula on local tangent plane */
export function computePolygonAreaM2(points: LatLng[]): number {
  if (points.length < 3) return 0
  const origin = getPolygonCentroid(points)
  const local = points.map((p) => latLngToMeters(p, origin))
  let sum = 0
  for (let i = 0; i < local.length; i++) {
    const a = local[i]
    const b = local[(i + 1) % local.length]
    sum += a.x * b.y - b.x * a.y
  }
  return Math.abs(sum) / 2
}

/**
 * Infers a sensible default roof azimuth (facing direction, degrees clockwise from North)
 * from the first drawn edge (assumed eave/ridge line). Points outward from the polygon centroid.
 */
export function inferAzimuthFromPolygon(points: LatLng[]): number {
  if (points.length < 2) return 180
  const origin = getPolygonCentroid(points)
  const p0 = latLngToMeters(points[0], origin)
  const p1 = latLngToMeters(points[1], origin)

  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const len = Math.hypot(dx, dy)
  if (len < 0.05) return 180

  // Two candidate normals perpendicular to the edge (dx, dy)
  const n1 = { x: dy / len, y: -dx / len }
  const n2 = { x: -dy / len, y: dx / len }

  // Edge midpoint relative to centroid (0, 0)
  const mid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
  // Pick the normal pointing outward from the roof interior (away from centroid)
  const dot1 = n1.x * mid.x + n1.y * mid.y
  const outward = dot1 >= 0 ? n1 : n2

  // Convert vector (x=East, y=North) to compass azimuth (0=N, 90=E, 180=S, 270=W)
  const azRad = Math.atan2(outward.x, outward.y)
  return Math.round(((azRad * RAD2DEG) % 360 + 360) % 360)
}

/** Ray-casting point-in-polygon check */
function isPointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x
    const yi = poly[i].y
    const xj = poly[j].x
    const yj = poly[j].y
    const intersect =
      yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** Distance from point to line segment */
function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

function pointToRectDist(
  p: Point2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number {
  const dx = Math.max(minX - p.x, 0, p.x - maxX)
  const dy = Math.max(minY - p.y, 0, p.y - maxY)
  return Math.hypot(dx, dy)
}

function segmentsIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const cross = (o: Point2D, p: Point2D, q: Point2D) =>
    (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cross(a, b, c)
  const d2 = cross(a, b, d)
  const d3 = cross(c, d, a)
  const d4 = cross(c, d, b)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  return false
}

/**
 * Exact minimum Euclidean distance from any edge/vertex of `poly` to axis-aligned rectangle `[u, u+pw] x [v, v+ph]`.
 * Returns 0 if any polygon edge or vertex touches or crosses the rectangle (catching concave notches & L-corners).
 */
function minPolygonToRectDistance(
  u: number,
  v: number,
  pw: number,
  ph: number,
  corners: [Point2D, Point2D, Point2D, Point2D],
  poly: Point2D[],
): number {
  const maxX = u + pw
  const maxY = v + ph
  let minDist = Infinity

  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % poly.length]

    // Endpoint inside or on rectangle
    const da = pointToRectDist(a, u, v, maxX, maxY)
    if (da === 0) return 0
    if (da < minDist) minDist = da

    // Segment crossing any of the 4 rectangle edges
    if (
      segmentsIntersect(a, b, corners[0], corners[1]) ||
      segmentsIntersect(a, b, corners[1], corners[2]) ||
      segmentsIntersect(a, b, corners[2], corners[3]) ||
      segmentsIntersect(a, b, corners[3], corners[0])
    ) {
      return 0
    }

    // Closest point on segment (a, b) to each of the 4 rectangle corners
    for (const c of corners) {
      const dc = pointToSegmentDist(c, a, b)
      if (dc < minDist) minDist = dc
    }
  }

  return minDist
}

/**
 * Packs physical solar panels (accounting for roof tilt foreshortening & fire-code setbacks)
 * cleanly inside a drawn roof polygon, comparing portrait vs landscape layout and returning
 * exact geographic 4-corner coordinates for map rendering.
 */
export function packPanelsOnRoofPlane(
  plane: RoofPlane,
  panelSpec: SolarPanelSpec,
  annualKwhPerPanel: number,
): { panels: PlacedPanel[]; bestOrientation: 'portrait' | 'landscape' } {
  if (plane.points.length < 3 || !plane.enabled) {
    return { panels: [], bestOrientation: 'portrait' }
  }

  const origin = getPolygonCentroid(plane.points)
  const localMeters = plane.points.map((p) => latLngToMeters(p, origin))

  // Roof-aligned coordinate system in horizontal plane:
  // vAxis points DOWN-SLOPE (along roof azimuth), uAxis points ALONG EAVE (90° CCW from down-slope)
  const azRad = plane.azimuthDeg * DEG2RAD
  const downSlope = { x: Math.sin(azRad), y: Math.cos(azRad) }
  const alongEave = { x: Math.cos(azRad), y: -Math.sin(azRad) }

  // Project polygon to roof-surface coordinates (u along eave in true meters, v along slope in true sloped meters!)
  const cosTilt = Math.max(0.35, Math.cos(plane.tiltDeg * DEG2RAD))
  const toRoofUV = (p: Point2D): Point2D => ({
    x: p.x * alongEave.x + p.y * alongEave.y,
    y: (p.x * downSlope.x + p.y * downSlope.y) / cosTilt,
  })
  const fromRoofUV = (uv: Point2D): Point2D => {
    const horizV = uv.y * cosTilt
    return {
      x: uv.x * alongEave.x + horizV * downSlope.x,
      y: uv.x * alongEave.y + horizV * downSlope.y,
    }
  }

  const roofPoly = localMeters.map(toRoofUV)
  let minU = Infinity
  let maxU = -Infinity
  let minV = Infinity
  let maxV = -Infinity
  for (const pt of roofPoly) {
    if (pt.x < minU) minU = pt.x
    if (pt.x > maxU) maxU = pt.x
    if (pt.y < minV) minV = pt.y
    if (pt.y > maxV) maxV = pt.y
  }

  const wM = panelSpec.widthMm / 1000
  const hM = panelSpec.heightMm / 1000
  const gapM = 0.025
  const setbackM = Math.max(0, plane.setbackM)

  const tryOrientation = (orientation: 'portrait' | 'landscape'): Point2D[][] => {
    const pw = orientation === 'portrait' ? wM : hM
    const ph = orientation === 'portrait' ? hM : wM
    const stepU = pw + gapM
    const stepV = ph + gapM

    let bestRects: Point2D[][] = []

    // Test 3x3 sub-grid offsets so panels pack tightly into irregular/trapezoidal roof polygons
    for (let ou = 0; ou < 3; ou++) {
      for (let ov = 0; ov < 3; ov++) {
        const rects: Point2D[][] = []
        const startU = minU + setbackM + (ou * stepU) / 3
        const startV = minV + setbackM + (ov * stepV) / 3

        for (let v = startV; v + ph <= maxV - setbackM + 0.01; v += stepV) {
          for (let u = startU; u + pw <= maxU - setbackM + 0.01; u += stepU) {
            const c0: Point2D = { x: u, y: v }
            const c1: Point2D = { x: u + pw, y: v }
            const c2: Point2D = { x: u + pw, y: v + ph }
            const c3: Point2D = { x: u, y: v + ph }
            const center: Point2D = { x: u + pw / 2, y: v + ph / 2 }

            // Entire panel rectangle (including edges against concave/L-shaped notches) must lie inside polygon & respect setback
            const corners: [Point2D, Point2D, Point2D, Point2D] = [c0, c1, c2, c3]
            const requiredClearance = setbackM <= 0.01 ? 1e-4 : setbackM * 0.92
            const valid =
              isPointInPolygon(center, roofPoly) &&
              corners.every((c) => isPointInPolygon(c, roofPoly)) &&
              minPolygonToRectDistance(u, v, pw, ph, corners, roofPoly) >= requiredClearance

            if (valid) {
              rects.push(corners)
            }
          }
        }

        if (rects.length > bestRects.length) {
          bestRects = rects
        }
      }
    }

    return bestRects
  }

  const portraitRects = tryOrientation('portrait')
  const landscapeRects = tryOrientation('landscape')

  const bestOrientation: 'portrait' | 'landscape' =
    landscapeRects.length > portraitRects.length ? 'landscape' : 'portrait'
  const chosenRects = bestOrientation === 'landscape' ? landscapeRects : portraitRects

  // Order placed panels so active panels naturally occupy the least-shaded portion of the roof plane!
  // Southern shade -> prefer northerly (+y) placement; Western shade -> prefer easterly (+x);
  // Eastern shade -> prefer westerly (-x). Without directional shade, fill neatly from upper ridge downward.
  const prefEast = (plane.shade.afternoonWestPct ?? 0) - (plane.shade.morningEastPct ?? 0)
  const prefNorth = plane.shade.middaySouthPct ?? 0
  const prefMag = Math.hypot(prefEast, prefNorth)

  const scoredRects = chosenRects.map((rect) => {
    const latLngCorners = rect.map((uv) => metersToLatLng(fromRoofUV(uv), origin)) as [
      LatLng,
      LatLng,
      LatLng,
      LatLng,
    ]
    const center = getPolygonCentroid(latLngCorners)
    const localCenter = latLngToMeters(center, origin)
    const meanU = (rect[0].x + rect[2].x) / 2
    const meanV = (rect[0].y + rect[2].y) / 2

    let primaryScore = -meanV // Default: upper ridge (smaller v) downward
    let secondaryScore = -Math.abs(meanU)

    if (prefMag > 0.01) {
      const ux = prefEast / prefMag
      const uy = prefNorth / prefMag
      // Primary: maximize distance in the shade-avoidance direction (meters away from shade source)
      primaryScore = localCenter.x * ux + localCenter.y * uy
      // Secondary: keep rows compact perpendicular to the shade direction
      secondaryScore = -Math.abs(localCenter.x * -uy + localCenter.y * ux)
    }

    return { latLngCorners, center, primaryScore, secondaryScore }
  })

  scoredRects.sort((a, b) => {
    if (Math.abs(b.primaryScore - a.primaryScore) > 0.25) {
      return b.primaryScore - a.primaryScore
    }
    return b.secondaryScore - a.secondaryScore
  })

  const panels: PlacedPanel[] = scoredRects.map((item, idx) => ({
    id: `${plane.id}-p-${idx + 1}`,
    planeId: plane.id,
    corners: item.latLngCorners,
    center: item.center,
    orientation: bestOrientation,
    active: true,
    annualKwh: annualKwhPerPanel,
  }))

  return { panels, bestOrientation }
}

/**
 * Full per-roof-plane analysis: computes area, solar physics yield, optimal benchmark comparison,
 * physical panel packing, and an honest homeowner suitability advisory.
 */
export function analyzeRoofPlanes(params: {
  planes: RoofPlane[]
  latitudeDeg: number
  longitudeDeg?: number
  elevationM: number
  panelSpec: SolarPanelSpec
  climate: MonthlyClimateData[]
  inverterEfficiency?: number
  siteWeather?: SiteWeatherProfile
}): RoofPlaneAnalysis[] {
  const {
    planes,
    latitudeDeg,
    longitudeDeg,
    elevationM,
    panelSpec,
    climate,
    inverterEfficiency = 0.975,
    siteWeather,
  } = params

  const precomputedSun8760 =
    siteWeather && siteWeather.hourlyGhiWm2.length === 8760
      ? precomputeSiteSolarPositions8760({
          latitudeDeg,
          longitudeDeg,
          timezone: siteWeather.timezone,
        })
      : undefined

  // Reference optimal roof at this exact latitude & climate: unshaded True South (180° in N hemisphere) at tilt ≈ latitude - 3°
  const optimalAzimuth = latitudeDeg >= 0 ? 180 : 0
  const optimalTilt = Math.max(15, Math.min(45, Math.abs(latitudeDeg) - 3))
  const reference = computeMonthlyHourlyPanelOutputKw({
    latitudeDeg,
    longitudeDeg,
    elevationM,
    roofTiltDeg: optimalTilt,
    roofAzimuthDeg: optimalAzimuth,
    shade: { overallPct: 0, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 0 },
    panelSpec,
    climate,
    inverterEfficiency,
    siteWeather,
    precomputedSun8760,
  })
  const refSpecificYield = reference.annualKwh / (panelSpec.wattageW / 1000)

  const analyses: RoofPlaneAnalysis[] = planes.map((plane) => {
    const footprintAreaM2 = computePolygonAreaM2(plane.points)
    const cosTilt = Math.max(0.35, Math.cos(plane.tiltDeg * DEG2RAD))
    const slopedAreaM2 = footprintAreaM2 / cosTilt

    const solar = computeMonthlyHourlyPanelOutputKw({
      latitudeDeg,
      longitudeDeg,
      elevationM,
      roofTiltDeg: plane.tiltDeg,
      roofAzimuthDeg: plane.azimuthDeg,
      shade: plane.shade,
      panelSpec,
      climate,
      inverterEfficiency,
      siteWeather,
      precomputedSun8760,
    })

    const specificYieldKwhPerKw = solar.annualKwh / (panelSpec.wattageW / 1000)
    const fitnessScorePct =
      refSpecificYield > 0
        ? Math.min(100, Math.round((specificYieldKwhPerKw / refSpecificYield) * 100))
        : 0

    const { panels, bestOrientation } = packPanelsOnRoofPlane(plane, panelSpec, solar.annualKwh)

    let rating: RoofPlaneAnalysis['rating'] = 'Good'
    let advisory = ''
    const dir = azimuthToCardinal(plane.azimuthDeg)

    if (fitnessScorePct >= 88) {
      rating = 'Excellent'
      advisory = `Prime ${dir}-facing solar exposure (${Math.round(specificYieldKwhPerKw)} kWh/kW·yr). Prioritize placing panels here first.`
    } else if (fitnessScorePct >= 74) {
      rating = 'Good'
      advisory = `Strong ${dir}-facing roof face (${fitnessScorePct}% of optimal south). West-tilted aspects can also help cover late-afternoon utility peaks.`
    } else if (fitnessScorePct >= 58) {
      rating = 'Fair'
      advisory = `Moderate yield (${fitnessScorePct}% of optimal) due to ${solar.effectiveShadeLossPct > 15 ? 'shading and ' : ''}${dir} orientation. Use only if better roof faces are full.`
    } else {
      rating = 'Poor'
      advisory = `Low solar productivity (${fitnessScorePct}% of optimal). Avoid putting panels on this ${dir}-facing/shaded surface — payback will be poor.`
    }

    return {
      planeId: plane.id,
      planeName: plane.name,
      footprintAreaM2,
      slopedAreaM2,
      tiltDeg: plane.tiltDeg,
      azimuthDeg: plane.azimuthDeg,
      maxPanels: panels.length,
      bestOrientation,
      panels,
      annualKwhPerPanel: solar.annualKwh,
      specificYieldKwhPerKw,
      fitnessScorePct,
      effectiveShadeLossPct: solar.effectiveShadeLossPct,
      annualSnowLossPct: solar.annualSnowLossPct,
      monthlyHourlyKwPerPanel: solar.monthlyHourlyKw,
      dailyHourlyKwPerPanel: solar.dailyHourlyKw,
      weatherModel: solar.weatherModel,
      rating,
      advisory,
    }
  })

  // Sort by specific yield descending so best roof faces always get filled first
  return analyses.sort((a, b) => b.specificYieldKwhPerKw - a.specificYieldKwhPerKw)
}
