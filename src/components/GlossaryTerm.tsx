import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GLOSSARY, type GlossaryTermId } from '../data/glossary'

interface GlossaryTermProps {
  id: GlossaryTermId
  /** Visible inline label (defaults to the glossary entry title if omitted) */
  children?: React.ReactNode
  /** Use light dashed underline styling when rendered on dark surfaces */
  inverse?: boolean
  className?: string
}

interface TooltipCoords {
  left: number
  top: number
  placement: 'above' | 'below'
  arrowLeft: number
}

const TOOLTIP_WIDTH = 288
const VIEWPORT_PADDING = 12

export const GlossaryTerm: React.FC<GlossaryTermProps> = ({
  id,
  children,
  inverse = false,
  className = '',
}) => {
  const entry = GLOSSARY[id]
  const tooltipId = useId()
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<TooltipCoords | null>(null)

  const updatePosition = useCallback(() => {
    const el = triggerRef.current
    if (!el || typeof window === 'undefined') return
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    const effectiveWidth = Math.min(TOOLTIP_WIDTH, vw - VIEWPORT_PADDING * 2)
    const centerX = rect.left + rect.width / 2
    const left = Math.max(
      VIEWPORT_PADDING,
      Math.min(vw - effectiveWidth - VIEWPORT_PADDING, centerX - effectiveWidth / 2),
    )
    const arrowLeft = Math.max(14, Math.min(effectiveWidth - 14, centerX - left))
    const placement: 'above' | 'below' = rect.top < 155 ? 'below' : 'above'
    const top = placement === 'above' ? rect.top - 8 : rect.bottom + 8
    setCoords({ left, top, placement, arrowLeft })
  }, [])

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
      if (e.key === 'Escape') setOpen(false)
    }
    const handlePointerDown = (e: MouseEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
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

  const underlineStyle = inverse
    ? 'decoration-[#C8C3B8]/80 hover:decoration-white'
    : 'decoration-[#868B84] hover:decoration-[#C45514]'

  return (
    <>
      <span
        ref={triggerRef}
        tabIndex={0}
        role="term"
        aria-describedby={open ? tooltipId : undefined}
        onMouseEnter={openTooltip}
        onMouseLeave={closeTooltip}
        onFocus={openTooltip}
        onBlur={closeTooltip}
        onClick={(e) => {
          e.stopPropagation()
          if (open) {
            closeTooltip()
          } else {
            openTooltip()
          }
        }}
        className={`underline decoration-dashed decoration-1 underline-offset-[3px] cursor-help transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-[#C45514] rounded-xs print:no-underline ${underlineStyle} ${className}`}
      >
        {children ?? entry.title}
      </span>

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
            className="pointer-events-none z-[2500] rounded bg-[#171917] px-3 py-2.5 text-[11px] font-normal font-sans leading-relaxed text-[#E6E2D8] shadow-lg border border-[#2C302C] normal-case tracking-normal text-left print:hidden"
          >
            <span className="block font-semibold text-[#F5F3EE] mb-0.5 text-[11.5px]">
              {entry.title}
            </span>
            <span className="block">{entry.definition}</span>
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
    </>
  )
}
