/** Client registrations for the Skill Station settings and sidebar surfaces. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { StationApp } from './App.tsx'
import { en, zh, type SkillStationLocaleKey } from './locales.ts'
import { injectStyles } from './styles.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Skill Station management and Skill Hub copy. */
    skillStation: SkillStationLocaleKey
  }
}

const NS = 'skillStation'

/** Stable Client Loader row name. */
export const name = 'dsh-skill-station'

/** Services read by the Client plugin. */
export const inject = ['slots', 'locale']

function StationIcon(props: { size?: number }): JSX.Element {
  const size = props.size ?? 16
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 2.5v11" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 6h4M8 8.5h4M8 11h2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

interface StationFooterButtonProps extends PropsLocale<'skillStation'> {
  readonly wide?: boolean
}

function StationFooterButton(props: StationFooterButtonProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const panel = panelRef.current
    panel?.focus()
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // Popovers and dialogs inside the panel own Escape; only close the
        // drawer when none of them is open.
        if (panel?.querySelector('.ss_dialog, .ss_sourceMenu') != null) return
        event.preventDefault()
        setOpen(false)
        return
      }
      if (event.key !== 'Tab' || panel === null) return
      if (panel.querySelector('.ss_dialog') !== null) return
      const nodes = [...panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter(element => element.offsetParent !== null)
      if (nodes.length === 0) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      restoreRef.current?.focus?.()
    }
  }, [open])

  const drawer = open ? (
    <div
      className="ss_overlay"
      onClick={() => {
        setOpen(false)
      }}
    >
      <div
        className="ss_panel"
        role="dialog"
        aria-modal="true"
        aria-label={props.t('nav')}
        tabIndex={-1}
        ref={panelRef}
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        <div className="ss_panelHead">
          <StationIcon size={18} />
          <span className="ss_title">{props.t('nav')}</span>
          <span className="ss_version">{props.t('version')}</span>
          <button
            className="ss_iconBtn"
            type="button"
            onClick={() => {
              setOpen(false)
            }}
            aria-label={props.t('close')}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <StationApp t={props.t} />
      </div>
    </div>
  ) : null

  return (
    <>
      <button
        className={props.wide === false ? 'ss_footBtn ss_footBtnRail' : 'ss_footBtn'}
        type="button"
        onClick={() => {
          setOpen(value => !value)
        }}
        title={props.t('nav')}
      >
        <StationIcon />
        {props.wide === false ? null : <span>{props.t('nav')}</span>}
      </button>
      {drawer !== null && typeof document !== 'undefined' ? createPortal(drawer, document.body) : null}
    </>
  )
}

function StationSettingsSection(props: PropsLocale<'skillStation'>): JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'auto', maxHeight: 'min(720px, calc(100vh - 180px))', minHeight: 0 }}>
      <StationApp embedded t={props.t} />
    </div>
  )
}

/**
 * Register both Skill Station surfaces and their locale dictionaries.
 * @param ctx - Client context that owns the contributions.
 */
export function apply(ctx: Context): void {
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'skill-station: dictionaries')
  ctx.effect(injectStyles, 'skill-station: stylesheet')
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register(
          {
            name: 'sidebar.footer.action',
            id: 'dsh-skill-station',
            order: 10,
            locale: NS,
          },
          StationFooterButton,
        ),
      ),
    'skill-station: sidebar action',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'dsh-skill-station',
            order: 55,
            label: () => t('nav'),
            locale: NS,
          },
          StationSettingsSection,
        ),
      ),
    'skill-station: settings section',
  )
}
