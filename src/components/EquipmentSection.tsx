import { RotateCcw } from 'lucide-react'
import React from 'react'
import {
  DEFAULT_BATTERY_INSTALL_LOCATION,
  DEFAULT_BATTERY_LRA_AMPS,
  DEFAULT_BATTERY_STANDBY_W,
  MAX_ANNUAL_VPP_CREDIT_USD,
  MAX_BATTERY_LRA_AMPS,
  MAX_BATTERY_STANDBY_W,
  MAX_TAX_CREDIT_PCT,
  MIN_BATTERY_LRA_AMPS,
  MIN_BATTERY_STANDBY_W,
} from '../config/constants'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from '../data/equipment'
import { OFF_GRID_MAX_BATTERY_UNITS } from '../engine/recommender'
import type {
  BatteryInstallLocation,
  BatterySpec,
  GridConnectionMode,
  SolarPanelSpec,
} from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'
import { InfoTooltip } from './InfoTooltip'
import { NumericInput } from './NumericInput'

interface EquipmentSectionProps {
  panelSpec: SolarPanelSpec
  batterySpec: BatterySpec
  gridMode?: GridConnectionMode
  taxCreditPct: number
  solarFlatRebateUsd: number
  batteryFlatRebateUsd: number
  annualBatteryVppCreditUsd: number
  onChangePanelSpec: (next: SolarPanelSpec) => void
  onChangeBatterySpec: (next: BatterySpec) => void
  onChangeTaxCreditPct: (pct: number) => void
  onChangeSolarFlatRebateUsd: (usd: number) => void
  onChangeBatteryFlatRebateUsd: (usd: number) => void
  onChangeAnnualBatteryVppCreditUsd: (usd: number) => void
}

export const EquipmentSection: React.FC<EquipmentSectionProps> = React.memo(({
  panelSpec,
  batterySpec,
  gridMode = 'grid-tied',
  taxCreditPct,
  solarFlatRebateUsd,
  batteryFlatRebateUsd,
  annualBatteryVppCreditUsd,
  onChangePanelSpec,
  onChangeBatterySpec,
  onChangeTaxCreditPct,
  onChangeSolarFlatRebateUsd,
  onChangeBatteryFlatRebateUsd,
  onChangeAnnualBatteryVppCreditUsd,
}) => {
  const defaultBattery = BATTERY_CATALOG[0]
  const isOffGrid = gridMode === 'off-grid'
  const effectiveMaxModules = isOffGrid
    ? Math.max(batterySpec.maxUnits, OFF_GRID_MAX_BATTERY_UNITS)
    : batterySpec.maxUnits

  return (
    <div className="space-y-5">
      {/* Solar Panel Wattage & Physical Size */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-5">
        <div>
          <h3 className="text-sm font-semibold text-[#171917]">
            Solar panel wattage &amp; physical dimensions
          </h3>
          <p className="text-xs text-[#5A5F5A] mt-0.5">
            Dimensions directly control how many panels physically fit on your drawn roof surfaces.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {SOLAR_PANEL_PRESETS.map((preset) => {
            const isMatch =
              panelSpec.wattageW === preset.wattageW &&
              panelSpec.widthMm === preset.widthMm &&
              panelSpec.heightMm === preset.heightMm
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onChangePanelSpec({ ...preset })}
                className={`px-3 py-1.5 rounded text-xs font-mono-num border transition-colors cursor-pointer ${
                  isMatch
                    ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                    : 'bg-[#FAF9F6] text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                }`}
              >
                {preset.name}
              </button>
            )
          })}
        </div>

        {/* Battery Installation Location (Cold-Weather LFP Thermal Derating) */}
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-xs font-semibold text-[#171917]">
            <span>
              Battery installation environment (
              <GlossaryTerm id="thermal-derating">cold-weather LFP derating</GlossaryTerm>)
            </span>
            <InfoTooltip
              align="left"
              label="How battery installation location affects winter performance"
              text="LFP battery cells temporarily lose usable capacity and charge rate below 10°C (50°F) and engage internal cell heaters below 5°C (41°F). Conditioned spaces stay near 20°C year-round; unconditioned garages buffer deep winter freezes; outdoor exterior walls experience full ambient cold."
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'indoor-conditioned',
                  title: 'Conditioned Indoor',
                  desc: 'Climate-controlled utility room or basement (~68°F / 20°C year-round). Zero cold derating or heater draw.',
                },
                {
                  id: 'unconditioned-garage',
                  title: 'Unconditioned Garage',
                  desc: 'Attached or detached unheated garage (buffers freezes by ~12–15°F). Mild winter derating in cold climates.',
                },
                {
                  id: 'outdoor',
                  title: 'Outdoor Exterior Wall',
                  desc: 'Exposed to outdoor winter ambient temps. Models cold capacity loss (up to −25%), charge throttling & pack heating.',
                },
              ] as Array<{ id: BatteryInstallLocation; title: string; desc: string }>
            ).map((opt) => {
              const activeLoc =
                batterySpec.installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION
              const isSelected = activeLoc === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onChangeBatterySpec({
                      ...batterySpec,
                      installationLocation: opt.id,
                    })
                  }
                  className={`text-left rounded border p-3 transition-colors cursor-pointer space-y-1 ${
                    isSelected
                      ? 'border-[#171917] bg-white ring-1 ring-[#171917]'
                      : 'border-[#D9D4C9] bg-[#FAF9F6] hover:border-[#868B84]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#171917]">{opt.title}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                        isSelected
                          ? 'bg-[#171917] text-[#F5F3EE]'
                          : 'border border-[#C8C3B8] text-[#5A5F5A]'
                      }`}
                    >
                      {isSelected ? 'Selected' : 'Select'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5A5F5A] leading-relaxed">{opt.desc}</p>
                </button>
              )
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Wattage (<GlossaryTerm id="w-dc">W DC</GlossaryTerm>)
              </label>
              <InfoTooltip
                align="left"
                label="How panel wattage affects the estimate"
                text="Rated DC power per panel under standard test conditions. Higher wattage packs more kW onto limited roof area and raises total annual kWh generation."
              />
            </div>
            <NumericInput
              value={panelSpec.wattageW}
              min={100}
              max={2000}
              allowDecimal={false}
              roundDecimals={0}
              fallback={400}
              onCommit={(v) =>
                onChangePanelSpec({
                  ...panelSpec,
                  id: 'custom',
                  name: `Custom ${v}W`,
                  wattageW: v,
                })
              }
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Width (mm · {(panelSpec.widthMm / 25.4).toFixed(1)}&quot;)
              </label>
              <InfoTooltip
                align="center"
                label="How panel width affects the estimate"
                text="Physical module width used by the roof-packing solver to determine how many panels fit inside your drawn roof planes after fire setbacks."
              />
            </div>
            <NumericInput
              value={panelSpec.widthMm}
              min={600}
              max={1600}
              allowDecimal={false}
              roundDecimals={0}
              fallback={1134}
              onCommit={(v) =>
                onChangePanelSpec({
                  ...panelSpec,
                  widthMm: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Length (mm · {(panelSpec.heightMm / 25.4).toFixed(1)}&quot;)
              </label>
              <InfoTooltip
                align="center"
                label="How panel length affects the estimate"
                text="Physical module length used alongside width to compute maximum portrait/landscape panel fit on each roof plane."
              />
            </div>
            <NumericInput
              value={panelSpec.heightMm}
              min={900}
              max={2500}
              allowDecimal={false}
              roundDecimals={0}
              fallback={1722}
              onCommit={(v) =>
                onChangePanelSpec({
                  ...panelSpec,
                  heightMm: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Est. Installed (<GlossaryTerm id="w-dc">$/W</GlossaryTerm>)
              </label>
              <InfoTooltip
                align="right"
                label="How installed cost per watt affects the estimate"
                text="All-in solar installation cost per DC watt before incentives. Directly drives estimated upfront cost, payback period, and 25-year net savings."
              />
            </div>
            <NumericInput
              value={panelSpec.installedCostPerWatt}
              min={1}
              max={8}
              roundDecimals={2}
              fallback={2.85}
              onCommit={(v) =>
                onChangePanelSpec({
                  ...panelSpec,
                  installedCostPerWatt: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                <GlossaryTerm id="degradation">Degradation</GlossaryTerm> (%/yr)
              </label>
              <InfoTooltip
                align="right"
                label="How panel annual degradation affects 25-year net savings"
                text="Annual solar cell output decline (typically 0.45%–0.50%/yr for modern residential PV). Compounded over 25 years when calculating 25-year net savings."
              />
            </div>
            <NumericInput
              value={panelSpec.annualDegradationPct}
              min={0}
              max={2.5}
              roundDecimals={2}
              fallback={0.5}
              onCommit={(v) =>
                onChangePanelSpec({
                  ...panelSpec,
                  annualDegradationPct: v,
                })
              }
            />
          </div>
        </div>
      </div>

      {/* Editable Home Battery Storage Attributes */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#171917]">
              Home battery storage module attributes
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Modify usable capacity, power ratings, efficiency, or installed cost to match any home battery model you are evaluating (scales 1 to {effectiveMaxModules} modules).
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChangeBatterySpec({ ...defaultBattery })}
            className="inline-flex items-center gap-1 text-xs text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset defaults
          </button>
        </div>

        {/* Multi-Battery Hardware Architecture Selector */}
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-xs font-semibold text-[#171917]">
            <span>
              Multi-battery <GlossaryTerm id="hybrid-inverter">expansion architecture</GlossaryTerm>{' '}
              (when using 2–{effectiveMaxModules} modules)
            </span>
            <InfoTooltip
              align="left"
              label="How multi-battery expansion architecture affects the simulation"
              text="Controls whether adding 2nd–4th battery modules shares a single hybrid inverter's AC power & PV input ceiling at lower cost, or stacks dedicated inverters so continuous kW and max solar DC capacity scale linearly per unit."
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() =>
                onChangeBatterySpec({
                  ...batterySpec,
                  expansionArchitecture: 'dc-expansion',
                  expansionUnitCostUsd:
                    batterySpec.expansionUnitCostUsd === 11800
                      ? 8800
                      : batterySpec.expansionUnitCostUsd,
                })
              }
              className={`text-left rounded border p-3.5 transition-colors cursor-pointer space-y-1.5 ${
                batterySpec.expansionArchitecture === 'dc-expansion'
                  ? 'border-[#171917] bg-white ring-1 ring-[#171917]'
                  : 'border-[#D9D4C9] bg-[#FAF9F6] hover:border-[#868B84]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#171917]">
                  1 Hybrid Inverter + DC Expansion Packs
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                    batterySpec.expansionArchitecture === 'dc-expansion'
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'border border-[#C8C3B8] text-[#5A5F5A]'
                  }`}
                >
                  {batterySpec.expansionArchitecture === 'dc-expansion' ? 'Selected' : 'Select'}
                </span>
              </div>
              <p className="text-[11px] text-[#5A5F5A] leading-relaxed">
                1st unit houses the hybrid inverter; extra modules are lower-cost DC battery packs sharing its{' '}
                <strong className="text-[#171917]">{batterySpec.maxDischargeKw} kW</strong> AC output,{' '}
                <strong className="text-[#171917]">
                  {batterySpec.lraRatingAmps ?? DEFAULT_BATTERY_LRA_AMPS} A
                </strong>{' '}
                LRA surge, and{' '}
                <strong className="text-[#171917]">{batterySpec.maxSolarDcKw} kW</strong> PV cap.
              </p>
              <div className="text-[11px] font-mono-num text-[#868B84]">
                Examples: Tesla Powerwall 3 + PW3 Expansion Packs, EcoFlow Delta Pro Ultra
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onChangeBatterySpec({
                  ...batterySpec,
                  expansionArchitecture: 'stacked-inverters',
                  expansionUnitCostUsd:
                    batterySpec.expansionUnitCostUsd === 8800
                      ? 11800
                      : batterySpec.expansionUnitCostUsd,
                })
              }
              className={`text-left rounded border p-3.5 transition-colors cursor-pointer space-y-1.5 ${
                batterySpec.expansionArchitecture === 'stacked-inverters'
                  ? 'border-[#171917] bg-white ring-1 ring-[#171917]'
                  : 'border-[#D9D4C9] bg-[#FAF9F6] hover:border-[#868B84]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#171917]">
                  Stacked Full Inverter + Battery Units
                </span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                    batterySpec.expansionArchitecture === 'stacked-inverters'
                      ? 'bg-[#171917] text-[#F5F3EE]'
                      : 'border border-[#C8C3B8] text-[#5A5F5A]'
                  }`}
                >
                  {batterySpec.expansionArchitecture === 'stacked-inverters' ? 'Selected' : 'Select'}
                </span>
              </div>
              <p className="text-[11px] text-[#5A5F5A] leading-relaxed">
                Every module includes its own integrated inverter — discharge kW, charge kW, LRA surge, and PV limit scale linearly (e.g. 2× ={' '}
                <strong className="text-[#171917]">
                  {(batterySpec.maxDischargeKw * 2).toFixed(1)} kW
                </strong>{' '}
                AC,{' '}
                <strong className="text-[#171917]">
                  {(batterySpec.lraRatingAmps ?? DEFAULT_BATTERY_LRA_AMPS) * 2} A
                </strong>{' '}
                LRA,{' '}
                <strong className="text-[#171917]">
                  {(batterySpec.maxSolarDcKw * 2).toFixed(0)} kW
                </strong>{' '}
                PV).
              </p>
              <div className="text-[11px] font-mono-num text-[#868B84]">
                Examples: Enphase IQ Battery 5P, FranklinWH aPower 2, or multiple full Powerwall 3 leaders
              </div>
            </button>
          </div>
        </div>

        {/* Battery Installation Location (Cold-Weather LFP Thermal Derating) */}
        <div className="space-y-2">
          <div className="flex items-center gap-1 text-xs font-semibold text-[#171917]">
            <span>
              Battery installation environment (
              <GlossaryTerm id="thermal-derating">cold-weather LFP derating</GlossaryTerm>)
            </span>
            <InfoTooltip
              align="left"
              label="How battery installation location affects winter performance"
              text="LFP battery cells temporarily lose usable capacity and charge rate below 10°C (50°F) and engage internal cell heaters below 5°C (41°F). Conditioned spaces stay near 20°C year-round; unconditioned garages buffer deep winter freezes; outdoor exterior walls experience full ambient cold."
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(
              [
                {
                  id: 'indoor-conditioned',
                  title: 'Conditioned Indoor',
                  desc: 'Climate-controlled utility room or basement (~68°F / 20°C year-round). Zero cold derating or heater draw.',
                },
                {
                  id: 'unconditioned-garage',
                  title: 'Unconditioned Garage',
                  desc: 'Attached or detached unheated garage (buffers freezes by ~12–15°F). Mild winter derating in cold climates.',
                },
                {
                  id: 'outdoor',
                  title: 'Outdoor Exterior Wall',
                  desc: 'Exposed to outdoor winter ambient temps. Models cold capacity loss (up to −25%), charge throttling & pack heating.',
                },
              ] as Array<{ id: BatteryInstallLocation; title: string; desc: string }>
            ).map((opt) => {
              const activeLoc =
                batterySpec.installationLocation ?? DEFAULT_BATTERY_INSTALL_LOCATION
              const isSelected = activeLoc === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    onChangeBatterySpec({
                      ...batterySpec,
                      installationLocation: opt.id,
                    })
                  }
                  className={`text-left rounded border p-3 transition-colors cursor-pointer space-y-1 ${
                    isSelected
                      ? 'border-[#171917] bg-white ring-1 ring-[#171917]'
                      : 'border-[#D9D4C9] bg-[#FAF9F6] hover:border-[#868B84]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#171917]">{opt.title}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                        isSelected
                          ? 'bg-[#171917] text-[#F5F3EE]'
                          : 'border border-[#C8C3B8] text-[#5A5F5A]'
                      }`}
                    >
                      {isSelected ? 'Selected' : 'Select'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5A5F5A] leading-relaxed">{opt.desc}</p>
                </button>
              )
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">Usable Capacity (kWh)</label>
              <InfoTooltip
                align="left"
                label="How usable battery capacity affects the estimate"
                text="Storable energy per battery module. Sets how much midday solar can be shifted into evening TOU/peak hours and how much backup energy is available during outages."
              />
            </div>
            <NumericInput
              value={batterySpec.usableCapacityKwh}
              min={1}
              max={500}
              roundDecimals={1}
              fallback={13.5}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  usableCapacityKwh: v,
                })
              }
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Continuous Discharge (kW)
              </label>
              <InfoTooltip
                align="center"
                label="How continuous discharge affects the estimate"
                text="Maximum power the battery can output per hour. Caps how much evening peak load or monthly demand spike a single battery can shave."
              />
            </div>
            <NumericInput
              value={batterySpec.maxDischargeKw}
              min={0.5}
              max={200}
              roundDecimals={1}
              fallback={11.5}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  maxDischargeKw: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">Max Charge Rate (kW)</label>
              <InfoTooltip
                align="center"
                label="How max charge rate affects the estimate"
                text="Maximum hourly charging rate for a single battery module. Limits how quickly surplus midday solar can refill the battery."
              />
            </div>
            <NumericInput
              value={batterySpec.maxChargeKw}
              min={0.5}
              max={200}
              roundDecimals={1}
              fallback={5.0}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  maxChargeKw: v,
                  maxChargeWithExpansionKw: Math.max(v, batterySpec.maxChargeWithExpansionKw),
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">Multi-Mod Charge (kW)</label>
              <InfoTooltip
                align="right"
                label="How multi-module charge rate affects the estimate"
                text="Combined charge rate when 2 or more battery modules are installed, allowing faster midday solar capture before peak hours."
              />
            </div>
            <NumericInput
              value={batterySpec.maxChargeWithExpansionKw}
              min={batterySpec.maxChargeKw}
              max={250}
              roundDecimals={1}
              fallback={8.0}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  maxChargeWithExpansionKw: Math.max(batterySpec.maxChargeKw, v),
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                <GlossaryTerm id="rte">Round-Trip Eff.</GlossaryTerm> (%)
              </label>
              <InfoTooltip
                align="left"
                label="How round-trip efficiency affects the estimate"
                text="Percentage of energy recovered after charging and discharging the battery. Lower efficiency slightly reduces net kWh delivered during evening peaks."
              />
            </div>
            <NumericInput
              value={Math.round(batterySpec.roundTripEfficiency * 1000) / 10}
              min={70}
              max={98}
              roundDecimals={1}
              fallback={89}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  roundTripEfficiency: v / 100,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">Inverter Eff. (%)</label>
              <InfoTooltip
                align="center"
                label="How inverter efficiency affects the estimate"
                text="DC-to-AC conversion efficiency applied to all solar generation on your roof planes."
              />
            </div>
            <NumericInput
              value={Math.round(batterySpec.inverterEfficiency * 1000) / 10}
              min={88}
              max={99.5}
              roundDecimals={1}
              fallback={97.5}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  inverterEfficiency: v / 100,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">1st Module Cost ($)</label>
              <InfoTooltip
                align="center"
                label="How first battery module cost affects the estimate"
                text="Installed price of the primary battery unit (including inverter/gateway hardware). Directly affects payback and whether the recommender favors battery storage."
              />
            </div>
            <NumericInput
              value={batterySpec.baseUnitCostUsd}
              min={500}
              max={500000}
              allowDecimal={false}
              roundDecimals={0}
              fallback={13500}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  baseUnitCostUsd: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                {batterySpec.expansionArchitecture === 'stacked-inverters'
                  ? 'Extra Stacked Unit ($)'
                  : 'DC Expansion Cost ($)'}
              </label>
              <InfoTooltip
                align="center"
                label="How extra battery module cost affects the estimate"
                text="Incremental installed cost for each additional battery module (2nd, 3rd, 4th) in multi-battery sizing comparisons."
              />
            </div>
            <NumericInput
              value={batterySpec.expansionUnitCostUsd}
              min={500}
              max={500000}
              allowDecimal={false}
              roundDecimals={0}
              fallback={8800}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  expansionUnitCostUsd: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">Expected Life (yrs)</label>
              <InfoTooltip
                align="center"
                label="How battery expected lifespan affects 25-year net savings"
                text="Expected operational service life before battery packs require replacement (typically ~15 years for LFP vs 10-yr warranty). When under 25 years, 25-year net savings deducts a mid-life pack replacement (~60% of initial battery cost, reusing wiring & gateway)."
              />
            </div>
            <NumericInput
              value={batterySpec.expectedLifespanYears}
              min={8}
              max={25}
              allowDecimal={false}
              roundDecimals={0}
              fallback={15}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  expectedLifespanYears: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                <GlossaryTerm id="degradation">Capacity Fade</GlossaryTerm> (%/yr)
              </label>
              <InfoTooltip
                align="right"
                label="How annual battery capacity fade affects 25-year net savings"
                text="Annual usable battery storage fade (typically ~1.0%/yr for LFP). Gradually reduces incremental battery bill savings each year until pack replacement resets capacity."
              />
            </div>
            <NumericInput
              value={batterySpec.annualDegradationPct}
              min={0}
              max={4}
              roundDecimals={1}
              fallback={1.0}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  annualDegradationPct: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                <GlossaryTerm id="parasitic-draw">Standby Idle Draw</GlossaryTerm> (W)
              </label>
              <InfoTooltip
                align="center"
                label="How battery standby parasitic draw affects energy use"
                text="Continuous 24/7 idle power consumed by the hybrid inverter, gateway, and BMS electronics (typically 40–80 W, or ~525 kWh/yr at 60 W). DC expansion packs add ~10 W each; stacked inverters add ~85% per unit. Set 0 W to disable."
              />
            </div>
            <NumericInput
              value={batterySpec.standbyPowerW ?? DEFAULT_BATTERY_STANDBY_W}
              min={MIN_BATTERY_STANDBY_W}
              max={MAX_BATTERY_STANDBY_W}
              allowDecimal={false}
              roundDecimals={0}
              fallback={DEFAULT_BATTERY_STANDBY_W}
              commitMinWhenCleared
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  standbyPowerW: v,
                })
              }
            />
          </div>

          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-start gap-1">
              <label className="text-xs font-medium text-[#5A5F5A] leading-snug">
                Motor Surge (<GlossaryTerm id="lra">LRA</GlossaryTerm> @ 240V)
              </label>
              <InfoTooltip
                align="right"
                label="How Locked Rotor Amps (LRA) affects grid outage backup"
                text="Peak split-second motor-starting current (240V Locked Rotor Amps) per inverter when starting central AC compressors or well pumps off-grid (e.g., 185 A for Powerwall 3, ~120 A for Enphase IQ8/5P stacks). Scales per unit with Stacked Inverters."
              />
            </div>
            <NumericInput
              value={batterySpec.lraRatingAmps ?? DEFAULT_BATTERY_LRA_AMPS}
              min={MIN_BATTERY_LRA_AMPS}
              max={MAX_BATTERY_LRA_AMPS}
              allowDecimal={false}
              roundDecimals={0}
              fallback={DEFAULT_BATTERY_LRA_AMPS}
              onCommit={(v) =>
                onChangeBatterySpec({
                  ...batterySpec,
                  lraRatingAmps: v,
                })
              }
            />
          </div>
        </div>
      </div>

      {/* Dedicated Incentives, Tax Credits & Utility Rebates Box */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#171917]">
              Incentives, tax credits, utility rebates &amp;{' '}
              <GlossaryTerm id="vpp">VPP</GlossaryTerm> programs
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Defaults to 0% tax credit (no federal residential solar credit). Add any state/local
              percentage tax credits, flat utility rebates, or recurring{' '}
              <GlossaryTerm id="vpp">Virtual Power Plant (VPP)</GlossaryTerm> grid-dispatch credits.
            </p>
          </div>
          {(taxCreditPct !== 0 ||
            solarFlatRebateUsd !== 0 ||
            batteryFlatRebateUsd !== 0 ||
            annualBatteryVppCreditUsd !== 0) && (
            <button
              type="button"
              onClick={() => {
                onChangeTaxCreditPct(0)
                onChangeSolarFlatRebateUsd(0)
                onChangeBatteryFlatRebateUsd(0)
                onChangeAnnualBatteryVppCreditUsd(0)
              }}
              className="inline-flex items-center gap-1 text-xs text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset defaults
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {/* Percentage Tax Credit */}
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <label
                htmlFor="incentive-tax-credit-pct"
                className="text-xs font-semibold text-[#171917]"
              >
                Percentage credit (%)
              </label>
              <InfoTooltip
                align="left"
                label="How percentage tax credit affects the estimate"
                text="Percentage deducted from gross solar + battery system cost. Defaults to 0% since the 30% US federal residential tax credit expired; enter any state/local percentage tax credit if applicable."
              />
            </div>
            <NumericInput
              id="incentive-tax-credit-pct"
              value={taxCreditPct}
              min={0}
              max={MAX_TAX_CREDIT_PCT}
              allowDecimal={false}
              roundDecimals={0}
              fallback={0}
              commitMinWhenCleared
              suffix="%"
              placeholder="0"
              onCommit={onChangeTaxCreditPct}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          {/* Flat Solar Panel Credit / Rebate */}
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <label
                htmlFor="incentive-solar-flat-usd"
                className="text-xs font-semibold text-[#171917]"
              >
                Flat solar panel credit ($)
              </label>
              <InfoTooltip
                align="center"
                label="How flat solar panel credit affects the estimate"
                text="One-time flat utility rebate or credit for installing solar panels. Subtracted from net cost for any configuration with panels (both Solar-Only and Solar + Battery)."
              />
            </div>
            <NumericInput
              id="incentive-solar-flat-usd"
              value={solarFlatRebateUsd}
              min={0}
              max={500000}
              allowDecimal={false}
              roundDecimals={0}
              fallback={0}
              commitMinWhenCleared
              prefix="$"
              placeholder="0"
              onCommit={onChangeSolarFlatRebateUsd}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          {/* Flat Battery Storage Credit / Rebate */}
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <label
                htmlFor="incentive-battery-flat-usd"
                className="text-xs font-semibold text-[#171917]"
              >
                Flat battery credit ($)
              </label>
              <InfoTooltip
                align="center"
                label="How flat battery credit affects the estimate"
                text="One-time upfront utility incentive or rebate for adding home battery storage. Subtracted only from configurations that include at least 1 battery."
              />
            </div>
            <NumericInput
              id="incentive-battery-flat-usd"
              value={batteryFlatRebateUsd}
              min={0}
              max={500000}
              allowDecimal={false}
              roundDecimals={0}
              fallback={0}
              commitMinWhenCleared
              prefix="$"
              placeholder="0"
              onCommit={onChangeBatteryFlatRebateUsd}
              className="w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium text-[#171917] focus:outline-none focus:border-[#171917]"
            />
          </div>

          {/* Annual VPP / Grid-Services Battery Credit */}
          <div className="flex flex-col justify-between gap-1.5">
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <label
                  htmlFor="incentive-battery-vpp-annual-usd"
                  className="text-xs font-semibold text-[#171917]"
                >
                  Annual <GlossaryTerm id="vpp">VPP</GlossaryTerm> credit ($/yr)
                </label>
                <InfoTooltip
                  align="right"
                  label="How annual Virtual Power Plant (VPP) credit affects the estimate"
                  text="Recurring annual utility VPP or demand-response credit per battery module for allowing grid dispatch during peak winter/summer events (while recharging off-peak). Offsets your annual utility bill and adds to 25-year battery savings in Grid-Tied and Zero-Export modes."
                />
              </div>
              {isOffGrid && (
                <span className="text-[10px] font-mono-num text-[#868B84]">Grid-only</span>
              )}
            </div>
            <NumericInput
              id="incentive-battery-vpp-annual-usd"
              value={annualBatteryVppCreditUsd}
              min={0}
              max={MAX_ANNUAL_VPP_CREDIT_USD}
              allowDecimal={false}
              roundDecimals={0}
              fallback={0}
              commitMinWhenCleared
              prefix="$"
              suffix="/yr"
              placeholder="0"
              onCommit={onChangeAnnualBatteryVppCreditUsd}
              className={`w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num font-medium focus:outline-none focus:border-[#171917] ${
                isOffGrid ? 'text-[#868B84]' : 'text-[#171917]'
              }`}
            />
          </div>
        </div>
      </div>
    </div>
  )
})
