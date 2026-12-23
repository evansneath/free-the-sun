import React, { useEffect, useRef, useState } from 'react'

interface NumericInputProps {
  id?: string
  value: number
  min: number
  max: number
  /** Allow decimal digits (default: true). Set false for integer-only fields. */
  allowDecimal?: boolean
  /** Optional decimal places to round to on commit (e.g., 0 for integers, 2 for dollars). */
  roundDecimals?: number
  /** Optional fallback if cleared completely and blurred (defaults to current `value`). */
  fallback?: number
  /** Optional step size for ArrowUp / ArrowDown keyboard shortcuts */
  arrowStep?: number
  /** When true, clearing the box immediately commits `min` (useful for $0 optional rebate inputs) */
  commitMinWhenCleared?: boolean
  prefix?: string
  suffix?: string
  placeholder?: string
  className?: string
  onCommit: (next: number) => void
}

/**
 * Ergonomic numeric text input that never snaps back mid-keystroke while still keeping
 * downstream calculations accurate:
 * - Values within `[min, max]` commit live on every keystroke.
 * - Values above `max` commit `max` live (so calculations never stay stuck on a stale prefix
 *   like `11` when typing `111` past an upper safety limit) and highlight the field until blur.
 * - Values below `min` wait until blur/Enter so multi-digit numbers (e.g. typing `4` → `435`
 *   when `min=200`) are effortless to enter, while Escape cleanly cancels back to the pre-edit value.
 */
export const NumericInput: React.FC<NumericInputProps> = ({
  id,
  value,
  min,
  max,
  allowDecimal = true,
  roundDecimals,
  fallback,
  arrowStep,
  commitMinWhenCleared = false,
  prefix,
  suffix,
  placeholder,
  className = 'w-full rounded border border-[#C8C3B8] bg-[#FAF9F6] px-3 py-2 text-sm font-mono-num text-[#171917] focus:outline-none focus:border-[#171917]',
  onCommit,
}) => {
  const [draft, setDraft] = useState(() => String(value))
  const [focused, setFocused] = useState(false)
  const preEditValueRef = useRef<number>(value)
  const revertingRef = useRef<boolean>(false)

  useEffect(() => {
    if (!focused) {
      setDraft(String(value))
      preEditValueRef.current = value
    }
  }, [value, focused])

  const normalize = (n: number): number => {
    const clamped = Math.max(min, Math.min(max, n))
    if (roundDecimals !== undefined) {
      const factor = Math.pow(10, roundDecimals)
      return Math.round(clamped * factor) / factor
    }
    return clamped
  }

  const commitDraft = (raw: string) => {
    const trimmed = raw.trim()
    const parsed = Number(trimmed)
    if (trimmed === '' || !Number.isFinite(parsed)) {
      const restored = normalize(fallback ?? value)
      setDraft(String(restored))
      if (restored !== value) onCommit(restored)
      return
    }
    const finalVal = normalize(parsed)
    setDraft(String(finalVal))
    onCommit(finalVal)
  }

  const parsedDraft = draft.trim() !== '' && draft !== '.' ? Number(draft) : NaN
  const isDraftAboveMax = focused && Number.isFinite(parsedDraft) && parsedDraft > max

  const suffixPaddingClass = !suffix
    ? ''
    : suffix.length <= 1
      ? 'pr-8'
      : suffix.length <= 3
        ? 'pr-11'
        : suffix.length <= 5
          ? 'pr-14'
          : 'pr-16'

  const inputEl = (
    <input
      id={id}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      placeholder={placeholder}
      title={isDraftAboveMax ? `Maximum supported value is ${max.toLocaleString()}` : undefined}
      value={draft}
      onFocus={() => {
        revertingRef.current = false
        preEditValueRef.current = value
        setFocused(true)
      }}
      onChange={(e) => {
        const raw = e.target.value
        const sanitized = allowDecimal
          ? raw.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
          : raw.replace(/[^0-9]/g, '')
        setDraft(sanitized)
        if (sanitized === '') {
          if (commitMinWhenCleared) {
            onCommit(normalize(min))
          }
          return
        }
        if (sanitized !== '.' && !sanitized.endsWith('.')) {
          const parsed = Number(sanitized)
          if (Number.isFinite(parsed)) {
            if (parsed >= min && parsed <= max) {
              onCommit(normalize(parsed))
            } else if (parsed > max) {
              // Commit safety ceiling immediately instead of leaving calculations stuck on prior prefix
              onCommit(normalize(max))
            }
          }
        }
      }}
      onBlur={() => {
        if (revertingRef.current) {
          revertingRef.current = false
          setFocused(false)
          return
        }
        setFocused(false)
        commitDraft(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          revertingRef.current = true
          const original = preEditValueRef.current
          setDraft(String(original))
          setFocused(false)
          if (original !== value) {
            onCommit(original)
          }
          e.currentTarget.blur()
        } else if (arrowStep && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault()
          const currentNum = Number(draft)
          const base = Number.isFinite(currentNum) && draft.trim() !== '' ? currentNum : value
          const delta = e.key === 'ArrowUp' ? arrowStep : -arrowStep
          const next = normalize(base + delta)
          setDraft(String(next))
          onCommit(next)
        }
      }}
      className={`${
        prefix || suffix
          ? `${className} ${prefix ? 'pl-7' : ''} ${suffixPaddingClass}`
          : className
      }${isDraftAboveMax ? ' border-[#B45309] ring-1 ring-[#B45309]/40' : ''}`}
    />
  )

  if (!prefix && !suffix) return inputEl

  return (
    <div className="relative">
      {prefix && (
        <span className="pointer-events-none select-none absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono-num text-[#5A5F5A]">
          {prefix}
        </span>
      )}
      {inputEl}
      {suffix && (
        <span className="pointer-events-none select-none absolute right-3 top-1/2 -translate-y-1/2 text-xs font-mono-num text-[#5A5F5A]">
          {suffix}
        </span>
      )}
    </div>
  )
}
