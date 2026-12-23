import { Info } from 'lucide-react'
import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface InfoTooltipProps {
  text: string
  label?: string
  align?: 'left' | 'center' | 'right'
}

interface TooltipCoords {
  left: number
  top: number
  placement: 'above' | 'below'
  arrowLeft: number
}

const TOOLTIP_WIDTH = 264
const VIEWPORT_PADDING = 12

export const InfoTooltip: React.FC<InfoTooltipProps> = ({
  text,
  label = 'How this affects the estimate',
  align = 'center',
}) => {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<TooltipCoords | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const tooltipId = useId()

  const updatePosition = useCallback(() => {
    const el = buttonRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const effectiveWidth = Math.min(TOOLTIP_WIDTH, vw - VIEWPORT_PADDING * 2)
    const centerX = rect.left + rect.width / 2
    const preferredLeft =
      align === 'left'
        ? rect.left - 8
        : align === 'right'
          ? rect.right - effectiveWidth + 8
          : centerX - effectiveWidth / 2
    const left = Math.max(
      VIEWPORT_PADDING,
      Math.min(vw - effectiveWidth - VIEWPORT_PADDING, preferredLeft),
    )
    const arrowLeft = Math.max(12, Math.min(effectiveWidth - 12, centerX - left))
    const placement: 'above' | 'below' = rect.top < 145 ? 'below' : 'above'
    const top = placement === 'above' ? rect.top - 8 : rect.bottom + 8
    setCoords({ left, top, placement, arrowLeft })
  }, [align])

  const openTooltip = useCallback(() => {
    updatePosition()
    setOpen(true)
  }, [updatePosition])

  const closeTooltip = useCallback(() => {
    setOpen(false)
  }, [])

  useEffect(() => {
    if (!open) return
    const handleScrollOrResize = () => updatePosition()
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    const handlePointerDown = (e: MouseEvent) => {
      if (buttonRef.current && !buttonRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('scroll', handleScrollOrResize, true)
    window.addEventListener('resize', handleScrollOrResize)
    window.addEventListener('keydown', handleKeyDown)
    document.addEventListener('mousedown', handlePointerDown)
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true)
      window.removeEventListener('resize', handleScrollOrResize)
      window.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [open, updatePosition])

  return (
    <span
      className="relative inline-flex items-center align-middle"
      onMouseEnter={openTooltip}
      onMouseLeave={closeTooltip}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-describedby={open ? tooltipId : undefined}
        onFocus={openTooltip}
        onBlur={closeTooltip}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (open) closeTooltip()
          else openTooltip()
        }}
        className="inline-flex items-center justify-center rounded-full text-[#868B84] hover:text-[#171917] focus:text-[#171917] focus:outline-none focus-visible:ring-1 focus-visible:ring-[#C45514] cursor-help transition-colors p-0.5"
      >
        <Info className="w-3.5 h-3.5" aria-hidden="true" />
      </button>

      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            id={tooltipId}
            role="tooltip"
            style={{
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${Math.min(TOOLTIP_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2)}px`,
              transform: coords.placement === 'above' ? 'translateY(-100%)' : undefined,
            }}
            className="pointer-events-none z-[2500] rounded bg-[#171917] px-3 py-2 text-[11px] font-normal font-sans leading-relaxed text-[#F5F3EE] shadow-lg border border-[#2C302C] normal-case tracking-normal text-left print:hidden"
          >
            {text}
            <span
              aria-hidden="true"
              style={{ left: `${coords.arrowLeft}px` }}
              className={
                coords.placement === 'above'
                  ? 'absolute top-full -ml-1 -mt-px border-4 border-transparent border-t-[#171917]'
                  : 'absolute bottom-full -ml-1 -mb-px border-4 border-transparent border-b-[#171917]'
              }
            />
          </span>,
          document.body,
        )}
    </span>
  )
}
