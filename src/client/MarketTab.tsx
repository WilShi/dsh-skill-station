/** Two-column skill market with source management, archive details and installation. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import React, { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import {
  activateMarketSource,
  fetchMarketSkills,
  fetchMarketSources,
  fetchMarketDetail,
  type MarketInspection,
  type MarketSkill,
  type MarketSourceSummary,
  type MarketSourcesResponse,
} from './api.ts'
import { MarketDetail } from './MarketDetail.tsx'
import { MarketIcon } from './MarketIcon.tsx'
import { MarketInstallDialog } from './MarketInstallDialog.tsx'
import { AddMarketSourceDialog, ManageMarketSourcesDialog, MarketSourcePicker } from './MarketSources.tsx'
import type { MarketTranslate } from './market-types.ts'
import {
  appendMarketSkills,
  marketDescription,
  marketDisplayName,
  marketKey,
  marketSkillName,
  marketVersions,
  safeMarketError,
} from './market-utils.ts'

const MARKET_PAGE_SIZE = 12
const FALLBACK_SOURCE: MarketSourceSummary = {
  id: 'skills-sh', label: 'skills.sh', kind: 'skills-sh', location: 'https://skills.sh',
  configured: true, builtIn: true, managed: true, status: 'configured',
}

interface MarketTabProps extends PropsLocale<'skillStation'> {
  readonly workspace: string
}

function sourceError(body: unknown, t: MarketTranslate, status: number): string {
  return safeMarketError(body, t('marketLoadFailed', { status: String(status) }))
}

/** Skill market tab. */
export function MarketTab(props: MarketTabProps): JSX.Element {
  const { t } = props
  const [sources, setSources] = useState<MarketSourceSummary[]>([])
  const [activeSourceId, setActiveSourceId] = useState('skills-sh')
  const [sourcesLoading, setSourcesLoading] = useState(true)
  const [sourcesError, setSourcesError] = useState('')
  const [sourcesReload, setSourcesReload] = useState(0)
  const [items, setItems] = useState<MarketSkill[]>([])
  const [keyword, setKeyword] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [selectedSkill, setSelectedSkill] = useState<MarketSkill | null>(null)
  const [detailVersion, setDetailVersion] = useState('')
  const [inspection, setInspection] = useState<MarketInspection | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailReload, setDetailReload] = useState(0)
  const [modal, setModal] = useState<'add' | 'manage' | null>(null)
  const [installSkill, setInstallSkill] = useState<MarketSkill | null>(null)
  const [installed, setInstalled] = useState<Set<string>>(() => new Set())
  const requestSequence = useRef(0)
  const detailSequence = useRef(0)
  const loadingRef = useRef(false)
  const forceRefreshRef = useRef(false)
  const loadMoreRef = useRef<HTMLDivElement>(null)
  const activeSource = sources.find(source => source.id === activeSourceId) ?? (sourcesLoading ? FALLBACK_SOURCE : undefined)

  useEffect(() => {
    let active = true
    setSourcesLoading(true)
    setSourcesError('')
    void fetchMarketSources().then(result => {
      if (!active) return
      if (!result.ok || !Array.isArray(result.body.items)) {
        setSourcesError(sourceError(result.body, t, result.status))
        return
      }
      setSources(result.body.items)
      setActiveSourceId(result.body.activeSourceId || result.body.items[0]?.id || 'skills-sh')
    }).catch((cause: unknown) => {
      if (active) setSourcesError(safeMarketError({ error: String(cause) }, t('marketLoadFailed', { status: '-' })))
    }).finally(() => { if (active) setSourcesLoading(false) })
    return () => { active = false }
  }, [sourcesReload, t])

  useEffect(() => {
    if (sourcesLoading || activeSource === undefined || !activeSource.configured) {
      requestSequence.current += 1
      loadingRef.current = false
      setItems([]); setHasMore(false); setLoading(false); setError('')
      return
    }
    const sequence = ++requestSequence.current
    loadingRef.current = true
    setLoading(true)
    setError('')
    const forceRefresh = forceRefreshRef.current
    forceRefreshRef.current = false
    void fetchMarketSkills({ sourceId: activeSource.id, keyword: query, page, pageSize: MARKET_PAGE_SIZE, ...(forceRefresh ? { forceRefresh: true } : {}) }).then(result => {
      if (sequence !== requestSequence.current) return
      if (!result.ok) {
        if (page === 1) { setItems([]); setHasMore(false) }
        setError(sourceError(result.body, t, result.status))
        return
      }
      const next = Array.isArray(result.body.items) ? result.body.items : []
      setItems(current => page === 1 ? appendMarketSkills([], next) : appendMarketSkills(current, next))
      setHasMore(result.body.hasMore === true)
    }).catch((cause: unknown) => {
      if (sequence !== requestSequence.current) return
      if (page === 1) { setItems([]); setHasMore(false) }
      setError(safeMarketError({ error: String(cause) }, t('marketLoadFailed', { status: '-' })))
    }).finally(() => {
      if (sequence === requestSequence.current) { loadingRef.current = false; setLoading(false) }
    })
    return () => { requestSequence.current += 1 }
  }, [activeSource, page, query, reload, sourcesLoading, t])

  useEffect(() => {
    if (selectedSkill === null || activeSource === undefined) return
    const sequence = ++detailSequence.current
    setDetailLoading(true)
    setDetailError('')
    void fetchMarketDetail({ sourceId: activeSource.id, skillName: marketSkillName(selectedSkill), version: detailVersion }).then(result => {
      if (sequence !== detailSequence.current) return
      if (!result.ok) {
        setInspection(null)
        setDetailError(sourceError(result.body, t, result.status))
        return
      }
      setInspection(result.body.inspection ?? null)
    }).catch((cause: unknown) => {
      if (sequence === detailSequence.current) setDetailError(safeMarketError({ error: String(cause) }, t('marketLoadFailed', { status: '-' })))
    }).finally(() => { if (sequence === detailSequence.current) setDetailLoading(false) })
    return () => { detailSequence.current += 1 }
  }, [activeSource, detailReload, detailVersion, selectedSkill, t])

  const requestNextPage = useCallback(() => {
    if (!hasMore || error !== '' || loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setPage(value => value + 1)
  }, [error, hasMore])

  useEffect(() => {
    const sentinel = loadMoreRef.current
    if (sentinel === null || !hasMore || loading || error !== '' || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) requestNextPage()
    }, { root: sentinel.closest('.ss_marketListScroll'), rootMargin: '320px 0px', threshold: 0.01 })
    observer.observe(sentinel)
    return () => { observer.disconnect() }
  }, [error, hasMore, items.length, loading, requestNextPage])

  const resetBrowse = (): void => {
    requestSequence.current += 1
    detailSequence.current += 1
    loadingRef.current = false
    setItems([]); setHasMore(false); setError(''); setPage(1)
    setSelectedSkill(null); setInspection(null); setDetailError('')
  }

  const changeSource = (sourceId: string): void => {
    if (sourceId === activeSourceId) return
    const previous = activeSourceId
    resetBrowse()
    setActiveSourceId(sourceId)
    void activateMarketSource(sourceId).then(result => {
      if (!result.ok) {
        setSourcesError(safeMarketError(result.body, t('marketV2ActivateFailed', { status: String(result.status) })))
        resetBrowse()
        setActiveSourceId(previous)
      }
    }).catch((cause: unknown) => {
      setSourcesError(safeMarketError({ error: String(cause) }, t('marketV2ActivateFailed', { status: '-' })))
      resetBrowse()
      setActiveSourceId(previous)
    })
  }

  const refresh = (): void => {
    forceRefreshRef.current = true
    requestSequence.current += 1
    setError('')
    setPage(1)
    setReload(value => value + 1)
  }

  const submitSearch = useCallback((force = false): void => {
    const next = keyword.trim()
    if (next === query && !force) return
    setItems([])
    setHasMore(false)
    setPage(1)
    setQuery(next)
    if (force) setReload(value => value + 1)
  }, [keyword, query])

  useEffect(() => {
    const timer = window.setTimeout(() => submitSearch(), 350)
    return () => { window.clearTimeout(timer) }
  }, [keyword, submitSearch])

  const clearSearch = (): void => {
    setKeyword('')
    setItems([])
    setHasMore(false)
    setPage(1)
    setQuery('')
    setReload(value => value + 1)
  }

  const openDetail = (skill: MarketSkill): void => {
    detailSequence.current += 1
    setSelectedSkill(skill)
    setDetailVersion(marketVersions(skill)[0] ?? '')
    setInspection(null)
    setDetailError('')
  }

  const applySources = (response: MarketSourcesResponse): void => {
    setSources(response.items)
    if (response.activeSourceId !== activeSourceId) {
      resetBrowse()
      setActiveSourceId(response.activeSourceId)
    }
  }

  const sourceSaved = (source: MarketSourceSummary): void => {
    setSources(current => [...current.filter(item => item.id !== source.id), source])
    resetBrowse()
    setActiveSourceId(source.id)
    setModal(null)
  }

  const openInstall = (skill: MarketSkill): void => { setInstallSkill(skill) }
  const markInstalled = (skill: MarketSkill): void => {
    if (activeSource === undefined) return
    const key = marketKey(activeSource.id, marketSkillName(skill))
    setInstalled(previous => new Set([...previous, key]))
  }

  if (sourcesLoading) return <div className="ss_empty">{t('marketChecking')}</div>
  if (sourcesError !== '') return <div className="ss_marketNotice"><div className="ss_err">{sourcesError}</div><button className="ss_btn" onClick={() => setSourcesReload(value => value + 1)}>{t('marketRetry')}</button></div>
  if (activeSource === undefined || sources.length === 0) return <div className="ss_marketNotice"><div className="ss_name">{t('marketUnavailable')}</div><div className="ss_desc">{t('marketV2NoSources')}</div><button className="ss_btn" onClick={() => setModal('add')}>{t('marketV2AddSource')}</button></div>

  return <>
    {selectedSkill !== null ? <MarketDetail
      skill={selectedSkill}
      source={activeSource}
      inspection={inspection}
      loading={detailLoading}
      error={detailError}
      installed={installed.has(marketKey(activeSource.id, marketSkillName(selectedSkill)))}
      version={detailVersion}
      t={t}
      onBack={() => { setSelectedSkill(null); setInspection(null); setDetailError('') }}
      onInstall={() => openInstall(selectedSkill)}
      onRetry={() => setDetailReload(value => value + 1)}
      onVersionChange={version => { setDetailVersion(version); setInspection(null) }}
    /> : <section className="ss_marketHome">
      <MarketSourcePicker sources={sources} activeSource={activeSource} onChange={changeSource} onAdd={() => setModal('add')} onManage={() => setModal('manage')} t={t}/>
      <div className="ss_marketSearch ss_searchWrap">
        <MarketIcon name="search"/>
        <input className="ss_search" data-testid="market-search" value={keyword} onChange={event => setKeyword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') submitSearch(true) }} placeholder={t('marketV2SearchSource', { source: activeSource.label })}/>
        {keyword !== '' ? <button className="ss_iconBtn ss_clearSearch" onClick={clearSearch} aria-label={t('marketV2ClearSearch')}><MarketIcon name="close" size={12}/></button> : null}
      </div>
      <div className="ss_marketResultMeta"><span>{query === '' ? t('marketV2BrowseHint') : t('marketV2ResultCount', { count: String(items.length) })}</span><button className="ss_iconBtn" data-testid="market-refresh" onClick={refresh} disabled={loading} title={t('marketV2RefreshSource')} aria-label={t('marketV2RefreshSource')}><span className={loading ? 'ss_spin' : ''}><MarketIcon name="refresh" size={13}/></span></button></div>
      {!activeSource.configured ? <div className="ss_marketNotice"><div className="ss_name">{t('marketUnavailable')}</div><div className="ss_desc">{t('marketV2SourceNotConfigured')}</div><button className="ss_btn" onClick={() => setModal('manage')}>{t('marketV2ManageSources')}</button></div> : <>
        {error !== '' && items.length === 0 ? <div className="ss_marketNotice"><div className="ss_err">{error}</div><button className="ss_btn" onClick={refresh}>{t('marketRetry')}</button></div> : null}
        <div className="ss_marketListScroll">
          <div className="ss_marketGrid">
            {loading && items.length === 0 ? [1,2,3,4,5,6].map(index => <div className="ss_marketCard ss_skeletonCard" key={index}><div className="ss_skeleton ss_skeletonName"/><div className="ss_skeleton ss_skeletonText"/><div className="ss_skeleton ss_skeletonMeta"/></div>) : null}
            {!loading && error === '' && items.length === 0 ? <div className="ss_empty ss_marketEmpty">
              <span>{query === '' ? t('marketEmpty') : t('marketNoMatches', { query })}</span>
              {query !== '' ? <button className="ss_btn" onClick={clearSearch}>{t('marketV2ClearSearch')}</button> : null}
            </div> : null}
            {items.map((skill, index) => {
              const name = marketSkillName(skill)
              const key = name === '' ? `market-skill-${index}` : name
              const shownName = marketDisplayName(skill)
              const description = marketDescription(skill)
              const installedHere = installed.has(marketKey(activeSource.id, name))
              const version = marketVersions(skill)[0] ?? ''
              return <article className="ss_card ss_marketCard" data-testid={`market-card-${name}`} key={key} tabIndex={0} onClick={() => openDetail(skill)} onKeyDown={event => { if (event.key === 'Enter') openDetail(skill) }}>
                <div className="ss_cardHead"><span className="ss_name" title={name}>{shownName}</span>{installedHere ? <span className="ss_installed">{t('marketV2Installed')}</span> : null}</div>
                {description !== '' ? <div className="ss_desc" title={description}>{description}</div> : null}
                <div className="ss_meta ss_marketPublisher">{skill.ownerName ?? name}{skill.downloadCount !== undefined && skill.downloadCount > 0 ? ` · ${t('marketDownloads', { count: String(skill.downloadCount) })}` : ''}</div>
                <div className="ss_actions ss_marketCardActions"><button className="ss_btn ss_installBtn" data-testid={`market-install-${name}`} disabled={skill.installable !== true || version === '' || installedHere} onClick={event => { event.stopPropagation(); openInstall(skill) }}>{installedHere ? t('marketV2Installed') : t('marketV2Install')}</button></div>
              </article>
            })}
          </div>
          {items.length > 0 ? <div className="ss_marketLoadMore" ref={loadMoreRef} aria-live="polite">
            {error !== '' ? <><span className="ss_err">{error}</span><button className="ss_btn" disabled={loading} onClick={refresh}>{t('marketRetryPage', { page: String(page) })}</button></> : loading ? <span className="ss_meta">{t('marketLoadingMore')}</span> : hasMore ? <button className="ss_btn" onClick={requestNextPage}>{t('marketLoadMore')}</button> : <span className="ss_meta">{t('marketAllLoaded', { count: String(items.length) })}</span>}
          </div> : null}
        </div>
      </>}
    </section>}
    {modal === 'add' ? <AddMarketSourceDialog t={t} onClose={() => setModal(null)} onSaved={sourceSaved}/> : null}
    {modal === 'manage' ? <ManageMarketSourcesDialog sources={sources} t={t} onClose={() => setModal(null)} onAdd={() => setModal('add')} onChanged={applySources}/> : null}
    {installSkill !== null ? <MarketInstallDialog
      key={marketKey(activeSource.id, marketSkillName(installSkill))}
      skill={installSkill}
      source={activeSource}
      version={selectedSkill !== null && marketSkillName(selectedSkill) === marketSkillName(installSkill) ? detailVersion : marketVersions(installSkill)[0] ?? ''}
      workspace={props.workspace}
      t={t}
      onClose={() => setInstallSkill(null)}
      onInstalled={markInstalled}
    /> : null}
  </>
}
