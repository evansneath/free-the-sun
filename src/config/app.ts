/**
 * Central app metadata, creator links, and browser storage keys.
 * Version is injected strictly from `package.json` via Vite's `__APP_VERSION__` define
 * so release versions have a single source of truth across builds, dev server, and tests.
 */
export const APP_VERSION = `v${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev'}`

export const COPYRIGHT_HOLDER = 'Evan Sneath'
export const COPYRIGHT_YEAR = 2026
export const APP_LICENSE_SHORT = 'GNU AGPL-3.0'

/**
 * Creator Tip Jar URL (e.g. Buy Me a Coffee, Ko-fi, GitHub Sponsors, PayPal, or Venmo link).
 * Set via `VITE_TIP_JAR_URL` in `.env` or update the fallback string below directly.
 */
export const TIP_JAR_URL =
  (import.meta.env.VITE_TIP_JAR_URL as string | undefined)?.trim() ||
  'https://github.com/sponsors/evansneath'

/**
 * Optional link to the open-source repository (e.g. GitHub URL).
 * Set via `VITE_SOURCE_REPO_URL` in `.env` or update the fallback string below directly.
 */
export const SOURCE_REPO_URL =
  (import.meta.env.VITE_SOURCE_REPO_URL as string | undefined)?.trim() ||
  'https://github.com/evansneath/free-the-sun'

/** Central browser `localStorage` keys for session state, preferences, utility catalog, and map API key. */
export const STORAGE_KEYS = {
  session: 'free-the-sun:session:v1',
  cacheEnabled: 'free-the-sun:cache-enabled:v1',
  utilityProviders: 'free-the-sun:utility-providers:v7',
  utilityProvidersLegacy: [
    'free-the-sun:utility-providers:v6',
    'free-the-sun:utility-providers:v5',
  ] as const,
  googleMapsApiKey: 'free-the-sun:google-maps-api-key',
} as const
