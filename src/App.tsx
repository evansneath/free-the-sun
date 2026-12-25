// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Evan Sneath. See LICENSE and NOTICE (Section 7 Additional Terms).

import {
  ArrowUp,
  Check,
  Coffee,
  Download,
  ExternalLink,
  Heart,
  Lock,
  Printer,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react'
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { AssessmentPrintReport } from './components/AssessmentPrintReport'
import { EquipmentSection } from './components/EquipmentSection'
import { EvManagerModal } from './components/EvManagerModal'
import { HouseholdQuestionnaire } from './components/HouseholdQuestionnaire'
import { MonthlyUsageSection } from './components/MonthlyUsageSection'
import { RatePlanManagerModal } from './components/RatePlanManagerModal'
import { RecommendationDashboard } from './components/RecommendationDashboard'
import { RoofMapStudio } from './components/RoofMapStudio'
import { StepFooterNav } from './components/StepFooterNav'
import { SunPathVisualizer } from './components/SunPathVisualizer'
import { UtilitySection } from './components/UtilitySection'
import {
  APP_LICENSE_SHORT,
  APP_VERSION,
  COPYRIGHT_HOLDER,
  COPYRIGHT_YEAR,
  SOURCE_REPO_URL,
  TIP_JAR_URL,
} from './config/app'
import {
  DEFAULT_ROOF_SETBACK_M,
  DEFAULT_ROOF_TILT_DEG,
  DEFAULT_SAMPLE_ADDRESS_LABEL,
  DEFAULT_SAMPLE_SITE_LOCATION,
  DEFAULT_SITE_ELEVATION_M,
  DEFAULT_TAX_CREDIT_PCT,
  DEFAULT_UTILITY_ESCALATION_PCT,
  DEG_TO_RAD,
  METERS_PER_DEG_LAT,
  ROOF_PLANE_COLORS,
} from './config/constants'
import { fetchMonthlyClimateForLocation, GENERAL_CLIMATE_DEFAULTS } from './data/climate'
import { BATTERY_CATALOG, SOLAR_PANEL_PRESETS } from './data/equipment'
import {
  extractUsStateCodeFromAddress,
  findNearestUtilityProvider,
} from './data/utilities'
import {
  loadUtilityProviders,
  resetUtilityProviders,
  saveUtilityProviders,
} from './data/utilities/registry'
import { analyzeRoofPlanes } from './engine/geometry'
import {
  DEFAULT_HOUSEHOLD_PROFILE,
  getEffectiveEvVehicles,
  resolveEffectiveLoadData,
} from './engine/loadProfile'
import {
  computeSystemRecommendation,
  DEFAULT_FINANCING_OPTIONS,
} from './engine/recommender'
import type {
  BatterySpec,
  FinancingOptions,
  GridConnectionMode,
  HouseholdProfile,
  ImportedLoadTelemetry,
  LatLng,
  MonthlyClimateData,
  RoofPlane,
  SiteWeatherProfile,
  SolarPanelSpec,
  UtilityProvider,
} from './types/models'
import {
  clearSessionFromLocalStorage,
  loadCachePreference,
  loadSessionFromLocalStorage,
  parseSessionJson,
  saveCachePreference,
  saveSessionToLocalStorage,
  serializeSession,
} from './utils/sessionStorage'

const STEPS = [
  { id: 'step-household', num: '01', label: 'Daily Habits' },
  { id: 'step-roof', num: '02', label: 'Location & Roof' },
  { id: 'step-utility', num: '03', label: 'Utility & Rates' },
  { id: 'step-usage', num: '04', label: 'Monthly Usage' },
  { id: 'step-equipment', num: '05', label: 'Equipment' },
  { id: 'step-results', num: '06', label: 'Assessment' },
] as const

// Default residential sample site for first-time exploration before user searches their own address
const INITIAL_CENTER: LatLng = DEFAULT_SAMPLE_SITE_LOCATION
const INITIAL_ADDRESS_LABEL = DEFAULT_SAMPLE_ADDRESS_LABEL
const INITIAL_ELEVATION_M = DEFAULT_SITE_ELEVATION_M

function createSampleRoofAt(center: LatLng): RoofPlane[] {
  const cosLat = Math.cos(center.lat * DEG_TO_RAD)
  const mLat = 1 / METERS_PER_DEG_LAT
  const mLng = 1 / (METERS_PER_DEG_LAT * cosLat)

  // Realistic single-family L-shaped residential roof (Main South Gable + Joined West Wing)
  return [
    {
      id: `sample-south-${Date.now()}`,
      name: 'Main South Plane',
      points: [
        { lat: center.lat - 2.6 * mLat, lng: center.lng - 5.8 * mLng },
        { lat: center.lat - 2.6 * mLat, lng: center.lng + 5.8 * mLng },
        { lat: center.lat + 2.6 * mLat, lng: center.lng + 5.8 * mLng },
        { lat: center.lat + 2.6 * mLat, lng: center.lng - 5.8 * mLng },
      ],
      tiltDeg: DEFAULT_ROOF_TILT_DEG,
      azimuthDeg: 180,
      setbackM: DEFAULT_ROOF_SETBACK_M,
      shade: { overallPct: 5, morningEastPct: 5, middaySouthPct: 0, afternoonWestPct: 10 },
      color: ROOF_PLANE_COLORS[0],
      enabled: true,
    },
    {
      id: `sample-west-${Date.now() + 1}`,
      name: 'West Wing',
      points: [
        { lat: center.lat - 3.6 * mLat, lng: center.lng - 10.6 * mLng },
        { lat: center.lat + 3.6 * mLat, lng: center.lng - 10.6 * mLng },
        { lat: center.lat + 3.6 * mLat, lng: center.lng - 5.8 * mLng },
        { lat: center.lat - 3.6 * mLat, lng: center.lng - 5.8 * mLng },
      ],
      tiltDeg: 22.0,
      azimuthDeg: 270,
      setbackM: DEFAULT_ROOF_SETBACK_M,
      shade: { overallPct: 5, morningEastPct: 0, middaySouthPct: 0, afternoonWestPct: 15 },
      color: ROOF_PLANE_COLORS[1],
      enabled: true,
    },
  ]
}

export const App: React.FC = () => {
  const initialCacheEnabledRef = useRef<boolean>(loadCachePreference())
  const [cacheAcrossSessions, setCacheAcrossSessions] = useState<boolean>(
    initialCacheEnabledRef.current,
  )
  const initialSessionRef = useRef(
    initialCacheEnabledRef.current ? loadSessionFromLocalStorage() : null,
  )
  const saved = initialSessionRef.current

  const [activeStepId, setActiveStepId] = useState<string>(STEPS[0].id)

  // Utility catalog
  const [providers, setProviders] = useState<UtilityProvider[]>(() => loadUtilityProviders())
  const [activeProviderId, setActiveProviderId] = useState<string>(() => {
    if (saved?.activeProviderId && providers.some((p) => p.id === saved.activeProviderId)) {
      return saved.activeProviderId
    }
    const initLoc = saved?.location ?? INITIAL_CENTER
    const initLabel = saved?.addressLabel ?? INITIAL_ADDRESS_LABEL
    return (
      findNearestUtilityProvider(initLoc, providers, initLabel)?.id ??
      providers[0]?.id ??
      'custom-generic'
    )
  })
  const [userManuallyPickedProvider, setUserManuallyPickedProvider] = useState<boolean>(
    () => saved?.userManuallyPickedProvider ?? false,
  )
  const [gridConnectionMode, setGridConnectionMode] = useState<GridConnectionMode>(
    () => saved?.gridConnectionMode ?? 'grid-tied',
  )

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === activeProviderId) ?? providers[0],
    [providers, activeProviderId],
  )

  const [currentRatePlanId, setCurrentRatePlanId] = useState<string>(() => {
    if (
      saved?.currentRatePlanId &&
      activeProvider.ratePlans.some((p) => p.id === saved.currentRatePlanId)
    ) {
      return saved.currentRatePlanId
    }
    return (
      activeProvider.ratePlans.find((p) => p.isDefault)?.id ??
      activeProvider.ratePlans[0]?.id ??
      ''
    )
  })

  useEffect(() => {
    if (!activeProvider.ratePlans.some((p) => p.id === currentRatePlanId)) {
      setCurrentRatePlanId(
        activeProvider.ratePlans.find((p) => p.isDefault)?.id ?? activeProvider.ratePlans[0].id,
      )
    }
  }, [activeProvider, currentRatePlanId])

  // Property location & elevation
  const [location, setLocation] = useState<LatLng>(() => saved?.location ?? INITIAL_CENTER)
  const [addressLabel, setAddressLabel] = useState<string>(
    () => saved?.addressLabel ?? INITIAL_ADDRESS_LABEL,
  )
  const [elevationM, setElevationM] = useState<number>(
    () => saved?.elevationM ?? INITIAL_ELEVATION_M,
  )

  const suggestedProvider = useMemo(
    () => findNearestUtilityProvider(location, providers, addressLabel),
    [location, providers, addressLabel],
  )

  // Monthly climate (cloud cover & temp) fetched via Open-Meteo for property coordinates,
  // with optional persisted custom cloud overrides from Step 04
  const [fetchedClimate, setFetchedClimate] = useState<MonthlyClimateData[]>(() =>
    GENERAL_CLIMATE_DEFAULTS.map((c) => ({ ...c })),
  )
  const [siteWeather, setSiteWeather] = useState<SiteWeatherProfile | undefined>(undefined)
  const [customClimate, setCustomClimate] = useState<MonthlyClimateData[] | null>(
    () => saved?.customClimate ?? null,
  )
  const climate = customClimate ?? fetchedClimate
  const [climateLoading, setClimateLoading] = useState<boolean>(false)

  useEffect(() => {
    let cancelled = false
    setClimateLoading(true)
    // Clear previous location's 8,760-hr weather/timezone immediately so it never mixes with new coordinates
    setSiteWeather(undefined)
    fetchMonthlyClimateForLocation(location.lat, location.lng).then((res) => {
      if (cancelled) return
      setFetchedClimate(res.climate)
      setSiteWeather(res.siteWeather)
      if (typeof res.elevationM === 'number' && res.elevationM > 0) {
        setElevationM(res.elevationM)
      }
      setClimateLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [location.lat, location.lng])

  // Step 1: Household Load Questionnaire + Optional Client-Side Green Button / Interval Telemetry
  const [householdProfile, setHouseholdProfile] = useState<HouseholdProfile>(() => ({
    ...DEFAULT_HOUSEHOLD_PROFILE,
    ...(saved?.householdProfile ?? {}),
  }))
  const [importedLoad, setImportedLoad] = useState<ImportedLoadTelemetry | null>(
    () => saved?.importedLoad ?? null,
  )

  // Step 2: Roof Planes
  const [planes, setPlanes] = useState<RoofPlane[]>(
    () => saved?.planes ?? createSampleRoofAt(INITIAL_CENTER),
  )
  const [selectedPlaneId, setSelectedPlaneId] = useState<string | null>(() => planes[0]?.id ?? null)

  // Step 4: Monthly kWh Usage — authoritative merge of imported telemetry, Step 01 profile,
  // and optional manual monthly overrides (full-year when no import, per-month for partial import).
  const [customMonthlyUsageKwh, setCustomMonthlyUsageKwh] = useState<number[] | null>(() =>
    saved?.usageCustomized ? saved.monthlyUsageKwh : null,
  )
  const [customMonthlyOverridesByMonth, setCustomMonthlyOverridesByMonth] = useState<
    Array<number | null> | null
  >(() => saved?.customMonthlyOverridesByMonth ?? null)

  const resolvedLoadData = useMemo(
    () =>
      resolveEffectiveLoadData({
        householdProfile,
        climate,
        importedLoad,
        customMonthlyUsageKwh,
        customMonthlyOverridesByMonth,
      }),
    [householdProfile, climate, importedLoad, customMonthlyUsageKwh, customMonthlyOverridesByMonth],
  )
  const derivedUsageBreakdown = resolvedLoadData.derivedBreakdown
  const monthlyUsageKwh = resolvedLoadData.monthlyUsageKwh

  // Step 5: Editable Solar Panel & Home Battery Specs
  const [panelSpec, setPanelSpec] = useState<SolarPanelSpec>(() => ({
    ...SOLAR_PANEL_PRESETS[0],
    ...(saved?.panelSpec ?? {}),
  }))
  const [batterySpec, setBatterySpec] = useState<BatterySpec>(() => ({
    ...BATTERY_CATALOG[0],
    ...(saved?.batterySpec ?? {}),
  }))
  const [taxCreditPct, setTaxCreditPct] = useState<number>(
    () => saved?.taxCreditPct ?? DEFAULT_TAX_CREDIT_PCT,
  )
  const [solarFlatRebateUsd, setSolarFlatRebateUsd] = useState<number>(
    () => saved?.solarFlatRebateUsd ?? 0,
  )
  const [batteryFlatRebateUsd, setBatteryFlatRebateUsd] = useState<number>(
    () => saved?.batteryFlatRebateUsd ?? 0,
  )
  const [annualBatteryVppCreditUsd, setAnnualBatteryVppCreditUsd] = useState<number>(
    () => saved?.annualBatteryVppCreditUsd ?? 0,
  )
  const [utilityEscalationPct, setUtilityEscalationPct] = useState<number>(
    () => saved?.utilityEscalationPct ?? DEFAULT_UTILITY_ESCALATION_PCT,
  )
  const [financingOptions, setFinancingOptions] = useState<FinancingOptions>(() => ({
    ...DEFAULT_FINANCING_OPTIONS,
    ...(saved?.financingOptions ?? {}),
  }))

  // Step 6: Interactive Overrides
  const [overridePanelCount, setOverridePanelCount] = useState<number | null>(
    () => saved?.overridePanelCount ?? null,
  )
  const [overrideBatteryUnits, setOverrideBatteryUnits] = useState<number | null>(
    () => saved?.overrideBatteryUnits ?? null,
  )
  const [overrideRatePlanId, setOverrideRatePlanId] = useState<string | null>(
    () => saved?.overrideRatePlanId ?? null,
  )

  useEffect(() => {
    if (
      overrideRatePlanId !== null &&
      !activeProvider.ratePlans.some((p) => p.id === overrideRatePlanId)
    ) {
      setOverrideRatePlanId(null)
    }
  }, [activeProvider, overrideRatePlanId])

  useEffect(() => {
    if (selectedPlaneId !== null && !planes.some((p) => p.id === selectedPlaneId)) {
      setSelectedPlaneId(planes[0]?.id ?? null)
    }
  }, [planes, selectedPlaneId])

  const [showRateManager, setShowRateManager] = useState<boolean>(false)
  const [showEvManager, setShowEvManager] = useState<boolean>(false)
  const [showTipJar, setShowTipJar] = useState<boolean>(false)
  const [confirmResetLocation, setConfirmResetLocation] = useState<'top' | 'bottom' | null>(null)

  useEffect(() => {
    if (!showTipJar) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) setShowTipJar(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showTipJar])
  const [sessionStatusMsg, setSessionStatusMsg] = useState<{
    kind: 'ok' | 'error'
    text: string
  } | null>(null)
  const importFileInputRef = useRef<HTMLInputElement | null>(null)

  const handleToggleCacheAcrossSessions = useCallback((nextEnabled: boolean) => {
    setCacheAcrossSessions(nextEnabled)
    saveCachePreference(nextEnabled)
    if (!nextEnabled) {
      clearSessionFromLocalStorage()
      setSessionStatusMsg({
        kind: 'ok',
        text: 'Session caching disabled and local browser cache cleared.',
      })
    } else {
      setSessionStatusMsg({
        kind: 'ok',
        text: 'Session caching enabled — inputs will auto-save locally in your browser.',
      })
    }
  }, [])

  // Auto-save current session locally in the browser when caching is enabled (debounced, 100% client-side)
  useEffect(() => {
    if (!cacheAcrossSessions) return
    const timer = window.setTimeout(() => {
      saveSessionToLocalStorage({
        location,
        addressLabel,
        elevationM,
        planes,
        activeProviderId,
        userManuallyPickedProvider,
        currentRatePlanId,
        gridConnectionMode,
        householdProfile,
        importedLoad,
        monthlyUsageKwh,
        usageCustomized: customMonthlyUsageKwh !== null,
        customMonthlyOverridesByMonth,
        customClimate,
        panelSpec,
        batterySpec,
        taxCreditPct,
        solarFlatRebateUsd,
        batteryFlatRebateUsd,
        annualBatteryVppCreditUsd,
        utilityEscalationPct,
        financingOptions,
        overridePanelCount,
        overrideBatteryUnits,
        overrideRatePlanId,
      })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [
    cacheAcrossSessions,
    location,
    addressLabel,
    elevationM,
    planes,
    activeProviderId,
    userManuallyPickedProvider,
    currentRatePlanId,
    gridConnectionMode,
    householdProfile,
    importedLoad,
    monthlyUsageKwh,
    customMonthlyUsageKwh,
    customMonthlyOverridesByMonth,
    customClimate,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
    annualBatteryVppCreditUsd,
    utilityEscalationPct,
    financingOptions,
    overridePanelCount,
    overrideBatteryUnits,
    overrideRatePlanId,
  ])

  const hasRoofPlanes = planes.length > 0

  useEffect(() => {
    if (!hasRoofPlanes && activeStepId !== 'step-household' && activeStepId !== 'step-roof') {
      setActiveStepId('step-roof')
    }
  }, [hasRoofPlanes, activeStepId])

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)
        if (visible[0]?.target.id) {
          setActiveStepId(visible[0].target.id)
        }
      },
      { rootMargin: '-18% 0px -55% 0px', threshold: [0.1, 0.35, 0.6] },
    )

    for (const step of STEPS) {
      const el = document.getElementById(step.id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [hasRoofPlanes])

  const snapToSection = useCallback((sectionId: string) => {
    const el = document.getElementById(sectionId)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      setActiveStepId(sectionId)
    }
  }, [])

  // Defer heavy simulation inputs so sliders, checkboxes, and text inputs commit on frame 1 (<1 ms)
  // while React computes 8,760-hour roof physics & 365-day recommendations concurrently without input lag.
  const deferredPlanes = useDeferredValue(planes)
  const deferredPanelSpec = useDeferredValue(panelSpec)
  const deferredBatterySpec = useDeferredValue(batterySpec)
  const deferredClimate = useDeferredValue(climate)
  const deferredHouseholdProfile = useDeferredValue(householdProfile)
  const deferredImportedLoad = useDeferredValue(importedLoad)
  const deferredMonthlyUsageKwh = useDeferredValue(monthlyUsageKwh)
  const deferredTaxCreditPct = useDeferredValue(taxCreditPct)
  const deferredSolarFlatRebateUsd = useDeferredValue(solarFlatRebateUsd)
  const deferredBatteryFlatRebateUsd = useDeferredValue(batteryFlatRebateUsd)
  const deferredAnnualBatteryVppCreditUsd = useDeferredValue(annualBatteryVppCreditUsd)
  const deferredUtilityEscalationPct = useDeferredValue(utilityEscalationPct)
  const deferredGridConnectionMode = useDeferredValue(gridConnectionMode)
  const deferredOverridePanelCount = useDeferredValue(overridePanelCount)
  const deferredOverrideBatteryUnits = useDeferredValue(overrideBatteryUnits)
  const deferredOverrideRatePlanId = useDeferredValue(overrideRatePlanId)

  const rankedPlanes = useMemo(
    () =>
      analyzeRoofPlanes({
        planes: deferredPlanes,
        latitudeDeg: location.lat,
        longitudeDeg: location.lng,
        elevationM,
        panelSpec: deferredPanelSpec,
        climate: deferredClimate,
        inverterEfficiency: deferredBatterySpec.inverterEfficiency,
        siteWeather,
      }),
    [
      deferredPlanes,
      location.lat,
      location.lng,
      elevationM,
      deferredPanelSpec,
      deferredClimate,
      deferredBatterySpec.inverterEfficiency,
      siteWeather,
    ],
  )

  const recommendation = useMemo(
    () =>
      computeSystemRecommendation({
        provider: activeProvider,
        currentRatePlanId,
        rankedPlanes,
        panelSpec: deferredPanelSpec,
        batterySpec: deferredBatterySpec,
        householdProfile: deferredHouseholdProfile,
        monthlyUsageKwh: deferredMonthlyUsageKwh,
        climate: deferredClimate,
        siteWeather,
        importedLoad: deferredImportedLoad,
        taxCreditPct: deferredTaxCreditPct,
        solarFlatRebateUsd: deferredSolarFlatRebateUsd,
        batteryFlatRebateUsd: deferredBatteryFlatRebateUsd,
        annualBatteryVppCreditUsd: deferredAnnualBatteryVppCreditUsd,
        utilityInflationPct: deferredUtilityEscalationPct,
        gridMode: deferredGridConnectionMode,
        overridePanelCount: deferredOverridePanelCount,
        overrideBatteryUnits: deferredOverrideBatteryUnits,
        overrideRatePlanId: deferredOverrideRatePlanId,
      }),
    [
      activeProvider,
      currentRatePlanId,
      rankedPlanes,
      deferredPanelSpec,
      deferredBatterySpec,
      deferredHouseholdProfile,
      deferredMonthlyUsageKwh,
      deferredClimate,
      siteWeather,
      deferredImportedLoad,
      deferredTaxCreditPct,
      deferredSolarFlatRebateUsd,
      deferredBatteryFlatRebateUsd,
      deferredAnnualBatteryVppCreditUsd,
      deferredUtilityEscalationPct,
      deferredGridConnectionMode,
      deferredOverridePanelCount,
      deferredOverrideBatteryUnits,
      deferredOverrideRatePlanId,
    ],
  )

  const handleOpenRateManager = useCallback(() => setShowRateManager(true), [])
  const handleOpenEvManager = useCallback(() => setShowEvManager(true), [])
  const handleResetToDerivedUsage = useCallback(() => setCustomMonthlyUsageKwh(null), [])
  const handleResetPartialOverrides = useCallback(
    () => setCustomMonthlyOverridesByMonth(null),
    [],
  )
  const handleChangeSingleMonthOverride = useCallback((monthIdx: number, kwh: number) => {
    setCustomMonthlyOverridesByMonth((prev) => {
      const next = prev ? [...prev] : new Array<number | null>(12).fill(null)
      next[monthIdx] = Math.max(0, Math.round(kwh))
      return next
    })
  }, [])
  const handleChangeImportedLoad = useCallback((next: ImportedLoadTelemetry | null) => {
    setImportedLoad(next)
    if (next === null) {
      setCustomMonthlyOverridesByMonth(null)
    } else {
      // Clear overrides on months that are now directly measured by imported data
      setCustomMonthlyOverridesByMonth((prev) => {
        if (!prev) return null
        const cleaned = prev.map((v, idx) => (next.measuredMonths[idx] ? null : v))
        return cleaned.some((v) => v !== null) ? cleaned : null
      })
    }
  }, [])
  const handleJumpToStep1 = useCallback(() => snapToSection('step-household'), [snapToSection])
  const handleResetClimate = useCallback(() => setCustomClimate(null), [])
  const handleResetOverrides = useCallback(() => {
    setOverridePanelCount(null)
    setOverrideBatteryUnits(null)
    setOverrideRatePlanId(null)
  }, [])

  const activePanelCountsByPlane = useMemo(() => {
    const map: Record<string, number> = {}
    for (const alloc of recommendation.planeAllocations) {
      map[alloc.planeId] = alloc.panelCount
    }
    return map
  }, [recommendation.planeAllocations])

  const averageDailyKwh = useMemo(
    () => monthlyUsageKwh.reduce((s, v) => s + v, 0) / 365,
    [monthlyUsageKwh],
  )

  const handleChangeLocation = useCallback(
    (nextLoc: LatLng, label: string) => {
      setLocation(nextLoc)
      setAddressLabel(label)
      setCustomClimate(null)
      setPlanes([])
      setSelectedPlaneId(null)
      setOverridePanelCount(null)
      setOverrideBatteryUnits(null)
      setOverrideRatePlanId(null)
      const nextState = extractUsStateCodeFromAddress(label)
      const movedAcrossStates =
        Boolean(nextState) &&
        activeProvider.id !== 'custom-generic' &&
        activeProvider.state !== nextState
      if (!userManuallyPickedProvider || movedAcrossStates) {
        const nearest = findNearestUtilityProvider(nextLoc, providers, label)
        if (nearest) {
          setActiveProviderId(nearest.id)
          if (movedAcrossStates) setUserManuallyPickedProvider(false)
        }
      }
    },
    [providers, userManuallyPickedProvider, activeProvider.id, activeProvider.state],
  )

  const handleSelectProvider = useCallback((id: string) => {
    setActiveProviderId(id)
    setUserManuallyPickedProvider(true)
    setOverrideRatePlanId(null)
  }, [])

  const handleChangeGridMode = useCallback((mode: GridConnectionMode) => {
    setGridConnectionMode(mode)
    setOverridePanelCount(null)
    setOverrideBatteryUnits(null)
    setOverrideRatePlanId(null)
  }, [])

  const handleAddPlane = useCallback((plane: RoofPlane) => {
    setPlanes((prev) => [...prev, plane])
    setOverridePanelCount(null)
  }, [])

  const handleUpdatePlane = useCallback((id: string, patch: Partial<RoofPlane>) => {
    setPlanes((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }, [])

  const handleDeletePlane = useCallback((id: string) => {
    setPlanes((prev) => prev.filter((p) => p.id !== id))
    setOverridePanelCount(null)
  }, [])

  const handlePlaceSampleRoof = useCallback(() => {
    const sample = createSampleRoofAt(location)
    setPlanes(sample)
    setSelectedPlaneId(sample[0].id)
    setOverridePanelCount(null)
    setOverrideBatteryUnits(null)
    setOverrideRatePlanId(null)
  }, [location])

  const handleSaveProviders = useCallback((next: UtilityProvider[]) => {
    if (next.length === 0) return
    setProviders(next)
    saveUtilityProviders(next)
  }, [])

  const handleResetProviders = useCallback(() => {
    const defaults = resetUtilityProviders()
    setProviders(defaults)
    const fallback =
      defaults.find((p) => p.id === activeProviderId) ??
      findNearestUtilityProvider(location, defaults, addressLabel) ??
      defaults[0]
    setActiveProviderId(fallback.id)
    setOverrideRatePlanId(null)
  }, [activeProviderId, location, addressLabel])

  const handleExportSessionJson = useCallback(() => {
    const json = serializeSession({
      location,
      addressLabel,
      elevationM,
      planes,
      activeProviderId,
      userManuallyPickedProvider,
      currentRatePlanId,
      gridConnectionMode,
      householdProfile,
      importedLoad,
      monthlyUsageKwh,
      usageCustomized: customMonthlyUsageKwh !== null,
      customMonthlyOverridesByMonth,
      customClimate,
      panelSpec,
      batterySpec,
      taxCreditPct,
      solarFlatRebateUsd,
      batteryFlatRebateUsd,
      annualBatteryVppCreditUsd,
      utilityEscalationPct,
      financingOptions,
      overridePanelCount,
      overrideBatteryUnits,
      overrideRatePlanId,
    })
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const dateSlug = new Date().toISOString().slice(0, 10)
    const link = document.createElement('a')
    link.href = url
    link.download = `free-the-sun-project-${dateSlug}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    setSessionStatusMsg({ kind: 'ok', text: `Exported project file (${dateSlug}).` })
  }, [
    location,
    addressLabel,
    elevationM,
    planes,
    activeProviderId,
    userManuallyPickedProvider,
    currentRatePlanId,
    gridConnectionMode,
    householdProfile,
    importedLoad,
    monthlyUsageKwh,
    customMonthlyUsageKwh,
    customMonthlyOverridesByMonth,
    customClimate,
    panelSpec,
    batterySpec,
    taxCreditPct,
    solarFlatRebateUsd,
    batteryFlatRebateUsd,
    annualBatteryVppCreditUsd,
    utilityEscalationPct,
    financingOptions,
    overridePanelCount,
    overrideBatteryUnits,
    overrideRatePlanId,
  ])

  const handleImportSessionFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        const parsed = parseSessionJson(String(reader.result ?? ''))
        if (!parsed) {
          setSessionStatusMsg({
            kind: 'error',
            text: 'Could not read project file. Please select a valid Free The Sun JSON export.',
          })
          return
        }
        setLocation(parsed.location)
        setAddressLabel(parsed.addressLabel)
        setElevationM(parsed.elevationM)
        setPlanes(parsed.planes)
        setSelectedPlaneId(parsed.planes[0]?.id ?? null)
        if (providers.some((p) => p.id === parsed.activeProviderId)) {
          setActiveProviderId(parsed.activeProviderId)
        }
        setUserManuallyPickedProvider(parsed.userManuallyPickedProvider)
        setCurrentRatePlanId(parsed.currentRatePlanId)
        setGridConnectionMode(parsed.gridConnectionMode ?? 'grid-tied')
        setHouseholdProfile({ ...DEFAULT_HOUSEHOLD_PROFILE, ...parsed.householdProfile })
        setImportedLoad(parsed.importedLoad ?? null)
        setCustomMonthlyUsageKwh(parsed.usageCustomized ? parsed.monthlyUsageKwh : null)
        setCustomMonthlyOverridesByMonth(parsed.customMonthlyOverridesByMonth ?? null)
        setCustomClimate(parsed.customClimate ?? null)
        setPanelSpec({ ...SOLAR_PANEL_PRESETS[0], ...parsed.panelSpec })
        setBatterySpec({ ...BATTERY_CATALOG[0], ...parsed.batterySpec })
        setTaxCreditPct(parsed.taxCreditPct)
        setSolarFlatRebateUsd(parsed.solarFlatRebateUsd)
        setBatteryFlatRebateUsd(parsed.batteryFlatRebateUsd)
        setAnnualBatteryVppCreditUsd(parsed.annualBatteryVppCreditUsd ?? 0)
        setUtilityEscalationPct(parsed.utilityEscalationPct)
        setFinancingOptions({
          ...DEFAULT_FINANCING_OPTIONS,
          ...(parsed.financingOptions ?? {}),
        })
        setOverridePanelCount(parsed.overridePanelCount)
        setOverrideBatteryUnits(parsed.overrideBatteryUnits)
        setOverrideRatePlanId(parsed.overrideRatePlanId)
        setConfirmResetLocation(null)
        setSessionStatusMsg({
          kind: 'ok',
          text: `Imported "${file.name}" (${parsed.planes.length} roof plane${parsed.planes.length === 1 ? '' : 's'}).`,
        })
      }
      reader.readAsText(file)
      e.target.value = ''
    },
    [providers],
  )

  const handleResetAllInputs = useCallback(() => {
    clearSessionFromLocalStorage()
    const freshSample = createSampleRoofAt(INITIAL_CENTER)
    setLocation(INITIAL_CENTER)
    setAddressLabel(INITIAL_ADDRESS_LABEL)
    setElevationM(INITIAL_ELEVATION_M)
    setPlanes(freshSample)
    setSelectedPlaneId(freshSample[0]?.id ?? null)
    const defaultProvider =
      findNearestUtilityProvider(INITIAL_CENTER, providers, INITIAL_ADDRESS_LABEL) ?? providers[0]
    if (defaultProvider) {
      setActiveProviderId(defaultProvider.id)
      setCurrentRatePlanId(
        defaultProvider.ratePlans.find((p) => p.isDefault)?.id ?? defaultProvider.ratePlans[0].id,
      )
    }
    setUserManuallyPickedProvider(false)
    setGridConnectionMode('grid-tied')
    setHouseholdProfile(DEFAULT_HOUSEHOLD_PROFILE)
    setImportedLoad(null)
    setCustomMonthlyUsageKwh(null)
    setCustomMonthlyOverridesByMonth(null)
    setCustomClimate(null)
    setPanelSpec({ ...SOLAR_PANEL_PRESETS[0] })
    setBatterySpec({ ...BATTERY_CATALOG[0] })
    setTaxCreditPct(DEFAULT_TAX_CREDIT_PCT)
    setSolarFlatRebateUsd(0)
    setBatteryFlatRebateUsd(0)
    setAnnualBatteryVppCreditUsd(0)
    setUtilityEscalationPct(DEFAULT_UTILITY_ESCALATION_PCT)
    setFinancingOptions({ ...DEFAULT_FINANCING_OPTIONS })
    setOverridePanelCount(null)
    setOverrideBatteryUnits(null)
    setOverrideRatePlanId(null)
    setConfirmResetLocation(null)
    setSessionStatusMsg({
      kind: 'ok',
      text: 'All inputs reset to defaults and browser cache cleared.',
    })
  }, [providers])

  const handlePrintSummary = useCallback(() => {
    window.print()
  }, [])

  const currentRatePlan = useMemo(
    () => activeProvider.ratePlans.find((p) => p.id === currentRatePlanId) ?? activeProvider.ratePlans[0],
    [activeProvider.ratePlans, currentRatePlanId],
  )

  const isCustomOverride =
    overridePanelCount !== null || overrideBatteryUnits !== null || overrideRatePlanId !== null

  return (
    <>
    <div className="min-h-screen bg-[#F5F3EE] text-[#171917] print:hidden">
      {/* Sticky Top Navigation Rail */}
      <header className="sticky top-0 z-[1500] border-b border-[#D9D4C9] bg-[#F5F3EE]/95 backdrop-blur-xs">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-13 grid grid-cols-[auto_1fr] md:grid-cols-[1fr_auto_1fr] items-center gap-3">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="flex items-center gap-2 text-left cursor-pointer justify-self-start shrink-0"
          >
            <span className="font-semibold text-base tracking-tight text-[#171917]">
              Free The Sun
            </span>
          </button>

          <nav className="flex items-center justify-center gap-0.5 min-w-0 overflow-x-auto justify-self-end md:justify-self-center">
            {STEPS.map((step, idx) => {
              const active = step.id === activeStepId
              const locked = !hasRoofPlanes && idx >= 2
              return (
                <button
                  key={step.id}
                  type="button"
                  disabled={locked}
                  title={locked ? 'Draw at least one roof plane in Step 02 to unlock' : undefined}
                  onClick={() => {
                    if (!locked) snapToSection(step.id)
                  }}
                  className={`px-1.5 sm:px-2 py-1.5 rounded text-xs transition-colors whitespace-nowrap ${
                    locked
                      ? 'text-[#868B84] opacity-50 cursor-not-allowed'
                      : active
                        ? 'bg-[#171917] text-[#F5F3EE] font-medium cursor-pointer'
                        : 'text-[#5A5F5A] hover:text-[#171917] hover:bg-[#EAE6DD] cursor-pointer'
                  }`}
                >
                  <span className="font-mono-num lg:mr-1 opacity-70">{step.num}</span>
                  <span className="hidden lg:inline">{step.label}</span>
                </button>
              )
            })}
          </nav>

          <div className="hidden md:block" aria-hidden="true" />
        </div>
      </header>

      {/* Clean Masthead */}
      <div className="border-b border-[#D9D4C9] bg-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-12 space-y-4">
          <div className="text-xs font-mono-num uppercase tracking-wider text-[#C45514]">
            Free &amp; Open-Source Solar Modeling Tool
          </div>
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-[#171917] leading-tight">
            Estimate rooftop solar and home battery economics using your actual roof, weather, and utility tariffs.
          </h1>
          <p className="text-sm sm:text-base text-[#5A5F5A] leading-relaxed max-w-2xl">
            <strong>100% free, open source, and private by design:</strong> Free The Sun runs
            entirely inside your browser with <strong>zero tracking, no accounts, and no lead-gen forms</strong>.
            Model astronomical sun angles, local historical weather, physical panel layouts, and
            rate-accurate battery economics in six transparent steps.
          </p>

          <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] font-medium text-[#171917]">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F5F3EE] border border-[#D9D4C9]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#1F6E4A]" />
              100% Free &amp; Open Source
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F5F3EE] border border-[#D9D4C9]">
              <Lock className="w-3.5 h-3.5 text-[#1D5B79]" />
              Zero Tracking · Runs Locally in Your Browser
            </span>
            {SOURCE_REPO_URL && (
              <a
                href={SOURCE_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F5F3EE] border border-[#D9D4C9] text-[#5A5F5A] hover:text-[#171917] hover:border-[#171917] transition-colors"
              >
                View Source
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => snapToSection('step-household')}
              className="px-4 py-2.5 rounded bg-[#C45514] text-white text-xs font-semibold tracking-wide hover:bg-[#A8470F] transition-colors cursor-pointer"
            >
              Start Step 01: Daily Usage Habits ↓
            </button>
            <button
              type="button"
              onClick={() => setShowTipJar(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded border border-[#D9D4C9] bg-[#F5F3EE] hover:bg-[#EAE6DD] text-xs font-medium text-[#171917] transition-colors cursor-pointer"
            >
              <Coffee className="w-3.5 h-3.5 text-[#C45514]" />
              Leave a Tip
            </button>
          </div>
        </div>
      </div>

      {/* Serial, One-Step-At-A-Time Scroll Sections */}
      <main>
        {/* TOP PROJECT & SESSION CONTROLS (BEFORE STEP 01) */}
        <section
          id="project-setup"
          className="border-b border-[#D9D4C9] bg-[#FAF9F6] py-6 sm:py-8"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6">
            <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-mono-num uppercase tracking-wider text-[#C45514]">
                    Project &amp; Session
                  </div>
                  <h2 className="text-base font-semibold text-[#171917] tracking-tight mt-0.5">
                    Start Fresh, Resume, or Import a Saved Project
                  </h2>
                  <p className="text-xs text-[#5A5F5A] mt-0.5 leading-relaxed">
                    Everything stays 100% inside your browser. Import a previous JSON project file,
                    reset inputs back to defaults, or choose whether to cache details across visits.
                  </p>
                </div>

                {/* Cross-Session Cache Toggle Slider */}
                <div className="flex items-center gap-2.5 rounded border border-[#E2DDD2] bg-[#FAF9F6] px-3 py-2 shrink-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cacheAcrossSessions}
                    aria-label="Cache inputs across sessions"
                    onClick={() => handleToggleCacheAcrossSessions(!cacheAcrossSessions)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C45514] ${
                      cacheAcrossSessions ? 'bg-[#1B5E3A]' : 'bg-[#C8C3B8]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                        cacheAcrossSessions ? 'translate-x-4.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <div className="leading-tight">
                    <div className="text-xs font-medium text-[#171917]">
                      Cache inputs across sessions
                    </div>
                    <div className="text-[10px] font-mono-num text-[#5A5F5A]">
                      {cacheAcrossSessions ? 'On · Auto-saved locally' : 'Off · Cleared on refresh'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => importFileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-[#171917] hover:bg-[#2F3437] text-[#F5F3EE] text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import from Project JSON
                </button>

                {confirmResetLocation !== 'top' ? (
                  <button
                    type="button"
                    onClick={() => setConfirmResetLocation('top')}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md border border-[#E5C5C5] bg-[#FDF7F7] hover:border-[#9F2323] text-[#9F2323] text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset All Inputs
                  </button>
                ) : (
                  <div className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-md border border-[#F0C7C7] bg-[#FDF2F2]">
                    <span className="text-xs text-[#9F2323] font-medium">Reset all inputs?</span>
                    <button
                      type="button"
                      onClick={handleResetAllInputs}
                      className="px-2.5 py-1 rounded bg-[#9F2323] hover:bg-[#7F1D1D] text-white text-xs font-semibold cursor-pointer"
                    >
                      Confirm Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmResetLocation(null)}
                      className="px-2.5 py-1 rounded border border-[#D9D4C9] bg-white text-xs text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              {sessionStatusMsg && (
                <div
                  className={`rounded-md px-3 py-2 text-xs border flex items-center justify-between gap-2 ${
                    sessionStatusMsg.kind === 'ok'
                      ? 'bg-[#EEF6F0] border-[#B6D6BF] text-[#1B5E3A]'
                      : 'bg-[#FDF2F2] border-[#F0C7C7] text-[#9F2323]'
                  }`}
                >
                  <span>{sessionStatusMsg.text}</span>
                  <button
                    type="button"
                    onClick={() => setSessionStatusMsg(null)}
                    aria-label="Dismiss status message"
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* STEP 01: HOUSEHOLD QUESTIONNAIRE */}
        <section
          id="step-household"
          className="scroll-mt-13 border-b border-[#D9D4C9] py-12 sm:py-16"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6">
            <div className="mb-6">
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 01 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                Household Daily Usage Habits
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                Enter your home size, HVAC and water-heating unit counts, EVs, and high-draw loads. These inputs drive both your hourly load curve and your weather-adjusted monthly kWh estimate.
              </p>
            </div>

            <HouseholdQuestionnaire
              profile={householdProfile}
              averageDailyKwh={averageDailyKwh}
              winterDailyKwh={(monthlyUsageKwh[0] ?? 900) / 31}
              summerDailyKwh={(monthlyUsageKwh[6] ?? 900) / 31}
              monthlyUsageKwh={monthlyUsageKwh}
              batteryModuleKwh={batterySpec.usableCapacityKwh}
              climate={climate}
              importedLoad={importedLoad}
              resolvedLoadData={resolvedLoadData}
              onChange={setHouseholdProfile}
              onChangeImportedLoad={handleChangeImportedLoad}
              onOpenEvManager={handleOpenEvManager}
            />

            <StepFooterNav
              nextId="step-roof"
              nextLabel="Continue to 02 · Location & Roof"
              summaryNote={
                resolvedLoadData.isFullYearImported
                  ? `12/12 mo imported · ${Math.round(averageDailyKwh * 365).toLocaleString()} kWh/yr`
                  : resolvedLoadData.isPartialYearImported
                    ? `${resolvedLoadData.measuredMonthCount}/12 mo imported · ~${Math.round(
                        averageDailyKwh * 365,
                      ).toLocaleString()} kWh/yr`
                    : `${householdProfile.homeSizeSqFt.toLocaleString()} ft² · ~${Math.round(
                        averageDailyKwh * 365,
                      ).toLocaleString()} kWh/yr est.`
              }
              onNavigate={snapToSection}
            />
          </div>
        </section>

        {/* STEP 02: PROPERTY LOCATION, ROOF LINES, SLOPE, SHADE & SUN TRACK */}
        <section
          id="step-roof"
          className="scroll-mt-13 border-b border-[#D9D4C9] py-12 sm:py-16 bg-[#FAF9F6]"
        >
          <div className="max-w-5xl mx-auto px-4 sm:px-6 space-y-6">
            <div>
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 02 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                Locate Your Property &amp; Outline Roof Planes
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                Use browser location or search your address, trace each usable roof face, and set slope, facing direction, and shade obstructions. Site elevation:{' '}
                <span className="font-mono-num text-[#171917]">
                  {elevationM} m ({Math.round(elevationM * 3.28084).toLocaleString()} ft)
                </span>
                .
              </p>
            </div>

            <RoofMapStudio
              center={location}
              addressLabel={addressLabel}
              planes={planes}
              analyses={rankedPlanes}
              activePanelCountsByPlane={activePanelCountsByPlane}
              selectedPlaneId={selectedPlaneId}
              onSelectPlane={setSelectedPlaneId}
              onChangeLocation={handleChangeLocation}
              onAddPlane={handleAddPlane}
              onUpdatePlane={handleUpdatePlane}
              onDeletePlane={handleDeletePlane}
              onPlaceSampleRoof={handlePlaceSampleRoof}
            />

            <SunPathVisualizer
              latitudeDeg={location.lat}
              planes={planes}
              analyses={rankedPlanes}
              selectedPlaneId={selectedPlaneId}
            />

            <StepFooterNav
              prevId="step-household"
              prevLabel="Back to 01 · Daily Habits"
              nextId="step-utility"
              nextLabel="Continue to 03 · Electric Utility"
              nextDisabled={!hasRoofPlanes}
              nextDisabledReason="Draw at least one roof plane on the map above to continue"
              summaryNote={
                hasRoofPlanes
                  ? `${planes.length} roof plane${planes.length === 1 ? '' : 's'} · ${rankedPlanes.reduce((s, p) => s + p.maxPanels, 0)} max panel fit`
                  : 'No roof planes drawn yet'
              }
              onNavigate={snapToSection}
            />
          </div>
        </section>

        {!hasRoofPlanes ? (
          <section className="py-12 sm:py-16 bg-[#F5F3EE]">
            <div className="max-w-3xl mx-auto px-4 sm:px-6">
              <div className="bg-white border border-[#D9D4C9] rounded-md p-6 text-center space-y-3">
                <div className="text-xs font-mono-num uppercase tracking-wider text-[#C45514]">
                  Steps 03 – 06 Locked
                </div>
                <h3 className="text-lg font-semibold text-[#171917] tracking-tight">
                  Outline at least one roof plane to continue
                </h3>
                <p className="text-xs text-[#5A5F5A] max-w-lg mx-auto leading-relaxed">
                  Use the <strong>Draw Roof Plane</strong> tool on the satellite map in Step 02 to
                  trace one or more roof faces at your selected location. Once a roof plane is drawn,
                  Steps 03–06 (utility tariffs, monthly usage, equipment, and full sizing simulation)
                  will unlock automatically.
                </p>
                <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => snapToSection('step-roof')}
                    className="px-4 py-2 rounded bg-[#C45514] hover:bg-[#A8470F] text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Return to Roof Map ↑
                  </button>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <>
        {/* STEP 03: ELECTRIC UTILITY & RATE PLANS */}
        <section
          id="step-utility"
          className="scroll-mt-13 border-b border-[#D9D4C9] py-12 sm:py-16"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6">
            <div className="mb-6">
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 03 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                Electric Utility &amp; Rate Structure
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                Search for your electrical service provider and select your current plan. All rate structures offered by your utility are evaluated automatically.
              </p>
            </div>

            <UtilitySection
              providers={providers}
              activeProvider={activeProvider}
              suggestedProviderId={suggestedProvider?.id ?? null}
              currentRatePlanId={currentRatePlanId}
              gridMode={gridConnectionMode}
              onChangeGridMode={handleChangeGridMode}
              onSelectProvider={handleSelectProvider}
              onSelectCurrentRatePlan={setCurrentRatePlanId}
              onOpenRateManager={handleOpenRateManager}
            />

            <StepFooterNav
              prevId="step-roof"
              prevLabel="Back to 02 · Location & Roof"
              nextId="step-usage"
              nextLabel="Continue to 04 · Monthly Usage"
              summaryNote={
                gridConnectionMode === 'off-grid'
                  ? 'Standalone Off-Grid (No Utility)'
                  : gridConnectionMode === 'net-billing'
                    ? `${activeProvider.shortName} · Net Billing (NEM 3.0)`
                    : gridConnectionMode === 'zero-export'
                      ? `${activeProvider.shortName} · Zero-Export`
                      : `${activeProvider.shortName} · ${activeProvider.ratePlans.length} plan${activeProvider.ratePlans.length === 1 ? '' : 's'}`
              }
              onNavigate={snapToSection}
            />
          </div>
        </section>

        {/* STEP 04: MONTHLY ENERGY USAGE & LOCAL CLOUD COVER */}
        <section
          id="step-usage"
          className="scroll-mt-13 border-b border-[#D9D4C9] py-12 sm:py-16 bg-[#FAF9F6]"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6">
            <div className="mb-6">
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 04 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                Monthly Energy Usage &amp; Local Weather
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                Review the monthly consumption estimate derived from your Step 01 household profile and local temperatures, or type in exact numbers from your utility bills.
              </p>
            </div>

            <MonthlyUsageSection
              monthlyUsageKwh={monthlyUsageKwh}
              derivedBreakdown={derivedUsageBreakdown}
              isUsageCustomized={customMonthlyUsageKwh !== null}
              importedLoad={importedLoad}
              monthlySourceByMonth={resolvedLoadData.monthlySourceByMonth}
              extrapolationScale={resolvedLoadData.extrapolationScale}
              isFullYearImported={resolvedLoadData.isFullYearImported}
              isPartialYearImported={resolvedLoadData.isPartialYearImported}
              hasPartialManualOverrides={customMonthlyOverridesByMonth !== null}
              climate={climate}
              siteWeather={siteWeather}
              climateLoading={climateLoading}
              isClimateCustomized={customClimate !== null}
              onChangeMonthlyUsage={setCustomMonthlyUsageKwh}
              onChangeSingleMonthOverride={handleChangeSingleMonthOverride}
              onResetToDerivedUsage={handleResetToDerivedUsage}
              onResetPartialOverrides={handleResetPartialOverrides}
              onJumpToStep1={handleJumpToStep1}
              onChangeClimate={setCustomClimate}
              onResetClimate={handleResetClimate}
            />

            <StepFooterNav
              prevId="step-utility"
              prevLabel="Back to 03 · Electric Utility"
              nextId="step-equipment"
              nextLabel="Continue to 05 · Equipment"
              summaryNote={`${monthlyUsageKwh.reduce((s, v) => s + v, 0).toLocaleString()} kWh/yr total`}
              onNavigate={snapToSection}
            />
          </div>
        </section>

        {/* STEP 05: SOLAR PANEL & BATTERY HARDWARE SPECS */}
        <section
          id="step-equipment"
          className="scroll-mt-13 border-b border-[#D9D4C9] py-12 sm:py-16"
        >
          <div className="max-w-4xl mx-auto px-4 sm:px-6">
            <div className="mb-6">
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 05 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                Solar Panel &amp; Battery Specifications
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                Configure panel wattage, physical module dimensions, cost assumptions, and customize the home battery storage parameters if needed.
              </p>
            </div>

            <EquipmentSection
              panelSpec={panelSpec}
              batterySpec={batterySpec}
              gridMode={gridConnectionMode}
              taxCreditPct={taxCreditPct}
              solarFlatRebateUsd={solarFlatRebateUsd}
              batteryFlatRebateUsd={batteryFlatRebateUsd}
              annualBatteryVppCreditUsd={annualBatteryVppCreditUsd}
              onChangePanelSpec={setPanelSpec}
              onChangeBatterySpec={setBatterySpec}
              onChangeTaxCreditPct={setTaxCreditPct}
              onChangeSolarFlatRebateUsd={setSolarFlatRebateUsd}
              onChangeBatteryFlatRebateUsd={setBatteryFlatRebateUsd}
              onChangeAnnualBatteryVppCreditUsd={setAnnualBatteryVppCreditUsd}
            />

            <StepFooterNav
              prevId="step-usage"
              prevLabel="Back to 04 · Monthly Usage"
              nextId="step-results"
              nextLabel="View 06 · Sizing & Simulation"
              summaryNote={`${panelSpec.wattageW}W panel · ${batterySpec.usableCapacityKwh} kWh battery module`}
              onNavigate={snapToSection}
            />
          </div>
        </section>

        {/* STEP 06: RECOMMENDATION, SIMULATED DAY & COST IMPACT */}
        <section id="step-results" className="scroll-mt-13 py-12 sm:py-16 bg-[#FAF9F6]">
          <div className="max-w-5xl mx-auto px-4 sm:px-6">
            <div className="mb-6">
              <div className="text-xs font-mono-num text-[#C45514] uppercase tracking-wider">
                Step 06 of 06
              </div>
              <h2 className="text-2xl font-semibold text-[#171917] tracking-tight mt-1">
                System Sizing, Simulated Day &amp; Rate Plan Impact
              </h2>
              <p className="text-sm text-[#5A5F5A] mt-1">
                {gridConnectionMode === 'off-grid' ? (
                  <>
                    Standalone Off-Grid solar &amp; battery sizing, winter storm autonomy, and backup generator analysis.
                  </>
                ) : gridConnectionMode === 'zero-export' ? (
                  <>
                    Zero-Export solar &amp; battery sizing, curtailment impact, and TOU rate plan comparison for{' '}
                    <strong className="text-[#171917]">{activeProvider.name}</strong>.
                  </>
                ) : gridConnectionMode === 'net-billing' ||
                  currentRatePlan?.netMetering.mode === 'avoided-cost-instant' ? (
                  <>
                    Net Billing (instant avoided-cost export / NEM 3.0) solar &amp; battery sizing and rate plan comparison for{' '}
                    <strong className="text-[#171917]">{activeProvider.name}</strong>.
                  </>
                ) : (
                  <>
                    Solar-Only and Solar + Battery sizing, daily dispatch simulation, and rate plan comparison for{' '}
                    <strong className="text-[#171917]">{activeProvider.name}</strong>.
                  </>
                )}
              </p>
            </div>

            <RecommendationDashboard
              recommendation={recommendation}
              ratePlans={activeProvider.ratePlans}
              rankedPlanes={rankedPlanes}
              panelSpec={deferredPanelSpec}
              batterySpec={deferredBatterySpec}
              householdProfile={deferredHouseholdProfile}
              monthlyUsageKwh={deferredMonthlyUsageKwh}
              climate={deferredClimate}
              importedLoad={deferredImportedLoad}
              gridMode={deferredGridConnectionMode}
              onChangeGridMode={handleChangeGridMode}
              taxCreditPct={deferredTaxCreditPct}
              solarFlatRebateUsd={deferredSolarFlatRebateUsd}
              batteryFlatRebateUsd={deferredBatteryFlatRebateUsd}
              annualBatteryVppCreditUsd={deferredAnnualBatteryVppCreditUsd}
              utilityEscalationPct={deferredUtilityEscalationPct}
              onChangeUtilityEscalationPct={setUtilityEscalationPct}
              financingOptions={financingOptions}
              onChangeFinancingOptions={setFinancingOptions}
              onPrintSummary={handlePrintSummary}
              isCustomOverride={isCustomOverride}
              onOverridePanels={setOverridePanelCount}
              onOverrideBatteries={setOverrideBatteryUnits}
              onOverrideRatePlan={setOverrideRatePlanId}
              onResetOverrides={handleResetOverrides}
            />

            <StepFooterNav
              prevId="step-equipment"
              prevLabel="Back to 05 · Equipment"
              summaryNote="All calculations run locally in your browser"
              onNavigate={snapToSection}
            />
          </div>
        </section>
          </>
        )}

        {/* END SECTION: SAVE, EXPORT, PDF REPORT & SESSION CACHE */}
        <section className="border-t border-[#D9D4C9] bg-white py-10 sm:py-12">
          <div className="max-w-5xl mx-auto px-4 sm:px-6">
            <div className="bg-[#FAF9F6] border border-[#D9D4C9] rounded-md p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-mono-num uppercase tracking-wider text-[#C45514]">
                    Project &amp; Reports
                  </div>
                  <h3 className="text-lg font-semibold text-[#171917] tracking-tight mt-0.5">
                    Save, Export, or Print Your Assessment
                  </h3>
                  <p className="text-xs text-[#5A5F5A] mt-1 max-w-2xl leading-relaxed">
                    Generate a clean PDF report to compare against solar installer quotes, or export
                    your complete roof layout, equipment specs, and tariff settings as a reusable
                    JSON project file.
                  </p>
                </div>

                {/* Cross-Session Cache Toggle Slider (synced with top Project section) */}
                <div className="flex items-center gap-2.5 rounded border border-[#E2DDD2] bg-white px-3 py-2 shrink-0">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cacheAcrossSessions}
                    aria-label="Cache inputs across sessions"
                    onClick={() => handleToggleCacheAcrossSessions(!cacheAcrossSessions)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C45514] ${
                      cacheAcrossSessions ? 'bg-[#1B5E3A]' : 'bg-[#C8C3B8]'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
                        cacheAcrossSessions ? 'translate-x-4.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <div className="leading-tight">
                    <div className="text-xs font-medium text-[#171917]">
                      Cache inputs across sessions
                    </div>
                    <div className="text-[10px] font-mono-num text-[#5A5F5A]">
                      {cacheAcrossSessions ? 'On · Auto-saved locally' : 'Off · Cleared on refresh'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  disabled={!hasRoofPlanes}
                  title={!hasRoofPlanes ? 'Draw at least one roof plane in Step 02 first' : undefined}
                  onClick={handlePrintSummary}
                  className={`inline-flex items-center justify-center gap-2 px-4 py-3 rounded-md text-xs font-semibold transition-colors ${
                    hasRoofPlanes
                      ? 'bg-[#C45514] hover:bg-[#A8470F] text-white cursor-pointer'
                      : 'bg-[#D9D4C9] text-[#5A5F5A] cursor-not-allowed'
                  }`}
                >
                  <Printer className="w-4 h-4" />
                  Generate PDF Report
                </button>

                <button
                  type="button"
                  onClick={handleExportSessionJson}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-md bg-[#171917] hover:bg-[#2F3437] text-[#F5F3EE] text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Export to Project JSON
                </button>

                {confirmResetLocation !== 'bottom' ? (
                  <button
                    type="button"
                    onClick={() => setConfirmResetLocation('bottom')}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-md border border-[#E5C5C5] bg-white hover:border-[#9F2323] text-[#9F2323] text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Reset All Inputs
                  </button>
                ) : (
                  <div className="flex items-center justify-center gap-2 px-3 py-2 rounded-md border border-[#F0C7C7] bg-[#FDF2F2]">
                    <span className="text-xs text-[#9F2323] font-medium">Reset all?</span>
                    <button
                      type="button"
                      onClick={handleResetAllInputs}
                      className="px-2.5 py-1 rounded bg-[#9F2323] hover:bg-[#7F1D1D] text-white text-xs font-semibold cursor-pointer"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmResetLocation(null)}
                      className="px-2.5 py-1 rounded border border-[#D9D4C9] bg-white text-xs text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>

              {sessionStatusMsg && (
                <div
                  className={`rounded-md px-3 py-2 text-xs border flex items-center justify-between gap-2 ${
                    sessionStatusMsg.kind === 'ok'
                      ? 'bg-[#EEF6F0] border-[#B6D6BF] text-[#1B5E3A]'
                      : 'bg-[#FDF2F2] border-[#F0C7C7] text-[#9F2323]'
                  }`}
                >
                  <span>{sessionStatusMsg.text}</span>
                  <button
                    type="button"
                    onClick={() => setSessionStatusMsg(null)}
                    aria-label="Dismiss status message"
                    className="opacity-70 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="pt-3 border-t border-[#E6E2D8] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[#5A5F5A]">
                  <span>
                    100% client-side: exported files and PDFs are generated directly in your browser.
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono-num">
                    {cacheAcrossSessions ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#1B5E3A]" />
                        Local browser cache active
                      </>
                    ) : (
                      'Local browser cache off'
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#C8C3B8] bg-white hover:border-[#171917] text-[#171917] text-xs font-medium transition-colors cursor-pointer shrink-0"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  Back to Top
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <input
        ref={importFileInputRef}
        type="file"
        accept=".json,application/json"
        onChange={handleImportSessionFile}
        className="hidden"
      />

      {/* Engineering Footer */}
      <footer className="border-t border-[#D9D4C9] bg-[#F5F3EE] py-8 px-4 sm:px-6">
        <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#5A5F5A]">
          <div className="max-w-2xl space-y-2 leading-relaxed">
            <p>
              <strong>Free The Sun</strong> ({APP_VERSION}) is a free, open-source engineering
              estimator that runs entirely in your browser with zero tracking. Solar output is
              computed using Spencer astronomical sun positions with exact site timezone &amp; DST
              alignment, 3D plane-of-array incidence, 8,760-hour Open-Meteo historical irradiance
              (DNI/DHI), tilt-dependent snow shedding, directional shade, and wind-cooled Faiman
              cell temperature derating. Panel layouts and savings projections are preliminary
              estimates—verify final design, tariffs, structural capacity, and interconnection terms
              with a licensed solar installer and your utility.
            </p>
            <p className="text-[11px] text-[#6E736D]">
              © {COPYRIGHT_YEAR} {COPYRIGHT_HOLDER} · Licensed under{' '}
              <a
                href="https://www.gnu.org/licenses/agpl-3.0.en.html"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-[#171917]"
              >
                {APP_LICENSE_SHORT}
              </a>{' '}
              (with Section 7 attribution notice; provided &ldquo;as is&rdquo; with no warranty).
              {SOURCE_REPO_URL && (
                <>
                  {' '}
                  <a
                    href={SOURCE_REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-[#171917]"
                  >
                    Source &amp; License
                  </a>
                  .
                </>
              )}
            </p>
          </div>
          <div className="flex flex-col items-start sm:items-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowTipJar(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-[#D9D4C9] bg-white hover:bg-[#FCF5F0] hover:border-[#C45514] text-[#C45514] text-xs font-medium transition-colors cursor-pointer"
            >
              <Coffee className="w-3.5 h-3.5" />
              Support the Author (Tip Jar)
            </button>
            <span className="font-mono-num text-[11px]">
              Free · Open Source · Browser-only · Zero tracking
            </span>
          </div>
        </div>
      </footer>

      {showRateManager && (
        <RatePlanManagerModal
          providers={providers}
          activeProviderId={activeProvider.id}
          onSaveProviders={handleSaveProviders}
          onResetDefaults={handleResetProviders}
          onClose={() => setShowRateManager(false)}
        />
      )}

      {showEvManager && (
        <EvManagerModal
          vehicles={getEffectiveEvVehicles(householdProfile)}
          climate={climate}
          onSave={(nextVehicles) =>
            setHouseholdProfile((prev) => ({
              ...prev,
              evVehicles: nextVehicles,
              evCount: nextVehicles.length,
              evCharging: nextVehicles[0]?.schedule ?? 'none',
            }))
          }
          onClose={() => setShowEvManager(false)}
        />
      )}

      {showTipJar && (
        <div
          className="fixed inset-0 z-[2000] bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setShowTipJar(false)}
        >
          <div
            className="bg-white border border-[#D9D4C9] rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-[#FCF5F0] border border-[#E5C9B6] flex items-center justify-center shrink-0">
                  <Coffee className="w-4 h-4 text-[#C45514]" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-[#171917]">
                    Free The Sun Tip Jar
                  </h3>
                  <p className="text-[11px] font-mono-num text-[#5A5F5A]">
                    Free &amp; Open Source
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTipJar(false)}
                aria-label="Close Tip Jar modal"
                className="p-1 rounded text-[#5A5F5A] hover:text-[#171917] hover:bg-[#F5F3EE] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#5A5F5A] leading-relaxed">
              Free The Sun is built independently to help homeowners evaluate solar &amp; battery
              economics honestly—with <strong>no ads, no lead-gen sales funnels, and no tracking</strong>.
              If this tool saved you time or money while comparing quotes, consider leaving a small
              tip to support ongoing development and tariff updates.
            </p>

            {TIP_JAR_URL ? (
              <a
                href={TIP_JAR_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#C45514] hover:bg-[#A8470F] text-white text-xs font-semibold transition-colors"
              >
                <Heart className="w-3.5 h-3.5" />
                Leave a Tip for the Author
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <div className="rounded-lg bg-[#F5F3EE] border border-[#D9D4C9] p-3.5 text-xs text-[#5A5F5A] space-y-1.5">
                <div className="font-semibold text-[#171917]">Tip Jar link not configured yet</div>
                <p className="leading-relaxed">
                  To point this button to your Buy Me a Coffee, Ko-fi, GitHub Sponsors, PayPal, or
                  Venmo page, set{' '}
                  <code className="px-1 py-0.5 rounded bg-white border border-[#D9D4C9] text-[11px] font-mono-num text-[#171917]">
                    VITE_TIP_JAR_URL
                  </code>{' '}
                  in <code className="font-mono-num text-[11px]">.env</code> (or update{' '}
                  <code className="font-mono-num text-[11px]">src/config/app.ts</code>).
                </p>
              </div>
            )}

            <div className="flex items-center justify-between pt-1 text-[11px] text-[#5A5F5A]">
              <span>Thank you for supporting open-source tools!</span>
              <button
                type="button"
                onClick={() => setShowTipJar(false)}
                className="px-3 py-1 rounded border border-[#D9D4C9] hover:bg-[#F5F3EE] text-[#171917] font-medium cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>

    <AssessmentPrintReport
      addressLabel={addressLabel}
      location={location}
      elevationM={elevationM}
      provider={activeProvider}
      currentRatePlan={currentRatePlan}
      gridMode={deferredGridConnectionMode}
      householdProfile={deferredHouseholdProfile}
      monthlyUsageKwh={deferredMonthlyUsageKwh}
      importedLoad={deferredImportedLoad}
      rankedPlanes={rankedPlanes}
      climate={deferredClimate}
      panelSpec={deferredPanelSpec}
      batterySpec={deferredBatterySpec}
      taxCreditPct={deferredTaxCreditPct}
      solarFlatRebateUsd={deferredSolarFlatRebateUsd}
      batteryFlatRebateUsd={deferredBatteryFlatRebateUsd}
      annualBatteryVppCreditUsd={deferredAnnualBatteryVppCreditUsd}
      utilityEscalationPct={deferredUtilityEscalationPct}
      financingOptions={financingOptions}
      recommendation={recommendation}
    />
    </>
  )
}

export default App
