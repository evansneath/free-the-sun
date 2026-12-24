import { DEFAULT_UTILITY_FALLBACK_LOCATION } from '../../config/constants'
import type { UtilityProvider } from '../../types/models'
import { MIDWEST_UTILITY_PROVIDERS } from './midwest'
import { NORTHEAST_UTILITY_PROVIDERS } from './northeast'
import { DAY_GROUPS, makeStandardPlan, makeTouPlan } from './planBuilders'
import { SOUTH_UTILITY_PROVIDERS } from './south'
import { WEST_UTILITY_PROVIDERS } from './west'

/**
 * Fallback template utility for any US co-op/municipal utility not explicitly listed
 * or any international location. Users can edit its rates in Step 03's Rate Plan Manager.
 */
export const CUSTOM_GENERIC_PROVIDER: UtilityProvider = {
  id: 'custom-generic',
  name: 'Other / Custom Electric Utility (Any Region)',
  shortName: 'Custom Utility',
  region: 'United States & Worldwide — Edit rates to match your bill',
  state: 'ANY',
  defaultLocation: { ...DEFAULT_UTILITY_FALLBACK_LOCATION },
  defaultElevationM: 500,
  ratePlans: [
    makeStandardPlan({
      id: 'generic-flat',
      code: 'Standard Flat',
      name: 'Typical Residential Flat Rate',
      base: 18.0,
      rate: 0.16,
      buyback: 0.04,
    }),
    makeTouPlan({
      id: 'generic-tou',
      code: 'Standard TOU',
      name: 'Typical Time-of-Use (4–9 PM Peak)',
      base: 18.0,
      onPeak: 0.3,
      offPeak: 0.11,
      peakDays: DAY_GROUPS.WEEKDAYS,
      peakWindows: [{ startHour: 16, endHour: 21 }],
      separateBanks: true,
      buyback: 0.04,
    }),
  ],
}

const combinedRealProviders: UtilityProvider[] = [
  ...WEST_UTILITY_PROVIDERS,
  ...SOUTH_UTILITY_PROVIDERS,
  ...MIDWEST_UTILITY_PROVIDERS,
  ...NORTHEAST_UTILITY_PROVIDERS,
].sort((a, b) => a.state.localeCompare(b.state))

/**
 * Comprehensive Nationwide US Electric Utility Provider Catalog covering all 50 US states + DC
 * across all four US Census regions (West, South, Midwest, Northeast), plus a Generic/Custom
 * template for any unlisted US or international utility.
 */
export const ALL_US_UTILITY_PROVIDERS: UtilityProvider[] = [
  ...combinedRealProviders,
  CUSTOM_GENERIC_PROVIDER,
]

export { findNearestUtilityProvider, haversineKm } from './geo'
export {
  ALL_US_STATE_CODES,
  extractUsStateCodeFromAddress,
  US_STATE_NAMES,
} from './planBuilders'
