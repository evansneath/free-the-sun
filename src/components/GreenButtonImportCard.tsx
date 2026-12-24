import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import React, { useCallback, useRef, useState } from 'react'
import { MONTH_NAMES } from '../data/climate'
import type { CsvColumnMapping, ImportedLoadTelemetry } from '../types/models'
import {
  aggregateParsedFiles,
  mergeImportedLoadTelemetry,
  parseIntervalCsv,
  parseIntervalFile,
  type CsvNeedsMappingResult,
  type ParsedFileResult,
} from '../utils/intervalDataParser'

interface GreenButtonImportCardProps {
  importedLoad: ImportedLoadTelemetry | null
  extrapolationScale: number
  onImportLoad: (next: ImportedLoadTelemetry | null) => void
}

const UNIT_OPTIONS: Array<{ value: CsvColumnMapping['units']; label: string }> = [
  { value: 'kwh', label: 'kWh (energy per interval)' },
  { value: 'wh', label: 'Wh (watt-hours per interval)' },
  { value: 'kw', label: 'kW (average power)' },
  { value: 'w', label: 'W (watts)' },
]

export const GreenButtonImportCard: React.FC<GreenButtonImportCardProps> = React.memo(
  ({ importedLoad, extrapolationScale, onImportLoad }) => {
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const [isDragging, setIsDragging] = useState(false)
    const [isParsing, setIsParsing] = useState(false)
    const [errorMsg, setErrorMsg] = useState<string | null>(null)
    const [pendingMapping, setPendingMapping] = useState<CsvNeedsMappingResult | null>(null)
    const [draftMapping, setDraftMapping] = useState<CsvColumnMapping | null>(null)
    const [pendingMergeMode, setPendingMergeMode] = useState<'replace' | 'merge'>('replace')
    const [pendingParsedFiles, setPendingParsedFiles] = useState<ParsedFileResult[]>([])

    const commitParsedFiles = useCallback(
      (parsedOk: ParsedFileResult[], mode: 'replace' | 'merge') => {
        if (parsedOk.length === 0) return
        const aggregated = aggregateParsedFiles(parsedOk)
        const measuredCount = aggregated.measuredMonths.filter(Boolean).length

        if (measuredCount === 0) {
          const maxDays = Math.max(0, ...aggregated.measuredDaysByMonth)
          setErrorMsg(
            `Parsed ${aggregated.readingCount.toLocaleString()} readings, but no calendar month reached the 14-day minimum (highest month had ${maxDays} day${maxDays === 1 ? '' : 's'}). Select multiple monthly/weekly files together or upload a full-month export.`,
          )
          return
        }

        const nextTelemetry =
          mode === 'merge' && importedLoad
            ? mergeImportedLoadTelemetry(importedLoad, aggregated)
            : aggregated

        setErrorMsg(null)
        setPendingMapping(null)
        setDraftMapping(null)
        setPendingParsedFiles([])
        onImportLoad(nextTelemetry)
      },
      [importedLoad, onImportLoad],
    )

    const processFiles = useCallback(
      async (fileList: FileList | File[], mode: 'replace' | 'merge') => {
        const files = Array.from(fileList)
        if (files.length === 0) return

        setIsParsing(true)
        setErrorMsg(null)

        try {
          const parsedOk: ParsedFileResult[] = []
          const errors: string[] = []
          let firstNeedsMapping: CsvNeedsMappingResult | null = null

          for (const file of files) {
            if (file.size > 50 * 1024 * 1024) {
              errors.push(`${file.name}: file exceeds 50 MB limit.`)
              continue
            }
            const text = await file.text()
            const outcome = parseIntervalFile(text, file.name)
            if (outcome.status === 'ok') {
              parsedOk.push(outcome)
            } else if (outcome.status === 'needs-mapping') {
              if (!firstNeedsMapping) {
                firstNeedsMapping = outcome
              }
            } else {
              errors.push(`${file.name}: ${outcome.message}`)
            }
          }

          if (firstNeedsMapping) {
            setPendingMapping(firstNeedsMapping)
            setDraftMapping(firstNeedsMapping.suggestedMapping)
            setPendingMergeMode(mode)
            setPendingParsedFiles(parsedOk)
            if (errors.length > 0) {
              setErrorMsg(errors.join(' '))
            }
            return
          }

          if (parsedOk.length === 0) {
            setErrorMsg(
              errors.length > 0
                ? errors.join(' ')
                : 'No valid Green Button XML or interval CSV files were found.',
            )
            return
          }

          commitParsedFiles(parsedOk, mode)
          if (errors.length > 0) {
            setErrorMsg(`Imported valid files, but skipped: ${errors.join(' ')}`)
          }
        } catch {
          setErrorMsg('Failed to read selected file(s). Please verify the file is a valid .xml or .csv.')
        } finally {
          setIsParsing(false)
        }
      },
      [commitParsedFiles],
    )

    const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        const mode = importedLoad ? 'merge' : 'replace'
        void processFiles(e.target.files, mode)
      }
      e.target.value = ''
    }

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      setIsDragging(false)
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const mode = importedLoad ? 'merge' : 'replace'
        void processFiles(e.dataTransfer.files, mode)
      }
    }

    const handleApplyCustomMapping = () => {
      if (!pendingMapping || !draftMapping) return
      const res = parseIntervalCsv(pendingMapping.rawText, pendingMapping.fileName, draftMapping)
      if (res.status !== 'ok') {
        setErrorMsg(
          res.status === 'error'
            ? res.message
            : 'Could not parse rows with this column mapping. Try another date or usage column.',
        )
        return
      }
      commitParsedFiles([...pendingParsedFiles, res], pendingMergeMode)
    }

    const measuredCount = importedLoad
      ? importedLoad.measuredMonths.filter(Boolean).length
      : 0
    const isFullYear = measuredCount === 12
    const annualMeasuredKwh = importedLoad
      ? importedLoad.monthlyMeasuredKwh.reduce<number>((sum, v) => sum + (v ?? 0), 0)
      : 0
    const highestPeakKw = importedLoad
      ? Math.max(
          0,
          ...importedLoad.measuredPeakKwByMonth.map((v) => v ?? 0),
        )
      : 0

    return (
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDragging(false)
        }}
        onDrop={handleDrop}
        className={`bg-white border rounded-md p-5 sm:p-6 space-y-4 transition-colors ${
          isDragging && importedLoad
            ? 'border-[#C45514] ring-1 ring-[#C45514]/30'
            : 'border-[#D9D4C9]'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".xml,.csv,text/xml,application/xml,text/csv"
          multiple
          onChange={handleFileInputChange}
          className="hidden"
          aria-label="Import Green Button XML or interval CSV files"
        />

        {!importedLoad ? (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-mono-num uppercase tracking-wider px-2 py-0.5 rounded bg-[#FAF9F6] border border-[#D9D4C9] text-[#C45514] font-semibold">
                    Optional · High-Precision Mode
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#5A5F5A]">
                    <Lock className="w-3 h-3 text-[#1B5E3A]" />
                    100% browser-local · Never uploaded
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-[#171917] mt-1.5">
                  Have actual smart-meter or battery data? Import Green Button (.xml / .csv)
                </h3>
                <p className="text-xs text-[#5A5F5A] mt-0.5 leading-relaxed max-w-2xl">
                  Skip estimating habits by dropping a <strong>Green Button ESPI XML</strong>,{' '}
                  <strong>utility interval CSV</strong>, or <strong>Tesla Powerwall / Enphase Home Load CSV</strong>{' '}
                  (single full-year file or multiple monthly files). A full 12-month import replaces
                  the questionnaire below with direct 8,760-hour replay; partial-year imports use
                  your habits below to extrapolate missing months.
                </p>
              </div>
            </div>

            <div
              className={`rounded-md border border-dashed px-4 py-4 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                isDragging
                  ? 'border-[#C45514] bg-[#FCF5F0]'
                  : 'border-[#C8C3B8] bg-[#FAF9F6] hover:border-[#171917]'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-md bg-white border border-[#D9D4C9] flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-4 h-4 text-[#C45514]" />
                </div>
                <div className="text-xs min-w-0">
                  <div className="font-medium text-[#171917]">
                    {isParsing
                      ? 'Parsing interval data locally...'
                      : 'Drag & drop .xml or .csv files here, or browse'}
                  </div>
                  <div className="text-[11px] text-[#5A5F5A] mt-0.5">
                    Supports 5-min, 15-min, 30-min &amp; hourly intervals · Multi-file merge enabled
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={isParsing}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded bg-[#171917] hover:bg-[#2F3437] text-[#F5F3EE] text-xs font-semibold transition-colors shrink-0 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                Import XML / CSV
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Active Telemetry Header */}
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EEF6F0] border border-[#B6D6BF] text-[#1B5E3A] text-[11px] font-semibold">
                    <CheckCircle2 className="w-3 h-3" />
                    {isFullYear
                      ? 'Full Year Imported (12/12 months)'
                      : `Partial Year Imported (${measuredCount}/12 months)`}
                  </span>
                  <span className="text-[11px] font-mono-num text-[#5A5F5A]">
                    {importedLoad.sourceLabel}
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-[#171917]">
                  {isFullYear
                    ? 'Using Your Imported Historical Meter Data for 8,760-Hour Simulation'
                    : 'Blending Imported Meter Data with Step 01 Seasonal Extrapolation'}
                </h3>
                <p className="text-xs text-[#5A5F5A] leading-relaxed">
                  {isFullYear
                    ? 'All 12 calendar months are measured directly from your files. Household estimation questions below are hidden, and Step 04 monthly consumption is locked to your actual interval totals.'
                    : `${measuredCount} measured month${measuredCount === 1 ? '' : 's'} replay directly from your files; the remaining ${12 - measuredCount} missing month${12 - measuredCount === 1 ? '' : 's'} are extrapolated from Step 01 (scaled ×${extrapolationScale.toFixed(2)} to match your measured usage).`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isParsing}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#C8C3B8] bg-[#FAF9F6] hover:border-[#171917] text-xs font-medium text-[#171917] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add files
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null)
                    setPendingMapping(null)
                    setDraftMapping(null)
                    onImportLoad(null)
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded border border-[#E5C5C5] bg-[#FDF7F7] hover:border-[#9F2323] text-xs font-medium text-[#9F2323] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear data
                </button>
              </div>
            </div>

            {/* Key Telemetry Metrics Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 border-t border-l border-[#E6E2D8] bg-[#FAF9F6] rounded-xs overflow-hidden">
              <div className="px-3 py-2 border-r border-b border-[#E6E2D8]">
                <div className="text-[10px] uppercase tracking-wider text-[#5A5F5A]">Date Range</div>
                <div className="text-xs font-mono-num font-semibold text-[#171917] mt-0.5">
                  {importedLoad.dateRangeStartIso} → {importedLoad.dateRangeEndIso}
                </div>
              </div>
              <div className="px-3 py-2 border-r border-b border-[#E6E2D8]">
                <div className="text-[10px] uppercase tracking-wider text-[#5A5F5A]">
                  Granularity
                </div>
                <div className="text-xs font-mono-num font-semibold text-[#171917] mt-0.5">
                  {importedLoad.intervalMinutes}-min · {importedLoad.readingCount.toLocaleString()} pts
                </div>
              </div>
              <div className="px-3 py-2 border-r border-b border-[#E6E2D8]">
                <div className="text-[10px] uppercase tracking-wider text-[#5A5F5A]">
                  Measured Peak / Night
                </div>
                <div className="text-xs font-mono-num font-semibold text-[#171917] mt-0.5">
                  {highestPeakKw.toFixed(1)} kW peak · {importedLoad.overnightBaseloadKw.toFixed(2)} kW base
                </div>
              </div>
              <div className="px-3 py-2 border-r border-b border-[#E6E2D8]">
                <div className="text-[10px] uppercase tracking-wider text-[#5A5F5A]">
                  {isFullYear ? 'Measured Annual Total' : 'Measured Months Total'}
                </div>
                <div className="text-xs font-mono-num font-semibold text-[#171917] mt-0.5">
                  {annualMeasuredKwh.toLocaleString()} kWh ({measuredCount}/12 mo)
                </div>
              </div>
            </div>

            {/* 12-Month Coverage Strip */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5A5F5A]">
                <span className="font-medium text-[#171917]">Monthly Telemetry Coverage</span>
                <div className="flex items-center gap-3 font-mono-num text-[10px]">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-xs bg-[#1B5E3A] inline-block" /> Measured
                  </span>
                  {!isFullYear && (
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-xs bg-[#D9D4C9] inline-block" /> Extrapolated
                    </span>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                {MONTH_NAMES.map((name, idx) => {
                  const isM = importedLoad.measuredMonths[idx]
                  const kwh = importedLoad.monthlyMeasuredKwh[idx]
                  const days = importedLoad.measuredDaysByMonth[idx]
                  return (
                    <div
                      key={name}
                      title={
                        isM
                          ? `${name}: ${kwh?.toLocaleString() ?? 0} kWh measured across ${days} days (15m burst ×${importedLoad.burstRatio15MinByMonth[idx]?.toFixed(2) ?? '1.18'})`
                          : `${name}: Not in uploaded file (${days} days found) — extrapolated from Step 01`
                      }
                      className={`rounded border px-1.5 py-1.5 text-center font-mono-num ${
                        isM
                          ? 'bg-[#EEF6F0] border-[#B6D6BF] text-[#1B5E3A]'
                          : 'bg-[#FAF9F6] border-[#E6E2D8] text-[#868B84]'
                      }`}
                    >
                      <div className="text-[10px] font-semibold">{name}</div>
                      <div className="text-[10px] mt-0.5">
                        {isM && kwh !== null ? `${kwh.toLocaleString()}` : 'Est.'}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Existing Solar Export Warning */}
            {importedLoad.hasSolarExportsDetected && (
              <div className="rounded-md border border-[#E6C587] bg-[#FEF8EC] p-3.5 flex items-start gap-2.5 text-xs text-[#7C4A03]">
                <AlertTriangle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <div className="font-semibold text-[#7C4A03]">
                    Existing solar exports detected (~
                    {Math.round(importedLoad.exportedKwhDetected).toLocaleString()} kWh
                    {importedLoad.clampedExportIntervals > 0
                      ? ` across ${importedLoad.clampedExportIntervals.toLocaleString()} intervals`
                      : ''}
                    )
                  </div>
                  <p>
                    Utility meter files only record <em>net grid import/export</em>—they miss solar
                    power your home consumed directly behind the meter, which can understate true
                    household load. If you already have solar panels, upload a gross{' '}
                    <strong>Home Load CSV</strong> exported from your inverter or battery app (e.g.
                    Tesla Powerwall or Enphase) instead. Net-export intervals have been clamped to
                    0 kWh.
                  </p>
                </div>
              </div>
            )}

            {/* Loaded File Names */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5A5F5A] pt-1 border-t border-[#E6E2D8]">
              <span className="truncate">
                Loaded file{importedLoad.fileNames.length === 1 ? '' : 's'}:{' '}
                <strong className="font-mono-num text-[#171917]">
                  {importedLoad.fileNames.slice(0, 3).join(', ')}
                  {importedLoad.fileNames.length > 3
                    ? ` +${importedLoad.fileNames.length - 3} more`
                    : ''}
                </strong>
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                <Lock className="w-3 h-3 text-[#1B5E3A]" />
                Processed locally in browser
              </span>
            </div>
          </div>
        )}

        {/* Inline Fallback CSV Column Mapper */}
        {pendingMapping && draftMapping && (
          <div className="rounded-md border border-[#C45514]/50 bg-[#FCF5F0] p-4 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#171917]">
                  Map CSV Columns for &ldquo;{pendingMapping.fileName}&rdquo;
                </div>
                <p className="text-[11px] text-[#5A5F5A] mt-0.5">
                  We couldn&apos;t automatically identify this file&apos;s headers. Choose the
                  timestamp and usage columns below:
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPendingMapping(null)
                  setDraftMapping(null)
                }}
                aria-label="Cancel CSV column mapping"
                className="p-1 rounded text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="space-y-1">
                <label className="font-medium text-[#171917] block">Date / Timestamp</label>
                <select
                  value={draftMapping.dateColumnIndex}
                  onChange={(e) =>
                    setDraftMapping({
                      ...draftMapping,
                      dateColumnIndex: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs text-[#171917]"
                >
                  {pendingMapping.headers.map((h, i) => (
                    <option key={i} value={i}>
                      Col {i + 1}: {h || '(blank)'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-medium text-[#171917] block">Start Time (optional)</label>
                <select
                  value={draftMapping.timeColumnIndex ?? -1}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    setDraftMapping({
                      ...draftMapping,
                      timeColumnIndex: v < 0 ? null : v,
                    })
                  }}
                  className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs text-[#171917]"
                >
                  <option value={-1}>None (included in date)</option>
                  {pendingMapping.headers.map((h, i) => (
                    <option key={i} value={i}>
                      Col {i + 1}: {h || '(blank)'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-medium text-[#171917] block">Usage / Power Column</label>
                <select
                  value={draftMapping.valueColumnIndex}
                  onChange={(e) =>
                    setDraftMapping({
                      ...draftMapping,
                      valueColumnIndex: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs text-[#171917]"
                >
                  {pendingMapping.headers.map((h, i) => (
                    <option key={i} value={i}>
                      Col {i + 1}: {h || '(blank)'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-medium text-[#171917] block">Value Units</label>
                <select
                  value={draftMapping.units}
                  onChange={(e) =>
                    setDraftMapping({
                      ...draftMapping,
                      units: e.target.value as CsvColumnMapping['units'],
                    })
                  }
                  className="w-full rounded border border-[#C8C3B8] bg-white px-2.5 py-1.5 text-xs text-[#171917]"
                >
                  {UNIT_OPTIONS.map((u) => (
                    <option key={u.value} value={u.value}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {pendingMapping.previewRows.length > 0 && (
              <div className="overflow-x-auto rounded border border-[#E2DDD2] bg-white">
                <table className="w-full text-[11px] font-mono-num border-collapse">
                  <thead>
                    <tr className="bg-[#FAF9F6] border-b border-[#E2DDD2] text-left">
                      {pendingMapping.headers.map((h, i) => {
                        const isSelected =
                          i === draftMapping.dateColumnIndex ||
                          i === draftMapping.timeColumnIndex ||
                          i === draftMapping.valueColumnIndex
                        return (
                          <th
                            key={i}
                            className={`px-2 py-1 font-semibold whitespace-nowrap ${
                              isSelected ? 'text-[#C45514] bg-[#FCF5F0]' : 'text-[#5A5F5A]'
                            }`}
                          >
                            {h || `Col ${i + 1}`}
                          </th>
                        )
                      })}
                    </tr>
                  </thead>
                  <tbody>
                    {pendingMapping.previewRows.map((row, rIdx) => (
                      <tr key={rIdx} className="border-b last:border-b-0 border-[#EAE6DD]">
                        {pendingMapping.headers.map((_, cIdx) => {
                          const isSelected =
                            cIdx === draftMapping.dateColumnIndex ||
                            cIdx === draftMapping.timeColumnIndex ||
                            cIdx === draftMapping.valueColumnIndex
                          return (
                            <td
                              key={cIdx}
                              className={`px-2 py-1 whitespace-nowrap ${
                                isSelected ? 'text-[#171917] font-medium bg-[#FCF5F0]/50' : 'text-[#5A5F5A]'
                              }`}
                            >
                              {row[cIdx] ?? ''}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingMapping(null)
                  setDraftMapping(null)
                }}
                className="px-3 py-1.5 rounded border border-[#C8C3B8] bg-white text-xs text-[#5A5F5A] hover:text-[#171917] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyCustomMapping}
                className="px-3.5 py-1.5 rounded bg-[#C45514] hover:bg-[#A8470F] text-white text-xs font-semibold cursor-pointer"
              >
                Apply Mapping &amp; Import
              </button>
            </div>
          </div>
        )}

        {/* Parse / Validation Error Banner */}
        {errorMsg && (
          <div className="rounded-md border border-[#F0C7C7] bg-[#FDF2F2] px-3.5 py-2.5 text-xs text-[#9F2323] flex items-start justify-between gap-2">
            <span className="leading-relaxed">{errorMsg}</span>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              aria-label="Dismiss import error"
              className="opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    )
  },
)
