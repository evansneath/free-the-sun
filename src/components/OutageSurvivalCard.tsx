import { AlertTriangle, BatteryCharging, CheckCircle2, ShieldAlert, ShieldCheck, Zap } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import { DEFAULT_BATTERY_INSTALL_LOCATION } from '../config/constants'
import { computeGridOutageSurvival } from '../engine/outageSurvival'
import type {
  BatteryInstallLocation,
  BatterySpec,
  HouseholdProfile,
  ImportedLoadTelemetry,
  MonthlyClimateData,
  MotorSurgeStatus,
  OutageSeason,
  OutageStartSocMode,
  OutageSurvivalScenarioResult,
  OutageWeatherRegime,
  RoofPlaneAnalysis,
} from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'
import { InfoTooltip } from './InfoTooltip'

interface OutageSurvivalCardProps {
  batterySpec: BatterySpec
  batteryUnits: number
  rankedPlanes: RoofPlaneAnalysis[]
  panelCount: number
  householdProfile: HouseholdProfile
  monthlyUsageKwh: number[]
  climate: MonthlyClimateData[]
  importedLoad?: ImportedLoadTelemetry | null
  onSimulateOneBattery: () => void
}

function cToF(c: number): number {
  return Math.round((c * 9) / 5 + 32)
}

function formatLocationLabel(loc?: BatteryInstallLocation): string {
  const effective = loc ?? DEFAULT_BATTERY_INSTALL_LOCATION
  if (effective === 'indoor-conditioned') return 'Conditioned Indoor'
  if (effective === 'outdoor') return 'Outdoor Exterior Wall'
  return 'Unconditioned Garage'
}

function formatSurvivalHeadline(res: OutageSurvivalScenarioResult): string {
  if (res.isIndefinite) return 'Indefinite (7+ days)'
  if (res.survivalHours >= 48) {
    return `${(res.survivalHours / 24).toFixed(1)} days (${Math.round(res.survivalHours)} hrs)`
  }
  return `${res.survivalHours.toFixed(1)} hrs`
}

function statusBadge(status: MotorSurgeStatus): { label: string; className: string } {
  switch (status) {
    case 'pass':
      return {
        label: 'Pass',
        className: 'bg-[#EEF6F0] text-[#1B5E3A] border-[#B6D6BF]',
      }
    case 'marginal':
      return {
        label: 'Marginal',
        className: 'bg-[#FEF7EC] text-[#B45309] border-[#F0D4A8]',
      }
    case 'soft-starter':
      return {
        label: 'Add Soft Starter',
        className: 'bg-[#FEF7EC] text-[#B45309] border-[#F0D4A8]',
      }
    case 'shed-continuous':
      return {
        label: 'Load-Shed',
        className: 'bg-[#FDF2F2] text-[#9F2323] border-[#F0C7C7]',
      }
    case 'overload':
      return {
        label: 'Exceeds LRA',
        className: 'bg-[#FDF2F2] text-[#9F2323] border-[#F0C7C7]',
      }
  }
}

const ScenarioBox: React.FC<{
  scenario: OutageSurvivalScenarioResult
  startingSocPct: number
  accentLabel: string
  description: string
}> = ({ scenario, startingSocPct, accentLabel, description }) => {
  const utilizationPct =
    scenario.inverterContinuousKw > 0
      ? Math.min(100, Math.round((scenario.peakRunningKw / scenario.inverterContinuousKw) * 100))
      : 100
  const headlineColor = scenario.isIndefinite
    ? 'text-[#1B5E3A]'
    : scenario.survivalHours >= 24
      ? 'text-[#171917]'
      : scenario.survivalHours >= 8
        ? 'text-[#B45309]'
        : 'text-[#9F2323]'

  return (
    <div className="rounded-md border border-[#D9D4C9] bg-[#FAF9F6] p-4 flex flex-col justify-between gap-3">
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A]">
              {accentLabel}
            </div>
            <h5 className="text-sm font-semibold text-[#171917]">{scenario.label}</h5>
          </div>
          {scenario.isIndefinite ? (
            <span className="px-2 py-0.5 rounded bg-[#EEF6F0] border border-[#B6D6BF] text-[#1B5E3A] text-[10px] font-mono-num font-semibold shrink-0">
              Self-Sustaining
            </span>
          ) : !scenario.continuousPowerOk ? (
            <span className="px-2 py-0.5 rounded bg-[#FDF2F2] border border-[#F0C7C7] text-[#9F2323] text-[10px] font-mono-num font-semibold shrink-0">
              Overload Risk
            </span>
          ) : null}
        </div>

        <p className="text-[11px] text-[#5A5F5A] leading-snug">{description}</p>

        <div className="pt-1">
          <div className="text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A]">
            Estimated Outage Survival (6 PM Onset)
          </div>
          <div className={`text-2xl font-mono-num font-semibold tracking-tight ${headlineColor}`}>
            {formatSurvivalHeadline(scenario)}
          </div>
          <div className="text-[11px] font-mono-num text-[#5A5F5A] mt-0.5">
            Pure battery only (0 sun):{' '}
            <strong className="text-[#171917]">{scenario.batteryOnlyHours.toFixed(1)} hrs</strong>{' '}
            from {scenario.initialAvailableKwh.toFixed(1)} kWh ({startingSocPct}% SoC)
          </div>
        </div>
      </div>

      <div className="space-y-2.5 pt-2.5 border-t border-[#E6E2D8] text-xs font-mono-num">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Avg Draw (incl. idle)</div>
            <div className="font-semibold text-[#171917]">
              {scenario.avgTotalDrawKw.toFixed(2)} kW{' '}
              <span className="text-[10px] font-normal text-[#5A5F5A]">
                ({scenario.dailyTotalDemandKwh.toFixed(1)} kWh/d)
              </span>
            </div>
          </div>
          <div>
            <div className="text-[10px] font-sans text-[#5A5F5A]">Daily Solar Recharge Net</div>
            <div
              className={`font-semibold ${
                scenario.dailyNetMarginKwh >= 0 ? 'text-[#1B5E3A]' : 'text-[#9F2323]'
              }`}
            >
              {scenario.dailyNetMarginKwh >= 0 ? '+' : ''}
              {scenario.dailyNetMarginKwh.toFixed(1)} kWh/d
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px] font-sans text-[#5A5F5A]">
            <span>Peak Running Load vs. Inverter Continuous Output</span>
            <span
              className={`font-mono-num font-semibold ${
                scenario.continuousPowerOk ? 'text-[#171917]' : 'text-[#9F2323]'
              }`}
            >
              {scenario.peakRunningKw.toFixed(1)} / {scenario.inverterContinuousKw.toFixed(1)} kW
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[#E6E2D8] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                !scenario.continuousPowerOk
                  ? 'bg-[#9F2323]'
                  : utilizationPct >= 80
                    ? 'bg-[#B45309]'
                    : 'bg-[#1B5E3A]'
              }`}
              style={{ width: `${Math.max(4, utilizationPct)}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

export const OutageSurvivalCard: React.FC<OutageSurvivalCardProps> = React.memo(({
  batterySpec,
  batteryUnits,
  rankedPlanes,
  panelCount,
  householdProfile,
  monthlyUsageKwh,
  climate,
  importedLoad = null,
  onSimulateOneBattery,
}) => {
  const [season, setSeason] = useState<OutageSeason>('winter')
  const [weather, setWeather] = useState<OutageWeatherRegime>('typical')
  const [startSocMode, setStartSocMode] = useState<OutageStartSocMode>('reserve')
  const [withSoftStarter, setWithSoftStarter] = useState<boolean>(false)

  const analysis = useMemo(
    () =>
      computeGridOutageSurvival({
        batterySpec,
        batteryUnits,
        rankedPlanes,
        panelCount,
        householdProfile,
        monthlyUsageKwh,
        climate,
        importedLoad,
        season,
        weather,
        startSocMode,
        withSoftStarter,
      }),
    [
      batterySpec,
      batteryUnits,
      rankedPlanes,
      panelCount,
      householdProfile,
      monthlyUsageKwh,
      climate,
      importedLoad,
      season,
      weather,
      startSocMode,
      withSoftStarter,
    ],
  )

  const hasSoftStarterCandidate = analysis.surgeChecks.some((c) => c.supportsSoftStarter)
  const isFullYearImported = Boolean(
    importedLoad && importedLoad.measuredMonths.every(Boolean),
  )
  const thermalDeratePct = Math.round(Math.max(0, (1 - analysis.thermalCapacityFactor) * 1000)) / 10
  const totalParasiticW = Math.round((analysis.standbyKw + analysis.heaterKw) * 1000)

  return (
    <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
              Grid Outage Survival &amp; Motor Starting Surge (
              <GlossaryTerm id="lra">LRA</GlossaryTerm>) Analysis
            </h4>
            <InfoTooltip
              align="left"
              label="How grid outage survival is simulated"
              text="Replays up to 7 days (168 hours) of islanded operation starting at 6:00 PM (after sunset), incorporating continuous inverter standby draw, cold-weather LFP capacity derating & pack heating, daily solar recharge, and 240V motor Locked Rotor Amps (LRA) startup checks."
            />
          </div>
          <p className="text-xs text-[#5A5F5A] mt-0.5">
            Compares load-shed Critical Circuits vs. unrestricted Whole-Home backup and verifies
            whether your inverter can start heavy compressors and pumps off-grid.
          </p>
        </div>

        {analysis.hasBackupCapability && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Season toggle */}
            <div
              className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-[11px]"
              role="group"
              aria-label="Outage season"
            >
              {(
                [
                  { id: 'winter', label: 'Winter' },
                  { id: 'summer', label: 'Summer' },
                  { id: 'annual', label: 'Annual' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSeason(opt.id)}
                  className={`px-2 py-1 rounded font-medium cursor-pointer transition-colors ${
                    season === opt.id
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Weather toggle */}
            <div
              className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-[11px]"
              role="group"
              aria-label="Outage weather"
            >
              {(
                [
                  { id: 'typical', label: 'Typical Sun' },
                  { id: 'cloudy-storm', label: 'Cloudy Storm' },
                  { id: 'no-solar', label: 'No Solar' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setWeather(opt.id)}
                  className={`px-2 py-1 rounded font-medium cursor-pointer transition-colors ${
                    weather === opt.id
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Starting SoC mode */}
            <div
              className="inline-flex rounded border border-[#C8C3B8] bg-[#FAF9F6] p-0.5 text-[11px]"
              role="group"
              aria-label="Starting battery state of charge"
            >
              {(
                [
                  { id: 'reserve', label: 'Reserve / Normal' },
                  { id: 'storm-watch', label: 'Storm Watch 100%' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStartSocMode(opt.id)}
                  className={`px-2 py-1 rounded font-medium cursor-pointer transition-colors ${
                    startSocMode === opt.id
                      ? 'bg-[#1B5E3A] text-[#F5F3EE]'
                      : 'text-[#5A5F5A] hover:text-[#171917]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {!analysis.hasBackupCapability ? (
        <div className="rounded-md border border-[#E2DDD2] bg-[#FAF9F6] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#171917]">
                No Backup Power During Grid Outages (Solar-Only · IEEE 1547 Anti-Islanding)
              </div>
              <p className="text-xs text-[#5A5F5A] leading-relaxed">
                Standard grid-tied solar inverters are required by IEEE 1547 to shut down immediately
                when utility power drops so lineworkers are protected. Add at least 1 battery module
                to form a home microgrid and evaluate outage runtime and motor surge capability.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSimulateOneBattery}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded bg-[#171917] hover:bg-[#2F3437] text-[#F5F3EE] text-xs font-semibold shrink-0 cursor-pointer transition-colors"
          >
            <BatteryCharging className="w-3.5 h-3.5" />
            Simulate with 1× Battery
          </button>
        </div>
      ) : (
        <>
          {/* Summary Advisory Banner */}
          <div
            className={`rounded-md border px-3.5 py-2.5 text-xs flex items-start gap-2.5 ${
              analysis.overallSurgeStatus === 'overload' || !analysis.criticalLoads.continuousPowerOk
                ? 'bg-[#FDF2F2] border-[#F0C7C7] text-[#9F2323]'
                : analysis.overallSurgeStatus === 'needs-soft-starter' ||
                    analysis.overallSurgeStatus === 'marginal'
                  ? 'bg-[#FEF7EC] border-[#F0D4A8] text-[#92400E]'
                  : 'bg-[#EEF6F0] border-[#B6D6BF] text-[#1B5E3A]'
            }`}
          >
            {analysis.overallSurgeStatus === 'overload' ? (
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            ) : analysis.overallSurgeStatus === 'needs-soft-starter' ||
              analysis.overallSurgeStatus === 'marginal' ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span className="leading-relaxed">{analysis.summaryAdvisory}</span>
          </div>

          {/* Thermal & Parasitic Context Strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded border border-[#E6E2D8] bg-[#FAF9F6] px-3.5 py-2 text-[11px] font-mono-num text-[#5A5F5A]">
            <span>
              Environment:{' '}
              <strong className="text-[#171917]">
                {formatLocationLabel(batterySpec.installationLocation)}
              </strong>
            </span>
            <span>
              Outdoor:{' '}
              <strong className="text-[#171917]">
                {cToF(analysis.ambientTempC)}°F ({analysis.ambientTempC.toFixed(1)}°C)
              </strong>{' '}
              → Pack:{' '}
              <strong className="text-[#171917]">
                {cToF(analysis.effectiveBatteryTempC)}°F
              </strong>
            </span>
            <span>
              Usable Cap:{' '}
              <strong className="text-[#171917]">
                {analysis.effectiveBatteryCapacityKwh.toFixed(1)} kWh
              </strong>
              {thermalDeratePct > 0.1 && (
                <span className="text-[#B45309]"> (−{thermalDeratePct}% cold derate)</span>
              )}
            </span>
            <span>
              <GlossaryTerm id="parasitic-draw">Standby + Heater</GlossaryTerm>:{' '}
              <strong className="text-[#171917]">{totalParasiticW} W</strong>
              {analysis.heaterKw > 0 && (
                <span className="text-[#B45309]">
                  {' '}
                  ({Math.round(analysis.standbyKw * 1000)}W idle +{' '}
                  {Math.round(analysis.heaterKw * 1000)}W pack heat)
                </span>
              )}
            </span>
          </div>

          {/* Side-by-Side Critical vs Whole-Home Survival Scenarios */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ScenarioBox
              scenario={analysis.criticalLoads}
              startingSocPct={analysis.startingSocPct}
              accentLabel="Load-Shed Circuits"
              description="Refrigerator, Wi-Fi/electronics, LED lights, furnace blower & well pump (if present). Heavy EV, AC & resistive loads shed."
            />
            <ScenarioBox
              scenario={analysis.wholeHome}
              startingSocPct={analysis.startingSocPct}
              accentLabel="Unrestricted Usage"
              description="Runs your full household load curve (HVAC, appliances, and baseload) without manual circuit shedding."
            />
          </div>

          {/* Motor Starting Surge (LRA) & Heavy Load Table */}
          <div className="pt-2 border-t border-[#E6E2D8] space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Zap className="w-3.5 h-3.5 text-[#C45514]" />
                <span className="text-xs font-semibold text-[#171917]">
                  Motor Starting Surge (<GlossaryTerm id="lra">LRA</GlossaryTerm>) &amp; Heavy Load
                  Compatibility
                </span>
                <span className="text-[11px] font-mono-num text-[#5A5F5A]">
                  Inverter cap: {analysis.inverterSurgeLraAmps} A LRA ·{' '}
                  {analysis.inverterContinuousKw} kW continuous
                  {batteryUnits > 1 && (
                    <>
                      {' '}
                      (
                      {batterySpec.expansionArchitecture === 'stacked-inverters'
                        ? `${batteryUnits}× stacked inverters`
                        : '1 hybrid inverter + DC packs'}
                      )
                    </>
                  )}
                </span>
              </div>

              {hasSoftStarterCandidate && (
                <label className="inline-flex items-center gap-1.5 text-xs text-[#171917] cursor-pointer shrink-0 select-none">
                  <input
                    type="checkbox"
                    checked={withSoftStarter}
                    onChange={(e) => setWithSoftStarter(e.target.checked)}
                    className="accent-[#171917]"
                  />
                  <span>With AC / HP soft starter (~65% LRA cut)</span>
                </label>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#D9D4C9] text-left text-[10px] font-mono-num uppercase tracking-wider text-[#5A5F5A]">
                    <th className="py-1.5 pr-3">Equipment / Circuit</th>
                    <th className="py-1.5 px-2 text-right">Startup / Running</th>
                    <th className="py-1.5 px-2 text-center">Status</th>
                    <th className="py-1.5 pl-3">Engineering Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE6DD]">
                  {analysis.surgeChecks.map((item) => {
                    const badge = statusBadge(item.status)
                    return (
                      <tr key={item.id}>
                        <td className="py-2 pr-3 font-medium text-[#171917] whitespace-nowrap">
                          {item.name}
                        </td>
                        <td className="py-2 px-2 text-right font-mono-num text-[#171917] whitespace-nowrap">
                          {item.category === 'motor' ? (
                            <>
                              {item.effectiveLraAmps} A LRA
                              {item.effectiveLraAmps < item.baseLraAmps && (
                                <span className="text-[10px] text-[#5A5F5A] line-through ml-1">
                                  {item.baseLraAmps}A
                                </span>
                              )}{' '}
                              <span className="text-[10px] text-[#5A5F5A]">
                                ({item.runningKw.toFixed(1)} kW)
                              </span>
                            </>
                          ) : (
                            <>{item.runningKw.toFixed(1)} kW cont.</>
                          )}
                        </td>
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono-num font-semibold ${badge.className}`}
                          >
                            {item.status === 'pass' && <CheckCircle2 className="w-3 h-3" />}
                            {badge.label}
                          </span>
                        </td>
                        <td className="py-2 pl-3 text-[11px] text-[#5A5F5A] leading-snug">
                          {item.note}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {isFullYearImported && (
              <p className="text-[11px] text-[#5A5F5A] leading-snug">
                Note: Whole-home outage runtime uses your imported interval load telemetry, while
                motor starting surge (LRA) checks reflect baseline/Step 01 HVAC &amp; pump
                assumptions.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  )
})
