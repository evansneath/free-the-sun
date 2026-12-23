/**
 * Central app metadata & creator links.
 * Version is injected automatically at build time from `package.json` following Semantic Versioning (SemVer).
 */
export const APP_VERSION = `v${typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.10.0'}`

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
