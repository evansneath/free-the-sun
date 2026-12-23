import { ArrowDownUp, Ban, ChevronDown, Edit3, Plug, Search, Unplug } from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  formatDemandRateSummary,
  formatDemandWindowLabel,
  formatMonthsShort,
  formatTimeWindowsShort,
  US_STATE_NAMES,
} from '../data/utilities/planBuilders'
import type { GridConnectionMode, UtilityProvider } from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'

interface UtilitySectionProps {
  providers: UtilityProvider[]
  activeProvider: UtilityProvider
  suggestedProviderId: string | null
  currentRatePlanId: string
  gridMode: GridConnectionMode
  onChangeGridMode: (mode: GridConnectionMode) => void
  onSelectProvider: (id: string) => void
  onSelectCurrentRatePlan: (id: string) => void
  onOpenRateManager: () => void
}

const GRID_MODE_OPTIONS: Array<{
  id: GridConnectionMode
  title: string
  badge: string
  description: string
  icon: typeof Plug
}> = [
  {
    id: 'grid-tied',
    title: 'Grid-Tied (Utility Tariff)',
    badge: 'Standard',
    description:
      'Connected to your utility using its actual tariff export rules (1:1 net metering or native Net Billing).',
    icon: Plug,
  },
  {
    id: 'net-billing',
    title: 'Net Billing (NEM 3.0)',
    badge: 'Instant Export',
    description:
      'Exports are credited immediately at wholesale avoided cost (~3–5¢/kWh) instead of 1:1 retail rollover.',
    icon: ArrowDownUp,
  },
  {
    id: 'zero-export',
    title: 'Zero-Export (Non-Export)',
    badge: 'No Export',
    description:
      'Grid-connected for imports & TOU arbitrage, while the inverter curtails surplus solar (0 kWh exported).',
    icon: Ban,
  },
  {
    id: 'off-grid',
    title: 'Off-Grid (Standalone)',
    badge: 'No Utility',
    description:
      'Fully disconnected from the grid ($0 utility bill). Sizes larger solar & battery banks for storm autonomy.',
    icon: Unplug,
  },
]

export const UtilitySection: React.FC<UtilitySectionProps> = React.memo(({
  providers,
  activeProvider,
  suggestedProviderId,
  currentRatePlanId,
  gridMode,
  onChangeGridMode,
  onSelectProvider,
  onSelectCurrentRatePlan,
  onOpenRateManager,
}) => {
  const [query, setQuery] = useState(activeProvider.name)
  const [selectedStateFilter, setSelectedStateFilter] = useState<string>('ALL')
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  // Keep search box text synced when activeProvider changes externally (e.g. via geolocation or suggestion button)
  useEffect(() => {
    setQuery(activeProvider.name)
  }, [activeProvider.id, activeProvider.name])

  // Close dropdown on outside click and keep state filter aligned with active provider
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
        setQuery(activeProvider.name)
        setSelectedStateFilter((prev) =>
          prev !== 'ALL' && activeProvider.state.toUpperCase() !== prev ? 'ALL' : prev,
        )
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [activeProvider.name, activeProvider.state])

  const customGenericProvider = useMemo(
    () => providers.find((p) => p.id === 'custom-generic') ?? null,
    [providers],
  )

  const stateOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const p of providers) {
      if (p.id === 'custom-generic') continue
      const st = p.state.toUpperCase()
      if (!US_STATE_NAMES[st]) continue
      counts.set(st, (counts.get(st) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .map(([code, count]) => ({
        code,
        name: US_STATE_NAMES[code] ?? code,
        count,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [providers])

  const suggestedProvider = useMemo(
    () => providers.find((p) => p.id === suggestedProviderId) ?? null,
    [providers, suggestedProviderId],
  )

  const priorityStateCode = useMemo(() => {
    if (selectedStateFilter !== 'ALL') return selectedStateFilter
    if (suggestedProvider && suggestedProvider.id !== 'custom-generic') return suggestedProvider.state
    if (activeProvider.id !== 'custom-generic') return activeProvider.state
    return null
  }, [selectedStateFilter, suggestedProvider, activeProvider])

  const dropdownItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    const isBrowsingAll = !q || q === activeProvider.name.toLowerCase()
    const scoped = providers.filter((p) => {
      if (p.id === 'custom-generic') return false
      if (selectedStateFilter !== 'ALL' && p.state.toUpperCase() !== selectedStateFilter) {
        return false
      }
      if (isBrowsingAll) return true
      const fullState = (US_STATE_NAMES[p.state.toUpperCase()] ?? '').toLowerCase()
      return (
        p.name.toLowerCase().includes(q) ||
        p.shortName.toLowerCase().includes(q) ||
        p.region.toLowerCase().includes(q) ||
        p.state.toLowerCase().includes(q) ||
        fullState.includes(q)
      )
    })

    // Surface current/suggested state's utilities first when browsing all states
    const ordered =
      isBrowsingAll && selectedStateFilter === 'ALL' && priorityStateCode
        ? [
            ...scoped.filter((p) => p.state.toUpperCase() === priorityStateCode.toUpperCase()),
            ...scoped.filter((p) => p.state.toUpperCase() !== priorityStateCode.toUpperCase()),
          ]
        : scoped

    // Always append "Other / Custom Electric Utility" at the bottom
    if (customGenericProvider) {
      return [...ordered, customGenericProvider]
    }
    return ordered
  }, [
    providers,
    query,
    activeProvider.name,
    selectedStateFilter,
    priorityStateCode,
    customGenericProvider,
  ])

  const noDirectMatches =
    query.trim().length > 0 &&
    query.trim().toLowerCase() !== activeProvider.name.toLowerCase() &&
    dropdownItems.every((p) => p.id === 'custom-generic')

  const activeCurrentPlan = useMemo(
    () => activeProvider.ratePlans.find((p) => p.id === currentRatePlanId) ?? activeProvider.ratePlans[0],
    [activeProvider, currentRatePlanId],
  )
  const nativeNetBillingActive =
    gridMode === 'grid-tied' && activeCurrentPlan?.netMetering.mode === 'avoided-cost-instant'

  const handleChooseProvider = (prov: UtilityProvider) => {
    onSelectProvider(prov.id)
    setQuery(prov.name)
    if (
      selectedStateFilter !== 'ALL' &&
      prov.id !== 'custom-generic' &&
      prov.state.toUpperCase() !== selectedStateFilter
    ) {
      setSelectedStateFilter('ALL')
    }
    setDropdownOpen(false)
  }

  return (
    <div className="space-y-5">
      {/* Grid Interconnection Mode Selector */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-3.5">
        <div>
          <div className="text-xs font-semibold text-[#171917]">
            Grid interconnection mode
          </div>
          <p className="text-xs text-[#5A5F5A] mt-0.5">
            Choose whether your system exports surplus solar under{' '}
            <GlossaryTerm id="nem">net metering</GlossaryTerm> or{' '}
            <GlossaryTerm id="net-billing">Net Billing (NEM 3.0)</GlossaryTerm>, operates with{' '}
            <GlossaryTerm id="zero-export">Zero-Export</GlossaryTerm>{' '}
            <GlossaryTerm id="curtailment">curtailment</GlossaryTerm>, or runs completely{' '}
            <GlossaryTerm id="off-grid">Off-Grid</GlossaryTerm>.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {GRID_MODE_OPTIONS.map((opt) => {
            const Icon = opt.icon
            const active = gridMode === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeGridMode(opt.id)}
                className={`text-left rounded-md border p-3.5 transition-colors cursor-pointer space-y-1.5 ${
                  active
                    ? 'border-[#171917] bg-[#171917] text-[#F5F3EE]'
                    : 'border-[#D9D4C9] bg-[#FAF9F6] text-[#171917] hover:bg-white hover:border-[#868B84]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {opt.title}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                      active
                        ? 'bg-[#F5F3EE]/15 text-[#F5F3EE]'
                        : 'bg-white border border-[#D9D4C9] text-[#5A5F5A]'
                    }`}
                  >
                    {opt.badge}
                  </span>
                </div>
                <p
                  className={`text-[11px] leading-relaxed ${
                    active ? 'text-[#C8C3B8]' : 'text-[#5A5F5A]'
                  }`}
                >
                  {opt.description}
                </p>
              </button>
            )
          })}
        </div>

        {gridMode === 'net-billing' && (
          <div className="rounded border border-[#1D5B79]/30 bg-[#F0F7FA] px-3.5 py-2.5 text-xs text-[#154259] leading-relaxed">
            <strong>
              <GlossaryTerm id="net-billing">Net Billing (Instant Avoided-Cost / NEM 3.0)</GlossaryTerm>{' '}
              active:
            </strong>{' '}
            Imports are billed at full retail rates (including <GlossaryTerm id="tou">TOU</GlossaryTerm> &amp; block tiers), while every exported kWh earns an instant avoided-cost credit rather than{' '}
            <GlossaryTerm id="nem">1:1 retail rollover</GlossaryTerm>—making daytime self-consumption and battery storage dramatically more valuable.
          </div>
        )}

        {nativeNetBillingActive && (
          <div className="rounded border border-[#1D5B79]/30 bg-[#F0F7FA] px-3.5 py-2.5 text-xs text-[#154259] leading-relaxed">
            <strong>
              Tariff-native <GlossaryTerm id="net-billing">Net Billing</GlossaryTerm>:
            </strong>{' '}
            <strong>{activeProvider.shortName} ({activeCurrentPlan.code})</strong> natively credits solar exports at avoided-cost / net-billing rates (~$
            {activeCurrentPlan.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh
            {activeCurrentPlan.netMetering.nonBypassableChargePerKwh ? (
              <>
                {' '}
                + ${activeCurrentPlan.netMetering.nonBypassableChargePerKwh.toFixed(3)}/kWh{' '}
                <GlossaryTerm id="nbc">NBC</GlossaryTerm>
              </>
            ) : null}
            ) rather than <GlossaryTerm id="nem">1:1 retail rollover</GlossaryTerm>—modeled automatically in your sizing and savings.
          </div>
        )}

        {gridMode === 'zero-export' && (
          <div className="rounded border border-[#B45309]/30 bg-[#FEF7EC] px-3.5 py-2.5 text-xs text-[#78350F] leading-relaxed">
            <strong>
              <GlossaryTerm id="zero-export">Zero-Export</GlossaryTerm> active:
            </strong>{' '}
            Utility tariffs below still control your grid import rates,{' '}
            <GlossaryTerm id="tou">Time-of-Use</GlossaryTerm> windows, and{' '}
            <GlossaryTerm id="demand-charge">peak demand charges</GlossaryTerm>, while inverter export is locked to <strong>0 kWh</strong> (no summer-to-winter net metering rollover).
          </div>
        )}
      </div>

      {gridMode === 'off-grid' ? (
        <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#171917]">
                Utility tariffs bypassed in Standalone Off-Grid mode
              </div>
              <p className="text-xs text-[#5A5F5A] leading-relaxed max-w-2xl">
                Because the property is disconnected from the electric grid, monthly utility base fees, Time-of-Use rates, and net metering credits do not apply ($0/yr utility bill). Step 06 will size your solar array and expanded battery bank (up to 8× modules) so standard daily loads are met without generator draw and estimate backup generator needs for multi-day winter storms.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onChangeGridMode('grid-tied')}
                className="px-3 py-1.5 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] cursor-pointer"
              >
                Switch to Grid-Tied
              </button>
              <button
                type="button"
                onClick={() => onChangeGridMode('net-billing')}
                className="px-3 py-1.5 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] cursor-pointer"
              >
                Switch to Net Billing
              </button>
              <button
                type="button"
                onClick={() => onChangeGridMode('zero-export')}
                className="px-3 py-1.5 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] cursor-pointer"
              >
                Switch to Zero-Export
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Single Searchable Combobox Provider Selector */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#171917]">
              Electrical service provider ({providers.length} available across {stateOptions.length} US jurisdictions)
            </label>
            <p className="text-xs text-[#5A5F5A] mt-0.5">
              Filter by state or search by utility name, city, or county—or select Custom Electric Utility to enter your own tariff.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenRateManager}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] cursor-pointer"
          >
            <Edit3 className="w-3.5 h-3.5" />
            Manage / Add Rate Plans
          </button>
        </div>

        {suggestedProvider && suggestedProvider.id !== activeProvider.id && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded border border-[#D9D4C9] bg-[#FAF9F6] text-xs">
            <span className="text-[#5A5F5A]">
              Nearest utility to your map location:{' '}
              <strong className="text-[#171917]">{suggestedProvider.name}</strong>
            </span>
            <button
              type="button"
              onClick={() => handleChooseProvider(suggestedProvider)}
              className="text-xs font-semibold text-[#C45514] hover:underline cursor-pointer"
            >
              Switch to {suggestedProvider.shortName}
            </button>
          </div>
        )}

        {/* State Filter + Searchable Combobox */}
        <div ref={containerRef} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <div className="sm:col-span-4">
            <select
              aria-label="Filter utility providers by US state"
              value={selectedStateFilter}
              onChange={(e) => {
                const nextSt = e.target.value
                setSelectedStateFilter(nextSt)
                setQuery('')
                setDropdownOpen(true)
                searchInputRef.current?.focus()
              }}
              className="w-full py-2.5 px-3 text-sm font-medium rounded border border-[#C8C3B8] bg-[#FAF9F6] text-[#171917] focus:outline-none focus:border-[#171917] focus:bg-white cursor-pointer"
            >
              <option value="ALL">All States ({stateOptions.length})</option>
              {stateOptions.map((st) => (
                <option key={st.code} value={st.code}>
                  {st.name} ({st.code}) · {st.count}
                </option>
              ))}
            </select>
          </div>
          <div className="relative sm:col-span-8">
            <Search className="w-4 h-4 text-[#868B84] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              role="combobox"
              aria-expanded={dropdownOpen}
              value={query}
              onFocus={() => {
                setDropdownOpen(true)
                if (query === activeProvider.name) {
                  setQuery('')
                }
              }}
              onChange={(e) => {
                setQuery(e.target.value)
                setDropdownOpen(true)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDropdownOpen(false)
                  setQuery(activeProvider.name)
                  if (
                    selectedStateFilter !== 'ALL' &&
                    activeProvider.state.toUpperCase() !== selectedStateFilter
                  ) {
                    setSelectedStateFilter('ALL')
                  }
                } else if (e.key === 'Enter' && dropdownOpen && dropdownItems.length > 0) {
                  e.preventDefault()
                  handleChooseProvider(dropdownItems[0])
                }
              }}
              placeholder={
                selectedStateFilter === 'ALL'
                  ? 'Search utility, city, county, or state (e.g. PG&E, Oncor, FPL, ConEd, Xcel)...'
                  : `Search ${US_STATE_NAMES[selectedStateFilter] ?? selectedStateFilter} utilities...`
              }
              className="w-full pl-9 pr-9 py-2.5 text-sm font-medium rounded border border-[#C8C3B8] bg-[#FAF9F6] text-[#171917] focus:outline-none focus:border-[#171917] focus:bg-white"
            />
            <button
              type="button"
              tabIndex={-1}
              onClick={() => {
                if (dropdownOpen) {
                  setDropdownOpen(false)
                  setQuery(activeProvider.name)
                } else {
                  setQuery('')
                  setDropdownOpen(true)
                }
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              aria-label="Toggle utility list"
            >
              <ChevronDown
                className={`w-4 h-4 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
              />
            </button>

            {dropdownOpen && (
              <div className="absolute z-[1300] left-0 right-0 mt-1 rounded border border-[#C8C3B8] bg-white max-h-80 overflow-y-auto divide-y divide-[#EAE6DD] shadow-md">
                {noDirectMatches && (
                  <div className="px-3.5 py-2 text-xs text-[#5A5F5A] bg-[#FAF9F6]">
                    No catalog utility matched &ldquo;{query.trim()}&rdquo;
                    {selectedStateFilter !== 'ALL'
                      ? ` in ${US_STATE_NAMES[selectedStateFilter] ?? selectedStateFilter}`
                      : ''}
                    . Select <strong>Other / Custom Electric Utility</strong> below and enter your rates.
                  </div>
                )}
                {dropdownItems.map((prov, idx) => {
                  const isSelected = prov.id === activeProvider.id
                  const isCustom = prov.id === 'custom-generic'
                  const prevProv = idx > 0 ? dropdownItems[idx - 1] : null
                  const showStateHeader =
                    !isCustom && (idx === 0 || prevProv?.state !== prov.state)
                  const stateFullName = US_STATE_NAMES[prov.state.toUpperCase()] ?? prov.state
                  const isPriorityState =
                    Boolean(priorityStateCode) &&
                    prov.state.toUpperCase() === priorityStateCode?.toUpperCase() &&
                    selectedStateFilter === 'ALL'
                  return (
                    <React.Fragment key={prov.id}>
                      {showStateHeader && (
                        <div className="px-3.5 py-1 bg-[#F5F3EE] text-[10px] font-semibold uppercase tracking-wider text-[#5A5F5A] flex items-center justify-between">
                          <span>
                            {stateFullName} ({prov.state})
                          </span>
                          {isPriorityState && (
                            <span className="text-[#C45514] normal-case font-medium">
                              Your map area
                            </span>
                          )}
                        </div>
                      )}
                      {isCustom && idx > 0 && (
                        <div className="px-3.5 py-1 bg-[#F5F3EE] text-[10px] font-semibold uppercase tracking-wider text-[#5A5F5A]">
                          Custom / Unlisted Utility
                        </div>
                      )}
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault()
                          handleChooseProvider(prov)
                        }}
                        className={`w-full text-left px-3.5 py-2.5 transition-colors cursor-pointer flex items-start justify-between gap-3 ${
                          isSelected
                            ? 'bg-[#171917] text-[#F5F3EE]'
                            : isCustom
                              ? 'bg-[#FAF9F6] hover:bg-[#EAE6DD] text-[#171917]'
                              : 'hover:bg-[#F5F3EE] text-[#171917]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{prov.name}</div>
                          <div
                            className={`text-[11px] truncate mt-0.5 ${
                              isSelected ? 'text-[#C8C3B8]' : 'text-[#5A5F5A]'
                            }`}
                          >
                            {prov.region}
                          </div>
                        </div>
                        <span
                          className={`text-[10px] font-mono-num shrink-0 mt-0.5 ${
                            isSelected ? 'text-[#E8844A]' : 'text-[#5A5F5A]'
                          }`}
                        >
                          {prov.state} · {prov.ratePlans.length} plan
                          {prov.ratePlans.length === 1 ? '' : 's'}
                        </span>
                      </button>
                    </React.Fragment>
                  )
                })}
              </div>
            )}
          </div>
        </div>

        <div className="text-xs text-[#5A5F5A] flex flex-wrap items-center justify-between gap-2 pt-1">
          <span>
            Selected territory: <strong className="text-[#171917]">{activeProvider.region}</strong>
          </span>
          <span className="font-mono-num">
            {activeProvider.ratePlans.length} rate plan
            {activeProvider.ratePlans.length === 1 ? '' : 's'} modeled
          </span>
        </div>
      </div>

      {/* Current Rate Plan Selector */}
      <div className="space-y-2.5">
        <div className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
          Select your current rate plan (baseline) — all plans below will be compared in results
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {activeProvider.ratePlans.map((plan) => {
            const isCurrent = plan.id === currentRatePlanId
            return (
              <div
                key={plan.id}
                onClick={() => onSelectCurrentRatePlan(plan.id)}
                className={`rounded-md border p-4 transition-colors cursor-pointer ${
                  isCurrent
                    ? 'border-[#171917] bg-white ring-1 ring-[#171917]'
                    : 'border-[#D9D4C9] bg-[#FAF9F6] hover:bg-white hover:border-[#868B84]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-[#171917]">{plan.code}</div>
                    <div className="text-xs text-[#5A5F5A]">{plan.name}</div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono-num uppercase ${
                      isCurrent
                        ? 'bg-[#171917] text-[#F5F3EE]'
                        : 'border border-[#C8C3B8] text-[#5A5F5A]'
                    }`}
                  >
                    {isCurrent ? 'Current' : 'Select'}
                  </span>
                </div>

                <p className="mt-2.5 text-xs text-[#5A5F5A] leading-relaxed">{plan.summary}</p>

                <div className="mt-3 pt-3 border-t border-[#E6E2D8] space-y-1 text-xs font-mono-num">
                  <div className="flex justify-between">
                    <span className="text-[#5A5F5A]">Monthly fixed charge</span>
                    <span className="text-[#171917] font-medium">
                      ${plan.monthlyBaseChargeUsd.toFixed(2)}/mo
                    </span>
                  </div>
                  {plan.periods.map((p) => {
                    const monthsLabel =
                      p.months && p.months.length > 0 && p.months.length < 12
                        ? formatMonthsShort(p.months)
                        : null
                    const showMonthsBadge =
                      Boolean(monthsLabel) && !p.name.includes(monthsLabel!)
                    const hasWindows = Boolean(p.windows && p.windows.length > 0)
                    const windowsLabel = hasWindows ? formatTimeWindowsShort(p.windows) : null
                    const scheduleMeta = [
                      showMonthsBadge ? monthsLabel : null,
                      windowsLabel,
                    ]
                      .filter(Boolean)
                      .join(' · ')

                    return (
                      <div key={p.id} className="space-y-0.5">
                        <div className="flex justify-between items-baseline gap-2">
                          <span className="text-[#5A5F5A] min-w-0">
                            <span>{p.name}</span>
                            {scheduleMeta && (
                              <span className="text-[10px] text-[#7A7F79] ml-1.5 font-normal">
                                ({scheduleMeta})
                              </span>
                            )}
                          </span>
                          <span className="text-[#171917] font-medium shrink-0 text-right">
                            {p.usageTiers && p.usageTiers.length > 0
                              ? `${p.usageTiers
                                  .map(
                                    (t) =>
                                      `${t.upToKwh ? `≤${t.upToKwh}` : 'above'}: $${t.ratePerKwh.toFixed(3)}`,
                                  )
                                  .join(' · ')}/kWh`
                              : `$${p.energyRatePerKwh.toFixed(4)}/kWh`}
                            {(gridMode === 'net-billing' ||
                              plan.netMetering.mode === 'avoided-cost-instant') &&
                              p.exportRatePerKwh !== undefined && (
                                <span className="text-[#1D5B79] ml-1.5">
                                  (exp ${p.exportRatePerKwh.toFixed(3)})
                                </span>
                              )}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                  {plan.demandCharge && (
                    <div className="flex justify-between items-baseline gap-2 text-[#9F2323]">
                      <span className="min-w-0">
                        {plan.demandCharge.label}{' '}
                        <span className="text-[10px] opacity-85 font-normal">
                          ({formatDemandWindowLabel(plan.demandCharge)})
                        </span>
                      </span>
                      <span className="font-semibold shrink-0 text-right">
                        {formatDemandRateSummary(plan.demandCharge)}
                      </span>
                    </div>
                  )}
                  {plan.holidayOffPeak && (
                    <div className="flex justify-between text-[#5A5F5A]">
                      <span>Holiday schedule</span>
                      <span className="text-[#1B5E3A]">6 major US holidays Off-Peak</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[#5A5F5A] pt-1">
                    <span>
                      Export / <GlossaryTerm id="nem">Net metering</GlossaryTerm>
                    </span>
                    <span>
                      {gridMode === 'zero-export' ? (
                        <GlossaryTerm id="zero-export">Disabled (Zero-Export)</GlossaryTerm>
                      ) : gridMode === 'net-billing' ||
                        plan.netMetering.mode === 'avoided-cost-instant' ? (
                        <>
                          <GlossaryTerm id="net-billing">Net Billing</GlossaryTerm> (~$
                          {plan.netMetering.avoidedCostRatePerKwh.toFixed(3)}/kWh
                          {plan.netMetering.nonBypassableChargePerKwh ? (
                            <>
                              {' '}
                              + ${plan.netMetering.nonBypassableChargePerKwh.toFixed(3)}{' '}
                              <GlossaryTerm id="nbc">NBC</GlossaryTerm>
                            </>
                          ) : null}
                          )
                        </>
                      ) : plan.netMetering.mode === 'separate-tou-banks' ? (
                        <>
                          Separate <GlossaryTerm id="tou">TOU</GlossaryTerm> kWh banks
                        </>
                      ) : plan.netMetering.mode === 'dollar-bank' ? (
                        <>
                          <GlossaryTerm id="tou">TOU</GlossaryTerm> dollar credit bank
                        </>
                      ) : (
                        '1:1 kWh rollover'
                      )}
                    </span>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
        </>
      )}
    </div>
  )
})
