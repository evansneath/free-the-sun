import L from 'leaflet'
import {
  AlertTriangle,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  Info,
  Layers,
  LocateFixed,
  MapPin,
  Pencil,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { STORAGE_KEYS } from '../config/app'
import { METERS_PER_MILE, ROOF_PLANE_COLORS } from '../config/constants'
import { ROOF_PITCH_PRESETS } from '../data/equipment'
import { getPolygonCentroid, inferAzimuthFromPolygon, metersToLatLng } from '../engine/geometry'
import { azimuthToCardinal } from '../engine/solar'
import type { LatLng, RoofPlane, RoofPlaneAnalysis } from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'
import {
  haversineDistanceMeters,
  isLikelyStreetAddress,
  loadGoogleMapsApi,
  requestBrowserLocation,
  reverseGeocodeNominatim,
  searchAddressNominatim,
  type GeocodeResult,
} from '../utils/geocoding'

const PLANE_COLORS = ROOF_PLANE_COLORS
const GMAPS_STORAGE_KEY = STORAGE_KEYS.googleMapsApiKey

interface RoofMapStudioProps {
  center: LatLng
  addressLabel: string
  planes: RoofPlane[]
  analyses: RoofPlaneAnalysis[]
  activePanelCountsByPlane: Record<string, number>
  selectedPlaneId: string | null
  onSelectPlane: (id: string | null) => void
  onChangeLocation: (location: LatLng, label: string, fromGeolocation?: boolean) => void
  onAddPlane: (plane: RoofPlane) => void
  onUpdatePlane: (id: string, patch: Partial<RoofPlane>) => void
  onDeletePlane: (id: string) => void
  onPlaceSampleRoof: () => void
}

export const RoofMapStudio: React.FC<RoofMapStudioProps> = ({
  center,
  addressLabel,
  planes,
  analyses,
  activePanelCountsByPlane,
  selectedPlaneId,
  onSelectPlane,
  onChangeLocation,
  onAddPlane,
  onUpdatePlane,
  onDeletePlane,
  onPlaceSampleRoof,
}) => {
  const leafletContainerRef = useRef<HTMLDivElement | null>(null)
  const leafletMapRef = useRef<L.Map | null>(null)
  const sitePinLayerRef = useRef<L.LayerGroup | null>(null)
  const overlayLayerRef = useRef<L.LayerGroup | null>(null)
  const drawLayerRef = useRef<L.LayerGroup | null>(null)

  const gmapsContainerRef = useRef<HTMLDivElement | null>(null)
  const gmapsInstanceRef = useRef<google.maps.Map | null>(null)
  const gmapsOverlaysRef = useRef<Array<{ setMap: (m: null) => void }>>([])

  const [isDrawing, setIsDrawing] = useState(false)
  const [draftPoints, setDraftPoints] = useState<LatLng[]>([])
  const [showPanels, setShowPanels] = useState(true)
  const [showStreetLabels, setShowStreetLabels] = useState(true)

  // Search & Browser Geolocation state
  const [searchQuery, setSearchQuery] = useState(addressLabel)
  const [searchResults, setSearchResults] = useState<GeocodeResult[]>([])
  const [searching, setSearching] = useState(false)
  const [locating, setLocating] = useState(false)
  const [locationNotice, setLocationNotice] = useState<string | null>(null)

  // Optional Google Maps API key
  const envKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? ''
  const [googleApiKey, setGoogleApiKey] = useState<string>(() => {
    if (envKey) return envKey
    if (typeof window !== 'undefined') return window.localStorage.getItem(GMAPS_STORAGE_KEY) ?? ''
    return ''
  })
  const [mapEngine, setMapEngine] = useState<'satellite-free' | 'google'>(() =>
    envKey ? 'google' : 'satellite-free',
  )
  const [googleReady, setGoogleReady] = useState(false)
  const [googleError, setGoogleError] = useState<string | null>(null)
  const [showKeyModal, setShowKeyModal] = useState(false)
  const [keyDraft, setKeyDraft] = useState(googleApiKey)
  const [pendingDistantPlane, setPendingDistantPlane] = useState<{
    plane: RoofPlane
    centroid: LatLng
    distanceMeters: number
  } | null>(null)
  const [relocatingSite, setRelocatingSite] = useState(false)

  const isDrawingRef = useRef(isDrawing)
  isDrawingRef.current = isDrawing
  const draftPointsRef = useRef(draftPoints)
  draftPointsRef.current = draftPoints
  const centerRef = useRef(center)
  centerRef.current = center

  const analysisMap = useMemo(() => {
    const m = new Map<string, RoofPlaneAnalysis>()
    for (const a of analyses) m.set(a.planeId, a)
    return m
  }, [analyses])

  const selectedPlane = useMemo(
    () => planes.find((p) => p.id === selectedPlaneId) ?? planes[0] ?? null,
    [planes, selectedPlaneId],
  )
  const selectedAnalysis = selectedPlane ? analysisMap.get(selectedPlane.id) ?? null : null

  useEffect(() => {
    setSearchQuery(addressLabel)
  }, [addressLabel])

  useEffect(() => {
    if (mapEngine !== 'google' || !googleApiKey.trim()) {
      setGoogleReady(false)
      return
    }
    let cancelled = false
    setGoogleError(null)
    loadGoogleMapsApi(googleApiKey.trim())
      .then(() => {
        if (!cancelled) setGoogleReady(true)
      })
      .catch((err: Error) => {
        if (!cancelled) {
          setGoogleError(err.message)
          setMapEngine('satellite-free')
        }
      })
    return () => {
      cancelled = true
    }
  }, [mapEngine, googleApiKey])

  const commitDraftPolygon = (pts: LatLng[]) => {
    if (pts.length < 3) return
    const nextIdx = planes.length + 1
    const az = inferAzimuthFromPolygon(pts)
    const newPlane: RoofPlane = {
      id: `roof-${Date.now()}`,
      name: `Plane ${nextIdx} (${azimuthToCardinal(az)})`,
      points: pts,
      tiltDeg: 26.6,
      azimuthDeg: az,
      setbackM: 0.45,
      shade: {
        overallPct: 0,
        morningEastPct: 0,
        middaySouthPct: 0,
        afternoonWestPct: 0,
      },
      color: PLANE_COLORS[(nextIdx - 1) % PLANE_COLORS.length],
      enabled: true,
    }

    const centroid = getPolygonCentroid(pts)
    const distanceMeters = haversineDistanceMeters(centroid, centerRef.current)
    setDraftPoints([])
    setIsDrawing(false)

    // If the drawn roof plane is > 500 m (~0.31 mi) from the active weather/sun site location,
    // prompt the user so weather data, elevation, and nearest utility stay aligned with the new roof!
    if (distanceMeters > 500) {
      setPendingDistantPlane({ plane: newPlane, centroid, distanceMeters })
      return
    }

    onAddPlane(newPlane)
    onSelectPlane(newPlane.id)
  }

  const handleConfirmRelocateToPlane = async () => {
    if (!pendingDistantPlane) return
    setRelocatingSite(true)
    const { plane, centroid } = pendingDistantPlane
    try {
      const label = await reverseGeocodeNominatim(centroid)
      onChangeLocation(centroid, label, false)
    } catch {
      onChangeLocation(
        centroid,
        `${Math.abs(centroid.lat).toFixed(4)}°${centroid.lat >= 0 ? 'N' : 'S'}, ${Math.abs(centroid.lng).toFixed(4)}°${centroid.lng < 0 ? 'W' : 'E'}`,
        false,
      )
    } finally {
      onAddPlane(plane)
      onSelectPlane(plane.id)
      setPendingDistantPlane(null)
      setRelocatingSite(false)
    }
  }

  const handleKeepLocationForPlane = () => {
    if (!pendingDistantPlane) return
    onAddPlane(pendingDistantPlane.plane)
    onSelectPlane(pendingDistantPlane.plane.id)
    setPendingDistantPlane(null)
  }

  // Initialize Leaflet satellite map
  useEffect(() => {
    if (mapEngine !== 'satellite-free') return
    if (!leafletContainerRef.current) return
    if (leafletMapRef.current) return

    const map = L.map(leafletContainerRef.current, {
      center: [center.lat, center.lng],
      zoom: 20,
      maxZoom: 22,
      zoomControl: false,
    })

    L.control.zoom({ position: 'bottomright' }).addTo(map)

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      {
        attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics',
        maxNativeZoom: 19,
        maxZoom: 22,
      },
    ).addTo(map)

    const labelsLayer = L.tileLayer(
      'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      {
        maxNativeZoom: 19,
        maxZoom: 22,
        opacity: 0.72,
      },
    )
    if (showStreetLabels) labelsLayer.addTo(map)
    ;(map as unknown as { _labelsLayer?: L.TileLayer })._labelsLayer = labelsLayer

    sitePinLayerRef.current = L.layerGroup().addTo(map)
    overlayLayerRef.current = L.layerGroup().addTo(map)
    drawLayerRef.current = L.layerGroup().addTo(map)

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (!isDrawingRef.current) return
      const clicked: LatLng = { lat: e.latlng.lat, lng: e.latlng.lng }
      const current = draftPointsRef.current

      if (current.length >= 3) {
        const firstPx = map.latLngToContainerPoint([current[0].lat, current[0].lng])
        const clickPx = map.latLngToContainerPoint([clicked.lat, clicked.lng])
        if (firstPx.distanceTo(clickPx) < 16) {
          commitDraftPolygon(current)
          return
        }
      }
      setDraftPoints((prev) => [...prev, clicked])
    })

    leafletMapRef.current = map

    return () => {
      map.remove()
      leafletMapRef.current = null
      sitePinLayerRef.current = null
      overlayLayerRef.current = null
      drawLayerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapEngine])

  useEffect(() => {
    const map = leafletMapRef.current
    if (!map) return
    const labelsLayer = (map as unknown as { _labelsLayer?: L.TileLayer })._labelsLayer
    if (!labelsLayer) return
    if (showStreetLabels && !map.hasLayer(labelsLayer)) labelsLayer.addTo(map)
    if (!showStreetLabels && map.hasLayer(labelsLayer)) map.removeLayer(labelsLayer)
  }, [showStreetLabels])

  useEffect(() => {
    const map = leafletMapRef.current
    if (!map || mapEngine !== 'satellite-free') return
    const cur = map.getCenter()
    if (Math.hypot(cur.lat - center.lat, cur.lng - center.lng) > 0.0004) {
      map.setView([center.lat, center.lng], 20, { animate: true })
    }
  }, [center, mapEngine])

  useEffect(() => {
    const container = leafletMapRef.current?.getContainer()
    if (!container) return
    container.style.cursor = isDrawing ? 'crosshair' : ''
  }, [isDrawing])

  // Render selected site location pin + lot highlight halo on Leaflet (shows where weather/sun data comes from)
  useEffect(() => {
    const group = sitePinLayerRef.current
    if (!group || mapEngine !== 'satellite-free') return
    group.clearLayers()

    L.circle([center.lat, center.lng], {
      radius: 15,
      color: '#E8844A',
      weight: 1.5,
      dashArray: '4 4',
      fillColor: '#C45514',
      fillOpacity: 0.1,
      interactive: false,
    }).addTo(group)

    const pinIcon = L.divIcon({
      className: 'free-the-sun-site-pin',
      html: `<div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.45));">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="#C45514" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/>
          <circle cx="12" cy="10" r="3" fill="#FFFFFF" stroke="none"/>
        </svg>
      </div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 26],
    })

    const marker = L.marker([center.lat, center.lng], {
      icon: pinIcon,
      interactive: true,
      zIndexOffset: 500,
    })
    marker.bindTooltip(
      `Weather & Solar Site Pin${addressLabel ? ` · ${addressLabel}` : ''} (${center.lat.toFixed(4)}°, ${center.lng.toFixed(4)}°)`,
      { direction: 'top', offset: [0, -24], className: 'roof-label-tooltip' },
    )
    marker.addTo(group)
  }, [center, addressLabel, mapEngine])

  // Render roof polygons, compass arrows, and packed solar panels on Leaflet
  useEffect(() => {
    const group = overlayLayerRef.current
    if (!group || mapEngine !== 'satellite-free') return
    group.clearLayers()

    for (const plane of planes) {
      if (plane.points.length < 3) continue
      const isSelected = plane.id === selectedPlane?.id
      const analysis = analysisMap.get(plane.id)
      const activeCount = activePanelCountsByPlane[plane.id] ?? 0

      const poly = L.polygon(
        plane.points.map((p) => [p.lat, p.lng] as [number, number]),
        {
          color: isSelected ? '#ffffff' : plane.color,
          weight: isSelected ? 2.5 : 1.8,
          fillColor: plane.color,
          fillOpacity: plane.enabled ? (isSelected ? 0.22 : 0.14) : 0.05,
          dashArray: plane.enabled ? undefined : '5 5',
        },
      )

      poly.on('click', (e) => {
        if (isDrawingRef.current) return
        L.DomEvent.stopPropagation(e)
        onSelectPlane(plane.id)
      })

      poly.bindTooltip(
        `${plane.name} · ${azimuthToCardinal(plane.azimuthDeg)} ${plane.azimuthDeg}°${
          analysis ? ` · ${analysis.fitnessScorePct}%` : ''
        }`,
        { sticky: false, direction: 'top', className: 'roof-label-tooltip' },
      )
      poly.addTo(group)

      if (showPanels && analysis && plane.enabled) {
        analysis.panels.forEach((panel, idx) => {
          const isActive = idx < activeCount
          L.polygon(
            panel.corners.map((c) => [c.lat, c.lng] as [number, number]),
            {
              color: isActive ? '#E8844A' : 'rgba(255,255,255,0.45)',
              weight: isActive ? 1 : 0.7,
              fillColor: isActive ? '#14191F' : '#334155',
              fillOpacity: isActive ? 0.88 : 0.2,
              dashArray: isActive ? undefined : '2 2',
              interactive: false,
            },
          ).addTo(group)
        })
      }

      const centroid = getPolygonCentroid(plane.points)
      const azRad = (plane.azimuthDeg * Math.PI) / 180
      const arrowTip = metersToLatLng(
        { x: Math.sin(azRad) * 2.2, y: Math.cos(azRad) * 2.2 },
        centroid,
      )
      L.polyline(
        [
          [centroid.lat, centroid.lng],
          [arrowTip.lat, arrowTip.lng],
        ],
        {
          color: '#E8844A',
          weight: 2.2,
          opacity: 0.95,
          interactive: false,
        },
      ).addTo(group)

      L.circleMarker([arrowTip.lat, arrowTip.lng], {
        radius: 3.2,
        color: '#171917',
        weight: 1.5,
        fillColor: '#E8844A',
        fillOpacity: 1,
        interactive: false,
      }).addTo(group)
    }
  }, [
    center,
    addressLabel,
    planes,
    analyses,
    analysisMap,
    activePanelCountsByPlane,
    selectedPlane,
    showPanels,
    mapEngine,
    onSelectPlane,
  ])

  useEffect(() => {
    const group = drawLayerRef.current
    if (!group || mapEngine !== 'satellite-free') return
    group.clearLayers()

    if (draftPoints.length === 0) return

    if (draftPoints.length >= 2) {
      L.polyline(
        draftPoints.map((p) => [p.lat, p.lng] as [number, number]),
        { color: '#E8844A', weight: 2.2, dashArray: '5 4' },
      ).addTo(group)
    }
    if (draftPoints.length >= 3) {
      L.polygon(
        draftPoints.map((p) => [p.lat, p.lng] as [number, number]),
        {
          color: '#E8844A',
          weight: 1.5,
          fillColor: '#E8844A',
          fillOpacity: 0.18,
          dashArray: '4 4',
          interactive: false,
        },
      ).addTo(group)
    }

    draftPoints.forEach((p, idx) => {
      L.circleMarker([p.lat, p.lng], {
        radius: idx === 0 ? 6.5 : 4.5,
        color: '#171917',
        weight: 1.8,
        fillColor: idx === 0 ? '#1B5E3A' : '#E8844A',
        fillOpacity: 1,
      }).addTo(group)
    })
  }, [draftPoints, mapEngine])

  // Google Maps JS API mode
  useEffect(() => {
    if (mapEngine !== 'google' || !googleReady || !gmapsContainerRef.current) return
    const g = (window as unknown as { google: typeof google }).google
    const map = new g.maps.Map(gmapsContainerRef.current, {
      center,
      zoom: 20,
      mapTypeId: showStreetLabels ? 'hybrid' : 'satellite',
      tilt: 0,
      streetViewControl: false,
      mapTypeControl: false,
    })

    map.addListener('click', (e: google.maps.MapMouseEvent) => {
      if (!isDrawingRef.current || !e.latLng) return
      setDraftPoints((prev) => [...prev, { lat: e.latLng!.lat(), lng: e.latLng!.lng() }])
    })

    gmapsInstanceRef.current = map
    return () => {
      gmapsOverlaysRef.current.forEach((o) => o.setMap(null))
      gmapsOverlaysRef.current = []
      gmapsInstanceRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapEngine, googleReady])

  useEffect(() => {
    const map = gmapsInstanceRef.current
    if (!map || mapEngine !== 'google' || !googleReady) return
    map.panTo(center)
    map.setMapTypeId(showStreetLabels ? 'hybrid' : 'satellite')
  }, [center, showStreetLabels, mapEngine, googleReady])

  useEffect(() => {
    const map = gmapsInstanceRef.current
    if (!map || mapEngine !== 'google' || !googleReady) return
    const g = (window as unknown as { google: typeof google }).google

    gmapsOverlaysRef.current.forEach((o) => o.setMap(null))
    gmapsOverlaysRef.current = []

    // Site location highlight halo & pin on Google Maps
    gmapsOverlaysRef.current.push(
      new g.maps.Circle({
        center,
        radius: 15,
        strokeColor: '#E8844A',
        strokeOpacity: 0.9,
        strokeWeight: 1.5,
        fillColor: '#C45514',
        fillOpacity: 0.1,
        clickable: false,
        map,
      }),
    )
    gmapsOverlaysRef.current.push(
      new g.maps.Marker({
        position: center,
        title: `Weather & Solar Site Pin${addressLabel ? ` — ${addressLabel}` : ''}`,
        map,
      }),
    )

    for (const plane of planes) {
      if (plane.points.length < 3) continue
      const isSelected = plane.id === selectedPlane?.id
      const poly = new g.maps.Polygon({
        paths: plane.points,
        strokeColor: isSelected ? '#ffffff' : plane.color,
        strokeWeight: isSelected ? 2.5 : 1.8,
        fillColor: plane.color,
        fillOpacity: plane.enabled ? 0.18 : 0.05,
        map,
      })
      poly.addListener('click', () => {
        if (!isDrawingRef.current) onSelectPlane(plane.id)
      })
      gmapsOverlaysRef.current.push(poly)

      const analysis = analysisMap.get(plane.id)
      const activeCount = activePanelCountsByPlane[plane.id] ?? 0
      if (showPanels && analysis && plane.enabled) {
        analysis.panels.forEach((panel, idx) => {
          const isActive = idx < activeCount
          const panelPoly = new g.maps.Polygon({
            paths: panel.corners,
            strokeColor: isActive ? '#E8844A' : '#ffffff',
            strokeOpacity: isActive ? 0.95 : 0.4,
            strokeWeight: 1,
            fillColor: isActive ? '#14191F' : '#334155',
            fillOpacity: isActive ? 0.85 : 0.2,
            clickable: false,
            map,
          })
          gmapsOverlaysRef.current.push(panelPoly)
        })
      }
    }

    if (draftPoints.length >= 2) {
      gmapsOverlaysRef.current.push(
        new g.maps.Polyline({
          path: draftPoints,
          strokeColor: '#E8844A',
          strokeWeight: 2.2,
          map,
        }),
      )
    }
    draftPoints.forEach((p, idx) => {
      gmapsOverlaysRef.current.push(
        new g.maps.Circle({
          center: p,
          radius: idx === 0 ? 0.45 : 0.3,
          strokeColor: '#171917',
          strokeWeight: 1.5,
          fillColor: idx === 0 ? '#1B5E3A' : '#E8844A',
          fillOpacity: 1,
          clickable: false,
          map,
        }),
      )
    })
  }, [
    center,
    addressLabel,
    planes,
    analyses,
    analysisMap,
    activePanelCountsByPlane,
    selectedPlane,
    showPanels,
    draftPoints,
    mapEngine,
    googleReady,
    onSelectPlane,
  ])

  const handleUseBrowserLocation = async () => {
    setLocating(true)
    setLocationNotice(null)
    try {
      const coords = await requestBrowserLocation()
      const label = await reverseGeocodeNominatim(coords)
      setDraftPoints([])
      setIsDrawing(false)
      setPendingDistantPlane(null)
      onChangeLocation(coords, label, true)
      setSearchResults([])
    } catch (err) {
      setLocationNotice(err instanceof Error ? err.message : 'Unable to determine browser location.')
    } finally {
      setLocating(false)
    }
  }

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!searchQuery.trim()) return
    setSearching(true)
    setLocationNotice(null)
    try {
      const results = await searchAddressNominatim(searchQuery)
      if (results.length === 0) {
        setSearchResults([])
        setLocationNotice('No matching address found. Include city and state or zip code.')
      } else {
        setSearchResults(results)
        setDraftPoints([])
        setIsDrawing(false)
        setPendingDistantPlane(null)
        onChangeLocation(results[0].location, results[0].displayName, false)
        if (isLikelyStreetAddress(searchQuery) && !results[0].isStreetLevel) {
          setLocationNotice(
            'Exact house number not found in map data — centered on the local area so you can pan to your roof.',
          )
        }
      }
    } catch {
      setLocationNotice('Address lookup unavailable right now. You can pan the map manually.')
    } finally {
      setSearching(false)
    }
  }

  const centerMapOnPlane = (plane: RoofPlane) => {
    if (plane.points.length === 0) return
    const centroid = getPolygonCentroid(plane.points)
    if (mapEngine === 'satellite-free' && leafletMapRef.current) {
      const currentZoom = leafletMapRef.current.getZoom()
      leafletMapRef.current.setView([centroid.lat, centroid.lng], Math.max(currentZoom, 20), {
        animate: true,
      })
    } else if (mapEngine === 'google' && gmapsInstanceRef.current) {
      gmapsInstanceRef.current.panTo(centroid)
    }
  }

  useEffect(() => {
    if (!showKeyModal && !pendingDistantPlane) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (showKeyModal) setShowKeyModal(false)
        else if (pendingDistantPlane && !relocatingSite) setPendingDistantPlane(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showKeyModal, pendingDistantPlane, relocatingSite])

  const handleSaveGoogleKey = () => {
    const cleaned = keyDraft.trim()
    setGoogleApiKey(cleaned)
    if (typeof window !== 'undefined') {
      if (cleaned) window.localStorage.setItem(GMAPS_STORAGE_KEY, cleaned)
      else window.localStorage.removeItem(GMAPS_STORAGE_KEY)
    }
    setMapEngine(cleaned ? 'google' : 'satellite-free')
    setShowKeyModal(false)
  }

  return (
    <div className="space-y-5">
      {/* Location Bar: Browser Geolocation + Address Search */}
      <div className="bg-white border border-[#D9D4C9] rounded-md p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={handleUseBrowserLocation}
            disabled={locating}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded bg-[#C45514] text-white text-xs font-semibold hover:bg-[#A8470F] transition-colors disabled:opacity-60 shrink-0 cursor-pointer"
          >
            <LocateFixed className="w-4 h-4" />
            {locating ? 'Locating...' : 'Use My Location'}
          </button>

          <form onSubmit={handleSearchSubmit} className="relative flex-1 flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#868B84] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any street address, city, or ZIP code..."
                className="w-full pl-9 pr-3 py-2 text-sm rounded border border-[#C8C3B8] bg-[#FAF9F6] text-[#171917] focus:outline-none focus:border-[#171917]"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="px-4 py-2 rounded bg-[#171917] text-[#F5F3EE] text-xs font-medium hover:bg-[#2C302C] transition-colors disabled:opacity-60 shrink-0 cursor-pointer"
            >
              {searching ? 'Searching...' : 'Find'}
            </button>

            {searchResults.length > 1 && (
              <div className="absolute z-[1400] top-full left-0 right-0 mt-1 rounded border border-[#C8C3B8] bg-white divide-y divide-[#EAE6DD] max-h-48 overflow-auto">
                {searchResults.map((res, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setDraftPoints([])
                      setIsDrawing(false)
                      setPendingDistantPlane(null)
                      onChangeLocation(res.location, res.displayName, false)
                      setSearchResults([])
                    }}
                    className="w-full text-left px-3 py-2 text-xs hover:bg-[#F5F3EE] flex items-start gap-2 cursor-pointer"
                  >
                    <MapPin className="w-3.5 h-3.5 text-[#C45514] mt-0.5 shrink-0" />
                    <span className="text-[#171917] line-clamp-1">{res.displayName}</span>
                  </button>
                ))}
              </div>
            )}
          </form>

          <button
            type="button"
            onClick={() => {
              setKeyDraft(googleApiKey)
              setShowKeyModal(true)
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] shrink-0 cursor-pointer"
            title="Advanced map settings (optional Google Maps JavaScript API key)"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Advanced
            {mapEngine === 'google' && (
              <span
                className="w-1.5 h-1.5 rounded-full bg-[#1B5E3A]"
                title="Google Maps satellite tiles active"
              />
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5A5F5A]">
          <span className="font-mono-num">
            Coordinates: {center.lat.toFixed(5)}°, {center.lng.toFixed(5)}°
          </span>
          {locationNotice ? (
            <span className="text-[#9F2323] font-medium">{locationNotice}</span>
          ) : (
            <span>
              Zoom in to your roof, click <strong>Draw Roof Plane</strong>, and outline each flat roof surface.
            </span>
          )}
        </div>
      </div>

      {/* Full-Width Unobstructed Satellite Map Canvas */}
      <div className="border border-[#D9D4C9] rounded-md overflow-hidden relative bg-[#14171A]">
        <div className="h-[460px] lg:h-[520px] w-full">
          {mapEngine === 'satellite-free' ? (
            <div ref={leafletContainerRef} className="w-full h-full" />
          ) : (
            <div ref={gmapsContainerRef} className="w-full h-full" />
          )}
        </div>

        {/* Floating Map Controls (Top-Left) */}
        <div className="absolute top-3 left-3 z-[1000] flex flex-wrap items-center gap-2">
          {!isDrawing ? (
            <button
              type="button"
              onClick={() => {
                setIsDrawing(true)
                setDraftPoints([])
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded bg-[#C45514] text-white text-xs font-semibold hover:bg-[#A8470F] cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
              Draw Roof Plane
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 bg-[#171917] text-[#F5F3EE] px-2.5 py-1.5 rounded border border-[#5A5F5A]">
              <span className="inline-flex items-center gap-1 text-xs font-mono-num text-[#E8844A] px-1">
                <Crosshair className="w-3.5 h-3.5" />
                {draftPoints.length} pts
              </span>
              <button
                type="button"
                disabled={draftPoints.length < 3}
                onClick={() => commitDraftPolygon(draftPoints)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1B5E3A] text-white text-xs font-semibold hover:bg-[#154A2E] disabled:opacity-40 cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Finish Roof
              </button>
              <button
                type="button"
                disabled={draftPoints.length === 0}
                onClick={() => setDraftPoints((p) => p.slice(0, -1))}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#2C302C] text-[#F5F3EE] text-xs hover:bg-[#3A3F3A] disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Undo
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsDrawing(false)
                  setDraftPoints([])
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#2C302C] text-[#F5F3EE] text-xs hover:bg-[#3A3F3A] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowPanels((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-[#171917]/90 text-[#F5F3EE] text-xs font-medium border border-white/15 hover:bg-[#171917] cursor-pointer"
          >
            {showPanels ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            Panels
          </button>

          <button
            type="button"
            onClick={() => setShowStreetLabels((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-[#171917]/90 text-[#F5F3EE] text-xs font-medium border border-white/15 hover:bg-[#171917] cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            Labels
          </button>

          <button
            type="button"
            onClick={onPlaceSampleRoof}
            className="px-3 py-2 rounded bg-[#171917]/90 text-[#F5F3EE] text-xs font-medium border border-white/15 hover:bg-[#171917] cursor-pointer"
            title="Place a sample roof centered on the current map coordinates"
          >
            Insert Sample Roof Here
          </button>
        </div>

        {/* Drawing Instructions */}
        {isDrawing && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[1000] max-w-lg w-[92%] rounded bg-[#171917] text-[#F5F3EE] border border-[#E8844A] px-3.5 py-2 text-xs text-center">
            Click corners around one roof plane. Start along the{' '}
            <strong>lower eave edge</strong> to auto-detect compass direction, then click the green
            starting dot or <strong>Finish Roof</strong>.
          </div>
        )}

        {/* Map Legend */}
        {!isDrawing && (
          <div className="absolute bottom-3 left-3 z-[1000] max-w-[calc(100%-5rem)] flex flex-wrap items-center gap-x-4 gap-y-1 rounded bg-[#171917]/90 text-[#F5F3EE] border border-white/15 px-3 py-1.5 text-[11px] font-mono-num">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#C45514] border border-white inline-block" />
              Site pin (weather/sun)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2 bg-[#14191F] border border-[#E8844A] inline-block" />
              Active panels
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2 bg-[#334155]/60 border border-dashed border-white/60 inline-block" />
              Spare capacity
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-[#E8844A] inline-block" />
              Roof facing
            </span>
          </div>
        )}

        {googleError && (
          <div className="absolute top-14 left-3 z-[1000] max-w-sm rounded bg-[#9F2323] text-white px-3 py-2 text-xs">
            {googleError} — using free satellite imagery instead.
          </div>
        )}
      </div>

      {/* Roof Plane Parameters (Directly Below Map — Uncluttered Full Width) */}
      <div className="bg-white border border-[#D9D4C9] rounded-md overflow-hidden">
        {/* Plane Tabs */}
        <div className="border-b border-[#D9D4C9] bg-[#FAF9F6] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {planes.length === 0 ? (
              <span className="text-xs text-[#5A5F5A]">
                No roof planes drawn yet. Click <strong>Draw Roof Plane</strong> above or{' '}
                <button
                  type="button"
                  onClick={onPlaceSampleRoof}
                  className="underline text-[#171917] font-medium cursor-pointer"
                >
                  insert a sample roof
                </button>
                .
              </span>
            ) : (
              planes.map((plane) => {
                const a = analysisMap.get(plane.id)
                const activeCnt = activePanelCountsByPlane[plane.id] ?? 0
                const isSel = plane.id === selectedPlane?.id
                return (
                  <button
                    key={plane.id}
                    type="button"
                    onClick={() => {
                      onSelectPlane(plane.id)
                      centerMapOnPlane(plane)
                    }}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded text-xs font-medium border transition-colors cursor-pointer ${
                      isSel
                        ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                        : 'bg-white text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: plane.color }}
                    />
                    <span>{plane.name}</span>
                    <span className="font-mono-num opacity-75">
                      {activeCnt}/{a?.maxPanels ?? 0}
                    </span>
                  </button>
                )
              })
            )}
          </div>

          {selectedPlane && (
            <button
              type="button"
              onClick={() => onDeletePlane(selectedPlane.id)}
              className="inline-flex items-center gap-1 text-xs text-[#5A5F5A] hover:text-[#9F2323] cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove plane
            </button>
          )}
        </div>

        {/* Selected Plane Controls */}
        {selectedPlane && selectedAnalysis && (
          <div className="p-5 space-y-5">
            {/* Header row: Name, Active toggle, Area/Yield stats */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E6E2D8]">
              <div className="flex items-center gap-3 flex-1">
                <input
                  type="text"
                  value={selectedPlane.name}
                  onChange={(e) => onUpdatePlane(selectedPlane.id, { name: e.target.value })}
                  className="w-56 text-sm font-semibold text-[#171917] bg-[#FAF9F6] border border-[#C8C3B8] rounded px-2.5 py-1.5 focus:outline-none focus:border-[#171917]"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-[#5A5F5A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedPlane.enabled}
                    onChange={(e) => onUpdatePlane(selectedPlane.id, { enabled: e.target.checked })}
                    className="accent-[#171917]"
                  />
                  Include in system
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs font-mono-num">
                <div>
                  <span className="text-[#5A5F5A]">Area </span>
                  <strong className="text-[#171917]">
                    {Math.round(selectedAnalysis.slopedAreaM2 * 10.7639)} ft²
                  </strong>
                </div>
                <div>
                  <span className="text-[#5A5F5A]">
                    <GlossaryTerm id="specific-yield">Yield</GlossaryTerm>{' '}
                  </span>
                  <strong className="text-[#171917]">
                    {Math.round(selectedAnalysis.specificYieldKwhPerKw)} kWh/kW·yr
                  </strong>
                </div>
                <div>
                  <span className="text-[#5A5F5A]">Fitness </span>
                  <strong className="text-[#C45514]">
                    {selectedAnalysis.fitnessScorePct}% ({selectedAnalysis.rating})
                  </strong>
                </div>
                <div>
                  <span className="text-[#5A5F5A]">Max fit </span>
                  <strong className="text-[#171917]">
                    {selectedAnalysis.maxPanels} ({selectedAnalysis.bestOrientation})
                  </strong>
                </div>
              </div>
            </div>

            {/* Slope & Facing Direction */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#171917]">
                    Roof slope / <GlossaryTerm id="pitch">pitch</GlossaryTerm>
                  </span>
                  <span className="font-mono-num font-semibold text-[#C45514]">
                    {selectedPlane.tiltDeg.toFixed(1)}°
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {ROOF_PITCH_PRESETS.map((p) => {
                    const active = Math.abs(selectedPlane.tiltDeg - p.tiltDeg) < 1.2
                    return (
                      <button
                        key={p.riseOver12}
                        type="button"
                        onClick={() => onUpdatePlane(selectedPlane.id, { tiltDeg: p.tiltDeg })}
                        className={`px-2 py-1 rounded text-[11px] font-mono-num border cursor-pointer ${
                          active
                            ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                            : 'bg-[#FAF9F6] text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                        }`}
                      >
                        {p.riseOver12}
                      </button>
                    )
                  })}
                </div>
                <input
                  type="range"
                  min={0}
                  max={55}
                  step={0.5}
                  value={selectedPlane.tiltDeg}
                  onChange={(e) =>
                    onUpdatePlane(selectedPlane.id, { tiltDeg: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#171917]">
                    Compass facing (<GlossaryTerm id="azimuth">azimuth</GlossaryTerm>)
                  </span>
                  <span className="font-mono-num font-semibold text-[#C45514]">
                    {selectedPlane.azimuthDeg}° ({azimuthToCardinal(selectedPlane.azimuthDeg)})
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {[
                    { label: 'E', deg: 90 },
                    { label: 'SE', deg: 135 },
                    { label: 'S', deg: 180 },
                    { label: 'SW', deg: 225 },
                    { label: 'W', deg: 270 },
                    { label: 'N', deg: 0 },
                  ].map((dir) => (
                    <button
                      key={dir.label}
                      type="button"
                      onClick={() => onUpdatePlane(selectedPlane.id, { azimuthDeg: dir.deg })}
                      className={`py-1 rounded text-[11px] font-mono-num border cursor-pointer ${
                        Math.abs(selectedPlane.azimuthDeg - dir.deg) < 8
                          ? 'bg-[#171917] text-[#F5F3EE] border-[#171917]'
                          : 'bg-[#FAF9F6] text-[#171917] border-[#C8C3B8] hover:border-[#171917]'
                      }`}
                    >
                      {dir.label}
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  min={0}
                  max={359}
                  step={1}
                  value={selectedPlane.azimuthDeg}
                  onChange={(e) =>
                    onUpdatePlane(selectedPlane.id, { azimuthDeg: Number(e.target.value) })
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Shade Considerations & Setback */}
            <div className="pt-4 border-t border-[#E6E2D8] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#171917]">
                  Directional shade considerations{' '}
                  <span className="font-mono-num text-[#9F2323] font-normal ml-1">
                    (-{selectedAnalysis.effectiveShadeLossPct.toFixed(0)}% annual sun loss)
                  </span>
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-[#5A5F5A]">
                    Edge <GlossaryTerm id="setback">setback</GlossaryTerm>:
                  </span>
                  <select
                    value={selectedPlane.setbackM}
                    onChange={(e) =>
                      onUpdatePlane(selectedPlane.id, { setbackM: Number(e.target.value) })
                    }
                    className="rounded border border-[#C8C3B8] bg-[#FAF9F6] px-2 py-0.5 text-xs font-mono-num"
                  >
                    <option value={0.15}>6 in (0.15 m)</option>
                    <option value={0.45}>18 in (0.45 m)</option>
                    <option value={0.91}>36 in (0.91 m)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { key: 'overallPct' as const, label: 'Overhead / general' },
                  { key: 'morningEastPct' as const, label: 'Morning (East)' },
                  { key: 'middaySouthPct' as const, label: 'Midday (South)' },
                  { key: 'afternoonWestPct' as const, label: 'Afternoon (West)' },
                ].map((item) => (
                  <div key={item.key} className="space-y-1">
                    <div className="flex justify-between text-xs text-[#5A5F5A]">
                      <span>{item.label}</span>
                      <span className="font-mono-num text-[#171917] font-medium">
                        {selectedPlane.shade[item.key]}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={85}
                      step={5}
                      value={selectedPlane.shade[item.key]}
                      onChange={(e) =>
                        onUpdatePlane(selectedPlane.id, {
                          shade: {
                            ...selectedPlane.shade,
                            [item.key]: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full"
                    />
                  </div>
                ))}
              </div>

              <p className="text-xs text-[#5A5F5A] pt-1">{selectedAnalysis.advisory}</p>
            </div>
          </div>
        )}
      </div>

      {/* Preliminary Panel Placement Disclaimer */}
      <div className="rounded-md border border-[#D9D4C9] bg-[#FAF9F6] px-4 py-3 flex items-start gap-2.5 text-xs text-[#5A5F5A] leading-relaxed">
        <Info className="w-4 h-4 text-[#868B84] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#171917]">Preliminary Layout Disclaimer:</strong> Solar panel
          placements shown on the map are automated geometric estimates for sizing and directional
          shade visualization—not a final or optimal array design. Actual placement depends on roof
          structure, rafters, vents, skylights, local fire-code setback pathways, and on-site shade
          measurements. Always consult a qualified solar installer or licensed engineer to determine
          the best final positioning for your roof.
        </p>
      </div>

      {/* Distant Roof Plane Location Confirmation Modal */}
      {pendingDistantPlane && (
        <div className="fixed inset-0 z-[2100] bg-[#171917]/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-md bg-white border border-[#C8C3B8] p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded bg-[#C45514]/12 text-[#C45514] shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#171917]">
                  Roof plane is far from your selected location
                </h3>
                <p className="text-xs text-[#5A5F5A] mt-1 leading-relaxed">
                  This roof plane is{' '}
                  <strong className="text-[#171917] font-mono-num">
                    {pendingDistantPlane.distanceMeters >= Math.floor(METERS_PER_MILE)
                      ? `${(pendingDistantPlane.distanceMeters / METERS_PER_MILE).toFixed(1)} miles (${(pendingDistantPlane.distanceMeters / 1000).toFixed(1)} km)`
                      : `${Math.round(pendingDistantPlane.distanceMeters)} m`}
                  </strong>{' '}
                  from your currently pinned site location. Moving the site location here will
                  automatically refresh local weather, elevation, sun angles, and your nearest
                  utility match.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={relocatingSite}
                onClick={() => setPendingDistantPlane(null)}
                className="px-3 py-2 rounded text-xs font-medium text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              >
                Discard Plane
              </button>
              <button
                type="button"
                disabled={relocatingSite}
                onClick={handleKeepLocationForPlane}
                className="px-3 py-2 rounded border border-[#C8C3B8] bg-[#FAF9F6] text-xs font-medium text-[#171917] hover:border-[#171917] cursor-pointer"
              >
                Keep Current Location
              </button>
              <button
                type="button"
                disabled={relocatingSite}
                onClick={handleConfirmRelocateToPlane}
                className="px-3.5 py-2 rounded bg-[#C45514] text-white text-xs font-semibold hover:bg-[#A8470F] disabled:opacity-60 cursor-pointer"
              >
                {relocatingSite ? 'Updating Location...' : 'Proceed & Move Location Here'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Optional Google Maps API Key Modal */}
      {showKeyModal && (
        <div
          className="fixed inset-0 z-[2000] bg-[#171917]/60 flex items-center justify-center p-4"
          onClick={() => setShowKeyModal(false)}
        >
          <div
            className="w-full max-w-md rounded-md bg-white border border-[#C8C3B8] p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#171917]">Advanced Map Settings</h3>
                <p className="text-xs text-[#5A5F5A] mt-0.5">
                  Uses free Esri World Imagery by default. Optionally provide a Google Maps
                  JavaScript API key below to switch to Google Satellite tiles.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Advanced Map Settings"
                onClick={() => setShowKeyModal(false)}
                className="p-1 text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="gmaps-api-key-input" className="text-xs font-medium text-[#171917]">
                Google Maps JS API Key (stored locally in browser)
              </label>
              <input
                id="gmaps-api-key-input"
                type="text"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSaveGoogleKey()
                  }
                }}
                placeholder="AIzaSy..."
                className="w-full px-3 py-2 text-xs font-mono-num rounded border border-[#C8C3B8] bg-[#FAF9F6] focus:outline-none focus:border-[#171917]"
              />
              <p className="text-[11px] text-[#5A5F5A]">
                Leave blank to use free high-resolution satellite imagery without an API key.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                className="px-3.5 py-2 rounded text-xs font-medium text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveGoogleKey}
                className="px-4 py-2 rounded text-xs font-semibold bg-[#171917] text-[#F5F3EE] hover:bg-[#2C302C] cursor-pointer"
              >
                Apply Settings
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
