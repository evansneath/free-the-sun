import { STORAGE_KEYS } from '../../config/app'
import type { NetMeteringRule, RatePeriod, RatePlan, UtilityProvider } from '../../types/models'
import { ALL_US_UTILITY_PROVIDERS } from './index'
import { DAY_GROUPS, RATE_TIER_COLORS } from './planBuilders'

const STORAGE_KEY = STORAGE_KEYS.utilityProviders
const LEGACY_STORAGE_KEYS = STORAGE_KEYS.utilityProvidersLegacy

/**
 * Default utility catalog covering all 50 US states + District of Columbia
 * (investor-owned utilities, municipal/public power systems, and rural electric
 * cooperatives) plus a generic customizable template for any region.
 */
export const DEFAULT_UTILITY_PROVIDERS: UtilityProvider[] = ALL_US_UTILITY_PROVIDERS

const VALID_NET_METERING_MODES = new Set<NetMeteringRule['mode']>([
  'single-bank',
  'dollar-bank',
  'separate-tou-banks',
  'avoided-cost-instant',
])

const VALID_TIERS = new Set<RatePeriod['tier']>(['off-peak', 'mid-peak', 'on-peak', 'flat'])

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isFiniteNonNeg(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

function isValidRatePlan(raw: unknown): raw is RatePlan {
  if (!isObj(raw)) return false
  if (typeof raw.id !== 'string' || !raw.id.trim()) return false
  if (typeof raw.code !== 'string' || !raw.code.trim()) return false
  if (typeof raw.name !== 'string') return false
  if (!isFiniteNonNeg(raw.monthlyBaseChargeUsd)) return false
  if (!Array.isArray(raw.periods) || raw.periods.length === 0) return false
  for (const period of raw.periods) {
    if (!isObj(period)) return false
    if (typeof period.id !== 'string' || !period.id.trim()) return false
    if (typeof period.name !== 'string') return false
    if (!VALID_TIERS.has(period.tier as RatePeriod['tier'])) return false
    if (!isFiniteNonNeg(period.energyRatePerKwh)) return false
    if (period.exportRatePerKwh !== undefined && !isFiniteNonNeg(period.exportRatePerKwh)) {
      return false
    }
    if (period.usageTiers !== undefined) {
      if (!Array.isArray(period.usageTiers)) return false
      for (const tier of period.usageTiers) {
        if (!isObj(tier) || !isFiniteNonNeg(tier.ratePerKwh)) return false
        if (
          tier.upToKwh !== undefined &&
          tier.upToKwh !== null &&
          !isFiniteNonNeg(tier.upToKwh)
        ) {
          return false
        }
      }
    }
    if (period.months !== undefined) {
      if (
        !Array.isArray(period.months) ||
        period.months.some((m) => typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 11)
      ) {
        return false
      }
    }
    if (period.windows !== undefined) {
      if (!Array.isArray(period.windows)) return false
      for (const w of period.windows) {
        if (
          !isObj(w) ||
          !Array.isArray(w.daysOfWeek) ||
          typeof w.startHour !== 'number' ||
          typeof w.endHour !== 'number' ||
          w.startHour < 0 ||
          w.endHour > 24 ||
          w.startHour >= w.endHour
        ) {
          return false
        }
      }
    }
  }
  if (raw.demandCharge !== undefined) {
    const dc = raw.demandCharge
    if (
      !isObj(dc) ||
      typeof dc.label !== 'string' ||
      !isFiniteNonNeg(dc.ratePerKw) ||
      !Array.isArray(dc.daysOfWeek) ||
      dc.daysOfWeek.length === 0 ||
      typeof dc.startHour !== 'number' ||
      typeof dc.endHour !== 'number' ||
      dc.startHour < 0 ||
      dc.endHour > 24 ||
      dc.startHour >= dc.endHour
    ) {
      return false
    }
    if (dc.seasonalOverrides !== undefined) {
      if (!Array.isArray(dc.seasonalOverrides)) return false
      for (const ov of dc.seasonalOverrides) {
        if (
          !isObj(ov) ||
          !Array.isArray(ov.months) ||
          ov.months.length === 0 ||
          ov.months.some((m) => typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 11) ||
          !isFiniteNonNeg(ov.ratePerKw)
        ) {
          return false
        }
        if (ov.windows !== undefined) {
          if (!Array.isArray(ov.windows)) return false
          for (const w of ov.windows) {
            if (
              !isObj(w) ||
              !Array.isArray(w.daysOfWeek) ||
              typeof w.startHour !== 'number' ||
              typeof w.endHour !== 'number' ||
              w.startHour < 0 ||
              w.endHour > 24 ||
              w.startHour >= w.endHour
            ) {
              return false
            }
          }
        }
      }
    }
  }
  const nm = raw.netMetering
  if (
    !isObj(nm) ||
    !VALID_NET_METERING_MODES.has(nm.mode as NetMeteringRule['mode']) ||
    typeof nm.trueUpMonth !== 'number' ||
    nm.trueUpMonth < 0 ||
    nm.trueUpMonth > 11 ||
    !isFiniteNonNeg(nm.avoidedCostRatePerKwh) ||
    (nm.nonBypassableChargePerKwh !== undefined && !isFiniteNonNeg(nm.nonBypassableChargePerKwh))
  ) {
    return false
  }
  return true
}

/**
 * Validates an untrusted JSON catalog (from `localStorage` or a user-imported `.json` file).
 * Returns the validated `UtilityProvider[]` array or `null` if any required fields are missing/corrupt.
 */
export function validateUtilityProviderCatalog(raw: unknown): UtilityProvider[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  for (const prov of raw) {
    if (!isObj(prov)) return null
    if (typeof prov.id !== 'string' || !prov.id.trim()) return null
    if (typeof prov.name !== 'string' || !prov.name.trim()) return null
    if (typeof prov.shortName !== 'string') return null
    if (typeof prov.region !== 'string' || typeof prov.state !== 'string') return null
    if (
      !isObj(prov.defaultLocation) ||
      typeof prov.defaultLocation.lat !== 'number' ||
      !Number.isFinite(prov.defaultLocation.lat) ||
      typeof prov.defaultLocation.lng !== 'number' ||
      !Number.isFinite(prov.defaultLocation.lng)
    ) {
      return null
    }
    if (!Array.isArray(prov.ratePlans) || prov.ratePlans.length === 0) return null
    if (!prov.ratePlans.every(isValidRatePlan)) return null
  }
  return raw as UtilityProvider[]
}

export function loadUtilityProviders(): UtilityProvider[] {
  if (typeof window === 'undefined') {
    return structuredClone(DEFAULT_UTILITY_PROVIDERS)
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      // Seamlessly carry forward any user-added custom utilities from v6/v5 when upgrading to the v7 catalog
      const defaults = structuredClone(DEFAULT_UTILITY_PROVIDERS)
      for (const legacyKey of LEGACY_STORAGE_KEYS) {
        const legacyRaw = window.localStorage.getItem(legacyKey)
        if (!legacyRaw) continue
        const legacyValid = validateUtilityProviderCatalog(JSON.parse(legacyRaw))
        if (legacyValid) {
          const defaultIds = new Set(defaults.map((p) => p.id))
          const userCustom = legacyValid.filter((p) => !defaultIds.has(p.id))
          if (userCustom.length > 0) {
            return [...userCustom, ...defaults]
          }
          break
        }
      }
      return defaults
    }
    const validated = validateUtilityProviderCatalog(JSON.parse(raw))
    if (!validated) {
      return structuredClone(DEFAULT_UTILITY_PROVIDERS)
    }
    return validated
  } catch {
    return structuredClone(DEFAULT_UTILITY_PROVIDERS)
  }
}

export function saveUtilityProviders(providers: UtilityProvider[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(providers))
  } catch {
    // Ignore storage quota errors
  }
}

export function resetUtilityProviders(): UtilityProvider[] {
  const defaults = structuredClone(DEFAULT_UTILITY_PROVIDERS)
  saveUtilityProviders(defaults)
  return defaults
}

export function createBlankRatePlan(codePrefix = 'Schedule CUSTOM'): RatePlan {
  const id = `custom-plan-${Date.now()}`
  return {
    id,
    code: codePrefix,
    name: 'Custom Time-of-Use Plan',
    summary: 'User-defined residential tariff plan.',
    effectiveDate: new Date().toISOString().slice(0, 10),
    monthlyBaseChargeUsd: 20.0,
    holidayOffPeak: true,
    periods: [
      {
        id: `${id}-peak`,
        name: 'On-Peak',
        tier: 'on-peak',
        energyRatePerKwh: 0.26,
        windows: [{ daysOfWeek: DAY_GROUPS.WEEKDAYS, startHour: 16, endHour: 21 }],
        color: RATE_TIER_COLORS.onPeak,
      },
      {
        id: `${id}-offpeak`,
        name: 'Off-Peak',
        tier: 'off-peak',
        energyRatePerKwh: 0.09,
        color: RATE_TIER_COLORS.offPeak,
      },
    ],
    netMetering: {
      mode: 'single-bank',
      trueUpMonth: 3,
      avoidedCostRatePerKwh: 0.04,
      description: '1:1 kWh rollover with annual surplus reconciliation at avoided cost.',
    },
  }
}

export function createNetBillingRatePlan(codePrefix = 'Schedule NBT / NEM 3.0'): RatePlan {
  const id = `custom-nbt-${Date.now()}`
  return {
    id,
    code: codePrefix,
    name: 'Net Billing TOU (Instant Avoided-Cost Export)',
    summary:
      'Time-of-Use imports with instant avoided-cost export credits (NEM 3.0 / Net Billing style: low midday export credit, higher evening peak export credit, plus non-bypassable import charge).',
    effectiveDate: new Date().toISOString().slice(0, 10),
    monthlyBaseChargeUsd: 24.0,
    holidayOffPeak: true,
    periods: [
      {
        id: `${id}-peak`,
        name: 'On-Peak',
        tier: 'on-peak',
        energyRatePerKwh: 0.48,
        exportRatePerKwh: 0.22,
        windows: [{ daysOfWeek: DAY_GROUPS.ALL_DAYS, startHour: 16, endHour: 21 }],
        color: RATE_TIER_COLORS.onPeak,
      },
      {
        id: `${id}-offpeak`,
        name: 'Off-Peak',
        tier: 'off-peak',
        energyRatePerKwh: 0.28,
        exportRatePerKwh: 0.045,
        color: RATE_TIER_COLORS.offPeak,
      },
    ],
    netMetering: {
      mode: 'avoided-cost-instant',
      trueUpMonth: 11,
      avoidedCostRatePerKwh: 0.045,
      nonBypassableChargePerKwh: 0.025,
      description:
        'Net Billing (instant avoided-cost export): midday exports earn $0.045/kWh ($0.22/kWh On-Peak) credited toward energy charges; $0.025/kWh non-bypassable charge applies to grid imports.',
    },
  }
}
