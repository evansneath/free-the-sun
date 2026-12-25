import {
  DEFAULT_BATTERY_INSTALL_LOCATION,
  DEFAULT_BATTERY_LRA_AMPS,
  DEFAULT_BATTERY_STANDBY_W,
} from '../config/constants'
import type { BatterySpec, SolarPanelSpec } from '../types/models'

/**
 * Vendor-neutral Home Battery Storage specification.
 * Modeled after modern 13.5 kWh LFP DC-coupled whole-home hybrid battery systems
 * (scalable from 1 to 4 modules up to 54 kWh usable storage).
 */
export const BATTERY_CATALOG: BatterySpec[] = [
  {
    id: 'home-battery-135',
    name: 'Home Battery Storage (13.5 kWh Module)',
    manufacturer: 'Generic LFP Hybrid',
    usableCapacityKwh: 13.5,
    maxDischargeKw: 11.5,
    maxChargeKw: 5.0,
    maxChargeWithExpansionKw: 8.0,
    roundTripEfficiency: 0.89,
    inverterEfficiency: 0.975,
    maxSolarDcKw: 20.0,
    mpptChannels: 6,
    maxUnits: 4, // 1 primary module + up to 3 expansion modules (54 kWh)
    expansionArchitecture: 'dc-expansion',
    standbyPowerW: DEFAULT_BATTERY_STANDBY_W,
    installationLocation: DEFAULT_BATTERY_INSTALL_LOCATION,
    lraRatingAmps: DEFAULT_BATTERY_LRA_AMPS,
    baseUnitCostUsd: 13500,
    expansionUnitCostUsd: 8800,
    warrantyYears: 10,
    expectedLifespanYears: 15,
    annualDegradationPct: 1.0,
    notes:
      'DC-coupled LFP home battery system with integrated 11.5 kW hybrid inverter (97.5% solar-to-grid, 89% round-trip efficiency, 6 MPPT inputs, up to 20 kW DC PV). Expandable in 13.5 kWh increments up to 54 kWh.',
  },
]

export const SOLAR_PANEL_PRESETS: SolarPanelSpec[] = [
  {
    id: 'res-420w',
    name: 'Standard Residential 420W (67.8" × 44.6")',
    wattageW: 420,
    widthMm: 1134,
    heightMm: 1722,
    tempCoeffPctPerC: -0.34,
    annualDegradationPct: 0.5,
    installedCostPerWatt: 2.85,
  },
  {
    id: 'res-400w',
    name: 'Compact 400W (67.0" × 44.6")',
    wattageW: 400,
    widthMm: 1134,
    heightMm: 1702,
    tempCoeffPctPerC: -0.3,
    annualDegradationPct: 0.5,
    installedCostPerWatt: 2.75,
  },
  {
    id: 'res-450w',
    name: 'High-Output 450W (75.1" × 44.6")',
    wattageW: 450,
    widthMm: 1134,
    heightMm: 1908,
    tempCoeffPctPerC: -0.32,
    annualDegradationPct: 0.45,
    installedCostPerWatt: 2.95,
  },
  {
    id: 'res-500w',
    name: 'Large Format 500W (82.0" × 44.6")',
    wattageW: 500,
    widthMm: 1134,
    heightMm: 2083,
    tempCoeffPctPerC: -0.31,
    annualDegradationPct: 0.45,
    installedCostPerWatt: 2.8,
  },
]

export const ROOF_PITCH_PRESETS: Array<{ label: string; riseOver12: string; tiltDeg: number }> = [
  { label: 'Flat', riseOver12: '0/12', tiltDeg: 0 },
  { label: 'Low', riseOver12: '2/12', tiltDeg: 9.5 },
  { label: 'Gentle', riseOver12: '4/12', tiltDeg: 18.4 },
  { label: 'Standard', riseOver12: '6/12', tiltDeg: 26.6 },
  { label: 'Medium', riseOver12: '8/12', tiltDeg: 33.7 },
  { label: 'Steep', riseOver12: '10/12', tiltDeg: 39.8 },
  { label: 'Very Steep', riseOver12: '12/12', tiltDeg: 45.0 },
]

export const MONTHLY_USAGE_PRESETS: Array<{
  id: string
  name: string
  description: string
  kwhByMonth: number[]
}> = [
  {
    id: 'typical-gas',
    name: 'Average Home — Gas Heat (9,800 kWh/yr)',
    description: 'Typical 3-bedroom residence with gas furnace, standard appliances, and moderate summer cooling.',
    kwhByMonth: [890, 790, 760, 700, 730, 860, 960, 920, 760, 740, 810, 910],
  },
  {
    id: 'all-electric-ev',
    name: 'All-Electric + EV (16,400 kWh/yr)',
    description: 'Heat pump heating/cooling, electric water heating, and regular commuter EV charging.',
    kwhByMonth: [1820, 1590, 1380, 1080, 980, 1140, 1290, 1240, 1050, 1220, 1590, 1980],
  },
  {
    id: 'efficient-small',
    name: 'Low-Usage / Efficient Home (6,400 kWh/yr)',
    description: 'Smaller or high-efficiency residence with lower year-round electricity consumption.',
    kwhByMonth: [620, 560, 520, 470, 480, 510, 560, 540, 480, 500, 550, 610],
  },
]
