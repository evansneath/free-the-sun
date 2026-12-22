import { ArrowDown, ArrowUp } from 'lucide-react'
import React from 'react'

interface StepFooterNavProps {
  prevId?: string
  prevLabel?: string
  nextId?: string
  nextLabel?: string
  nextDisabled?: boolean
  nextDisabledReason?: string
  summaryNote?: string
  onNavigate: (sectionId: string) => void
}

export const StepFooterNav: React.FC<StepFooterNavProps> = ({
  prevId,
  prevLabel,
  nextId,
  nextLabel,
  nextDisabled = false,
  nextDisabledReason,
  summaryNote,
  onNavigate,
}) => {
  return (
    <div className="mt-8 pt-5 border-t border-[#D9D4C9] flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-4">
        {prevId && (
          <button
            type="button"
            onClick={() => onNavigate(prevId)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A5F5A] hover:text-[#171917] transition-colors cursor-pointer"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            {prevLabel ?? 'Previous'}
          </button>
        )}
        {summaryNote && (
          <span
            className={`text-xs font-mono-num hidden sm:inline ${
              nextDisabled ? 'text-[#C45514] font-medium' : 'text-[#5A5F5A]'
            }`}
          >
            {summaryNote}
          </span>
        )}
      </div>

      {nextId && nextLabel && (
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            disabled={nextDisabled}
            title={nextDisabled ? nextDisabledReason : undefined}
            onClick={() => {
              if (!nextDisabled) onNavigate(nextId)
            }}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-md text-xs font-medium tracking-wide transition-colors ${
              nextDisabled
                ? 'bg-[#D9D4C9] text-[#5A5F5A] cursor-not-allowed'
                : 'bg-[#171917] text-[#F5F3EE] hover:bg-[#2C302C] cursor-pointer'
            }`}
          >
            <span>{nextLabel}</span>
            <ArrowDown
              className={`w-3.5 h-3.5 ${nextDisabled ? 'text-[#868B84]' : 'text-[#E8844A]'}`}
            />
          </button>
          {nextDisabled && nextDisabledReason && (
            <span className="text-[11px] text-[#C45514] font-medium">
              {nextDisabledReason}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
