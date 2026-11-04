/** Skill Hub catalog search, pagination, version selection, and installation. */

import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import {
  fetchMarketSkills,
  fetchMarketStatus,
  installMarketSkill,
  type MarketSkill,
} from './api.ts'

const MARKET_PAGE_SIZE = 12

interface MarketTabProps extends PropsLocale<'skillStation'> {
  readonly workspace: string
}

type InstallState = { readonly phase: 'loading' | 'success' | 'error'; readonly message: string }

function skillName(skill: MarketSkill): string {
  return skill.skillName ?? ''
}

function displayName(skill: MarketSkill): string {
  const value = skill.skillNameCn ?? skill.displayName
  return value !== undefined && value.trim() !== '' ? value : skillName(skill)
}

function description(skill: MarketSkill, fallback: string): string {
  const value = skill.descriptionCn ?? skill.description
  return value !== undefined && value.trim() !== '' ? value : fallback
}

function versions(skill: MarketSkill): string[] {
  const values = (skill.versions ?? []).map(entry => entry.version.trim()).filter(Boolean)
  const latest = skill.latestVersion ?? skill.version
  if (latest !== undefined && latest.trim() !== '') values.unshift(latest.trim())
  return [...new Set(values)]
}

function appendUnique(current: MarketSkill[], incoming: MarketSkill[]): MarketSkill[] {
  const seen = new Set(current.map(skillName).filter(Boolean))
  return current.concat(incoming.filter((skill) => {
    const name = skillName(skill)
    if (name !== '' && seen.has(name)) return false
    if (name !== '') seen.add(name)
    return true
  }))
}

function safeError(body: unknown, fallback: string): string {
  const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}
  const raw = typeof record.error === 'string' ? record.error : fallback
  return raw
    .replace(/Bearer\s+[^\s,;]+/giu, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, '[redacted]')
    .replace(/((?:api[-_ ]?)?token|authorization)\s*[:=]\s*[^\s,;]+/giu, '$1=[redacted]')
}

/** Skill market tab.
 * @param props - Workspace target and localized copy. */
export function MarketTab(props: MarketTabProps): JSX.Element {
  const { t } = props
  const [status, setStatus] = useState<{ configured: boolean; provider?: 'external' | 'htsc'; testMode?: boolean; userIdSource?: string } | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState('')
  const [statusReload, setStatusReload] = useState(0)
  const [items, setItems] = useState<MarketSkill[]>([])
  const [keyword, setKeyword] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [targetRoot, setTargetRoot] = useState('user-dsh')
  const [conflict, setConflict] = useState<'skip' | 'replace'>('skip')
  const [selectedVersions, setSelectedVersions] = useState<Record<string, string>>({})
  const [installStates, setInstallStates] = useState<Record<string, InstallState>>({})
  const requestSequence = useRef(0)
  const loadingRef = useRef(false)
  const loadMoreRef = useRef<HTMLDivElement>(null)
  const installing = useRef(new Set<string>())

  useEffect(() => {
    let active = true
    setStatusLoading(true)
    setStatusError('')
    void fetchMarketStatus().then((result) => {
      if (!active) return
      if (result.ok) setStatus(result.body)
      else {
        setStatus(null)
        setStatusError(safeError(result.body, t('marketStatusFailed', { status: String(result.status) })))
      }
    }).catch((cause: unknown) => {
      if (active) setStatusError(safeError({ error: String(cause) }, t('marketStatusFailed', { status: '-' })))
    }).finally(() => { if (active) setStatusLoading(false) })
    return () => { active = false }
  }, [statusReload, t])

  useEffect(() => {
    if (status?.configured !== true) {
      requestSequence.current += 1
      loadingRef.current = false
      setItems([])
      setHasMore(false)
      setLoading(false)
      setError('')
      setPage(1)
      return
    }
    const sequence = ++requestSequence.current
    loadingRef.current = true
    setLoading(true)
    setError('')
    void fetchMarketSkills({ keyword: query, page, pageSize: MARKET_PAGE_SIZE }).then((result) => {
      if (sequence !== requestSequence.current) return
      if (!result.ok) {
        if (page === 1) { setItems([]); setHasMore(false) }
        setError(safeError(result.body, t('marketLoadFailed', { status: String(result.status) })))
        return
      }
      const next = Array.isArray(result.body.items) ? result.body.items : []
      setItems(current => page === 1 ? appendUnique([], next) : appendUnique(current, next))
      setHasMore(result.body.hasMore === true)
    }).catch((cause: unknown) => {
      if (sequence !== requestSequence.current) return
      if (page === 1) { setItems([]); setHasMore(false) }
      setError(safeError({ error: String(cause) }, t('marketLoadFailed', { status: '-' })))
    }).finally(() => {
      if (sequence === requestSequence.current) {
        loadingRef.current = false
        setLoading(false)
      }
    })
    return () => { requestSequence.current += 1 }
  }, [page, query, reload, status?.configured, t])

  useEffect(() => {
    if (targetRoot.startsWith('project-') && (props.workspace === '' || !targetRoot.endsWith(`:${props.workspace}`))) {
      setTargetRoot('user-dsh')
    }
  }, [props.workspace, targetRoot])

  const requestNextPage = useCallback(() => {
    if (!hasMore || error !== '' || loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setPage(value => value + 1)
  }, [error, hasMore])

  useEffect(() => {
    const sentinel = loadMoreRef.current
    if (sentinel === null || !hasMore || loading || error !== '' || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) requestNextPage()
    }, { root: sentinel.closest('.ss_body'), rootMargin: '320px 0px', threshold: 0.01 })
    observer.observe(sentinel)
    return () => { observer.disconnect() }
  }, [error, hasMore, items.length, loading, requestNextPage])

  const reset = (): void => {
    requestSequence.current += 1
    loadingRef.current = true
    setLoading(true)
    setItems([])
    setHasMore(false)
    setError('')
    setPage(1)
    setReload(value => value + 1)
  }

  const submitSearch = (): void => {
    const next = keyword.trim()
    requestSequence.current += 1
    loadingRef.current = true
    setLoading(true)
    setItems([])
    setHasMore(false)
    setError('')
    setQuery(next)
    setPage(1)
    if (next === query) setReload(value => value + 1)
  }

  const install = (skill: MarketSkill, version: string, key: string): void => {
    const name = skillName(skill)
    if (skill.installable !== true || name === '' || version === '' || installing.current.has(key)) return
    installing.current.add(key)
    setInstallStates(previous => ({ ...previous, [key]: { phase: 'loading', message: t('marketInstalling') } }))
    void installMarketSkill({
      skillName: name,
      version,
      targetRoot,
      conflict,
      ...(props.workspace === '' ? {} : { workspace: props.workspace }),
    }).then((result) => {
      if (!result.ok) {
        setInstallStates(previous => ({
          ...previous,
          [key]: { phase: 'error', message: safeError(result.body, t('marketInstallFailed', { status: String(result.status) })) },
        }))
        return
      }
      if (result.body.outcome?.status === 'skipped') {
        setInstallStates(previous => ({ ...previous, [key]: { phase: 'error', message: t('marketSkipped') } }))
        return
      }
      const installedVersion = result.body.version ?? version
      const target = result.body.outcome?.targetPath === undefined ? '' : ` → ${result.body.outcome.targetPath}`
      const digest = result.body.sha256 === undefined ? '' : ` · SHA-256 ${result.body.sha256.slice(0, 12)}…`
      setInstallStates(previous => ({
        ...previous,
        [key]: { phase: 'success', message: t('marketInstalled', { version: installedVersion, target, digest }) },
      }))
    }).catch((cause: unknown) => {
      setInstallStates(previous => ({
        ...previous,
        [key]: { phase: 'error', message: safeError({ error: String(cause) }, t('marketInstallFailed', { status: '-' })) },
      }))
    }).finally(() => { installing.current.delete(key) })
  }

  if (statusLoading) return <div className="ss_empty">{t('marketChecking')}</div>
  if (statusError !== '') return (
    <div className="ss_marketNotice">
      <div className="ss_err">{statusError}</div>
      <button className="ss_btn" onClick={() => { setStatusReload(value => value + 1) }}>{t('marketRetry')}</button>
    </div>
  )
  if (status?.configured !== true) return (
    <div className="ss_marketNotice">
      <div className="ss_name">{t('marketUnavailable')}</div>
      <div className="ss_desc">{t('marketUnavailableHint')}</div>
      <button className="ss_btn" onClick={() => { setStatusReload(value => value + 1) }}>{t('marketRecheck')}</button>
    </div>
  )

  return (
    <>
      <div className="ss_row" style={{ justifyContent: 'space-between' }}>
        <div className="ss_actions">
          <span className="ss_badge on">{t('marketReady')}</span>
          {status.provider === 'external' ? <span className="ss_badge info">{t('marketPublicProvider')}</span> : null}
          {status.testMode === true ? <span className="ss_badge info">{t('marketTest')}</span> : null}
          {status.userIdSource !== undefined ? <span className="ss_badge">{t('marketIdentity')}</span> : null}
        </div>
        <button className="ss_btn" disabled={loading} onClick={reset}>{t('refresh')}</button>
      </div>
      <div className="ss_marketSearch">
        <input
          className="ss_search"
          value={keyword}
          placeholder={t('marketSearch')}
          onChange={(event) => { setKeyword(event.target.value) }}
          onKeyDown={(event) => { if (event.key === 'Enter') submitSearch() }}
        />
        <button className="ss_btn primary" disabled={loading} onClick={submitSearch}>{t('search')}</button>
      </div>
      <div className="ss_row" style={{ justifyContent: 'space-between' }}>
        <select className="ss_select" aria-label={t('importTarget')} value={targetRoot} onChange={(event) => { setTargetRoot(event.target.value) }} title={t('importTarget')}>
          <option value="user-dsh">{t('root.userDsh')}</option>
          <option value="user-agents">{t('root.userAgents')}</option>
          {props.workspace === '' ? null : <option value={`project-dsh:${props.workspace}`}>{t('root.projectDsh')}</option>}
          {props.workspace === '' ? null : <option value={`project-agents:${props.workspace}`}>{t('root.projectAgents')}</option>}
        </select>
        <select className="ss_select" aria-label={t('conflictPolicy')} value={conflict} onChange={(event) => { setConflict(event.target.value === 'replace' ? 'replace' : 'skip') }} title={t('conflictPolicy')}>
          <option value="skip">{t('conflictSkip')}</option>
          <option value="replace">{t('conflictReplace')}</option>
        </select>
      </div>
      {error !== '' && items.length === 0 ? (
        <div className="ss_marketNotice"><div className="ss_err">{error}</div><button className="ss_btn" onClick={reset}>{t('marketRetry')}</button></div>
      ) : null}
      {loading && items.length === 0 ? <div className="ss_empty">{t('marketLoading')}</div> : null}
      {!loading && error === '' && items.length === 0 ? <div className="ss_empty">{t('marketEmpty')}</div> : null}
      {items.length > 0 ? (
        <div className="ss_marketGrid">
          {items.map((skill, index) => {
            const name = skillName(skill)
            const key = name === '' ? `market-skill-${String(index)}` : name
            const shownName = displayName(skill)
            const availableVersions = versions(skill)
            const chosen = selectedVersions[key] !== undefined && availableVersions.includes(selectedVersions[key] ?? '')
              ? selectedVersions[key] ?? ''
              : availableVersions[0] ?? ''
            const state = installStates[key]
            const requiresAuthorization = skill.requiresAuthorization === true || skill.canDownload === false
            return (
              <article className="ss_card ss_marketCard" key={key}>
                <div className="ss_cardHead">
                  <span className="ss_name" title={name}>{shownName}</span>
                  {skill.category === undefined ? null : <span className="ss_badge info">{skill.category}</span>}
                </div>
                {shownName !== name && name !== '' ? <div className="ss_meta">{name}</div> : null}
                <div className="ss_desc" title={description(skill, t('noDescription'))}>{description(skill, t('noDescription'))}</div>
                {(skill.tags ?? []).length === 0 ? null : (
                  <div className="ss_marketTags" aria-label={t('tags')}>{(skill.tags ?? []).map(tag => <span className="ss_badge" key={tag}>{tag}</span>)}</div>
                )}
                {skill.ownerName === undefined ? null : <div className="ss_meta">{t('marketOwner', { owner: skill.ownerName })}</div>}
                <div className="ss_meta">{t('marketDownloads', { count: String(skill.downloadCount ?? 0) })}</div>
                {skill.installable === true ? null : requiresAuthorization ? (
                  <div className="ss_err">{t('marketAuthorization')}</div>
                ) : <div className="ss_err">{t('marketInvalidIdentity')}</div>}
                <select
                  className="ss_select"
                  value={chosen}
                  aria-label={t('marketVersionLabel', { name: shownName })}
                  disabled={availableVersions.length === 0 || state?.phase === 'loading'}
                  onChange={(event) => {
                    setSelectedVersions(previous => ({ ...previous, [key]: event.target.value }))
                    setInstallStates((previous) => {
                      const next = { ...previous }
                      Reflect.deleteProperty(next, key)
                      return next
                    })
                  }}
                >
                  {availableVersions.length === 0
                    ? <option value="">{t('marketNoVersion')}</option>
                    : availableVersions.map(version => <option value={version} key={version}>{version}</option>)}
                </select>
                {state === undefined ? null : <div className={state.phase === 'error' ? 'ss_err' : state.phase === 'success' ? 'ss_ok' : 'ss_meta'}>{state.message}</div>}
                <div className="ss_actions" style={{ justifyContent: 'flex-end', marginTop: 'auto' }}>
                  <button
                    className="ss_btn primary"
                    disabled={skill.installable !== true || chosen === '' || name === '' || state?.phase === 'loading'}
                    onClick={() => { install(skill, chosen, key) }}
                  >{state?.phase === 'loading' ? t('installing') : t('marketInstallVersion', { version: chosen })}</button>
                </div>
              </article>
            )
          })}
        </div>
      ) : null}
      {items.length > 0 ? (
        <div className="ss_marketLoadMore" ref={loadMoreRef} aria-live="polite">
          {error !== '' ? (
            <><span className="ss_err">{error}</span><button className="ss_btn" disabled={loading} onClick={() => { setReload(value => value + 1) }}>{t('marketRetryPage', { page: String(page) })}</button></>
          ) : loading ? <span className="ss_meta">{t('marketLoadingMore')}</span>
            : hasMore ? <button className="ss_btn" onClick={requestNextPage}>{t('marketLoadMore')}</button>
              : <span className="ss_meta">{t('marketAllLoaded', { count: String(items.length) })}</span>}
        </div>
      ) : null}
    </>
  )
}
