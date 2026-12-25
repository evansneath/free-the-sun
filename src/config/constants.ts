import type { BatteryInstallLocation, LatLng } from '../types/models'

// ============================================================================
// Calendar & Simulation Timebase Constants
// ============================================================================
export const MONTHS_PER_YEAR = 12
export const HOURS_PER_DAY = 24
export const DAYS_PER_YEAR = 365
export const HOURS_PER_YEAR = DAYS_PER_YEAR * HOURS_PER_DAY // 8,760

export const DAYS_IN_MONTH: readonly number[] = [
  31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
]

// ============================================================================
// Geodesy & Angle Conversion Constants
// ============================================================================
export const DEG_TO_RAD = Math.PI / 180
export const RAD_TO_DEG = 180 / Math.PI
export const EARTH_MEAN_RADIUS_KM = 6371
export const EARTH_MEAN_RADIUS_M = 6371000
export const EARTH_WGS84_RADIUS_M = 6378137
export const METERS_PER_DEG_LAT = 111320
export const METERS_PER_MILE = 1609.34

// ============================================================================
// Default Site, Roof & Visual Palette Constants
// ============================================================================
export const DEFAULT_UTILITY_FALLBACK_LOCATION: LatLng = { lat: 39.7392, lng: -104.9903 }
export const DEFAULT_SAMPLE_SITE_LOCATION: LatLng = { lat: 39.6878, lng: -104.9762 }
export const DEFAULT_SAMPLE_ADDRESS_LABEL = 'Sample Residential Site (Denver, CO)'
export const DEFAULT_SITE_ELEVATION_M = 1609

export const ROOF_PLANE_COLORS = [
  '#C45514',
  '#1D5B79',
  '#1B5E3A',
  '#7C3AED',
  '#B45309',
  '#0F766E',
] as const

export const DEFAULT_ROOF_TILT_DEG = 26.6
export const DEFAULT_ROOF_SETBACK_M = 0.45

// ============================================================================
// Financial, Incentive & Analysis Horizon Constants
// ============================================================================
export const ANALYSIS_HORIZON_YEARS = 25
export const DEFAULT_TAX_CREDIT_PCT = 0
export const MAX_TAX_CREDIT_PCT = 60
export const DEFAULT_UTILITY_ESCALATION_PCT = 2.5
export const MIN_UTILITY_ESCALATION_PCT = 0
export const MAX_UTILITY_ESCALATION_PCT = 12
export const MAX_ANNUAL_VPP_CREDIT_USD = 50000

// ============================================================================
// Battery Backup Reserve & Inverter Efficiency Clamps
// ============================================================================
export const DEFAULT_BATTERY_BACKUP_HOURS = 8
export const MIN_BATTERY_BACKUP_HOURS = 1
export const MAX_BATTERY_BACKUP_HOURS = 1000
export const DEFAULT_BATTERY_BACKUP_KWH = 5
export const MIN_BATTERY_BACKUP_KWH = 0.5
export const MAX_BATTERY_BACKUP_KWH = 5000
export const DEFAULT_BATTERY_RESERVE_PCT = 20
export const MIN_OFF_GRID_RESERVE_PCT = 5
export const MAX_SIMULATION_RESERVE_PCT = 60
export const MAX_USER_RESERVE_PCT = 80
export const MIN_INVERTER_EFFICIENCY = 0.88
export const MIN_BATTERY_RTE = 0.7
export const DEFAULT_BATTERY_STANDBY_W = 60
export const MIN_BATTERY_STANDBY_W = 0
export const MAX_BATTERY_STANDBY_W = 250
export const DC_EXPANSION_PACK_STANDBY_W = 10
export const STACKED_INVERTER_STANDBY_FACTOR = 0.85
export const DEFAULT_BATTERY_LRA_AMPS = 185
export const MIN_BATTERY_LRA_AMPS = 20
export const MAX_BATTERY_LRA_AMPS = 600
export const DEFAULT_BATTERY_INSTALL_LOCATION: BatteryInstallLocation = 'unconditioned-garage'
export const SOFT_STARTER_LRA_REDUCTION_FACTOR = 0.35

// ============================================================================
// EV Fleet Limits & Defaults
// ============================================================================
export const MAX_EV_VEHICLES = 6

export const EV_DEFAULTS = {
  commuteMilesPerDay: 30,
  commuteDaysPerWeek: 5,
  extraMilesPerWeek: 60,
  efficiencyMiPerKwh: 3.3,
  homeChargingSharePct: 90,
  chargingOverheadPct: 12,
  chargerPowerKw: 7.2,
} as const

export const EV_BOUNDS = {
  commuteMiles: { min: 0, max: 1000 },
  commuteDays: { min: 0, max: 7 },
  extraMiles: { min: 0, max: 5000 },
  efficiency: { min: 1.2, max: 6.0 },
  homeSharePct: { min: 10, max: 100 },
  overheadPct: { min: 0, max: 40 },
  chargerKw: { min: 1.0, max: 19.2 },
} as const
