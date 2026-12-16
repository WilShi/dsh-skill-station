import React, { useEffect, useRef, type JSX, type ReactNode } from 'react'
import { MarketIcon } from './MarketIcon.tsx'
import type { MarketTranslate } from './market-types.ts'

export function MarketDialog({ title, onClose, children, footer, wide = false, t }: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  t: MarketTranslate
}): JSX.Element {
  const boxRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const box = boxRef.current
    const target = box?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])')
    ;(target ?? box)?.focus()
    return () => {
      previous?.focus?.()
    }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const box = boxRef.current
      if (box === null) return
      const nodes = [...box.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter(element => element.offsetParent !== null)
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === box)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return <div className="ss_dialog ss_marketDialog" role="presentation">
    <section className={`ss_dialogBox${wide ? ' ss_dialogWide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={boxRef}>
      <header className="ss_dialogHead"><h2 className="ss_dialogTitle">{title}</h2><button className="ss_iconBtn" onClick={onClose} aria-label={t('close')}><MarketIcon name="close"/></button></header>
      <div className="ss_dialogContent">{children}</div>
      {footer !== undefined ? <footer className="ss_dialogFoot">{footer}</footer> : null}
    </section>
  </div>
}
