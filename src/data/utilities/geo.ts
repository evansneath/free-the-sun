import { DEG_TO_RAD, EARTH_MEAN_RADIUS_KM } from '../../config/constants'
import type { LatLng, UtilityProvider } from '../../types/models'
import { extractUsStateCodeFromAddress } from './planBuilders'

/**
 * Great-circle Haversine distance in kilometers between two coordinates.
 */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD
  const dLng = (b.lng - a.lng) * DEG_TO_RAD
  const lat1 = a.lat * DEG_TO_RAD
  const lat2 = b.lat * DEG_TO_RAD
  const sinDLat = Math.sin(dLat / 2)
  const sinDLng = Math.sin(dLng / 2)
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng
  return 2 * EARTH_MEAN_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Suggests the geographically closest electric utility provider to a given LatLng.
 *
 * - When `stateOrAddressHint` contains a US state/DC code (e.g. `"WA"` or `"Vancouver, WA 98660"`),
 *   matching is constrained to providers in that state first so border cities never jump across
 *   state lines to an out-of-state utility (e.g., Vancouver WA -> Clark PUD instead of PGE Oregon).
 * - Otherwise, matches the closest real provider within a regional distance radius (550 km in the
 *   contiguous US & Hawaii; 950 km in Alaska), falling back to `'custom-generic'` for international
 *   sites or locations far outside any cataloged provider's territory.
 */
export function findNearestUtilityProvider(
  location: LatLng,
  providers: UtilityProvider[],
  stateOrAddressHint?: string | null,
): UtilityProvider | null {
  const realProviders = providers.filter((p) => p.id !== 'custom-generic')
  const customFallback = providers.find((p) => p.id === 'custom-generic') ?? providers[0] ?? null

  if (realProviders.length === 0) return customFallback

  const stateHint = extractUsStateCodeFromAddress(stateOrAddressHint)
  if (stateHint) {
    const inState = realProviders.filter((p) => p.state.toUpperCase() === stateHint)
    if (inState.length > 0) {
      let best = inState[0]
      let bestKm = haversineKm(location, best.defaultLocation)
      for (let i = 1; i < inState.length; i++) {
        const d = haversineKm(location, inState[i].defaultLocation)
        if (d < bestKm) {
          bestKm = d
          best = inState[i]
        }
      }
      return best
    }
  }

  let closest: UtilityProvider | null = null
  let minKm = Infinity

  for (const prov of realProviders) {
    const dKm = haversineKm(location, prov.defaultLocation)
    if (dKm < minKm) {
      minKm = dKm
      closest = prov
    }
  }

  const isAlaskaCoords = location.lat >= 51 && location.lat <= 72 && location.lng <= -129
  const maxMatchKm = isAlaskaCoords ? 950 : 550

  if (!closest || minKm > maxMatchKm) {
    return customFallback
  }

  return closest
}
