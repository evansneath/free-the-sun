import React, { useMemo } from 'react'
import { azimuthToCardinal, generateSeasonalSunPaths } from '../engine/solar'
import type { RoofPlane, RoofPlaneAnalysis } from '../types/models'
import { GlossaryTerm } from './GlossaryTerm'

interface SunPathVisualizerProps {
  latitudeDeg: number
  planes: RoofPlane[]
  analyses: RoofPlaneAnalysis[]
  selectedPlaneId: string | null
}

export const SunPathVisualizer: React.FC<SunPathVisualizerProps> = ({
  latitudeDeg,
  planes,
  analyses,
  selectedPlaneId,
}) => {
  const paths = useMemo(() => generateSeasonalSunPaths(latitudeDeg), [latitudeDeg])

  const W = 640
  const H = 220
  const padL = 38
  const padR = 20
  const padT = 18
  const padB = 30
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const minAz = 45
  const maxAz = 315
  const mapX = (az: number) =>
    padL + ((Math.max(minAz, Math.min(maxAz, az)) - minAz) / (maxAz - minAz)) * plotW
  const mapY = (alt: number) => padT + plotH - (Math.max(0, Math.min(90, alt)) / 90) * plotH

  const toPolyline = (pts: Array<{ azimuthDeg: number; altitudeDeg: number }>) =>
    pts
      .filter((p) => p.azimuthDeg >= minAz && p.azimuthDeg <= maxAz)
      .map((p) => `${mapX(p.azimuthDeg).toFixed(1)},${mapY(p.altitudeDeg).toFixed(1)}`)
      .join(' ')

  const selectedPlane = planes.find((p) => p.id === selectedPlaneId) ?? planes[0] ?? null
  const latLabel = `${Math.abs(latitudeDeg).toFixed(2)}°${latitudeDeg >= 0 ? 'N' : 'S'}`

  const shadeHorizonPath = useMemo(() => {
    if (!selectedPlane) return null
    const { morningEastPct, middaySouthPct, afternoonWestPct } = selectedPlane.shade
    if (morningEastPct <= 0 && middaySouthPct <= 0 && afternoonWestPct <= 0) return null

    const lobe = (az: number, center: number, halfWidth: number) => {
      let diff = Math.abs(az - center)
      if (diff > 180) diff = 360 - diff
      if (diff >= halfWidth) return 0
      return Math.cos(((diff / halfWidth) * Math.PI) / 2)
    }

    const coords: string[] = [`M ${mapX(minAz).toFixed(1)},${mapY(0).toFixed(1)}`]
    for (let az = minAz; az <= maxAz; az += 3) {
      // Combine independent directional horizon lobes smoothly matching solar.ts
      const combinedFrac =
        1 -
        (1 - (morningEastPct / 100) * lobe(az, 95, 78)) *
          (1 - (middaySouthPct / 100) * lobe(az, 180, 78)) *
          (1 - (afternoonWestPct / 100) * lobe(az, 265, 78))
      const horizonAlt = Math.min(66, combinedFrac * 58)
      coords.push(`L ${mapX(az).toFixed(1)},${mapY(horizonAlt).toFixed(1)}`)
    }
    coords.push(`L ${mapX(maxAz).toFixed(1)},${mapY(0).toFixed(1)} Z`)
    return coords.join(' ')
  }, [selectedPlane, plotW, plotH])

  return (
    <div className="bg-white border border-[#D9D4C9] rounded-md p-5 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5A5F5A]">
            Sun Path &amp; Roof Aspect Alignment ({latLabel})
          </h3>
          <p className="text-xs text-[#5A5F5A] mt-0.5">
            Seasonal solar <GlossaryTerm id="sun-altitude">altitude</GlossaryTerm> &amp;{' '}
            <GlossaryTerm id="azimuth">azimuth</GlossaryTerm> arcs overlaid against each roof
            plane&apos;s surface normal and shade horizons.
          </p>
        </div>
        <div className="flex items-center gap-4 text-[11px] font-mono-num text-[#5A5F5A]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#C45514] inline-block" /> Jun 21
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#1D5B79] inline-block" /> Mar/Sep 21
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#171917] inline-block" /> Dec 21
          </span>
        </div>
      </div>

      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto min-w-[460px]">
          {[0, 30, 60, 90].map((alt) => (
            <g key={alt}>
              <line
                x1={padL}
                y1={mapY(alt)}
                x2={W - padR}
                y2={mapY(alt)}
                stroke={alt === 0 ? '#C8C3B8' : '#EAE6DD'}
                strokeWidth="1"
                strokeDasharray={alt === 0 ? undefined : '2 3'}
              />
              <text
                x={padL - 6}
                y={mapY(alt) + 3}
                textAnchor="end"
                fontSize="9"
                fill="#5A5F5A"
                fontFamily="IBM Plex Mono, monospace"
              >
                {alt}°
              </text>
            </g>
          ))}

          {[
            { az: 90, label: 'E 90°' },
            { az: 135, label: 'SE 135°' },
            { az: 180, label: 'S 180°' },
            { az: 225, label: 'SW 225°' },
            { az: 270, label: 'W 270°' },
          ].map((tick) => (
            <g key={tick.az}>
              <line
                x1={mapX(tick.az)}
                y1={padT}
                x2={mapX(tick.az)}
                y2={padT + plotH}
                stroke={tick.az === 180 ? '#D9D4C9' : '#F0EDE6'}
                strokeWidth={tick.az === 180 ? 1.2 : 1}
              />
              <text
                x={mapX(tick.az)}
                y={H - 9}
                textAnchor="middle"
                fontSize="9.5"
                fill={tick.az === 180 ? '#171917' : '#5A5F5A'}
                fontWeight={tick.az === 180 ? 600 : 400}
                fontFamily="IBM Plex Mono, monospace"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {shadeHorizonPath && (
            <path d={shadeHorizonPath} fill="#1B5E3A" opacity="0.18" stroke="#1B5E3A" strokeOpacity="0.35" strokeWidth="1" />
          )}

          <polyline fill="none" stroke="#C45514" strokeWidth="2.2" points={toPolyline(paths.summer)} />
          <polyline fill="none" stroke="#1D5B79" strokeWidth="1.9" points={toPolyline(paths.equinox)} />
          <polyline fill="none" stroke="#171917" strokeWidth="1.9" points={toPolyline(paths.winter)} />

          {[
            { pts: paths.summer, color: '#C45514', label: 'Jun' },
            { pts: paths.equinox, color: '#1D5B79', label: 'Eq' },
            { pts: paths.winter, color: '#171917', label: 'Dec' },
          ].map((curve) => {
            const noon = curve.pts.find((p) => Math.abs(p.hour - 12) < 0.1)
            if (!noon) return null
            return (
              <g key={curve.label}>
                <circle cx={mapX(noon.azimuthDeg)} cy={mapY(noon.altitudeDeg)} r="3" fill={curve.color} />
                <text
                  x={mapX(noon.azimuthDeg) + 6}
                  y={mapY(noon.altitudeDeg) + 3}
                  fontSize="9"
                  fontWeight="600"
                  fill={curve.color}
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {Math.round(noon.altitudeDeg)}°
                </text>
              </g>
            )
          })}

          {planes.map((plane) => {
            if (!plane.enabled) return null
            const idealSunAlt = Math.max(5, Math.min(88, 90 - plane.tiltDeg))
            if (plane.azimuthDeg < minAz || plane.azimuthDeg > maxAz) return null
            const cx = mapX(plane.azimuthDeg)
            const cy = mapY(idealSunAlt)
            const isSel = plane.id === selectedPlane?.id
            return (
              <g key={plane.id}>
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSel ? 10 : 7}
                  fill={plane.color}
                  fillOpacity="0.16"
                  stroke={plane.color}
                  strokeWidth={isSel ? 2 : 1.4}
                />
                <circle cx={cx} cy={cy} r="2.8" fill={plane.color} />
                <text
                  x={cx}
                  y={cy - 12}
                  textAnchor="middle"
                  fontSize="9"
                  fontWeight="600"
                  fill="#171917"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {azimuthToCardinal(plane.azimuthDeg)} {plane.tiltDeg.toFixed(0)}°
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      {/* Clean Ranked Roof Plane Table */}
      {analyses.length > 0 && (
        <div className="pt-3 border-t border-[#E6E2D8] overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-[#E6E2D8] text-[11px] text-[#5A5F5A]">
                <th className="py-1.5 pr-3 font-medium">Priority</th>
                <th className="py-1.5 px-3 font-medium">Roof Plane</th>
                <th className="py-1.5 px-3 font-medium">
                  <GlossaryTerm id="azimuth">Aspect</GlossaryTerm> &amp;{' '}
                  <GlossaryTerm id="pitch">Tilt</GlossaryTerm>
                </th>
                <th className="py-1.5 px-3 font-medium text-right">Max Fit</th>
                <th className="py-1.5 px-3 font-medium text-right">
                  <GlossaryTerm id="specific-yield">Specific Yield</GlossaryTerm>
                </th>
                <th className="py-1.5 pl-3 font-medium text-right">Rating</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EDE6] font-mono-num">
              {analyses.map((a, idx) => (
                <tr key={a.planeId}>
                  <td className="py-2 pr-3 text-[#5A5F5A]">#{idx + 1}</td>
                  <td className="py-2 px-3 font-sans font-medium text-[#171917]">{a.planeName}</td>
                  <td className="py-2 px-3 text-[#5A5F5A]">
                    {azimuthToCardinal(a.azimuthDeg)} {a.azimuthDeg}° / {a.tiltDeg.toFixed(0)}°
                  </td>
                  <td className="py-2 px-3 text-right text-[#171917]">{a.maxPanels}</td>
                  <td className="py-2 px-3 text-right text-[#171917]">
                    {Math.round(a.specificYieldKwhPerKw)} kWh/kW
                  </td>
                  <td className="py-2 pl-3 text-right font-sans font-medium text-[#171917]">
                    {a.fitnessScorePct}% ({a.rating})
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
