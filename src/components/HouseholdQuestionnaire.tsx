import { SlidersHorizontal } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  computeEvEnergySummary,
  createDefaultEvVehicle,
  getDefaultEvStartHour,
  getEffectiveEvVehicles,
  getHomeEnvelopeSpec,
  getMonthlyHourlyLoadKw,
  HOME_ENVELOPE_SPECS,
  inferEvScheduleFromStartHour,
  resolveBatteryBackupReserve,
  type ResolvedEffectiveLoadData,
} from '../engine/loadProfile'
import { formatHourLabel } from '../engine/simulation'
import { GlossaryTerm } from './GlossaryTerm'
import { GreenButtonImportCard } from './GreenButtonImportCard'
import { InfoTooltip } from './InfoTooltip'
import { NumericInput } from './NumericInput'
import type {
  BatteryBackupBufferMode,
  CoolingType,
  EvChargingSchedule,
  HeatingType,
  HomeEnvelopeEfficiency,
  HouseholdProfile,
  HumidifierType,
  ImportedLoadTelemetry,
  MonthlyClimateData,
  OccupancyPattern,
  WaterHeaterType,
} from '../types/models'

interface HouseholdQuestionnaireProps {
  profile: HouseholdProfile
  averageDailyKwh: number
  winterDailyKwh?: number
  summerDailyKwh?: number
  monthlyUsageKwh?: number[]
  batteryModuleKwh: number
  climate?: MonthlyClimateData[]
  importedLoad?: ImportedLoadTelemetry | null
  resolvedLoadData?: ResolvedEffectiveLoadData
  onChange: (next: HouseholdProfile) => void
  onChangeImportedLoad?: (next: ImportedLoadTelemetry | null) => void
  onOpenEvManager?: () => void
}

const UnitStepper: React.FC<{
  value: number
  min?: number
  max?: number
  disabled?: boolean
  onChange: (n: number) => void
}> = ({ value, min = 0, max = 4, disabled = false, onChange }) => (
  <div className="inline-flex items-center rounded border border-[#C8C3B8] bg-[#FAF9F6] overflow-hidden shrink-0">
    <button
      type="button"
      disabled={disabled || value <= min}
      onClick={() => onChange(Math.max(min, value - 1))}
      className="px-2.5 py-2 text-xs font-mono-num text-[#171917] hover:bg-[#EAE6DD] disabled:opacity-35 cursor-pointer"
      aria-label="Decrease count"
    >
      −
    </button>
    <span className="px-2.5 py-2 text-xs font-mono-num font-semibold text-[#171917] min-w-[2rem] text-center border-x border-[#E2DDD2] bg-white">
      {value}
    </span>
    <button
      type="button"
      disabled={disabled || value >= max}
      onClick={() => onChange(Math.min(max, value + 1))}
      className="px-2.5 py-2 text-xs font-mono-num text-[#171917] hover:bg-[#EAE6DD] disabled:opacity-35 cursor-pointer"
      aria-label="Increase count"
    >
      +
    </button>
  </div>
)

function pickLoadChartCeiling(peakKw: number): number {
  const padded = Math.max(3.5, peakKw * 1.45)
  if (padded <= 4) return 4
  if (padded <= 6) return 6
  if (padded <= 8) return 8
  if (padded <= 10) return 10
  if (padded <= 12) return 12
  return Math.ceil(padded / 4) * 4
}

function buildLoadChartTicks(maxKw: number): number[] {
  if (maxKw === 6) return [0, 2, 4, 6]
  if (maxKw === 10) return [0, 2, 4, 6, 8, 10]
  const step = maxKw / 4
  return [0, step, step * 2, step * 3, maxKw]
}

export const HouseholdQuestionnaire: React.FC<HouseholdQuestionnaireProps> = React.memo(({
  profile,
  averageDailyKwh,
  winterDailyKwh,
  summerDailyKwh,
  monthlyUsageKwh,
  batteryModuleKwh,
  climate,
  importedLoad = null,
  resolvedLoadData,
  onChange,
  onChangeImportedLoad,
  onOpenEvManager,
}) => {
  const [curveDayType, setCurveDayType] = useState<'weekday' | 'weekend'>('weekday')
  const isFullYearImported = Boolean(resolvedLoadData?.isFullYearImported)
  const isPartialYearImported = Boolean(resolvedLoadData?.isPartialYearImported)
  const hasAnyImported = Boolean(importedLoad && (resolvedLoadData?.measuredMonthCount ?? 0) > 0)

  const update = <K extends keyof HouseholdProfile>(key: K, value: HouseholdProfile[K]) => {
    onChange({ ...profile, [key]: value })
  }

  const backupReservePreview = useMemo(
    () =>
      resolveBatteryBackupReserve({
        householdProfile: profile,
        monthlyUsageKwh,
        totalBatteryCapacityKwh: batteryModuleKwh,
        importedLoad,
      }),
    [profile, monthlyUsageKwh, batteryModuleKwh, importedLoad],
  )

  const activeBackupMode: BatteryBackupBufferMode =
    profile.batteryBackupMode === 'kwh' ? 'kwh' : 'hours'
  const activeBackupHours = profile.batteryBackupHours ?? 8
  const activeBackupKwh = profile.batteryBackupKwh ?? 5

  const handleToggleBatteryBackup = (enabled: boolean) => {
    if (!enabled) {
      onChange({ ...profile, wantsBatteryBackup: false })
      return
    }
    const mode: BatteryBackupBufferMode =
      profile.batteryBackupMode === 'kwh' ? 'kwh' : 'hours'
    onChange({
      ...profile,
      wantsBatteryBackup: true,
      batteryBackupMode: mode,
      batteryBackupHours: profile.batteryBackupHours ?? 8,
      batteryBackupKwh: profile.batteryBackupKwh ?? 5,
    })
  }

  const handleSwitchBackupMode = (mode: BatteryBackupBufferMode) => {
    if (mode === 'kwh') {
      const convertedKwh = Math.max(
        0.5,
        Math.min(5000, Math.round(activeBackupHours * backupReservePreview.essentialLoadKw * 2) / 2),
      )
      onChange({
        ...profile,
        wantsBatteryBackup: true,
        batteryBackupMode: 'kwh',
        batteryBackupKwh: profile.batteryBackupMode === 'hours' ? convertedKwh : activeBackupKwh,
      })
    } else {
      const convertedHours = Math.max(
        1,
        Math.min(
          1000,
          Math.round(activeBackupKwh / Math.max(0.25, backupReservePreview.essentialLoadKw)),
        ),
      )
      onChange({
        ...profile,
        wantsBatteryBackup: true,
        batteryBackupMode: 'hours',
        batteryBackupHours:
          profile.batteryBackupMode === 'kwh' ? convertedHours : activeBackupHours,
      })
    }
  }

  const effectiveEvs = useMemo(() => getEffectiveEvVehicles(profile), [profile])
  const evFleetSummary = useMemo(() => {
    let totalAvgDailyMi = 0
    let totalAnnualKwh = 0
    const schedules = new Set<string>()
    for (const ev of effectiveEvs) {
      const s = computeEvEnergySummary(ev, climate)
      totalAvgDailyMi += s.avgDailyMiles
      totalAnnualKwh += s.annualHomeKwh
      schedules.add(ev.schedule)
    }
    return {
      count: effectiveEvs.length,
      totalAvgDailyMi,
      totalAnnualKwh,
      isMixedSchedule: schedules.size > 1,
      singleSchedule: effectiveEvs[0]?.schedule ?? 'none',
      singleChargerKw: effectiveEvs[0]?.chargerPowerKw ?? 7.2,
    }
  }, [effectiveEvs, climate])

  const effectiveWinterDailyKwh = winterDailyKwh ?? averageDailyKwh
  const effectiveSummerDailyKwh = summerDailyKwh ?? averageDailyKwh
  const janIsMeasured = Boolean(hasAnyImported && importedLoad?.measuredMonths[0])
  const julIsMeasured = Boolean(hasAnyImported && importedLoad?.measuredMonths[6])

  const previewData = useMemo(() => {
    const winterSynthetic = getMonthlyHourlyLoadKw(
      profile,
      0,
      effectiveWinterDailyKwh * 31,
      31,
      climate?.[0]?.avgTempC,
    )
    const summerSynthetic = getMonthlyHourlyLoadKw(
      profile,
      6,
      effectiveSummerDailyKwh * 31,
      31,
      climate?.[6]?.avgTempC,
    )

    const useWeekend = hasAnyImported && curveDayType === 'weekend'
    const winterCurve =
      hasAnyImported && resolvedLoadData
        ? useWeekend
          ? resolvedLoadData.weekendKwByMonth[0]
          : resolvedLoadData.weekdayKwByMonth[0]
        : winterSynthetic.weekdayKw
    const summerCurve =
      hasAnyImported && resolvedLoadData
        ? useWeekend
          ? resolvedLoadData.weekendKwByMonth[6]
          : resolvedLoadData.weekdayKwByMonth[6]
        : summerSynthetic.weekdayKw

    // Include hour 24 (wrapping cleanly back to hour 0 / next-day 12 AM) so overnight loads
    // such as 11 PM–1 AM EV charging close continuously across midnight without an edge cliff.
    return Array.from({ length: 25 }, (_, idx) => {
      const h = idx % 24
      const nextH = (h + 1) % 24
      return {
        hourNum: idx,
        hour: formatHourLabel(h),
        intervalLabel:
          idx === 24
            ? `${formatHourLabel(0)} – ${formatHourLabel(1)} (next day)`
            : `${formatHourLabel(h)} – ${formatHourLabel(nextH)}`,
        winterKw: Math.round((winterCurve[h] ?? 0) * 100) / 100,
        summerKw: Math.round((summerCurve[h] ?? 0) * 100) / 100,
        winterEvKw: janIsMeasured
          ? 0
          : Math.round(
              ((useWeekend ? winterSynthetic.sundayEvKw[h] : winterSynthetic.weekdayEvKw[h]) ?? 0) *
                100,
            ) / 100,
        summerEvKw: julIsMeasured
          ? 0
          : Math.round(
              ((useWeekend ? summerSynthetic.sundayEvKw[h] : summerSynthetic.weekdayEvKw[h]) ?? 0) *
                100,
            ) / 100,
      }
    })
  }, [
    profile,
    effectiveWinterDailyKwh,
    effectiveSummerDailyKwh,
    climate,
    hasAnyImported,
    curveDayType,
    resolvedLoadData,
    janIsMeasured,
    julIsMeasured,
  ])

  const peakKw = useMemo(
    () => previewData.reduce((m, d) => Math.max(m, d.winterKw, d.summerKw), 0),
    [previewData],
  )

  const [yAxisMax, setYAxisMax] = useState(() => pickLoadChartCeiling(peakKw))
  if (peakKw > yAxisMax * 0.92 || (yAxisMax > 4 && peakKw < yAxisMax * 0.35)) {
    const nextMax = pickLoadChartCeiling(peakKw)
    if (nextMax !== yAxisMax) {
      setYAxisMax(nextMax)
    }
  }

  const yAxisTicks = useMemo(() => buildLoadChartTicks(yAxisMax), [yAxisMax])

  const peakSharePct = useMemo(() => {
    let total = 0
    let peakSum = 0
    for (let h = 0; h < 24; h++) {
      const kw = previewData[h]?.winterKw ?? 0
      total += kw
      if (h >= 16 && h < 21) peakSum += kw
    }
    return total > 0 ? Math.round((peakSum / total) * 100) : 0
  }, [previewData])

  return (
    <div className="space-y-6">
      {onChangeImportedLoad && (
        <GreenButtonImportCard
          importedLoad={importedLoad}
          extrapolationScale={resolvedLoadData?.extrapolationScale ?? 1}
          onImportLoad={onChangeImportedLoad}
        />
      )}

      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-6">
        {isPartialYearImported && resolvedLoadData && (
          <div className="rounded-md border border-[#B6D6BF] bg-[#EEF6F0] px-4 py-3 text-xs text-[#1B5E3A] leading-relaxed">
            <strong>
              Partial-year calibration ({resolvedLoadData.measuredMonthCount}/12 months imported):
            </strong>{' '}
            Your household details below are used to extrapolate the{' '}
            {12 - resolvedLoadData.measuredMonthCount} missing calendar month
            {12 - resolvedLoadData.measuredMonthCount === 1 ? '' : 's'} (scaled{' '}
            <span className="font-mono-num font-semibold">
              ×{resolvedLoadData.extrapolationScale.toFixed(2)}
            </span>{' '}
            to match your measured overlapping months). Measured months always use your exact
            imported interval readings.
          </div>
        )}

        {!isFullYearImported && (
        <>
        {/* Row 1: Home Size, Building Envelope, Occupants, Occupancy Pattern */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-5">
          {/* Home Size */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1">
              <label htmlFor="home-size-sqft" className="text-xs font-semibold text-[#171917]">
                Home size (sq ft)
              </label>
              <InfoTooltip
                align="left"
                label="How home size affects the estimate"
                text="Scales baseline plug/lighting loads plus weather-driven space heating and cooling kWh relative to a 2,000 sq ft home."
              />
            </div>
            <NumericInput
              id="home-size-sqft"
              value={profile.homeSizeSqFt}
              min={400}
              max={100000}
              allowDecimal={false}
              roundDecimals={0}
              arrowStep={100}
              suffix="ft²"
              placeholder="2000"
              onCommit={(v) => update('homeSizeSqFt', v)}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          {/* Home Envelope / Insulation Efficiency */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <label htmlFor="home-envelope" className="text-xs font-semibold text-[#171917]">
                  Home envelope &amp; insulation
                </label>
                <InfoTooltip
                  align="right"
                  label="How home envelope efficiency affects the estimate"
                  text="Scales heating, cooling, and humidifier/dehumidifier moisture infiltration loads based on insulation R-value, window glazing, and air sealing: Older/drafty (+35% heat / +25% cool), Average (1.0×), Well-insulated (−22% heat / −18% cool), High-performance (−45% heat / −35% cool)."
                />
              </div>
              <span className="text-[11px] font-mono-num text-[#5A5F5A]">
                {getHomeEnvelopeSpec(profile.homeEnvelope).heatingMult === 1
                  ? '1.0× baseline'
                  : `${Math.round(getHomeEnvelopeSpec(profile.homeEnvelope).heatingMult * 100)}% heat · ${Math.round(getHomeEnvelopeSpec(profile.homeEnvelope).coolingMult * 100)}% cool`}
              </span>
            </div>
            <select
              id="home-envelope"
              value={profile.homeEnvelope ?? 'average'}
              onChange={(e) => update('homeEnvelope', e.target.value as HomeEnvelopeEfficiency)}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917]"
            >
              {(
                ['drafty-older', 'average', 'well-insulated', 'high-performance'] as const
              ).map((id) => (
                <option key={id} value={id}>
                  {HOME_ENVELOPE_SPECS[id].label}
                </option>
              ))}
            </select>
          </div>

          {/* People in Household */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <label className="text-xs font-semibold text-[#171917]">People in home</label>
                <InfoTooltip
                  align="left"
                  label="How number of occupants affects the estimate"
                  text="Increases daily appliance, plug-load, hot-water, and well-pump electricity use, and slightly raises your monthly 1-hour peak demand spike."
                />
              </div>
              <span className="text-xs font-mono-num text-[#5A5F5A]">{profile.householdSize}</span>
            </div>
            <div className="grid grid-cols-6 gap-1">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => update('householdSize', n)}
                  className={`py-2 rounded text-xs font-mono-num font-medium border transition-colors cursor-pointer ${
                    profile.householdSize === n
                      ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                      : 'bg-[#FAF9F6] text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                  }`}
                >
                  {n}
                  {n === 6 ? '+' : ''}
                </button>
              ))}
            </div>
          </div>

          {/* Occupancy */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1">
              <label className="text-xs font-semibold text-[#171917]">Daytime occupancy</label>
              <InfoTooltip
                align="right"
                label="How daytime occupancy affects the estimate"
                text="Shapes when energy is used across the day. Home daytime / work-from-home raises direct solar self-consumption; away 9–5 shifts more usage into 4–9 PM evening peaks."
              />
            </div>
            <select
              value={profile.occupancy}
              onChange={(e) => update('occupancy', e.target.value as OccupancyPattern)}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917]"
            >
              <option value="away-daytime">Away 9 AM – 5 PM</option>
              <option value="work-from-home">Work from home</option>
              <option value="always-home">Home most of the day</option>
              <option value="evening-shift">Home daytime / out evenings</option>
            </select>
          </div>
        </div>

        {/* Row 2: Major HVAC, Water Heating & EV Systems (Type + Unit Count) */}
        <div className="pt-5 border-t border-[#E6E2D8] grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-5">
          {/* Heating + # of Furnaces */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1">
                <label className="font-semibold text-[#171917]">Primary space heating</label>
                <InfoTooltip
                  align="left"
                  label="How space heating affects the estimate"
                  text="Drives winter & shoulder-season kWh from local heating degree days. All-electric heat pumps and resistance systems add heavy winter loads; dual-fuel runs the heat pump in mild/shoulder temps (>35–40°F) and switches to gas in deep winter; gas/propane only uses furnace blower power."
                />
              </div>
              <span className="text-[#5A5F5A]"># of furnaces / systems</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={profile.heating}
                onChange={(e) => update('heating', e.target.value as HeatingType)}
                className="flex-1 rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917]"
              >
                <option value="gas-propane">Natural gas / propane furnace</option>
                <option value="dual-fuel">Dual-fuel (heat pump + gas furnace)</option>
                <option value="electric-heat-pump">Electric heat pump (all-electric)</option>
                <option value="electric-resistance">Electric baseboard / furnace</option>
                <option value="wood-solar-passive">Wood stove / passive solar</option>
              </select>
              <UnitStepper
                value={profile.heatingUnits}
                min={0}
                max={4}
                onChange={(n) => update('heatingUnits', n)}
              />
            </div>
          </div>

          {/* Cooling + # of AC units */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1">
                <label className="font-semibold text-[#171917]">Summer cooling</label>
                <InfoTooltip
                  align="right"
                  label="How summer cooling affects the estimate"
                  text="Drives summer kWh from local cooling degree days and adds an 11 AM–9 PM afternoon/evening load curve that overlaps well with peak solar output. Extra units scale total cooling demand."
                />
              </div>
              <span className="text-[#5A5F5A]"># of AC units</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={profile.cooling}
                onChange={(e) => {
                  const nextCooling = e.target.value as CoolingType
                  onChange({
                    ...profile,
                    cooling: nextCooling,
                    coolingUnits:
                      nextCooling === 'none'
                        ? 0
                        : profile.coolingUnits === 0
                          ? 1
                          : profile.coolingUnits,
                  })
                }}
                className="flex-1 rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917]"
              >
                <option value="none">None / fans only</option>
                <option value="swamp-cooler">Evaporative / swamp cooler</option>
                <option value="mini-split">Ductless mini-split</option>
                <option value="central-ac">Central air conditioning</option>
              </select>
              <UnitStepper
                value={profile.cooling === 'none' ? 0 : profile.coolingUnits}
                min={0}
                max={4}
                disabled={profile.cooling === 'none'}
                onChange={(n) => update('coolingUnits', n)}
              />
            </div>
          </div>

          {/* Water Heating + # of Water Heaters */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1">
                <label className="font-semibold text-[#171917]">Water heating</label>
                <InfoTooltip
                  align="left"
                  label="How water heating affects the estimate"
                  text="Adds year-round hot-water load (slightly higher in winter with colder ground water) peaking 6–8 AM and 6–8 PM. Standard electric tanks use ~2.6× more power than heat-pump units and raise peak demand."
                />
              </div>
              <span className="text-[#5A5F5A]"># of water heaters</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={profile.waterHeater}
                onChange={(e) => update('waterHeater', e.target.value as WaterHeaterType)}
                className="flex-1 rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917]"
              >
                <option value="gas-propane">Gas / propane water heater</option>
                <option value="electric-tank">Standard electric tank</option>
                <option value="heat-pump-water-heater">Heat-pump water heater</option>
              </select>
              <UnitStepper
                value={profile.waterHeaterUnits}
                min={0}
                max={4}
                onChange={(n) => update('waterHeaterUnits', n)}
              />
            </div>
          </div>

          {/* Electric Vehicles (# of EVs + Charging Habit + EV Fleet Manager) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-1">
                <label className="font-semibold text-[#171917]">Electric vehicles (EVs)</label>
                <InfoTooltip
                  align="right"
                  label="How electric vehicles affect the estimate"
                  text="Modeled from daily commute miles, weekly errands, vehicle efficiency, charging/standby overhead, local winter temperatures, and home charger kW. Default is a typical commuter SUV (30 mi/day × 5 days + 60 mi/wk, 7.2 kW L2); click Manage EVs to customize each vehicle."
                />
              </div>
              <span className="text-[#5A5F5A]"># of EVs</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={
                  evFleetSummary.count === 0
                    ? 'none'
                    : evFleetSummary.isMixedSchedule
                      ? 'mixed'
                      : evFleetSummary.singleSchedule
                }
                disabled={evFleetSummary.count === 0}
                onChange={(e) => {
                  const val = e.target.value
                  if (val === 'none' || val === 'mixed') return
                  const sched = val as Exclude<EvChargingSchedule, 'none'>
                  const defaultStart = getDefaultEvStartHour(sched)
                  const nextVehicles = effectiveEvs.map((ev, idx) => {
                    // Keep multi-EV overnight starts cleanly staggered when switching schedule presets
                    const startHour =
                      sched === 'overnight' && idx > 0
                        ? (defaultStart + idx * 2) % 24
                        : defaultStart
                    return {
                      ...ev,
                      schedule: sched,
                      startHour,
                    }
                  })
                  onChange({
                    ...profile,
                    evCharging: sched,
                    evVehicles: nextVehicles,
                  })
                }}
                className="flex-1 rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm text-[#171917] focus:outline-none focus:border-[#171917] disabled:opacity-50"
              >
                {evFleetSummary.count === 0 ? (
                  <option value="none">No EVs selected</option>
                ) : (
                  <>
                    {evFleetSummary.isMixedSchedule && (
                      <option value="mixed">Custom schedules ({evFleetSummary.count} EVs)</option>
                    )}
                    <option value="overnight">Charge overnight (starts 11 PM)</option>
                    <option value="midday-solar">Charge midday solar (starts 10 AM)</option>
                    <option value="evening-peak">Plug in after work (starts 5 PM)</option>
                  </>
                )}
              </select>
              <UnitStepper
                value={evFleetSummary.count}
                min={0}
                max={6}
                onChange={(n) => {
                  const current = getEffectiveEvVehicles(profile)
                  let nextVehicles = current.slice(0, n)
                  const sched: Exclude<EvChargingSchedule, 'none'> =
                    profile.evCharging === 'none' ? 'overnight' : profile.evCharging
                  while (nextVehicles.length < n) {
                    const nextNum = nextVehicles.length + 1
                    const created = createDefaultEvVehicle(nextNum, sched, 'suv')
                    const usedStarts = new Set(nextVehicles.map((v) => v.startHour))
                    if (usedStarts.has(created.startHour)) {
                      const staggerBySched =
                        sched === 'midday-solar'
                          ? [10, 12, 11, 13, 9, 14]
                          : sched === 'evening-peak'
                            ? [17, 19, 18, 20, 16]
                            : [23, 1, 3, 22, 0, 2, 4]
                      const alt = staggerBySched.find((h) => !usedStarts.has(h))
                      if (alt !== undefined) {
                        created.startHour = alt
                        created.schedule = inferEvScheduleFromStartHour(alt)
                      }
                    }
                    nextVehicles.push(created)
                  }
                  onChange({
                    ...profile,
                    evCount: nextVehicles.length,
                    evCharging: nextVehicles[0]?.schedule ?? 'none',
                    evVehicles: nextVehicles,
                  })
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
              <span className="font-mono-num text-[#5A5F5A] truncate">
                {evFleetSummary.count === 0
                  ? 'Add EVs to include home charging'
                  : evFleetSummary.count === 1
                    ? `${Math.round(evFleetSummary.totalAvgDailyMi)} mi/day avg · ~${evFleetSummary.totalAnnualKwh.toLocaleString()} kWh/yr · ${evFleetSummary.singleChargerKw} kW`
                    : `${evFleetSummary.count} EVs · ${Math.round(evFleetSummary.totalAvgDailyMi)} mi/day total · ~${evFleetSummary.totalAnnualKwh.toLocaleString()} kWh/yr`}
              </span>
              {onOpenEvManager && (
                <button
                  type="button"
                  onClick={onOpenEvManager}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#C8C3B8] bg-white text-[11px] font-medium text-[#171917] hover:border-[#171917] shrink-0 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3 h-3 text-[#C45514]" />
                  {evFleetSummary.count > 0 ? 'Manage EVs' : 'Configure EVs'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Row 3: Additional Household Loads (including Sauna) */}
        <div className="pt-5 border-t border-[#E6E2D8]">
          <div className="flex items-center gap-1 text-xs font-semibold text-[#171917] mb-3">
            <span>Additional household loads &amp; habits</span>
            <InfoTooltip
              align="left"
              label="How additional household loads affect the estimate"
              text="Optional high-draw appliances and scheduling habits that adjust both annual kWh and your evening 1-hour peak demand spike."
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {[
              {
                key: 'electricCookingEvening' as const,
                label: 'Electric range / oven (5–7 PM)',
                info: 'Adds ~2 kWh/day of base cooking load concentrated at 5–7 PM and slightly increases your monthly 1-hour peak demand spike.',
              },
              {
                key: 'shiftsFlexibleAppliances' as const,
                label: 'Laundry / dishwasher midday',
                info: 'Moves flexible appliance runs from 6–8 PM into 10 AM–1 PM midday solar hours and reduces your monthly peak demand spike.',
              },
              {
                key: 'hasHotTubOrSpa' as const,
                label: 'Outdoor hot tub / spa',
                info: 'Adds ~7+ kWh/day of continuous heater standby (higher in cold winter months) plus a 7–8 PM evening usage bump.',
              },
              {
                key: 'hasSauna' as const,
                label: 'Electric sauna',
                info: 'Adds ~3.6–5.4 kWh/day (higher in winter) during 6–8 PM and significantly raises your 1-hour peak demand spike (6–8 kW heater draw).',
              },
              {
                key: 'hasSteamShower' as const,
                label: 'Steam shower',
                info: 'Adds ~2.4–3.4 kWh/day (higher in winter) during morning (6–8 AM) and evening (7–9 PM) shower hours and raises peak demand spikes (7.5–12 kW steam generator draw).',
              },
              {
                key: 'hasWellPump' as const,
                label: 'Private electric well pump',
                info: 'Adds ~1–2.5 kWh/day scaled by household size, with light morning (7–8 AM) and evening (6–7 PM) pumping bumps.',
              },
              {
                key: 'hasWholeHouseDehumidifier' as const,
                label: 'Whole-house dehumidifier',
                info: 'Scales dynamically with your property’s local Open-Meteo outdoor dew point, relative humidity, and home envelope air-tightness (light in arid climates, heavy in humid summers & damp basements).',
              },
            ].map((item) => (
              <div
                key={item.key}
                className="flex items-start justify-between gap-2 px-3 py-2.5 rounded border border-[#E2DDD2] bg-[#FAF9F6] hover:border-[#B8B2A6] text-xs text-[#171917]"
              >
                <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                  <input
                    type="checkbox"
                    checked={profile[item.key]}
                    onChange={(e) => update(item.key, e.target.checked)}
                    className="mt-0.5 accent-[#171917]"
                  />
                  <span>{item.label}</span>
                </label>
                <InfoTooltip
                  align="right"
                  label={`How ${item.label} affects the estimate`}
                  text={item.info}
                />
              </div>
            ))}

            {/* Whole-House Humidifier (Evaporative vs. Electric Steam) */}
            <div className="flex flex-col justify-between gap-2 px-3 py-2.5 rounded border border-[#E2DDD2] bg-[#FAF9F6] hover:border-[#B8B2A6] text-xs text-[#171917]">
              <div className="flex items-start justify-between gap-2">
                <label className="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
                  <input
                    type="checkbox"
                    checked={profile.wholeHouseHumidifier !== 'none'}
                    onChange={(e) =>
                      update(
                        'wholeHouseHumidifier',
                        e.target.checked ? 'evaporative' : 'none',
                      )
                    }
                    className="mt-0.5 accent-[#171917]"
                  />
                  <span>Whole-house humidifier</span>
                </label>
                <InfoTooltip
                  align="right"
                  label="How whole-house humidifier affects the estimate"
                  text="Scaled by local Open-Meteo winter relative humidity (indoor-heated moisture deficit) and home envelope air-tightness. Evaporative/fan units use light power (~40–80W); electric steam units boil water (1.7–3.8 kW) in dry heating climates and drop near-zero in damp marine winters."
                />
              </div>
              {profile.wholeHouseHumidifier !== 'none' && (
                <div className="flex items-center gap-1 pl-6">
                  {(
                    [
                      { id: 'evaporative', label: 'Evap / fan' },
                      { id: 'steam', label: 'Electric steam' },
                    ] as Array<{ id: HumidifierType; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => update('wholeHouseHumidifier', opt.id)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
                        profile.wholeHouseHumidifier === opt.id
                          ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                          : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917] hover:text-[#171917]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
        </>
        )}

        {/* Row 4: Battery Outage Backup Security Prompt -> Load-Shed Hours / Fixed kWh Buffer */}
        <div className={isFullYearImported ? 'space-y-4' : 'pt-5 border-t border-[#E6E2D8] space-y-4'}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1 text-xs font-semibold text-[#171917]">
                <span>Would you like battery backup for power outage security?</span>
                <InfoTooltip
                  align="left"
                  label="How battery backup preference affects the estimate"
                  text="Off by default so the recommender minimizes breakeven cost (choosing Solar-Only unless a battery genuinely pays back faster, e.g. under NEM 3.0). Turn on to prioritize Solar + Battery and size a dedicated outage reserve buffer."
                />
              </div>
              <p className="text-xs text-[#5A5F5A] mt-0.5">
                Off by default to minimize breakeven cost. Enable only if you want dedicated outage backup capacity reserved in a battery.
              </p>
            </div>
            <div className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => handleToggleBatteryBackup(false)}
                className={`px-3.5 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer ${
                  !profile.wantsBatteryBackup
                    ? 'bg-[#171917] text-[#F5F3EE]'
                    : 'text-[#5A5F5A] hover:text-[#171917]'
                }`}
              >
                No (minimize breakeven)
              </button>
              <button
                type="button"
                onClick={() => handleToggleBatteryBackup(true)}
                className={`px-3.5 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer ${
                  profile.wantsBatteryBackup
                    ? 'bg-[#171917] text-[#F5F3EE]'
                    : 'text-[#5A5F5A] hover:text-[#171917]'
                }`}
              >
                Yes, include backup
              </button>
            </div>
          </div>

          {profile.wantsBatteryBackup && (
            <div className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-4 space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1 text-xs font-semibold text-[#171917]">
                    <span>Outage backup reserve metric</span>
                    <InfoTooltip
                      align="left"
                      label="How outage backup reserve affects sizing and simulation"
                      text="Specify your blackout buffer as hours of load-shed essential home load (based on your calculated home draw without EV/luxury loads) or as a fixed kWh energy floor. The battery recommender scales modules as needed so your buffer fits alongside daily TOU cycling."
                    />
                  </div>
                  <p className="text-xs text-[#5A5F5A] mt-0.5">
                    Estimated <GlossaryTerm id="load-shed">load-shed essential load</GlossaryTerm>:{' '}
                    <strong className="font-mono-num text-[#171917]">
                      {backupReservePreview.essentialLoadKw.toFixed(2)} kW
                    </strong>{' '}
                    {hasAnyImported && importedLoad
                      ? `(calibrated from your measured ${importedLoad.overnightBaseloadKw.toFixed(2)} kW overnight baseload & daily usage).`
                      : '(critical circuits without EVs or luxury loads).'}
                  </p>
                </div>

                <div className="inline-flex rounded border border-[#C8C3B8] bg-white p-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleSwitchBackupMode('hours')}
                    className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      activeBackupMode === 'hours'
                        ? 'bg-[#171917] text-[#F5F3EE]'
                        : 'text-[#5A5F5A] hover:text-[#171917]'
                    }`}
                  >
                    Load-shed hours
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchBackupMode('kwh')}
                    className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                      activeBackupMode === 'kwh'
                        ? 'bg-[#171917] text-[#F5F3EE]'
                        : 'text-[#5A5F5A] hover:text-[#171917]'
                    }`}
                  >
                    Fixed kWh buffer
                  </button>
                </div>
              </div>

              {activeBackupMode === 'hours' ? (() => {
                const HOURS_SLIDER_MAX = 36
                const exceedsSliderMax = activeBackupHours > HOURS_SLIDER_MAX
                return (
                <div className="space-y-3 pt-2 border-t border-[#E6E2D8]">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-[#171917]">
                        Backup runtime:
                      </span>
                      <div className="w-28">
                        <NumericInput
                          value={activeBackupHours}
                          min={1}
                          max={1000}
                          roundDecimals={1}
                          fallback={8}
                          suffix="hrs"
                          onCommit={(v) =>
                            onChange({
                              ...profile,
                              wantsBatteryBackup: true,
                              batteryBackupMode: 'hours',
                              batteryBackupHours: v,
                            })
                          }
                          className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1 text-xs font-mono-num font-semibold text-[#C45514] focus:outline-none focus:border-[#171917]"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        {[4, 8, 12, 24].map((hrs) => (
                          <button
                            key={hrs}
                            type="button"
                            onClick={() =>
                              onChange({
                                ...profile,
                                wantsBatteryBackup: true,
                                batteryBackupMode: 'hours',
                                batteryBackupHours: hrs,
                              })
                            }
                            className={`px-2 py-1 rounded text-[11px] font-mono-num border cursor-pointer ${
                              Math.abs(activeBackupHours - hrs) < 0.05
                                ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917] hover:text-[#171917]'
                            }`}
                          >
                            {hrs}h
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="sm:text-right font-mono-num text-[11px] leading-tight shrink-0">
                      <div className="font-semibold text-[#171917]">
                        ≈ {backupReservePreview.targetReserveKwh.toFixed(1)} kWh buffer
                      </div>
                      <div className="text-[#5A5F5A]">
                        {backupReservePreview.exceedsBatteryCapacity
                          ? `>80% of 1× (${Math.ceil(backupReservePreview.targetReserveKwh / Math.max(1, batteryModuleKwh * 0.8))}× recommended)`
                          : `${Math.round((backupReservePreview.targetReserveKwh / Math.max(1, batteryModuleKwh)) * 100)}% of 1× ${batteryModuleKwh} kWh`}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <input
                      type="range"
                      min={1}
                      max={HOURS_SLIDER_MAX}
                      step={1}
                      value={Math.min(HOURS_SLIDER_MAX, Math.max(1, activeBackupHours))}
                      title={
                        exceedsSliderMax
                          ? `Entered value (${activeBackupHours} hrs) exceeds the ${HOURS_SLIDER_MAX}-hr slider range; drag slider to return to 1–${HOURS_SLIDER_MAX} hrs`
                          : undefined
                      }
                      onChange={(e) =>
                        onChange({
                          ...profile,
                          wantsBatteryBackup: true,
                          batteryBackupMode: 'hours',
                          batteryBackupHours: Number(e.target.value),
                        })
                      }
                      className={`w-full transition-opacity ${
                        exceedsSliderMax ? 'opacity-45 grayscale accent-[#868B84]' : ''
                      }`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-num text-[#868B84]">
                      <span>1 hr</span>
                      <span>12 hrs</span>
                      <span>24 hrs</span>
                      <span className={exceedsSliderMax ? 'text-[#5A5F5A] font-semibold' : ''}>
                        {exceedsSliderMax
                          ? `${HOURS_SLIDER_MAX} hrs+ (slider range exceeded: ${activeBackupHours} hrs)`
                          : `${HOURS_SLIDER_MAX} hrs`}
                      </span>
                    </div>
                  </div>
                </div>
                )
              })() : (() => {
                const KWH_SLIDER_MAX = 25
                const exceedsSliderMax = activeBackupKwh > KWH_SLIDER_MAX
                return (
                <div className="space-y-3 pt-2 border-t border-[#E6E2D8]">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-[#171917]">
                        Reserved energy:
                      </span>
                      <div className="w-32">
                        <NumericInput
                          value={activeBackupKwh}
                          min={0.5}
                          max={5000}
                          roundDecimals={1}
                          fallback={5}
                          suffix="kWh"
                          onCommit={(v) =>
                            onChange({
                              ...profile,
                              wantsBatteryBackup: true,
                              batteryBackupMode: 'kwh',
                              batteryBackupKwh: v,
                            })
                          }
                          className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1 text-xs font-mono-num font-semibold text-[#C45514] focus:outline-none focus:border-[#171917]"
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        {[3, 5, 8, 12].map((kwh) => (
                          <button
                            key={kwh}
                            type="button"
                            onClick={() =>
                              onChange({
                                ...profile,
                                wantsBatteryBackup: true,
                                batteryBackupMode: 'kwh',
                                batteryBackupKwh: kwh,
                              })
                            }
                            className={`px-2 py-1 rounded text-[11px] font-mono-num border cursor-pointer ${
                              Math.abs(activeBackupKwh - kwh) < 0.05
                                ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917] hover:text-[#171917]'
                            }`}
                          >
                            {kwh} kWh
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="sm:text-right font-mono-num text-[11px] leading-tight shrink-0">
                      <div className="font-semibold text-[#171917]">
                        ≈{' '}
                        {(
                          backupReservePreview.targetReserveKwh /
                          Math.max(0.25, backupReservePreview.essentialLoadKw)
                        ).toFixed(1)}{' '}
                        hrs load-shed
                      </div>
                      <div className="text-[#5A5F5A]">
                        {backupReservePreview.exceedsBatteryCapacity
                          ? `>80% of 1× (${Math.ceil(backupReservePreview.targetReserveKwh / Math.max(1, batteryModuleKwh * 0.8))}× recommended)`
                          : `${Math.round((backupReservePreview.targetReserveKwh / Math.max(1, batteryModuleKwh)) * 100)}% of 1× ${batteryModuleKwh} kWh`}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <input
                      type="range"
                      min={0.5}
                      max={KWH_SLIDER_MAX}
                      step={0.5}
                      value={Math.min(KWH_SLIDER_MAX, Math.max(0.5, activeBackupKwh))}
                      title={
                        exceedsSliderMax
                          ? `Entered value (${activeBackupKwh} kWh) exceeds the ${KWH_SLIDER_MAX} kWh slider range; drag slider to return to 0.5–${KWH_SLIDER_MAX} kWh`
                          : undefined
                      }
                      onChange={(e) =>
                        onChange({
                          ...profile,
                          wantsBatteryBackup: true,
                          batteryBackupMode: 'kwh',
                          batteryBackupKwh: Number(e.target.value),
                        })
                      }
                      className={`w-full transition-opacity ${
                        exceedsSliderMax ? 'opacity-45 grayscale accent-[#868B84]' : ''
                      }`}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-num text-[#868B84]">
                      <span>0.5 kWh</span>
                      <span>8 kWh</span>
                      <span>16 kWh</span>
                      <span className={exceedsSliderMax ? 'text-[#5A5F5A] font-semibold' : ''}>
                        {exceedsSliderMax
                          ? `${KWH_SLIDER_MAX} kWh+ (slider range exceeded: ${activeBackupKwh} kWh)`
                          : `${KWH_SLIDER_MAX} kWh`}
                      </span>
                    </div>
                  </div>
                </div>
                )
              })()}
            </div>
          )}
        </div>
      </div>

      {/* Resulting Standard Day Curve */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              {isFullYearImported
                ? `Measured 24-Hour ${curveDayType === 'weekend' ? 'Weekend' : 'Weekday'} Load Curve`
                : hasAnyImported
                  ? `Measured & Extrapolated 24-Hour ${curveDayType === 'weekend' ? 'Weekend' : 'Weekday'} Load Curve`
                  : 'Derived 24-Hour Standard Day Load Curve'}
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              {isFullYearImported ? 'Measured' : 'Estimated'} ~{averageDailyKwh.toFixed(1)}{' '}
              <GlossaryTerm id="kw-vs-kwh">kWh</GlossaryTerm>/day average (
              {Math.round(averageDailyKwh * 365).toLocaleString()} kWh/yr).{' '}
              <span className="font-mono-num text-[#171917] font-medium">{peakSharePct}%</span> of{' '}
              {hasAnyImported && curveDayType === 'weekend' ? 'weekend' : 'weekday'} winter load
              occurs between 4 PM and 9 PM.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono-num text-[#5A5F5A]">
            {hasAnyImported && (
              <div className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5">
                {(['weekday', 'weekend'] as const).map((dt) => (
                  <button
                    key={dt}
                    type="button"
                    onClick={() => setCurveDayType(dt)}
                    className={`px-2 py-0.5 rounded text-[11px] font-sans font-medium cursor-pointer transition-colors ${
                      curveDayType === dt
                        ? 'bg-[#171917] text-[#F5F3EE]'
                        : 'text-[#5A5F5A] hover:text-[#171917]'
                    }`}
                  >
                    {dt === 'weekday' ? 'Weekday' : 'Weekend'}
                  </button>
                ))}
              </div>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#171917] inline-block" /> Jan{' '}
              {hasAnyImported ? (janIsMeasured ? '(measured)' : '(est.)') : 'weekday'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-[#C45514] inline-block" /> Jul{' '}
              {hasAnyImported ? (julIsMeasured ? '(measured)' : '(est.)') : 'weekday'}
            </span>
          </div>
        </div>

        <div className="h-48 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={previewData} margin={{ top: 6, right: 14, left: 4, bottom: 0 }}>
              <CartesianGrid strokeDasharray="2 3" stroke="#EAE6DD" vertical={false} />
              <XAxis
                dataKey="hourNum"
                type="number"
                domain={[0, 24]}
                ticks={[0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24]}
                interval={0}
                tickFormatter={(v) => formatHourLabel(Number(v) % 24)}
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                axisLine={{ stroke: '#D9D4C9' }}
                tickLine={false}
              />
              <YAxis
                width={52}
                domain={[0, yAxisMax]}
                ticks={yAxisTicks}
                tick={{ fontSize: 10, fill: '#5A5F5A', fontFamily: 'IBM Plex Mono' }}
                axisLine={false}
                tickLine={false}
                unit=" kW"
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null
                  const pt = payload[0]?.payload as (typeof previewData)[number] | undefined
                  if (!pt) return null
                  return (
                    <div className="rounded border border-[#C8C3B8] bg-white px-3 py-2 shadow-sm text-xs font-mono-num space-y-1">
                      <div className="font-sans font-semibold text-[#171917] border-b border-[#E6E2D8] pb-1">
                        {pt.intervalLabel}
                      </div>
                      <div className="flex items-center justify-between gap-4 text-[#171917]">
                        <span>
                          Jan{' '}
                          {hasAnyImported
                            ? `${curveDayType} (${janIsMeasured ? 'measured' : 'est.'})`
                            : 'weekday'}
                        </span>
                        <span className="font-semibold">
                          {pt.winterKw.toFixed(2)} kW
                          {pt.winterEvKw > 0.05 && (
                            <span className="text-[#5A5F5A] font-normal">
                              {' '}
                              (incl. {pt.winterEvKw.toFixed(1)} EV)
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4 text-[#C45514]">
                        <span>
                          Jul{' '}
                          {hasAnyImported
                            ? `${curveDayType} (${julIsMeasured ? 'measured' : 'est.'})`
                            : 'weekday'}
                        </span>
                        <span className="font-semibold">
                          {pt.summerKw.toFixed(2)} kW
                          {pt.summerEvKw > 0.05 && (
                            <span className="text-[#5A5F5A] font-normal">
                              {' '}
                              (incl. {pt.summerEvKw.toFixed(1)} EV)
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  )
                }}
              />
              <Area
                type="monotone"
                dataKey="summerKw"
                name="Summer (kW)"
                stroke="#C45514"
                strokeWidth={1.8}
                fill="#C45514"
                fillOpacity={0.12}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="winterKw"
                name="Winter (kW)"
                stroke="#171917"
                strokeWidth={1.8}
                fill="#171917"
                fillOpacity={0.08}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  )
})
