export interface LatLng {
  lat: number
  lng: number
}

export interface ShadeProfile {
  /** Overall base shade derate 0–70 (%) for diffuse/miscellaneous obstructions */
  overallPct: number
  /** Morning (East, azimuth 45°–135°, altitude < 35°) obstruction shade 0–90% */
  morningEastPct: number
  /** Midday (South, azimuth 135°–225°, altitude < 50°) obstruction shade 0–90% */
  middaySouthPct: number
  /** Afternoon (West, azimuth 225°–315°, altitude < 35°) obstruction shade 0–90% */
  afternoonWestPct: number
}

export interface RoofPlane {
  id: string
  name: string
  /** Polygon vertices in geographic coordinates (clockwise or CCW) */
  points: LatLng[]
  /** Roof tilt / slope in degrees (0° = flat, 26.6° = 6/12 pitch, 45° = 12/12) */
  tiltDeg: number
  /** Compass azimuth the roof faces: 0° = N, 90° = E, 180° = S, 270° = W */
  azimuthDeg: number
  /** Setback from roof edges in meters (fire code / eave margin) */
  setbackM: number
  shade: ShadeProfile
  color: string
  enabled: boolean
}

export interface SolarPanelSpec {
  id: string
  name: string
  wattageW: number
  /** Panel width (short side) in millimeters */
  widthMm: number
  /** Panel length (long side) in millimeters */
  heightMm: number
  /** Temperature coefficient of Pmax in %/°C (typical -0.34) */
  tempCoeffPctPerC: number
  /** Annual PV output degradation rate in %/yr (typical 0.45–0.5%/yr) */
  annualDegradationPct: number
  /** Installed cost per DC watt (excluding batteries) */
  installedCostPerWatt: number
}

export type BatteryExpansionArchitecture = 'dc-expansion' | 'stacked-inverters'
export type BatteryInstallLocation = 'indoor-conditioned' | 'unconditioned-garage' | 'outdoor'

export interface BatterySpec {
  id: string
  name: string
  manufacturer: string
  usableCapacityKwh: number
  /** Continuous AC discharge power (kW) per base inverter unit */
  maxDischargeKw: number
  /** Continuous charge power (kW) for single unit */
  maxChargeKw: number
  /** Continuous charge power (kW) when DC Expansion unit(s) are connected to 1 hybrid inverter */
  maxChargeWithExpansionKw: number
  /** Round-trip AC-DC-AC efficiency (0–1) */
  roundTripEfficiency: number
  /** Built-in solar DC-to-AC inverter efficiency (0–1) */
  inverterEfficiency: number
  /** Maximum DC solar input supported per hybrid inverter unit (kW) */
  maxSolarDcKw: number
  mpptChannels: number
  /** Maximum total modules (1 primary + up to 3 additional = 4 total) */
  maxUnits: number
  /** Multi-module scaling architecture: shared inverter + DC packs vs. stacked full inverter+battery units */
  expansionArchitecture: BatteryExpansionArchitecture
  /** Continuous inverter/BMS standby idle draw for the primary unit (Watts, typical 40–100 W; default 60 W) */
  standbyPowerW?: number
  /** Physical mounting environment controlling cold-weather LFP capacity/charge derating & cell heating */
  installationLocation?: BatteryInstallLocation
  /** Maximum motor-starting Locked Rotor Amps (LRA) at 240V per primary inverter (typical 150–185 A; default 185 A) */
  lraRatingAmps?: number
  /** Estimated installed cost for first base unit (USD) */
  baseUnitCostUsd: number
  /** Estimated installed cost for each additional module (USD) */
  expansionUnitCostUsd: number
  warrantyYears: number
  /** Expected operational service life before pack replacement is needed (years, typical 15 for LFP) */
  expectedLifespanYears: number
  /** Annual usable battery capacity fade (%/yr, typical ~1.0%/yr) */
  annualDegradationPct: number
  notes: string
}

export interface TimeWindow {
  /** Days of week: 0 = Sun, 1 = Mon, ..., 6 = Sat */
  daysOfWeek: number[]
  /** Inclusive start hour 0–23 */
  startHour: number
  /** Exclusive end hour 1–24 (e.g. 17–22 means 5:00 PM to 10:00 PM) */
  endHour: number
}

export interface UsageBlockTier {
  /** Upper monthly kWh threshold for this block (omit or null for the unlimited top tier) */
  upToKwh?: number | null
  /** Energy rate ($/kWh) applied to billed kWh inside this block */
  ratePerKwh: number
  /** Optional short label (e.g. "Tier 1 (0–500 kWh)") */
  label?: string
}

export interface RatePeriod {
  id: string
  name: string
  tier: 'on-peak' | 'mid-peak' | 'off-peak' | 'flat'
  energyRatePerKwh: number
  /** Optional time-differentiated export credit rate ($/kWh) under Net Billing / NEM 3.0 (falls back to plan.netMetering.avoidedCostRatePerKwh) */
  exportRatePerKwh?: number
  /** Optional inclining- or declining-block monthly kWh pricing tiers applied to net billed kWh in this period */
  usageTiers?: UsageBlockTier[]
  /** If empty/undefined, acts as the default fallback period when no other period matches */
  windows?: TimeWindow[]
  /** Optional month filter (0 = Jan .. 11 = Dec); if omitted applies all year */
  months?: number[]
  color: string
}

export interface SeasonalDemandOverride {
  /** Short season label (e.g., "Summer", "Summer Peak", "Winter") */
  label?: string
  /** Month indices (0 = Jan .. 11 = Dec) this seasonal demand override applies to */
  months: number[]
  /** Monthly demand rate ($/kW) applied during these months */
  ratePerKw: number
  /** Optional seasonal demand windows (supports split windows like 5–9 AM & 5–9 PM in winter) */
  windows?: TimeWindow[]
}

export interface DemandChargeRule {
  label: string
  ratePerKw: number
  /** Days of week demand charge applies (0=Sun..6=Sat) */
  daysOfWeek: number[]
  /** Inclusive start hour (e.g., 16 for 4:00 PM) */
  startHour: number
  /** Exclusive end hour (e.g., 21 for 9:00 PM) */
  endHour: number
  /** Averaging interval in minutes (e.g., 60 for 1-hour peak interval) */
  intervalMinutes: number
  /** Optional seasonal rate and/or window overrides (e.g., APS summer vs. winter demand, SRP 3-season demand) */
  seasonalOverrides?: SeasonalDemandOverride[]
  description: string
}

export interface NetMeteringRule {
  /**
   * - 'single-bank': 1:1 kWh rollover across all hours
   * - 'dollar-bank': Exports credited in dollars at prevailing tier retail rate and rolled over across tiers/months until true-up
   * - 'separate-tou-banks': Separate 1:1 kWh banks per TOU tier; Off-Peak exports cannot offset On-Peak consumption
   * - 'avoided-cost-instant': Excess exports immediately credited at avoidedCostRatePerKwh
   */
  mode: 'single-bank' | 'dollar-bank' | 'separate-tou-banks' | 'avoided-cost-instant'
  /** Month index (0=Jan .. 11=Dec) when excess annual credits are reconciled & bought back */
  trueUpMonth: number
  /** Wholesale/avoided-cost buyback rate ($/kWh) at annual reconciliation (and default instant export rate under Net Billing / NEM 3.0) */
  avoidedCostRatePerKwh: number
  /** Optional Non-Bypassable Charge ($/kWh) on grid imports under Net Billing / NEM 3.0 that export credits cannot offset */
  nonBypassableChargePerKwh?: number
  description: string
}

export interface RatePlan {
  id: string
  code: string
  name: string
  summary: string
  effectiveDate: string
  monthlyBaseChargeUsd: number
  periods: RatePeriod[]
  demandCharge?: DemandChargeRule
  netMetering: NetMeteringRule
  /** Treat the 6 major US utility holidays (New Year's, Memorial Day, Jul 4, Labor Day, Thanksgiving, Christmas) as Off-Peak all day */
  holidayOffPeak?: boolean
  isDefault?: boolean
  notes?: string
}

export interface UtilityProvider {
  id: string
  name: string
  shortName: string
  region: string
  state: string
  website?: string
  defaultLocation: LatLng
  defaultElevationM: number
  ratePlans: RatePlan[]
}

export type OccupancyPattern = 'work-from-home' | 'away-daytime' | 'always-home' | 'evening-shift'
export type HeatingType =
  | 'gas-propane'
  | 'dual-fuel'
  | 'electric-heat-pump'
  | 'electric-resistance'
  | 'wood-solar-passive'
export type CoolingType = 'none' | 'swamp-cooler' | 'central-ac' | 'mini-split'
export type WaterHeaterType = 'gas-propane' | 'electric-tank' | 'heat-pump-water-heater'
export type EvChargingSchedule = 'none' | 'overnight' | 'evening-peak' | 'midday-solar'
export type EvVehicleClass = 'sedan' | 'suv' | 'truck' | 'phev' | 'custom'
export type HumidifierType = 'none' | 'evaporative' | 'steam'
export type HomeEnvelopeEfficiency =
  | 'drafty-older'
  | 'average'
  | 'well-insulated'
  | 'high-performance'
export type BatteryBackupBufferMode = 'hours' | 'kwh'

export interface EvVehicleProfile {
  id: string
  name: string
  vehicleClass: EvVehicleClass
  /** Round-trip miles driven on a typical commute day (0–300) */
  commuteMilesPerDay: number
  /** Commute days per week (0–7) */
  commuteDaysPerWeek: number
  /** Additional non-commute / errands / weekend driving miles per week (0–600) */
  extraMilesPerWeek: number
  /** Driving efficiency in miles per kWh at the battery (e.g. 3.8 sedan, 3.3 SUV, 2.2 pickup) */
  efficiencyMiPerKwh: number
  /** Share of total annual mileage charged at home vs. road-trip/workplace charging (10–100%) */
  homeChargingSharePct: number
  /** Onboard AC→DC charger conversion loss, battery preconditioning & idle/sentry overhead (0–40%) */
  chargingOverheadPct: number
  /** Home EVSE charging power in kW (1.4 kW Level 1 up to 19.2 kW Level 2) */
  chargerPowerKw: number
  /** Quick schedule preset synced with Step 01 dropdown */
  schedule: Exclude<EvChargingSchedule, 'none'>
  /** Charging session start hour in local 24-hour clock (0–23; e.g. 23 = 11 PM) */
  startHour: number
}

export interface HouseholdProfile {
  homeSizeSqFt: number
  /** Building thermal envelope / insulation & air-sealing tier (default: 'average') */
  homeEnvelope?: HomeEnvelopeEfficiency
  householdSize: number
  occupancy: OccupancyPattern
  heating: HeatingType
  heatingUnits: number
  cooling: CoolingType
  coolingUnits: number
  waterHeater: WaterHeaterType
  waterHeaterUnits: number
  evCount: number
  evCharging: EvChargingSchedule
  /** Per-vehicle EV driving & charging specifications (synthesized from evCount/evCharging when omitted) */
  evVehicles?: EvVehicleProfile[]
  electricCookingEvening: boolean
  hasHotTubOrSpa: boolean
  hasSauna: boolean
  hasSteamShower: boolean
  hasWellPump: boolean
  wholeHouseHumidifier: HumidifierType
  hasWholeHouseDehumidifier: boolean
  /** Shifts laundry/dishwasher outside 4–10 PM */
  shiftsFlexibleAppliances: boolean
  /** Whether the homeowner wants battery backup for grid outage security (default: false) */
  wantsBatteryBackup: boolean
  /** How desired outage backup buffer is specified: load-shed hours of home load or fixed kWh */
  batteryBackupMode?: BatteryBackupBufferMode
  /** Desired hours of essential (load-shed) household backup to hold in reserve (1–48 hrs) */
  batteryBackupHours?: number
  /** Desired fixed energy reserve to hold for outages (kWh) */
  batteryBackupKwh?: number
  /** Legacy percentage reserve (0–80%); used as fallback when batteryBackupMode is unspecified */
  batteryReservePct: number
}

export type ImportedLoadSourceType =
  | 'green-button-xml'
  | 'utility-csv'
  | 'inverter-csv'
  | 'custom-csv'

/**
 * Normalized, client-side imported historical electricity load telemetry
 * parsed from Green Button ESPI XML, utility interval CSVs, or inverter/battery CSVs.
 * Compact (~45 KB JSON) so it persists cleanly in localStorage and .json project exports.
 */
export interface ImportedLoadTelemetry {
  sourceType: ImportedLoadSourceType
  sourceLabel: string
  fileNames: string[]
  /** Detected interval granularity in minutes (e.g. 5, 15, 30, 60) */
  intervalMinutes: number
  /** Total valid electric interval readings ingested across all files */
  readingCount: number
  /** Earliest reading date (YYYY-MM-DD) */
  dateRangeStartIso: string
  /** Latest reading date (YYYY-MM-DD) */
  dateRangeEndIso: string
  /** Calendar month coverage flags (length 12; true when month has >=14 measured days) */
  measuredMonths: boolean[]
  /** Number of unique measured calendar days per month (length 12) */
  measuredDaysByMonth: number[]
  /** Full-month measured consumption (kWh) per month, or null when month is unmeasured */
  monthlyMeasuredKwh: Array<number | null>
  /**
   * Calendar-aligned 365-day (8,760-hour) hourly load in kW (rounded to 3 decimals).
   * Measured months contain exact historical day-by-day replay; unmeasured months are 0
   * and dynamically filled via Step 01 scaled extrapolation.
   */
  hourlyLoadKw8760: number[]
  /**
   * Real calendar day-of-week (0=Sun..6=Sat) for each of the 365 calendar days in `hourlyLoadKw8760`,
   * preserving exact historical weekday/weekend alignment with TOU tariffs on measured days.
   */
  dayOfWeekByDay365?: number[]
  /** Average 24-hour weekday load curve (kW) per measured month, or null if unmeasured */
  weekdayProfileByMonth: Array<number[] | null>
  /** Average 24-hour weekend load curve (kW) per measured month, or null if unmeasured */
  weekendProfileByMonth: Array<number[] | null>
  /** Highest measured sub-hourly (or hourly) load (kW) per measured month, or null if unmeasured */
  measuredPeakKwByMonth: Array<number | null>
  /** Per-month measured 15-min peak-to-hourly burst ratio (clamped 1.0–2.2; fallback 1.18) */
  burstRatio15MinByMonth: number[]
  /** Per-month measured 30-min peak-to-hourly burst ratio (clamped 1.0–1.8; fallback 1.08) */
  burstRatio30MinByMonth: number[]
  /** Measured overnight baseload (P25 of 1–5 AM hourly kW) used to calibrate Outage Backup reserve */
  overnightBaseloadKw: number
  /** True when negative net readings or utility Received/Export energy was detected */
  hasSolarExportsDetected: boolean
  /** Count of negative net-export intervals clamped to 0 kWh */
  clampedExportIntervals: number
  /** Total detected exported solar energy (kWh) in net-metered utility files */
  exportedKwhDetected: number
}

export interface CsvColumnMapping {
  /** Column index for date or combined date-time timestamp */
  dateColumnIndex: number
  /** Optional column index for separate start time (null when dateColumnIndex includes time) */
  timeColumnIndex: number | null
  /** Column index for electric usage or power values */
  valueColumnIndex: number
  /** Units of the value column */
  units: 'kwh' | 'wh' | 'kw' | 'w'
  /** Row index (0-based in raw CSV lines) containing the column headers */
  headerRowIndex: number
}

export interface MonthlyClimateData {
  month: number // 0 = Jan .. 11 = Dec
  monthName: string
  /** Effective daytime solar-attenuating cloud cover percentage 0–100% */
  cloudCoverPct: number
  /** 24-hour monthly mean ambient temperature °C */
  avgTempC: number
  /** Average daily high temperature °C */
  avgHighTempC?: number
  /** Average daily low temperature °C */
  avgLowTempC?: number
  /** Monthly mean 10m wind speed (m/s) for Faiman thermal cooling */
  avgWindMs?: number
  /** Monthly 24-hour mean outdoor relative humidity (0–100%) for latent cooling & humidity loads */
  avgRelativeHumidityPct?: number
  /** Monthly mean snowfall accumulation (cm) for tilt-based snow-cover loss modeling */
  snowfallCm?: number
  source: 'open-meteo' | 'regional-default' | 'custom'
}

/**
 * 365-day (8,760-hour) Typical Meteorological Year (TMY) profile synthesized from multi-year
 * historical Open-Meteo ERA5/IFS hourly archive data, aligned to the site's local civil clock
 * (including true political timezone & Daylight Saving Time transitions).
 */
export interface SiteWeatherProfile {
  /** IANA timezone identifier returned by Open-Meteo (e.g. "America/Denver", "Australia/Sydney") */
  timezone?: string
  /** Fixed standard-time UTC offset in seconds returned by Open-Meteo archive (e.g. -25200 for MST) */
  utcOffsetSeconds?: number
  /** Number of historical calendar years analyzed (typically 3) */
  yearsAnalyzed: number
  /** Selected representative historical year for each calendar month (0..11) in the stitched TMY */
  tmySourceYears: number[]
  /** 8,760-hour Global Horizontal Irradiance (W/m²) aligned to local civil clock hour midpoint */
  hourlyGhiWm2: Float32Array
  /** 8,760-hour Direct Normal Irradiance (W/m²) aligned to local civil clock hour midpoint */
  hourlyDniWm2: Float32Array
  /** 8,760-hour Diffuse Horizontal Irradiance (W/m²) aligned to local civil clock hour midpoint */
  hourlyDhiWm2: Float32Array
  /** 8,760-hour ambient air temperature at 2m (°C) */
  hourlyTempC: Float32Array
  /** 8,760-hour outdoor relative humidity at 2m (0–100%) */
  hourlyRelativeHumidityPct?: Float32Array
  /** 8,760-hour wind speed at 10m (m/s) */
  hourlyWindMs: Float32Array
  /** 8,760-hour snowfall accumulation (cm/hr) */
  hourlySnowfallCm: Float32Array
  /** 8,760-hour ground snow depth (cm) */
  hourlySnowDepthCm: Float32Array
  /** 365-day daily mean ambient temperature (°C) for weather-coupled daily HVAC load scaling */
  dailyMeanTempC: Float32Array
  /** 365-day daily max ambient temperature (°C) for weather-coupled afternoon cooling scaling */
  dailyMaxTempC: Float32Array
  /** 365-day daily mean outdoor relative humidity (0–100%) for weather-coupled latent HVAC scaling */
  dailyMeanRelativeHumidityPct?: Float32Array
  /** Baseline Open-Meteo monthly effective cloud cover (%) prior to any user Step 04 overrides */
  baselineCloudCoverPct: number[]
  /** Total annual snowfall in the synthesized TMY (cm/yr) */
  annualSnowfallCm: number
  /** Mean 10m wind speed across the synthesized TMY (m/s) */
  annualAvgWindMs: number
  /** Mean outdoor relative humidity across the synthesized TMY (%) */
  annualAvgRelativeHumidityPct?: number
}

export interface PlacedPanel {
  id: string
  planeId: string
  /** 4 corner coordinates in LatLng for drawing directly on the satellite map */
  corners: [LatLng, LatLng, LatLng, LatLng]
  center: LatLng
  orientation: 'portrait' | 'landscape'
  /** Whether this panel is active in the currently sized/selected system */
  active: boolean
  /** Annual DC-to-AC energy yield of this panel (kWh/yr) */
  annualKwh: number
}

export interface RoofPlaneAnalysis {
  planeId: string
  planeName: string
  /** Ground footprint area (m²) */
  footprintAreaM2: number
  /** Sloped surface area (m²) = footprintArea / cos(tilt) */
  slopedAreaM2: number
  tiltDeg: number
  azimuthDeg: number
  /** Maximum panels physically fitting on this roof face */
  maxPanels: number
  bestOrientation: 'portrait' | 'landscape'
  /** Panels placed in optimal geometry on this face */
  panels: PlacedPanel[]
  /** Annual AC energy produced per single panel (kWh/yr) */
  annualKwhPerPanel: number
  /** Annual specific yield (kWh/yr per kW DC installed) */
  specificYieldKwhPerKw: number
  /** Solar resource efficiency relative to optimal unshaded south-facing roof (0–100%) */
  fitnessScorePct: number
  /** Average effective shade loss across sunny hours (%) */
  effectiveShadeLossPct: number
  /** Annual solar yield lost to tilt-dependent roof snow cover (%) when hourly snow data is active */
  annualSnowLossPct?: number
  /** 12x24 hourly AC output (kW) per single panel on this roof plane */
  monthlyHourlyKwPerPanel: number[][]
  /** Optional 8,760-hour (365×24) AC output (kW) per single panel when TMY hourly weather is active */
  dailyHourlyKwPerPanel?: Float32Array
  /** Active irradiance & weather model used for this roof plane */
  weatherModel?: 'hourly-tmy-8760' | 'monthly-parametric'
  rating: 'Excellent' | 'Good' | 'Fair' | 'Poor'
  advisory: string
}

export type GridConnectionMode = 'grid-tied' | 'net-billing' | 'zero-export' | 'off-grid'

export type FinancingMode = 'cash' | 'loan'

export interface FinancingOptions {
  /** Payment structure highlighted in Step 06 Financial Roundup (Cash & Loan are always compared side-by-side) */
  mode: FinancingMode
  /** Solar loan annual percentage rate (APR %, e.g. 6.99%) */
  loanAprPct: number
  /** Solar loan repayment term in years (5–30, e.g. 15) */
  loanTermYears: number
  /** Cash down payment paid at Day 0 ($ USD) */
  downPaymentUsd: number
  /** Origination / dealer fee percentage baked into financed principal (0–35%; e.g. 0% credit union vs 15–25% dealer low-APR loan) */
  dealerFeePct: number
  /** Apply upfront tax credits & rebates to loan principal at Month 18 to re-amortize monthly payments */
  applyIncentivesToLoan: boolean
  /** Alternative after-tax annual investment return / discount rate (%) for NPV and interest gained on retained cash when financing */
  investmentReturnPct: number
}

export interface HourlySimulationPoint {
  hour: number // 0..23
  label: string // "12 AM", "1 AM", ...
  solarKw: number
  /** Available solar power curtailed by inverter in Zero-Export or Off-Grid mode when battery is full */
  curtailedSolarKw: number
  loadKw: number
  /** Hourly battery inverter standby + cold-weather cell heater overhead (kW) */
  parasiticLoadKw?: number
  /** Positive = charging battery, Negative = discharging battery */
  batteryFlowKw: number
  /** End-of-hour state of charge (%) */
  batterySocPct: number
  /** Positive = importing from grid, Negative = exporting to grid */
  gridImportKw: number
  gridExportKw: number
  /** Off-Grid power deficit when solar + battery cannot meet load (requires backup generator or load shedding) */
  unmetLoadKw: number
  ratePeriodId: string
  ratePeriodName: string
  rateTier: RatePeriod['tier']
  energyRatePerKwh: number
  isDemandWindow: boolean
}

export interface MonthSimulationResult {
  month: number
  monthName: string
  daysInMonth: number
  cloudCoverPct: number
  solarGenerationKwh: number
  /** Monthly solar kWh curtailed due to Zero-Export or full Off-Grid batteries */
  curtailedSolarKwh: number
  homeLoadKwh: number
  gridImportKwh: number
  gridExportKwh: number
  /** Monthly kWh unmet in Off-Grid mode (backup generator requirement) */
  unmetLoadKwh: number
  selfConsumedKwh: number
  batteryThroughputKwh: number
  /** Monthly battery inverter standby + cold-weather internal cell heater energy (kWh) */
  batteryOverheadKwh?: number
  /** Average monthly cold-weather LFP usable capacity derating percentage (0–25%) */
  thermalCapacityDeratePct?: number
  peakDemandKw: number
  baseChargeUsd: number
  energyChargeUsd: number
  demandChargeUsd: number
  /** Dollar value of rolled-over kWh or $ bank credits applied to offset retail energy charges this month */
  rolloverCreditAppliedUsd: number
  /** End-of-month rollover kWh bank balance (after any true-up reset) */
  endingBankKwh: number
  /** End-of-month rollover dollar credit bank balance (after any true-up reset) */
  endingBankUsd: number
  /** End-of-term annual cash/check redemption credit from remaining net excess generation */
  trueUpCreditUsd: number
  totalBillUsd: number
  weekdayHourly: HourlySimulationPoint[]
  sundayHourly: HourlySimulationPoint[]
  /** Representative Day-2 consecutive cloudy storm hourly profile (Weekday) */
  stormWeekdayHourly?: HourlySimulationPoint[]
  /** Representative Day-2 consecutive cloudy storm hourly profile (Sunday) */
  stormSundayHourly?: HourlySimulationPoint[]
}

export interface RatePlanEvaluation {
  gridConnectionMode: GridConnectionMode
  /** Whether evaluation ran on continuous 365-day (8,760-hour) Open-Meteo TMY weather or 12-month parametric model */
  weatherModel?: 'hourly-tmy-8760' | 'monthly-parametric'
  /** Weighted annual solar energy lost to roof snow cover across active panels (%) */
  annualSnowLossPct?: number
  /** Annual battery inverter/BMS parasitic standby consumption (kWh/yr) */
  annualBatteryStandbyKwh?: number
  /** Annual cold-weather internal battery cell heater energy consumption (kWh/yr) */
  annualBatteryHeaterKwh?: number
  /** Peak monthly cold-weather LFP usable capacity derating percentage (0–25%) */
  worstMonthThermalDeratePct?: number
  ratePlanId: string
  ratePlanCode: string
  ratePlanName: string
  panelCount: number
  systemSizeKw: number
  batteryUnits: number
  batteryCapacityKwh: number
  annualLoadKwh: number
  annualSolarKwh: number
  annualCurtailedSolarKwh: number
  annualUnmetLoadKwh: number
  /** Percentage of annual household load covered without grid/generator outage (100% when grid-tied/zero-export) */
  autonomyPct: number
  /** Lowest single-month off-grid autonomy percentage */
  worstMonthAutonomyPct: number
  /** Calendar month name of lowest off-grid autonomy (typically Dec or Jan) */
  worstMonthName: string
  /** Usable battery storage divided by peak winter daily load (days of standalone storage) */
  winterDaysOfAutonomy: number
  solarOffsetPct: number
  selfConsumptionPct: number
  annualBaseChargeUsd: number
  annualEnergyChargeUsd: number
  annualDemandChargeUsd: number
  annualTrueUpCreditUsd: number
  annualTotalBillUsd: number
  monthlyAverageBillUsd: number
  averageMonthlyPeakKw: number
  months: MonthSimulationResult[]
}

export interface SystemOptionSummary {
  label: string
  panelCount: number
  systemSizeKw: number
  batteryUnits: number
  batteryCapacityKwh: number
  ratePlanId: string
  ratePlanCode: string
  ratePlanName: string
  annualBillUsd: number
  annualSavingsVsCurrentUsd: number
  estimatedGrossCostUsd: number
  estimatedNetCostUsd: number
  simplePaybackYears: number | null
  /** Exact interpolated years to breakeven (including >25 years when applicable; null only if never breaks even) */
  breakevenYears: number | null
  twentyFiveYearNetSavingsUsd: number
  solarOffsetPct: number
  evaluation: RatePlanEvaluation
}

export interface SystemRecommendation {
  gridConnectionMode: GridConnectionMode
  recommendedPanelCount: number
  recommendedSystemKw: number
  recommendedBatteryUnits: number
  recommendedRatePlanId: string
  recommendedRatePlanName: string
  bestNoSolarRatePlanId: string
  bestNoSolarRatePlanName: string
  /** Annual electricity bill with NO solar on user's current rate plan */
  baselineCurrentPlanBillUsd: number
  /** Annual electricity bill with NO solar on the best rate plan */
  baselineBestPlanBillUsd: number
  /** Annual electricity bill with Solar Only (recommended panels, 0 batteries) */
  solarOnlyBestPlanBillUsd: number
  /** Annual electricity bill with Recommended Solar + Battery on best rate plan */
  recommendedAnnualBillUsd: number
  annualSavingsVsCurrentUsd: number
  annualSavingsFromBatteryUsd: number
  estimatedGrossCostUsd: number
  estimatedNetCostUsd: number
  simplePaybackYears: number | null
  /** Exact interpolated years to breakeven (including >25 years when applicable; null only if never breaks even) */
  breakevenYears: number | null
  twentyFiveYearNetSavingsUsd: number
  overallFitnessScore: number // 0–100
  verdictTitle: string
  verdictSummary: string
  honestInsights: string[]
  /** Auto-sized recommendation before any manual simulation overrides */
  autoRecommendedPanelCount: number
  autoRecommendedBatteryUnits: number
  autoRecommendedOption: 'solar-only' | 'solar-plus-battery'
  /** Dedicated Solar-Only recommendation option */
  solarOnlyOption: SystemOptionSummary
  /** Dedicated Solar + Battery recommendation option (sized for home's energy & backup needs) */
  solarPlusBatteryOption: SystemOptionSummary
  /** Allocations per plane for the recommended panel count */
  planeAllocations: Array<{ planeId: string; planeName: string; panelCount: number; maxPanels: number; specificYield: number }>
  /** Full evaluation results for comparison */
  evaluations: {
    baselineCurrent: RatePlanEvaluation
    baselineByPlan: RatePlanEvaluation[]
    solarOnlyByPlan: RatePlanEvaluation[]
    recommendedByPlan: RatePlanEvaluation[]
    selectedRecommended: RatePlanEvaluation
  }
}

export type OutageSeason = 'winter' | 'summer' | 'annual'
export type OutageWeatherRegime = 'typical' | 'cloudy-storm' | 'no-solar'
export type OutageStartSocMode = 'reserve' | 'storm-watch'

export interface OutageSurvivalScenarioResult {
  id: 'critical' | 'whole-home'
  label: string
  /** Hours survived in 168-hr (7-day) islanded simulation starting at 6:00 PM */
  survivalHours: number
  /** True when system survives full 168 hrs without depleting to 0% usable SoC */
  isIndefinite: boolean
  /** Pure battery-only runtime with zero solar recharge (hours) */
  batteryOnlyHours: number
  /** Average household load (kW) before battery overhead */
  avgHouseholdLoadKw: number
  /** Total average draw including battery standby + cold-weather cell heating (kW) */
  avgTotalDrawKw: number
  /** Peak hourly continuous running demand (kW) including battery overhead */
  peakRunningKw: number
  /** Effective continuous AC discharge ceiling of active inverter(s) (kW) */
  inverterContinuousKw: number
  /** True when peakRunningKw <= inverterContinuousKw */
  continuousPowerOk: boolean
  /** Average daily solar production available during the selected season/weather (kWh/day) */
  dailySolarKwh: number
  /** Average daily total consumption including inverter standby & heater (kWh/day) */
  dailyTotalDemandKwh: number
  /** Daily solar minus daily total demand (positive = net recharge surplus) */
  dailyNetMarginKwh: number
  /** Effective cold-derated usable energy available at outage onset (kWh) */
  initialAvailableKwh: number
}

export type MotorSurgeStatus = 'pass' | 'marginal' | 'soft-starter' | 'overload' | 'shed-continuous'

export interface MotorSurgeCheckItem {
  id: string
  name: string
  category: 'motor' | 'continuous-heavy'
  /** Locked Rotor Amps (240V equivalent) without soft starter (0 for pure resistive loads) */
  baseLraAmps: number
  /** Effective LRA after optional soft starter toggle */
  effectiveLraAmps: number
  /** Continuous running power draw (kW) */
  runningKw: number
  /** Pass / Marginal / Needs Soft Starter / Overload / Shed status */
  status: MotorSurgeStatus
  /** Whether a soft starter meaningfully reduces LRA for this motor */
  supportsSoftStarter: boolean
  note: string
}

export interface GridOutageSurvivalAnalysis {
  hasBackupCapability: boolean
  season: OutageSeason
  weather: OutageWeatherRegime
  startSocMode: OutageStartSocMode
  withSoftStarter: boolean
  ambientTempC: number
  effectiveBatteryTempC: number
  thermalCapacityFactor: number
  thermalChargeFactor: number
  standbyKw: number
  heaterKw: number
  effectiveBatteryCapacityKwh: number
  startingSocPct: number
  inverterContinuousKw: number
  inverterSurgeLraAmps: number
  criticalLoads: OutageSurvivalScenarioResult
  wholeHome: OutageSurvivalScenarioResult
  surgeChecks: MotorSurgeCheckItem[]
  /** Overall motor surge verdict across all detected home motor loads */
  overallSurgeStatus: 'pass' | 'marginal' | 'needs-soft-starter' | 'overload' | 'none'
  /** Actionable single-line recommendation for backup readiness */
  summaryAdvisory: string
}
