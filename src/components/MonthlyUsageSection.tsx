import { RotateCcw } from 'lucide-react'
import React, { useState } from 'react'
import { MONTH_NAMES } from '../data/climate'
import type { MonthlyUsageBreakdown } from '../engine/loadProfile'
import type { MonthlyClimateData, SiteWeatherProfile } from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'
import { NumericInput } from './NumericInput'

interface MonthlyUsageSectionProps {
  monthlyUsageKwh: number[]
  derivedBreakdown: MonthlyUsageBreakdown
  isUsageCustomized: boolean
  climate: MonthlyClimateData[]
  siteWeather?: SiteWeatherProfile
  climateLoading: boolean
  isClimateCustomized?: boolean
  onChangeMonthlyUsage: (next: number[]) => void
  onResetToDerivedUsage: () => void
  onChangeClimate: (next: MonthlyClimateData[]) => void
  onResetClimate?: () => void
}

export const MonthlyUsageSection: React.FC<MonthlyUsageSectionProps> = React.memo(({
  monthlyUsageKwh,
  derivedBreakdown,
  isUsageCustomized,
  climate,
  siteWeather,
  climateLoading,
  isClimateCustomized = false,
  onChangeMonthlyUsage,
  onResetToDerivedUsage,
  onChangeClimate,
  onResetClimate,
}) => {
  const [annualScaleDraft, setAnnualScaleDraft] = useState('')
  const [showCloudEditor, setShowCloudEditor] = useState(false)

  const annualTotalKwh = monthlyUsageKwh.reduce((s, v) => s + v, 0)
  const maxMonthKwh = Math.max(1, ...monthlyUsageKwh)
  const avgCloudPct = Math.round(
    climate.reduce((s, c) => s + c.cloudCoverPct, 0) / Math.max(1, climate.length),
  )

  const handleScaleToAnnual = () => {
    const target = Number(annualScaleDraft)
    if (!Number.isFinite(target) || target < 500) return
    const ratio = target / Math.max(1, annualTotalKwh)
    onChangeMonthlyUsage(monthlyUsageKwh.map((v) => Math.max(50, Math.round(v * ratio))))
    setAnnualScaleDraft('')
  }

  const cats = derivedBreakdown.annualCategories

  return (
    <div className="space-y-5">
      {/* Derived Consumption Card */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#171917]">
              Estimated monthly electricity consumption (<GlossaryTerm id="kw-vs-kwh">kWh</GlossaryTerm>)
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              {isUsageCustomized ? (
                <>
                  Showing your custom utility bill entries.{' '}
                  <button
                    type="button"
                    onClick={onResetToDerivedUsage}
                    className="inline-flex items-center gap-1 text-[#C45514] font-semibold hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset to Step 01 home &amp; weather estimate (
                    {derivedBreakdown.annualTotalKwh.toLocaleString()} kWh/yr)
                  </button>
                </>
              ) : (
                <>
                  Derived automatically from your <strong>Step 01 Household Daily Usage Habits</strong>{' '}
                  (home size, HVAC/water heater counts, EVs, sauna) and{' '}
                  <strong>local monthly temperatures</strong> (
                  <GlossaryTerm id="degree-days">heating &amp; cooling degree days</GlossaryTerm>).
                  Override any month directly if you have actual utility bills.
                </>
              )}
            </p>
          </div>
          <div className="text-right font-mono-num shrink-0">
            <div className="text-base font-semibold text-[#171917]">
              {annualTotalKwh.toLocaleString()} kWh/yr
            </div>
            <div className="text-xs text-[#5A5F5A]">
              {Math.round(annualTotalKwh / 12).toLocaleString()} kWh/mo avg
            </div>
          </div>
        </div>

        {/* Derived Annual Load Breakdown Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border-t border-l border-[#E6E2D8] bg-[#FAF9F6]">
          {[
            { label: 'Base & Plugs', val: cats.baseAndAppliancesKwh },
            { label: 'Heating', val: cats.heatingKwh },
            { label: 'Cooling', val: cats.coolingKwh },
            { label: 'Water Heating', val: cats.waterHeatingKwh },
            { label: 'EV Charging', val: cats.evChargingKwh },
            { label: 'Specialty & Humidity', val: cats.specialtyLoadsKwh },
          ].map((item) => (
            <div key={item.label} className="px-3 py-2 border-r border-b border-[#E6E2D8]">
              <div className="text-[10px] uppercase tracking-wider text-[#5A5F5A]">
                {item.label}
              </div>
              <div className="text-xs font-mono-num font-semibold text-[#171917] mt-0.5">
                {item.val.toLocaleString()} kWh
              </div>
            </div>
          ))}
        </div>

        {/* Scale from Actual Annual Utility Bill Total */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#E6E2D8]">
          <span className="text-xs text-[#5A5F5A]">
            Know your exact annual total from your utility portal? Scale this seasonal curve to match:
          </span>
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="numeric"
              placeholder="Annual kWh..."
              value={annualScaleDraft}
              onChange={(e) => setAnnualScaleDraft(e.target.value.replace(/[^\d]/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && handleScaleToAnnual()}
              className="w-32 rounded border border-[#C8C3B8] bg-[#FAF9F6] px-2.5 py-1.5 text-xs font-mono-num focus:outline-none focus:border-[#171917]"
            />
            <button
              type="button"
              onClick={handleScaleToAnnual}
              className="px-3 py-1.5 rounded bg-[#171917] text-[#F5F3EE] text-xs font-medium hover:bg-[#2C302C] cursor-pointer"
            >
              Scale Months
            </button>
          </div>
        </div>

        {/* 12-Month Grid */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
          {MONTH_NAMES.map((name, idx) => {
            const val = monthlyUsageKwh[idx] ?? 0
            const barPct = Math.round((val / maxMonthKwh) * 100)
            return (
              <div
                key={name}
                className="rounded border border-[#E2DDD2] bg-[#FAF9F6] p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#171917]">{name}</span>
                  <span
                    className="text-[10px] font-mono-num text-[#5A5F5A]"
                    title={`Avg High ${Math.round(((climate[idx]?.avgHighTempC ?? (climate[idx]?.avgTempC ?? 10) + 7.5)) * 1.8 + 32)}°F / Low ${Math.round(((climate[idx]?.avgLowTempC ?? (climate[idx]?.avgTempC ?? 10) - 7.5)) * 1.8 + 32)}°F (24h mean ${Math.round((climate[idx]?.avgTempC ?? 10) * 1.8 + 32)}°F)`}
                  >
                    {Math.round(
                      (climate[idx]?.avgHighTempC ?? (climate[idx]?.avgTempC ?? 10) + 7.5) * 1.8 +
                        32,
                    )}
                    °/
                    {Math.round(
                      (climate[idx]?.avgLowTempC ?? (climate[idx]?.avgTempC ?? 10) - 7.5) * 1.8 +
                        32,
                    )}
                    °F
                  </span>
                </div>
                <div className="h-1 bg-[#E6E2D8] overflow-hidden">
                  <div
                    className="h-full bg-[#C45514] transition-all"
                    style={{ width: `${barPct}%` }}
                  />
                </div>
                <NumericInput
                  value={val}
                  min={0}
                  max={500000}
                  allowDecimal={false}
                  roundDecimals={0}
                  fallback={0}
                  onCommit={(v) => {
                    const next = [...monthlyUsageKwh]
                    next[idx] = v
                    onChangeMonthlyUsage(next)
                  }}
                  className="w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                />
              </div>
            )
          })}
        </div>
      </div>

      {/* Local Weather & Monthly Cloud Cover */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Local Monthly Cloud Cover &amp; Temperature Averages
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5 font-mono-num">
              {climateLoading ? (
                'Fetching 3-year 8,760-hr historical irradiance, wind & snow data for your coordinates...'
              ) : isClimateCustomized ? (
                <>
                  Custom cloud profile · {avgCloudPct}% avg daytime solar cloud cover
                  {siteWeather ? (
                    <>
                      {' '}
                      · 8,760-hr <GlossaryTerm id="tmy">TMY</GlossaryTerm> (
                      {siteWeather.timezone ?? 'local TZ'})
                    </>
                  ) : null}
                </>
              ) : siteWeather ? (
                <>
                  Open-Meteo {siteWeather.yearsAnalyzed}-yr 8,760-hr{' '}
                  <GlossaryTerm id="tmy">TMY</GlossaryTerm> · {siteWeather.timezone ?? 'Local TZ'} ·{' '}
                  {avgCloudPct}% solar cloud · {Math.round(siteWeather.annualSnowfallCm / 2.54)}{' '}
                  in/yr snow · {(siteWeather.annualAvgWindMs * 2.23694).toFixed(1)} mph wind
                </>
              ) : climate[0]?.source === 'open-meteo' ? (
                `Open-Meteo 3-yr site average · ${avgCloudPct}% effective daytime solar cloud cover · Avg High / Low °F`
              ) : (
                `Regional baseline · ${avgCloudPct}% effective daytime solar cloud cover · Avg High / Low °F`
              )}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {isClimateCustomized && onResetClimate && (
              <button
                type="button"
                onClick={onResetClimate}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#C45514] hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset weather
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCloudEditor((v) => !v)}
              className="text-xs font-medium text-[#171917] underline hover:text-[#C45514] cursor-pointer"
            >
              {showCloudEditor ? 'Hide monthly sliders' : 'Adjust monthly clouds'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5 pt-1">
          {climate.map((c) => {
            const highF = Math.round((c.avgHighTempC ?? c.avgTempC + 7.5) * 1.8 + 32)
            const lowF = Math.round((c.avgLowTempC ?? c.avgTempC - 7.5) * 1.8 + 32)
            const snowIn = c.snowfallCm ? Math.round((c.snowfallCm / 2.54) * 10) / 10 : 0
            const windMph = c.avgWindMs ? (c.avgWindMs * 2.23694).toFixed(1) : null
            return (
              <div
                key={c.monthName}
                title={`${c.monthName}: ${c.cloudCoverPct}% effective daytime cloud · Avg High ${highF}°F / Low ${lowF}°F (24h mean ${Math.round(c.avgTempC * 1.8 + 32)}°F)${
                  snowIn > 0 ? ` · Snow ~${snowIn} in` : ''
                }${windMph ? ` · Wind ${windMph} mph` : ''}`}
                className="rounded border border-[#E6E2D8] bg-[#FAF9F6] px-1.5 py-2 text-center font-mono-num"
              >
                <div className="text-[10px] text-[#5A5F5A]">{c.monthName}</div>
                <div className="text-xs font-semibold text-[#171917] mt-0.5">{c.cloudCoverPct}%</div>
                <div className="text-[10px] text-[#5A5F5A]">
                  {highF}°/{lowF}°
                </div>
              </div>
            )
          })}
        </div>

        {showCloudEditor && (
          <div className="pt-3 border-t border-[#E6E2D8] grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-3">
            {climate.map((c, idx) => (
              <div key={c.monthName} className="space-y-1">
                <div className="flex justify-between text-xs font-mono-num">
                  <span className="text-[#171917] font-medium">{c.monthName}</span>
                  <span className="text-[#5A5F5A]">{c.cloudCoverPct}%</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={90}
                  value={c.cloudCoverPct}
                  onChange={(e) => {
                    const next = climate.map((item, i) =>
                      i === idx
                        ? { ...item, cloudCoverPct: Number(e.target.value), source: 'custom' as const }
                        : item,
                    )
                    onChangeClimate(next)
                  }}
                  className="w-full"
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
})
