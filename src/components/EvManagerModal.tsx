import { AlertTriangle, Car, Plus, RotateCcw, Trash2, X, Zap } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { MAX_EV_VEHICLES } from '../config/constants'
import {
  computeEvEnergySummary,
  createDefaultEvVehicle,
  EV_CHARGER_PRESETS,
  EV_VEHICLE_PRESETS,
  getDefaultEvStartHour,
  getEvColdWeatherMultiplier,
  inferEvScheduleFromStartHour,
} from '../engine/loadProfile'
import { formatHourLabel } from '../engine/simulation'
import type {
  EvChargingSchedule,
  EvVehicleClass,
  EvVehicleProfile,
  MonthlyClimateData,
} from '../types/models'
import { InfoTooltip } from './InfoTooltip'
import { NumericInput } from './NumericInput'

interface EvManagerModalProps {
  vehicles: EvVehicleProfile[]
  climate?: MonthlyClimateData[]
  onSave: (nextVehicles: EvVehicleProfile[]) => void
  onClose: () => void
}

const MAX_EVS = MAX_EV_VEHICLES

function formatSessionWindow(startHour: number, durationHours: number): string {
  if (durationHours <= 0.05) return 'No daily charge'
  const startLabel = formatHourLabel(startHour)
  const clampedHours = Math.min(24, durationHours)
  const endTotalMinutes = Math.round((startHour + clampedHours) * 60) % (24 * 60)
  const endH = Math.floor(endTotalMinutes / 60)
  const endM = endTotalMinutes % 60
  const baseHour = endH === 0 ? 12 : endH > 12 ? endH - 12 : endH
  const suffix = endH < 12 ? 'AM' : 'PM'
  const endLabel =
    endM === 0 ? `${baseHour} ${suffix}` : `${baseHour}:${String(endM).padStart(2, '0')} ${suffix}`
  return `${startLabel} – ${endLabel}`
}

export const EvManagerModal: React.FC<EvManagerModalProps> = ({
  vehicles,
  climate,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<EvVehicleProfile[]>(() => structuredClone(vehicles))
  const [selectedId, setSelectedId] = useState<string | null>(() => vehicles[0]?.id ?? null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const selectedEv = useMemo(
    () => draft.find((v) => v.id === selectedId) ?? draft[0] ?? null,
    [draft, selectedId],
  )

  const updateVehicle = (id: string, patch: Partial<EvVehicleProfile>) => {
    setDraft((prev) => prev.map((v) => (v.id === id ? { ...v, ...patch } : v)))
  }

  const handleAddVehicle = (vehicleClass: Exclude<EvVehicleClass, 'custom'> = 'suv') => {
    if (draft.length >= MAX_EVS) return
    const nextNum = draft.length + 1
    const base = createDefaultEvVehicle(nextNum, 'overnight', vehicleClass)
    // Stagger overnight start hours automatically when adding a 2nd+ EV so default L2 chargers don't collide
    const usedStartHours = new Set(draft.map((v) => v.startHour))
    let startHour = base.startHour
    if (usedStartHours.has(startHour)) {
      const candidates = [1, 2, 3, 22, 0, 10, 12]
      const open = candidates.find((h) => !usedStartHours.has(h))
      if (open !== undefined) startHour = open
    }
    const created: EvVehicleProfile = {
      ...base,
      id: `ev-${Date.now()}-${nextNum}`,
      startHour,
      schedule: inferEvScheduleFromStartHour(startHour),
    }
    setDraft((prev) => [...prev, created])
    setSelectedId(created.id)
  }

  const handleDeleteVehicle = (id: string) => {
    const next = draft.filter((v) => v.id !== id)
    setDraft(next)
    if (selectedId === id) {
      setSelectedId(next[0]?.id ?? null)
    }
  }

  const handleResetDefault = () => {
    const def = [createDefaultEvVehicle(1, 'overnight', 'suv')]
    setDraft(def)
    setSelectedId(def[0].id)
  }

  const fleetTotals = useMemo(() => {
    let annualMiles = 0
    let annualHomeKwh = 0
    const hourlyPeakKw = new Array<number>(24).fill(0)
    let hasOverlap = false
    // Check overlap & peak kW under peak winter charging energy so cold-weather spillover is caught
    const coldestTempC =
      climate && climate.length > 0 ? Math.min(...climate.map((c) => c.avgTempC)) : 0
    const winterPeakMult = getEvColdWeatherMultiplier(coldestTempC)

    for (const ev of draft) {
      const s = computeEvEnergySummary(ev, climate)
      annualMiles += s.annualMiles
      annualHomeKwh += s.annualHomeKwh
      let rem = s.weekdayHomeKwh * winterPeakMult
      const pKw = Math.max(1, ev.chargerPowerKw)
      for (let off = 0; off < 24 && rem > 0.01; off++) {
        const h = (ev.startHour + off) % 24
        const draw = Math.min(pKw, rem)
        if (hourlyPeakKw[h] > 0.1 && draw > 0.1) hasOverlap = true
        hourlyPeakKw[h] += draw
        rem -= draw
      }
    }

    const maxConcurrentKw = hourlyPeakKw.reduce((m, v) => Math.max(m, v), 0)
    return { annualMiles, annualHomeKwh, maxConcurrentKw, hasOverlap }
  }, [draft, climate])

  const selectedSummary = useMemo(
    () => (selectedEv ? computeEvEnergySummary(selectedEv, climate) : null),
    [selectedEv, climate],
  )

  const selectedOverlapsEveningPeak = useMemo(() => {
    if (!selectedEv || !selectedSummary || selectedSummary.weekdayHomeKwh <= 0.1) return false
    const hrs = Math.ceil(Math.min(24, selectedSummary.weekdayChargeHours))
    for (let off = 0; off < hrs; off++) {
      const h = (selectedEv.startHour + off) % 24
      if (h >= 16 && h < 21) return true
    }
    return false
  }, [selectedEv, selectedSummary])

  return (
    <div
      className="fixed inset-0 z-[2200] bg-[#171917]/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] rounded-md bg-white border border-[#C8C3B8] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D9D4C9] bg-[#FAF9F6] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-[#171917] text-[#F5F3EE] flex items-center justify-center shrink-0">
              <Car className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#171917]">
                EV Fleet &amp; Charging Manager
              </h3>
              <p className="text-xs text-[#5A5F5A] mt-0.5">
                Customize daily commute distance, weekly extra driving, efficiency, overhead, and charger power for each EV.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close EV manager"
            className="p-1.5 text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-12">
          {/* Left Column: EV Fleet List */}
          <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-[#D9D4C9] bg-[#FAF9F6] p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                  Vehicles ({draft.length}/{MAX_EVS})
                </span>
                <button
                  type="button"
                  disabled={draft.length >= MAX_EVS}
                  onClick={() => handleAddVehicle('suv')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#171917] text-[#F5F3EE] text-[11px] font-medium hover:bg-[#2C302C] disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add EV
                </button>
              </div>

              {draft.length === 0 ? (
                <div className="rounded border border-dashed border-[#C8C3B8] bg-white p-4 text-center space-y-2">
                  <div className="text-xs font-medium text-[#171917]">No EVs configured</div>
                  <p className="text-[11px] text-[#5A5F5A]">
                    Add a vehicle to model daily commute charging, overnight vs. solar timing, and L1/L2 power draw.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {draft.map((ev) => {
                    const summary = computeEvEnergySummary(ev, climate)
                    const active = ev.id === selectedEv?.id
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => setSelectedId(ev.id)}
                        className={`w-full text-left px-3 py-2.5 rounded border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                            : 'bg-white text-[#171917] border-[#D9D4C9] hover:border-[#868B84]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold truncate">{ev.name}</span>
                          <span
                            className={`text-[10px] font-mono-num shrink-0 ${
                              active ? 'text-[#E8844A]' : 'text-[#5A5F5A]'
                            }`}
                          >
                            {ev.chargerPowerKw} kW
                          </span>
                        </div>
                        <div
                          className={`text-[11px] font-mono-num mt-1 flex items-center justify-between gap-2 ${
                            active ? 'text-[#C8C3B8]' : 'text-[#5A5F5A]'
                          }`}
                        >
                          <span>
                            {Math.round(summary.avgDailyMiles)} mi/day avg · {formatHourLabel(ev.startHour)}
                          </span>
                          <span>~{summary.annualHomeKwh.toLocaleString()} kWh/yr</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Fleet Totals Card */}
            <div className="rounded border border-[#D9D4C9] bg-white p-3 space-y-1.5 text-xs">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                Combined EV Fleet Summary
              </div>
              <div className="flex justify-between font-mono-num">
                <span className="text-[#5A5F5A]">Total driving</span>
                <span className="font-semibold text-[#171917]">
                  {fleetTotals.annualMiles.toLocaleString()} mi/yr
                </span>
              </div>
              <div className="flex justify-between font-mono-num">
                <span className="text-[#5A5F5A]">Home charging</span>
                <span className="font-semibold text-[#C45514]">
                  ~{fleetTotals.annualHomeKwh.toLocaleString()} kWh/yr
                </span>
              </div>
              <div className="flex justify-between font-mono-num">
                <span className="text-[#5A5F5A]">Peak charger draw</span>
                <span className="font-semibold text-[#171917]">
                  {fleetTotals.maxConcurrentKw.toFixed(1)} kW
                </span>
              </div>
            </div>
          </div>

          {/* Right Column: Selected EV Editor */}
          <div className="md:col-span-8 p-5 space-y-5 md:overflow-y-auto md:max-h-[68vh]">
            {!selectedEv || !selectedSummary ? (
              <div className="py-8 text-center space-y-4">
                <div className="text-sm font-semibold text-[#171917]">
                  Pick a vehicle preset to get started
                </div>
                <p className="text-xs text-[#5A5F5A] max-w-md mx-auto">
                  Start with realistic defaults for your vehicle class, then fine-tune commute miles, errands, and charger speed.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-lg mx-auto pt-1">
                  {EV_VEHICLE_PRESETS.map((preset) => (
                    <button
                      key={preset.vehicleClass}
                      type="button"
                      onClick={() => handleAddVehicle(preset.vehicleClass)}
                      className="text-left rounded border border-[#C8C3B8] bg-[#FAF9F6] hover:border-[#171917] hover:bg-white p-3 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-xs font-semibold text-[#171917]">
                        <span>+ {preset.label}</span>
                        <span className="font-mono-num text-[#C45514]">
                          {preset.efficiencyMiPerKwh} mi/kWh
                        </span>
                      </div>
                      <div className="text-[11px] text-[#5A5F5A] mt-0.5">{preset.examples}</div>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {/* Vehicle Header: Name + Remove */}
                <div className="flex items-end justify-between gap-3">
                  <div className="flex-1">
                    <label className="text-[11px] font-semibold text-[#5A5F5A]">Vehicle Label</label>
                    <input
                      type="text"
                      value={selectedEv.name}
                      onChange={(e) => updateVehicle(selectedEv.id, { name: e.target.value })}
                      className="mt-1 w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-1.5 text-sm font-semibold text-[#171917] focus:outline-none focus:border-[#171917] focus:bg-white"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteVehicle(selectedEv.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-2 rounded border border-[#D9D4C9] text-xs font-medium text-[#5A5F5A] hover:text-[#9F2323] hover:border-[#9F2323]/40 cursor-pointer shrink-0"
                    title="Remove this EV"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                </div>

                {/* Vehicle Class Presets */}
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-[#5A5F5A]">
                    Vehicle class preset (sets typical driving efficiency)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {EV_VEHICLE_PRESETS.map((preset) => {
                      const active = selectedEv.vehicleClass === preset.vehicleClass
                      return (
                        <button
                          key={preset.vehicleClass}
                          type="button"
                          onClick={() =>
                            updateVehicle(selectedEv.id, {
                              vehicleClass: preset.vehicleClass,
                              efficiencyMiPerKwh: preset.efficiencyMiPerKwh,
                            })
                          }
                          className={`text-left rounded border px-2.5 py-2 transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                              : 'bg-[#FAF9F6] text-[#171917] border-[#D9D4C9] hover:border-[#171917]'
                          }`}
                        >
                          <div className="text-xs font-semibold leading-tight">{preset.label}</div>
                          <div
                            className={`text-[10px] font-mono-num mt-0.5 ${
                              active ? 'text-[#E8844A]' : 'text-[#5A5F5A]'
                            }`}
                          >
                            {preset.efficiencyMiPerKwh} mi/kWh
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>

                {/* Driving Pattern Section */}
                <div className="rounded border border-[#D9D4C9] bg-[#FAF9F6] p-4 space-y-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                    Daily Commute &amp; Weekly Driving
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Normal Commute Distance */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-center gap-1">
                          <label className="text-xs font-semibold text-[#171917]">
                            Commute round-trip
                          </label>
                          <InfoTooltip
                            align="left"
                            label="How commute round-trip distance affects EV charging"
                            text="Total miles driven on a typical commuting day (round trip). Directly determines weekday EV charging kWh and how many hours your charger runs."
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          {[15, 30, 50, 80].map((mi) => (
                            <button
                              key={mi}
                              type="button"
                              onClick={() =>
                                updateVehicle(selectedEv.id, { commuteMilesPerDay: mi })
                              }
                              className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num border cursor-pointer ${
                                selectedEv.commuteMilesPerDay === mi
                                  ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                  : 'bg-white text-[#5A5F5A] border-[#C8C3B8] hover:border-[#171917]'
                              }`}
                            >
                              {mi}
                            </button>
                          ))}
                        </div>
                      </div>
                      <NumericInput
                        value={selectedEv.commuteMilesPerDay}
                        min={0}
                        max={1000}
                        allowDecimal={false}
                        roundDecimals={0}
                        fallback={0}
                        commitMinWhenCleared
                        suffix="mi/day"
                        onCommit={(v) =>
                          updateVehicle(selectedEv.id, { commuteMilesPerDay: v })
                        }
                        className="w-full rounded border border-[#C8C3B8] bg-white px-3 py-1.5 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>

                    {/* Commute Days / Week */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <label className="text-xs font-semibold text-[#171917]">
                            Commute days / week
                          </label>
                          <InfoTooltip
                            align="right"
                            label="How commute days per week affects EV charging"
                            text="Set to 5 for a standard Mon–Fri commute, 2–3 for hybrid work, or 0 if you work from home and only drive errands/weekends."
                          />
                        </div>
                        <span className="text-xs font-mono-num text-[#5A5F5A]">
                          {selectedEv.commuteDaysPerWeek} d/wk
                        </span>
                      </div>
                      <div className="grid grid-cols-8 gap-1">
                        {[0, 1, 2, 3, 4, 5, 6, 7].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => updateVehicle(selectedEv.id, { commuteDaysPerWeek: d })}
                            className={`py-1.5 rounded text-xs font-mono-num font-medium border cursor-pointer ${
                              selectedEv.commuteDaysPerWeek === d
                                ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                : 'bg-white text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                            }`}
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Extra / Weekend & Errands Driving */}
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label className="text-xs font-semibold text-[#171917]">
                          Errands &amp; weekend miles
                        </label>
                        <InfoTooltip
                          align="left"
                          label="How extra weekly miles affect EV charging"
                          text="Non-commute driving per week (groceries, kids' activities, weekend outings). Skewed 60% toward weekends and 40% toward weekdays."
                        />
                      </div>
                      <NumericInput
                        value={selectedEv.extraMilesPerWeek}
                        min={0}
                        max={5000}
                        allowDecimal={false}
                        roundDecimals={0}
                        fallback={0}
                        commitMinWhenCleared
                        suffix="mi/wk"
                        onCommit={(v) => updateVehicle(selectedEv.id, { extraMilesPerWeek: v })}
                        className="w-full rounded border border-[#C8C3B8] bg-white px-3 py-1.5 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>

                    {/* Efficiency */}
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label className="text-xs font-semibold text-[#171917]">
                          Driving efficiency
                        </label>
                        <InfoTooltip
                          align="right"
                          label="How EV efficiency affects kWh usage"
                          text="Miles driven per kWh of battery energy in mild weather (typical: 3.8 sedan, 3.3 crossover SUV, 2.2 pickup/large SUV). Cold winter weather efficiency loss is applied automatically from your location's monthly temperatures."
                        />
                      </div>
                      <NumericInput
                        value={selectedEv.efficiencyMiPerKwh}
                        min={1.2}
                        max={6.0}
                        roundDecimals={1}
                        fallback={3.3}
                        suffix="mi/kWh"
                        onCommit={(v) =>
                          updateVehicle(selectedEv.id, {
                            efficiencyMiPerKwh: v,
                            vehicleClass:
                              EV_VEHICLE_PRESETS.find((p) => p.efficiencyMiPerKwh === v)
                                ?.vehicleClass ?? 'custom',
                          })
                        }
                        className="w-full rounded border border-[#C8C3B8] bg-white px-3 py-1.5 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>
                  </div>
                </div>

                {/* Charger, Schedule & Overhead Section */}
                <div className="rounded border border-[#D9D4C9] bg-[#FAF9F6] p-4 space-y-4">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                    Home Charger Power, Timing &amp; Overhead
                  </div>

                  {/* Schedule + Start Hour */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                    <div className="sm:col-span-2 space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label className="text-xs font-semibold text-[#171917]">
                          Charging window preset
                        </label>
                        <InfoTooltip
                          align="left"
                          label="How charging timing affects utility bills"
                          text="Controls when the EV plugs in. Overnight avoids TOU/demand peaks; Midday Solar soaks up daytime PV directly (ideal for Zero-Export/Off-Grid); After Work hits 5–9 PM peak rates and demand charges."
                        />
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'overnight', label: 'Overnight' },
                            { id: 'midday-solar', label: 'Midday Solar' },
                            { id: 'evening-peak', label: 'After Work' },
                          ] as Array<{
                            id: Exclude<EvChargingSchedule, 'none'>
                            label: string
                          }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              updateVehicle(selectedEv.id, {
                                schedule: opt.id,
                                startHour: getDefaultEvStartHour(opt.id),
                              })
                            }
                            className={`py-1.5 px-2 rounded text-xs font-medium border cursor-pointer ${
                              selectedEv.schedule === opt.id
                                ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                : 'bg-white text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-[#171917] block">
                        Start time
                      </label>
                      <select
                        value={selectedEv.startHour}
                        onChange={(e) => {
                          const hr = Number(e.target.value)
                          updateVehicle(selectedEv.id, {
                            startHour: hr,
                            schedule: inferEvScheduleFromStartHour(hr),
                          })
                        }}
                        className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                      >
                        {Array.from({ length: 24 }, (_, h) => (
                          <option key={h} value={h}>
                            {formatHourLabel(h)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Charger Power Presets + Custom kW */}
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1">
                      <label className="text-xs font-semibold text-[#171917]">
                        Home charger power (kW)
                      </label>
                      <InfoTooltip
                        align="left"
                        label="How home charger power affects your load curve and demand fees"
                        text="Sets the hourly kW draw while charging and session length. Lowering a Level 2 charger (e.g., 16A / 3.8 kW) stretches charging over more overnight hours and can sharply cut peak demand fees on demand-billed utility plans."
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {EV_CHARGER_PRESETS.map((cp) => {
                        const active = Math.abs(selectedEv.chargerPowerKw - cp.kw) < 0.05
                        return (
                          <button
                            key={cp.kw}
                            type="button"
                            title={cp.detail}
                            onClick={() => updateVehicle(selectedEv.id, { chargerPowerKw: cp.kw })}
                            className={`px-2.5 py-1 rounded text-[11px] font-mono-num border cursor-pointer ${
                              active
                                ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                                : 'bg-white text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                            }`}
                          >
                            {cp.label}
                          </button>
                        )
                      })}
                      <div className="w-28 ml-auto">
                        <NumericInput
                          value={selectedEv.chargerPowerKw}
                          min={1.0}
                          max={19.2}
                          roundDecimals={1}
                          fallback={7.2}
                          suffix="kW"
                          onCommit={(v) => updateVehicle(selectedEv.id, { chargerPowerKw: v })}
                          className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1 text-xs font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Charging Overhead % + Home Charging Share % */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label className="text-xs font-semibold text-[#171917]">
                          Charging &amp; standby overhead
                        </label>
                        <InfoTooltip
                          align="left"
                          label="How charging & standby overhead affects energy draw"
                          text="Extra wall energy above raw driving kWh: onboard AC→DC charger losses (~10%), cabin/battery preconditioning while plugged in, and idle/sentry drain (default 12%). Cold-weather winter range loss is modeled separately from local temperatures."
                        />
                      </div>
                      <NumericInput
                        value={selectedEv.chargingOverheadPct}
                        min={0}
                        max={40}
                        allowDecimal={false}
                        roundDecimals={0}
                        fallback={12}
                        commitMinWhenCleared
                        suffix="%"
                        onCommit={(v) => updateVehicle(selectedEv.id, { chargingOverheadPct: v })}
                        className="w-full rounded border border-[#C8C3B8] bg-white px-3 py-1.5 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1">
                        <label className="text-xs font-semibold text-[#171917]">
                          Charged at home
                        </label>
                        <InfoTooltip
                          align="right"
                          label="How home charging share affects household kWh"
                          text="Percentage of total annual driving charged at home vs. public DC fast chargers on road trips or workplace charging (default 90%)."
                        />
                      </div>
                      <NumericInput
                        value={selectedEv.homeChargingSharePct}
                        min={10}
                        max={100}
                        allowDecimal={false}
                        roundDecimals={0}
                        fallback={90}
                        suffix="%"
                        onCommit={(v) => updateVehicle(selectedEv.id, { homeChargingSharePct: v })}
                        className="w-full rounded border border-[#C8C3B8] bg-white px-3 py-1.5 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Calculated Impact Strip */}
                <div className="rounded border border-[#D9D4C9] bg-white p-3.5 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                    <Zap className="w-3.5 h-3.5 text-[#C45514]" />
                    Calculated Load for {selectedEv.name}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono-num">
                    <div>
                      <div className="text-[10px] font-sans text-[#5A5F5A]">Total Driving</div>
                      <div className="font-semibold text-[#171917] mt-0.5">
                        {selectedSummary.annualMiles.toLocaleString()} mi/yr
                      </div>
                      <div className="text-[10px] text-[#5A5F5A]">
                        {selectedSummary.avgDailyMiles.toFixed(1)} mi/day avg ({selectedSummary.weeklyMiles} mi/wk)
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-[#5A5F5A]">Typical Commute-Day Session</div>
                      <div className="font-semibold text-[#171917] mt-0.5">
                        {selectedSummary.weekdayHomeKwh.toFixed(1)} kWh ({selectedSummary.weekdayChargeHours.toFixed(1)} hrs)
                      </div>
                      <div className="text-[10px] text-[#5A5F5A]">
                        {formatSessionWindow(selectedEv.startHour, selectedSummary.weekdayChargeHours)} @ {selectedEv.chargerPowerKw} kW
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-sans text-[#5A5F5A]">Est. Annual Home Draw</div>
                      <div className="font-semibold text-[#C45514] mt-0.5">
                        ~{selectedSummary.annualHomeKwh.toLocaleString()} kWh/yr
                      </div>
                      <div className="text-[10px] text-[#5A5F5A]">
                        Incl. {selectedEv.chargingOverheadPct}% overhead &amp; winter temps
                      </div>
                    </div>
                  </div>

                  {selectedSummary.weekdayChargeHours > 14 && (
                    <div className="rounded bg-[#FEF7EC] border border-[#B45309]/30 px-3 py-2 text-[11px] text-[#78350F] flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        At <strong>{selectedEv.chargerPowerKw} kW</strong>, this commute needs{' '}
                        <strong>{selectedSummary.weekdayChargeHours.toFixed(1)} hrs/day</strong> of charging.
                        A Level 2 charger (3.8–7.2 kW) will finish comfortably inside an overnight off-peak window.
                      </span>
                    </div>
                  )}

                  {selectedOverlapsEveningPeak && (
                    <div className="rounded bg-[#FDF2F2] border border-[#9F2323]/25 px-3 py-2 text-[11px] text-[#9F2323] flex items-start gap-2">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        This charging window overlaps typical <strong>4–9 PM evening peak hours</strong>, which can sharply raise TOU energy rates and monthly peak demand fees.
                      </span>
                    </div>
                  )}

                  {fleetTotals.hasOverlap && draft.length >= 2 && (
                    <div className="rounded bg-[#F5F3EE] border border-[#D9D4C9] px-3 py-2 text-[11px] text-[#5A5F5A]">
                      <strong>Multi-EV Tip:</strong> Two or more vehicles charge during the same hour (up to{' '}
                      <strong className="font-mono-num text-[#171917]">
                        {fleetTotals.maxConcurrentKw.toFixed(1)} kW
                      </strong>{' '}
                      combined). Staggering their start times avoids stacking peak demand on demand-billed utility plans.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#D9D4C9] bg-[#FAF9F6] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleResetDefault}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset to Default EV
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded text-xs font-medium text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onSave(draft)
                onClose()
              }}
              className="px-4 py-2 rounded text-xs font-semibold bg-[#171917] text-[#F5F3EE] hover:bg-[#2C302C] cursor-pointer"
            >
              Save EV Fleet
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
