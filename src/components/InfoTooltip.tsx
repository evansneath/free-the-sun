import { Info } from 'lucide-react'
import React, { useId, useState } from 'react'

interface InfoTooltipProps {
  text: string
  label?: string
  align?: 'left' | 'center' | 'right'
}

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  text,
  label = 'How this affects the estimate',
  align = 'center',
}) => {
  const [open, setOpen] = useState(false)
  const tooltipId = useId()

  const positionClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2'

  const arrowClass =
    align === 'left'
      ? 'left-2'
      : align === 'right'
        ? 'right-2'
        : 'left-1/2 -translate-x-1/2'

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOpen((prev) => !prev)
        }}
        className="inline-flex items-center justify-center rounded-full text-[#868B84] hover:text-[#171917] focus:text-[#171917] focus:outline-none cursor-help transition-colors p-0.5"
      >
        <Info className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className={`pointer-events-none absolute bottom-full mb-2 ${positionClass} z-[1600] w-64 max-w-[calc(100vw-2.5rem)] rounded bg-[#171917] px-3 py-2 text-[11px] font-normal leading-relaxed text-[#F5F3EE] shadow-md border border-[#2C302C] normal-case tracking-normal text-left`}
        >
          {text}
          <span
            aria-hidden="true"
            className={`absolute top-full ${arrowClass} -mt-px border-4 border-transparent border-t-[#171917]`}
          />
        </span>
      )}
    </span>
  )
}
