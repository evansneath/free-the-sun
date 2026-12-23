import { Download, Plus, RotateCcw, Trash2, Upload, X } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import {
  ALL_US_STATE_CODES,
  formatDemandWindowLabel,
  formatMonthsShort,
  formatTimeWindowsShort,
  US_STATE_NAMES,
} from '../data/utilities/planBuilders'
import {
  createBlankRatePlan,
  createNetBillingRatePlan,
  validateUtilityProviderCatalog,
} from '../data/utilities/registry'
import type { NetMeteringRule, RatePlan, UsageBlockTier, UtilityProvider } from '../types/models'
import { NumericInput } from './NumericInput'

interface RatePlanManagerModalProps {
  providers: UtilityProvider[]
  activeProviderId: string
  onSaveProviders: (next: UtilityProvider[]) => void
  onResetDefaults: () => void
  onClose: () => void
}

const SEASON_MONTH_PRESETS: Array<{ key: string; label: string; months?: number[] }> = [
  { key: 'all', label: 'All year', months: undefined },
  { key: '5,6,7,8', label: 'Jun–Sep', months: [5, 6, 7, 8] },
  { key: '0,1,2,3,4,9,10,11', label: 'Oct–May', months: [0, 1, 2, 3, 4, 9, 10, 11] },
  { key: '4,5,6,7,8,9', label: 'May–Oct', months: [4, 5, 6, 7, 8, 9] },
  { key: '0,1,2,3,10,11', label: 'Nov–Apr', months: [0, 1, 2, 3, 10, 11] },
  { key: '5,6,7,8,9', label: 'Jun–Oct', months: [5, 6, 7, 8, 9] },
  { key: '0,1,2,3,4,10,11', label: 'Nov–May', months: [0, 1, 2, 3, 4, 10, 11] },
  { key: '3,4,5,6,7,8', label: 'Apr–Sep', months: [3, 4, 5, 6, 7, 8] },
  { key: '0,1,2,9,10,11', label: 'Oct–Mar', months: [0, 1, 2, 9, 10, 11] },
  { key: '3,4,5,6,7,8,9', label: 'Apr–Oct', months: [3, 4, 5, 6, 7, 8, 9] },
  { key: '0,1,2,10,11', label: 'Nov–Mar', months: [0, 1, 2, 10, 11] },
  { key: '5,6,7', label: 'Jun–Aug', months: [5, 6, 7] },
  { key: '0,1,2,3,4,8,9,10,11', label: 'Sep–May', months: [0, 1, 2, 3, 4, 8, 9, 10, 11] },
  { key: '0,1,2,11', label: 'Dec–Mar', months: [0, 1, 2, 11] },
  { key: '3,4,9,10', label: 'Apr–May, Oct–Nov', months: [3, 4, 9, 10] },
]

function normalizeMonthsKey(months?: number[]): string {
  if (!months || months.length === 0 || months.length >= 12) return 'all'
  return Array.from(new Set(months))
    .filter((m) => m >= 0 && m <= 11)
    .sort((a, b) => a - b)
    .join(',')
}

export const RatePlanManagerModal: React.FC<RatePlanManagerModalProps> = ({
  providers,
  activeProviderId,
  onSaveProviders,
  onResetDefaults,
  onClose,
}) => {
  const [draft, setDraft] = useState<UtilityProvider[]>(() => structuredClone(providers))
  const [selectedProvId, setSelectedProvId] = useState<string>(activeProviderId)
  const [providerFilter, setProviderFilter] = useState('')
  const [stateFilter, setStateFilter] = useState<string>('ALL')
  const [importError, setImportError] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const selectedProv = draft.find((p) => p.id === selectedProvId) ?? draft[0]

  const stateFilterOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of draft) {
      if (p.id === 'custom-generic') continue
      const st = p.state.toUpperCase()
      if (!US_STATE_NAMES[st]) continue
      counts.set(st, (counts.get(st) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .map(([code, count]) => ({ code, name: US_STATE_NAMES[code] ?? code, count }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [draft])

  const filteredDraft = useMemo(() => {
    const q = providerFilter.trim().toLowerCase()
    return draft.filter((p) => {
      if (stateFilter !== 'ALL' && p.state.toUpperCase() !== stateFilter) return false
      if (!q) return true
      const fullState = (US_STATE_NAMES[p.state.toUpperCase()] ?? '').toLowerCase()
      return (
        p.name.toLowerCase().includes(q) ||
        p.shortName.toLowerCase().includes(q) ||
        p.region.toLowerCase().includes(q) ||
        p.state.toLowerCase().includes(q) ||
        fullState.includes(q)
      )
    })
  }, [draft, providerFilter, stateFilter])

  const updateProvider = (provId: string, updater: (p: UtilityProvider) => UtilityProvider) => {
    setDraft((prev) => prev.map((p) => (p.id === provId ? updater(p) : p)))
  }

  const updatePlan = (provId: string, planId: string, patch: Partial<RatePlan>) => {
    updateProvider(provId, (prov) => ({
      ...prov,
      ratePlans: prov.ratePlans.map((pl) => (pl.id === planId ? { ...pl, ...patch } : pl)),
    }))
  }

  const handleAddProvider = () => {
    const id = `custom-util-${Date.now()}`
    const initialState = stateFilter !== 'ALL' ? stateFilter : 'US'
    const newProv: UtilityProvider = {
      id,
      name: 'New Electric Utility',
      shortName: 'New Utility',
      region: 'Custom Service Territory',
      state: initialState,
      defaultLocation: { lat: 39.7392, lng: -104.9903 },
      defaultElevationM: 500,
      ratePlans: [createBlankRatePlan('Schedule R-1')],
    }
    setDraft((prev) => [newProv, ...prev])
    setProviderFilter('')
    setSelectedProvId(id)
  }

  const handleAddPlan = (provId: string, kind: 'tou' | 'net-billing' = 'tou') => {
    const nextIdx = selectedProv.ratePlans.length + 1
    const newPlan =
      kind === 'net-billing'
        ? createNetBillingRatePlan(`Schedule NBT-${nextIdx}`)
        : createBlankRatePlan(`Schedule ${nextIdx}`)
    updateProvider(provId, (p) => ({
      ...p,
      ratePlans: [...p.ratePlans, newPlan],
    }))
  }

  const handleDeletePlan = (provId: string, planId: string) => {
    updateProvider(provId, (p) => {
      if (p.ratePlans.length <= 1) return p
      return { ...p, ratePlans: p.ratePlans.filter((pl) => pl.id !== planId) }
    })
  }

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'free-the-sun-utility-rates.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const validated = validateUtilityProviderCatalog(JSON.parse(String(reader.result)))
        if (!validated) {
          throw new Error(
            'Invalid utility catalog JSON. Every provider needs valid coordinates, rate plans, pricing periods, and net metering settings.',
          )
        }
        setDraft(validated)
        setSelectedProvId(validated[0].id)
        setImportError(null)
      } catch (err) {
        setImportError(err instanceof Error ? err.message : 'Invalid JSON file')
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div
      className="fixed inset-0 z-[2200] bg-[#171917]/60 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[88vh] rounded-md bg-white border border-[#C8C3B8] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#D9D4C9] bg-[#FAF9F6] flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#171917]">
              Utility Rate Structure Catalog
            </h3>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Add, update, or import/export utility providers and rate plans as tariffs change.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium bg-white border border-[#C8C3B8] text-[#171917] hover:border-[#171917] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export JSON
            </button>
            <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium bg-white border border-[#C8C3B8] text-[#171917] hover:border-[#171917] cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              Import
              <input type="file" accept=".json" onChange={handleImportJson} className="hidden" />
            </label>
            <button
              type="button"
              aria-label="Close utility rate catalog"
              onClick={onClose}
              className="p-1.5 text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {importError && (
          <div className="px-5 py-2 bg-[#9F2323]/10 border-b border-[#9F2323]/25 text-xs text-[#9F2323]">
            {importError}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-12">
          {/* Provider list */}
          <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-[#D9D4C9] bg-[#FAF9F6] p-4 space-y-2.5 md:overflow-y-auto md:max-h-[64vh]">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                Providers ({filteredDraft.length}/{draft.length})
              </span>
              <button
                type="button"
                onClick={handleAddProvider}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#171917] text-[#F5F3EE] text-[11px] font-medium hover:bg-[#2C302C] cursor-pointer"
              >
                <Plus className="w-3 h-3" /> Add Provider
              </button>
            </div>
            <select
              aria-label="Filter catalog by state"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
              className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#171917]"
            >
              <option value="ALL">All States ({stateFilterOptions.length})</option>
              {stateFilterOptions.map((st) => (
                <option key={st.code} value={st.code}>
                  {st.name} ({st.code}) · {st.count}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
              placeholder="Filter name, city, or state..."
              className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#171917]"
            />
            <div className="space-y-1.5">
              {filteredDraft.map((prov) => (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => setSelectedProvId(prov.id)}
                  className={`w-full text-left px-3 py-2 rounded border transition-colors cursor-pointer ${
                    prov.id === selectedProv.id
                      ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                      : 'bg-white text-[#171917] border-[#D9D4C9] hover:border-[#868B84]'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{prov.name}</div>
                  <div
                    className={`text-[11px] mt-0.5 truncate ${
                      prov.id === selectedProv.id ? 'text-[#C8C3B8]' : 'text-[#5A5F5A]'
                    }`}
                  >
                    {prov.state} · {prov.ratePlans.length} plan
                    {prov.ratePlans.length === 1 ? '' : 's'}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Selected Provider Plans Editor */}
          <div className="md:col-span-8 p-5 space-y-5 md:overflow-y-auto md:max-h-[64vh]">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-5">
                <label className="text-[11px] font-semibold text-[#5A5F5A]">Provider Name</label>
                <input
                  type="text"
                  value={selectedProv.name}
                  onChange={(e) =>
                    updateProvider(selectedProv.id, (p) => ({ ...p, name: e.target.value }))
                  }
                  className="mt-1 w-full rounded border border-[#C8C3B8] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-5">
                <label className="text-[11px] font-semibold text-[#5A5F5A]">Service Territory</label>
                <input
                  type="text"
                  value={selectedProv.region}
                  onChange={(e) =>
                    updateProvider(selectedProv.id, (p) => ({ ...p, region: e.target.value }))
                  }
                  className="mt-1 w-full rounded border border-[#C8C3B8] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="text-[11px] font-semibold text-[#5A5F5A]">State</label>
                <select
                  value={selectedProv.state}
                  onChange={(e) =>
                    updateProvider(selectedProv.id, (p) => ({ ...p, state: e.target.value }))
                  }
                  className="mt-1 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1.5 text-xs"
                >
                  <option value="ANY">Any / Global</option>
                  <option value="US">US / Other</option>
                  {ALL_US_STATE_CODES.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
                Rate Plans ({selectedProv.ratePlans.length})
              </h4>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleAddPlan(selectedProv.id, 'tou')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#171917] text-[#171917] text-xs font-medium hover:bg-[#171917] hover:text-[#F5F3EE] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add TOU Plan
                </button>
                <button
                  type="button"
                  onClick={() => handleAddPlan(selectedProv.id, 'net-billing')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#1D5B79] text-[#1D5B79] text-xs font-medium hover:bg-[#1D5B79] hover:text-white cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Net Billing (NEM 3.0)
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {selectedProv.ratePlans.map((plan) => (
                <div
                  key={plan.id}
                  className="rounded border border-[#D9D4C9] bg-[#FAF9F6] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 flex-1">
                      <div>
                        <label className="text-[10px] font-semibold text-[#5A5F5A]">Plan Code</label>
                        <input
                          type="text"
                          value={plan.code}
                          onChange={(e) =>
                            updatePlan(selectedProv.id, plan.id, { code: e.target.value })
                          }
                          className="mt-0.5 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs font-semibold"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="text-[10px] font-semibold text-[#5A5F5A]">Plan Name</label>
                        <input
                          type="text"
                          value={plan.name}
                          onChange={(e) =>
                            updatePlan(selectedProv.id, plan.id, { name: e.target.value })
                          }
                          className="mt-0.5 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs"
                        />
                      </div>
                    </div>
                    {selectedProv.ratePlans.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeletePlan(selectedProv.id, plan.id)}
                        className="p-1.5 text-[#5A5F5A] hover:text-[#9F2323] cursor-pointer"
                        title="Remove rate plan"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="text-[10px] font-semibold text-[#5A5F5A]">
                        Monthly Base Charge ($)
                      </label>
                      <NumericInput
                        value={plan.monthlyBaseChargeUsd}
                        min={0}
                        max={250}
                        roundDecimals={2}
                        fallback={0}
                        onCommit={(v) =>
                          updatePlan(selectedProv.id, plan.id, {
                            monthlyBaseChargeUsd: v,
                          })
                        }
                        className="mt-0.5 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-semibold text-[#5A5F5A]">
                        Net Metering Mode
                      </label>
                      <select
                        value={plan.netMetering.mode}
                        onChange={(e) =>
                          updatePlan(selectedProv.id, plan.id, {
                            netMetering: {
                              ...plan.netMetering,
                              mode: e.target.value as NetMeteringRule['mode'],
                            },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs"
                      >
                        <option value="single-bank">1:1 Single kWh Bank Rollover</option>
                        <option value="dollar-bank">TOU Dollar Credit Bank</option>
                        <option value="separate-tou-banks">Separate TOU kWh Banks</option>
                        <option value="avoided-cost-instant">Net Billing (Instant Export / NEM 3.0)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] font-semibold text-[#5A5F5A]">
                        {plan.netMetering.mode === 'avoided-cost-instant'
                          ? 'Default Export ($/kWh)'
                          : 'Surplus Buyback ($/kWh)'}
                      </label>
                      <NumericInput
                        value={plan.netMetering.avoidedCostRatePerKwh}
                        min={0}
                        max={2}
                        roundDecimals={4}
                        fallback={0}
                        onCommit={(v) =>
                          updatePlan(selectedProv.id, plan.id, {
                            netMetering: {
                              ...plan.netMetering,
                              avoidedCostRatePerKwh: v,
                            },
                          })
                        }
                        className="mt-0.5 w-full rounded border border-[#C8C3B8] bg-white px-2 py-1 text-xs font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                      />
                    </div>
                  </div>

                  {/* Holiday Exemption + Optional Non-Bypassable Charge (NEM 3.0) */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5 text-xs">
                    <label className="inline-flex items-center gap-2 text-[#171917] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(plan.holidayOffPeak)}
                        onChange={(e) =>
                          updatePlan(selectedProv.id, plan.id, {
                            holidayOffPeak: e.target.checked,
                          })
                        }
                        className="accent-[#171917]"
                      />
                      <span>Treat 6 major US holidays as Off-Peak all day</span>
                    </label>
                    {plan.netMetering.mode === 'avoided-cost-instant' && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-[#5A5F5A]">Non-bypassable ($/kWh):</span>
                        <NumericInput
                          value={plan.netMetering.nonBypassableChargePerKwh ?? 0}
                          min={0}
                          max={0.25}
                          roundDecimals={4}
                          fallback={0}
                          commitMinWhenCleared
                          onCommit={(v) =>
                            updatePlan(selectedProv.id, plan.id, {
                              netMetering: {
                                ...plan.netMetering,
                                nonBypassableChargePerKwh: v > 0 ? v : undefined,
                              },
                            })
                          }
                          className="w-20 rounded border border-[#C8C3B8] bg-white px-1.5 py-0.5 text-xs font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                        />
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                      Energy Pricing Tiers &amp; Optional Usage Blocks
                    </div>
                    {plan.periods.map((period, pIdx) => {
                      const hasBlocks = Boolean(period.usageTiers && period.usageTiers.length > 0)
                      const updatePeriod = (patch: Partial<typeof period>) => {
                        const nextPeriods = plan.periods.map((pp, i) =>
                          i === pIdx ? { ...pp, ...patch } : pp,
                        )
                        updatePlan(selectedProv.id, plan.id, { periods: nextPeriods })
                      }
                      const updateBlock = (bIdx: number, patch: Partial<UsageBlockTier>) => {
                        const nextTiers = (period.usageTiers ?? []).map((t, i) =>
                          i === bIdx ? { ...t, ...patch } : t,
                        )
                        updatePeriod({
                          usageTiers: nextTiers,
                          energyRatePerKwh: nextTiers[0]?.ratePerKwh ?? period.energyRatePerKwh,
                        })
                      }
                      const addBlockTier = () => {
                        const existing = period.usageTiers ?? []
                        if (existing.length >= 4) return
                        const top = existing[existing.length - 1]
                        const prevCap =
                          existing.length >= 2 ? (existing[existing.length - 2].upToKwh ?? 500) : 0
                        const newCap = prevCap + 500
                        const nextTiers: UsageBlockTier[] = [
                          ...existing.slice(0, -1),
                          {
                            upToKwh: newCap,
                            ratePerKwh: top?.ratePerKwh ?? period.energyRatePerKwh,
                            label: `Tier ${existing.length}`,
                          },
                          {
                            upToKwh: null,
                            ratePerKwh:
                              Math.round(((top?.ratePerKwh ?? period.energyRatePerKwh) + 0.04) * 10000) /
                              10000,
                            label: `Tier ${existing.length + 1}`,
                          },
                        ]
                        updatePeriod({ usageTiers: nextTiers })
                      }
                      const removeBlockTier = (bIdx: number) => {
                        const existing = period.usageTiers ?? []
                        if (existing.length <= 2) {
                          updatePeriod({ usageTiers: undefined })
                          return
                        }
                        const filtered = existing.filter((_, i) => i !== bIdx)
                        // Ensure final tier remains unlimited
                        filtered[filtered.length - 1] = {
                          ...filtered[filtered.length - 1],
                          upToKwh: null,
                        }
                        updatePeriod({
                          usageTiers: filtered,
                          energyRatePerKwh: filtered[0]?.ratePerKwh ?? period.energyRatePerKwh,
                        })
                      }
                      return (
                        <div
                          key={period.id}
                          className="rounded bg-white border border-[#E2DDD2] px-2.5 py-2 text-xs space-y-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[#171917] min-w-[100px]">
                              {period.name}
                            </span>
                            {!hasBlocks ? (
                              <div className="flex items-center gap-1">
                                <span className="text-[#868B84]">$</span>
                                <NumericInput
                                  value={period.energyRatePerKwh}
                                  min={0}
                                  max={5}
                                  roundDecimals={4}
                                  fallback={0}
                                  onCommit={(v) => updatePeriod({ energyRatePerKwh: v })}
                                  className="w-20 rounded border border-[#C8C3B8] px-1.5 py-0.5 text-xs font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                                />
                                <span className="text-[11px] text-[#5A5F5A]">/kWh</span>
                              </div>
                            ) : (
                              <span className="text-[11px] font-mono-num text-[#1D5B79] font-medium">
                                {period.usageTiers!.length}-tier block pricing
                              </span>
                            )}
                            {plan.netMetering.mode === 'avoided-cost-instant' && (
                              <div className="flex items-center gap-1">
                                <span className="text-[11px] text-[#1D5B79]">Exp $</span>
                                <NumericInput
                                  value={
                                    period.exportRatePerKwh ??
                                    plan.netMetering.avoidedCostRatePerKwh
                                  }
                                  min={0}
                                  max={3}
                                  roundDecimals={4}
                                  fallback={plan.netMetering.avoidedCostRatePerKwh}
                                  onCommit={(v) => updatePeriod({ exportRatePerKwh: v })}
                                  className="w-20 rounded border border-[#1D5B79]/40 px-1.5 py-0.5 text-xs font-mono-num text-[#1D5B79] focus:outline-none focus:border-[#1D5B79]"
                                />
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                if (hasBlocks) {
                                  updatePeriod({ usageTiers: undefined })
                                } else {
                                  updatePeriod({
                                    usageTiers: [
                                      {
                                        upToKwh: 500,
                                        ratePerKwh: period.energyRatePerKwh,
                                        label: 'Tier 1',
                                      },
                                      {
                                        upToKwh: null,
                                        ratePerKwh:
                                          Math.round((period.energyRatePerKwh + 0.04) * 10000) /
                                          10000,
                                        label: 'Tier 2',
                                      },
                                    ],
                                  })
                                }
                              }}
                              className="px-2 py-0.5 rounded border border-[#C8C3B8] text-[10px] font-medium text-[#5A5F5A] hover:text-[#171917] hover:border-[#171917] cursor-pointer"
                            >
                              {hasBlocks ? 'Use flat rate' : '+ Block tiers'}
                            </button>
                            <span className="text-[11px] font-mono-num text-[#5A5F5A] ml-auto flex items-center gap-2">
                              {(() => {
                                const currentKey = normalizeMonthsKey(period.months)
                                const hasPreset = SEASON_MONTH_PRESETS.some(
                                  (pr) => pr.key === currentKey,
                                )
                                return (
                                  <select
                                    aria-label={`Season months for ${period.name}`}
                                    value={currentKey}
                                    onChange={(e) => {
                                      const val = e.target.value
                                      if (val === 'all') {
                                        updatePeriod({ months: undefined })
                                      } else {
                                        const parsed = val
                                          .split(',')
                                          .map((n) => Number(n))
                                          .filter((n) => Number.isInteger(n) && n >= 0 && n <= 11)
                                        updatePeriod({ months: parsed.length > 0 ? parsed : undefined })
                                      }
                                    }}
                                    className="rounded border border-[#D9D4C9] bg-[#FAF9F6] px-1.5 py-0.5 text-[10px] font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]"
                                  >
                                    {SEASON_MONTH_PRESETS.map((pr) => (
                                      <option key={pr.key} value={pr.key}>
                                        {pr.label}
                                      </option>
                                    ))}
                                    {!hasPreset && (
                                      <option value={currentKey}>
                                        {formatMonthsShort(period.months)}
                                      </option>
                                    )}
                                  </select>
                                )
                              })()}
                              <span>{formatTimeWindowsShort(period.windows)}</span>
                            </span>
                          </div>

                          {hasBlocks && period.usageTiers && (
                            <div className="pl-3 border-l-2 border-[#E2DDD2] space-y-1.5">
                              {period.usageTiers.map((tier, bIdx) => {
                                const isLast = bIdx === period.usageTiers!.length - 1
                                return (
                                  <div
                                    key={bIdx}
                                    className="flex flex-wrap items-center gap-2 text-[11px]"
                                  >
                                    <span className="text-[#5A5F5A] w-14">Tier {bIdx + 1}:</span>
                                    {!isLast ? (
                                      <div className="flex items-center gap-1">
                                        <span className="text-[#5A5F5A]">up to</span>
                                        <NumericInput
                                          value={tier.upToKwh ?? 500}
                                          min={50}
                                          max={10000}
                                          allowDecimal={false}
                                          roundDecimals={0}
                                          fallback={500}
                                          onCommit={(v) => updateBlock(bIdx, { upToKwh: v })}
                                          className="w-16 rounded border border-[#C8C3B8] px-1.5 py-0.5 font-mono-num text-[11px] text-[#171917]"
                                        />
                                        <span className="text-[#5A5F5A]">kWh/mo @</span>
                                      </div>
                                    ) : (
                                      <span className="text-[#5A5F5A]">Above prior tier @</span>
                                    )}
                                    <div className="flex items-center gap-0.5">
                                      <span className="text-[#868B84]">$</span>
                                      <NumericInput
                                        value={tier.ratePerKwh}
                                        min={0}
                                        max={5}
                                        roundDecimals={4}
                                        fallback={period.energyRatePerKwh}
                                        onCommit={(v) => updateBlock(bIdx, { ratePerKwh: v })}
                                        className="w-20 rounded border border-[#C8C3B8] px-1.5 py-0.5 font-mono-num text-[11px] text-[#171917]"
                                      />
                                      <span className="text-[#5A5F5A]">/kWh</span>
                                    </div>
                                    {!isLast && period.usageTiers!.length > 2 && (
                                      <button
                                        type="button"
                                        onClick={() => removeBlockTier(bIdx)}
                                        className="text-[10px] text-[#5A5F5A] hover:text-[#9F2323] cursor-pointer"
                                        title="Remove tier"
                                      >
                                        ×
                                      </button>
                                    )}
                                  </div>
                                )
                              })}
                              {period.usageTiers.length < 4 && (
                                <button
                                  type="button"
                                  onClick={addBlockTier}
                                  className="text-[10px] font-medium text-[#1D5B79] hover:underline cursor-pointer"
                                >
                                  + Add block tier
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>

                  {plan.demandCharge && (
                    <div className="rounded bg-white border border-[#9F2323]/30 px-3 py-2 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#9F2323]">
                          {plan.demandCharge.label} ({formatDemandWindowLabel(plan.demandCharge)})
                        </span>
                        {(!plan.demandCharge.seasonalOverrides ||
                          plan.demandCharge.seasonalOverrides.length === 0) && (
                          <div className="flex items-center gap-1">
                            <span>$</span>
                            <NumericInput
                              value={plan.demandCharge.ratePerKw}
                              min={0}
                              max={100}
                              roundDecimals={2}
                              fallback={0}
                              onCommit={(v) =>
                                updatePlan(selectedProv.id, plan.id, {
                                  demandCharge: {
                                    ...plan.demandCharge!,
                                    ratePerKw: v,
                                  },
                                })
                              }
                              className="w-16 rounded border border-[#C8C3B8] px-1.5 py-0.5 font-mono-num text-xs text-[#171917] focus:outline-none focus:border-[#171917]"
                            />
                            <span className="text-[11px] text-[#5A5F5A]">/kW·mo</span>
                          </div>
                        )}
                      </div>
                      {plan.demandCharge.seasonalOverrides &&
                        plan.demandCharge.seasonalOverrides.length > 0 && (
                          <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-[#E6E2D8]">
                            {plan.demandCharge.seasonalOverrides.map((ov, ovIdx) => (
                              <div key={ovIdx} className="flex items-center gap-1.5">
                                <span className="text-[11px] text-[#5A5F5A]">
                                  {ov.label ?? formatMonthsShort(ov.months)} ({formatMonthsShort(ov.months)}):
                                </span>
                                <span>$</span>
                                <NumericInput
                                  value={ov.ratePerKw}
                                  min={0}
                                  max={100}
                                  roundDecimals={2}
                                  fallback={0}
                                  onCommit={(v) => {
                                    const nextOverrides = plan.demandCharge!.seasonalOverrides!.map(
                                      (item, idx) =>
                                        idx === ovIdx ? { ...item, ratePerKw: v } : item,
                                    )
                                    updatePlan(selectedProv.id, plan.id, {
                                      demandCharge: {
                                        ...plan.demandCharge!,
                                        ratePerKw: nextOverrides[0]?.ratePerKw ?? v,
                                        seasonalOverrides: nextOverrides,
                                      },
                                    })
                                  }}
                                  className="w-16 rounded border border-[#C8C3B8] px-1.5 py-0.5 font-mono-num text-xs text-[#171917] focus:outline-none focus:border-[#171917]"
                                />
                                <span className="text-[11px] text-[#5A5F5A]">/kW</span>
                              </div>
                            ))}
                          </div>
                        )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#D9D4C9] bg-[#FAF9F6] flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              onResetDefaults()
              onClose()
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset to Default Utility Catalog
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
                onSaveProviders(draft)
                onClose()
              }}
              className="px-4 py-2 rounded text-xs font-semibold bg-[#171917] text-[#F5F3EE] hover:bg-[#2C302C] cursor-pointer"
            >
              Save Changes
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
