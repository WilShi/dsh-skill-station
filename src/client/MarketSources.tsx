import React, { useEffect, useMemo, useState, type JSX } from 'react'
import {
  activateMarketSource,
  addMarketSource,
  deleteMarketSource,
  testMarketSource,
  type MarketSourceDraft,
  type MarketSourceKind,
  type MarketSourceSummary,
  type MarketSourcesResponse,
} from './api.ts'
import { MarketDialog } from './MarketDialog.tsx'
import { MarketIcon } from './MarketIcon.tsx'
import type { MarketTranslate } from './market-types.ts'
import { safeMarketError } from './market-utils.ts'

const KINDS: MarketSourceKind[] = ['skills-sh', 'registry', 'catalog', 'htsc']

export function MarketSourcePicker({ sources, activeSource, onChange, onAdd, onManage, t }: {
  sources: MarketSourceSummary[]
  activeSource: MarketSourceSummary
  onChange: (sourceId: string) => void
  onAdd: () => void
  onManage: () => void
  t: MarketTranslate
}): JSX.Element {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  const choose = (sourceId: string): void => { onChange(sourceId); setOpen(false) }
  return <div className="ss_sourceBar">
    <span className="ss_sourceLabel">{t('marketV2Source')}</span>
    <button className="ss_sourceTrigger" data-testid="market-source-trigger" onClick={() => setOpen(value => !value)} aria-expanded={open} aria-haspopup="menu">
      <span className="ss_sourceName">{activeSource.label}</span>
      {activeSource.builtIn ? <span className="ss_badge">{t('marketV2Default')}</span> : null}
      <MarketIcon name="chevron" size={12}/>
    </button>
    <button className="ss_btn ss_sourceManage" onClick={onManage}>{t('marketV2ManageSources')}</button>
    {open ? <>
      <div className="ss_sourceBackdrop" onClick={() => setOpen(false)}/>
      <div className="ss_sourceMenu" role="menu">
        <div className="ss_sourceMenuHint">{t('marketV2SourceSwitchHint')}</div>
        {sources.map(source => <button className="ss_sourceOption" data-testid={`market-source-${source.id}`} key={source.id} onClick={() => choose(source.id)}>
          <span className="ss_sourceCheck">{source.id === activeSource.id ? <MarketIcon name="check" size={12}/> : null}</span>
          <span className="ss_sourceOptionCopy"><strong>{source.label}</strong><small>{source.location}</small></span>
          <span className="ss_badge">{source.builtIn ? t('marketV2BuiltIn') : source.kind === 'htsc' ? t('marketV2Enterprise') : t('marketV2ThirdParty')}</span>
        </button>)}
        <div className="ss_sourceMenuFoot"><button className="ss_btn" data-testid="market-add-source" onClick={() => { setOpen(false); onAdd() }}><MarketIcon name="plus" size={12}/>{t('marketV2AddSource')}</button><button className="ss_btn" onClick={() => { setOpen(false); onManage() }}><MarketIcon name="settings" size={12}/>{t('marketV2ManageAll')}</button></div>
      </div>
    </> : null}
  </div>
}

function sourceKindLabel(kind: MarketSourceKind, t: MarketTranslate): string {
  if (kind === 'skills-sh') return 'skills.sh'
  if (kind === 'registry') return 'OpenClaw registry'
  if (kind === 'catalog') return t('marketV2Catalog')
  return t('marketV2SkillHub')
}

export function AddMarketSourceDialog({ t, onClose, onSaved }: {
  t: MarketTranslate
  onClose: () => void
  onSaved: (source: MarketSourceSummary) => void
}): JSX.Element {
  const [kind, setKind] = useState<MarketSourceKind>('registry')
  const [label, setLabel] = useState('')
  const [location, setLocation] = useState('')
  const [apiToken, setApiToken] = useState('')
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testedFingerprint, setTestedFingerprint] = useState('')
  const [error, setError] = useState('')
  const draft = useMemo<MarketSourceDraft>(() => ({
    label: label.trim(), kind, location: location.trim(), ...(kind === 'htsc' && apiToken !== '' ? { apiToken } : {}),
  }), [apiToken, kind, label, location])
  const fingerprint = JSON.stringify(draft)
  const invalidate = (): void => { setTestedFingerprint(''); setError('') }
  const test = async (): Promise<void> => {
    setTesting(true); setError('')
    try {
      const result = await testMarketSource({ source: draft })
      if (!result.ok || result.body.ok !== true) { setError(safeMarketError(result.body, t('marketV2TestFailed', { status: String(result.status) }))); return }
      setTestedFingerprint(fingerprint)
    } catch (cause) { setError(safeMarketError({ error: String(cause) }, t('marketV2TestFailed', { status: '-' }))) } finally { setTesting(false) }
  }
  const save = async (): Promise<void> => {
    setSaving(true); setError('')
    try {
      const result = await addMarketSource(draft)
      if (!result.ok || result.body.source === undefined) { setError(safeMarketError(result.body, t('marketV2AddFailed', { status: String(result.status) }))); return }
      const source = result.body.source
      const activated = await activateMarketSource(source.id)
      if (!activated.ok) { setError(safeMarketError(activated.body, t('marketV2ActivateFailed', { status: String(activated.status) }))); return }
      onSaved(source)
    } catch (cause) { setError(safeMarketError({ error: String(cause) }, t('marketV2AddFailed', { status: '-' }))) } finally { setSaving(false) }
  }
  const tested = testedFingerprint !== '' && testedFingerprint === fingerprint
  return <MarketDialog title={t('marketV2AddSource')} onClose={onClose} t={t} wide footer={<><span className="ss_dialogNote">{t('marketV2HostOnly')}</span><button className="ss_btn" onClick={onClose}>{t('cancel')}</button><button className="ss_btn primary" data-testid="market-save-source" disabled={!tested || saving || draft.label === '' || draft.location === ''} onClick={() => { void save() }}>{saving ? t('marketV2Saving') : t('marketV2SaveEnable')}</button></>}>
    <p className="ss_dialogIntro">{t('marketV2AddIntro')}</p>
    <div className="ss_sourceTypeGrid">{KINDS.map(item => <button key={item} data-testid={`market-source-type-${item}`} className={`ss_sourceType${kind === item ? ' active' : ''}`} onClick={() => { setKind(item); invalidate() }}><strong>{sourceKindLabel(item, t)}</strong><small>{t(`marketV2Kind.${item}`)}</small></button>)}</div>
    <label className="ss_field"><span>{t('marketV2DisplayName')}</span><input data-testid="market-source-name" value={label} onChange={event => { setLabel(event.target.value); invalidate() }} placeholder={t('marketV2DisplayNamePlaceholder')}/></label>
    <label className="ss_field"><span>{kind === 'catalog' ? t('marketV2CatalogUrl') : t('marketV2ServiceUrl')}</span><input data-testid="market-source-url" className="ss_mono" value={location} onChange={event => { setLocation(event.target.value); invalidate() }} placeholder={kind === 'catalog' ? 'https://example.com/plugins.json' : kind === 'htsc' ? 'https://skillhub.example.internal/service' : 'https://market.example.com'}/><small>{t('marketV2HttpsHint')}</small></label>
    {kind === 'htsc' ? <label className="ss_field"><span>{t('marketV2Credential')}</span><input type="password" autoComplete="off" value={apiToken} onChange={event => { setApiToken(event.target.value); invalidate() }} placeholder={t('marketV2CredentialHint')}/></label> : null}
    <div className="ss_sourceTestRow"><button className="ss_btn" data-testid="market-test-source" disabled={testing || draft.location === ''} onClick={() => { void test() }}>{testing ? t('marketV2Testing') : t('marketV2Test')}</button>{tested ? <span className="ss_ok" data-testid="market-test-success"><MarketIcon name="check" size={12}/>{t('marketV2TestSuccess')}</span> : null}</div>
    {error !== '' ? <div className="ss_err" role="alert">{error}</div> : null}
    <div className="ss_trustNote">{t('marketV2SourceTrust')}</div>
  </MarketDialog>
}

export function ManageMarketSourcesDialog({ sources, t, onClose, onAdd, onChanged }: {
  sources: MarketSourceSummary[]
  t: MarketTranslate
  onClose: () => void
  onAdd: () => void
  onChanged: (response: MarketSourcesResponse) => void
}): JSX.Element {
  const [testingId, setTestingId] = useState('')
  const [deletingId, setDeletingId] = useState('')
  const [confirmId, setConfirmId] = useState('')
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({})
  const [error, setError] = useState('')
  const test = async (sourceId: string): Promise<void> => {
    setTestingId(sourceId); setError('')
    try {
      const response = await testMarketSource({ sourceId })
      const ok = response.ok && response.body.ok === true
      setResults(previous => ({ ...previous, [sourceId]: { ok, message: ok ? t('marketV2TestSuccess') : safeMarketError(response.body, t('marketV2TestFailed', { status: String(response.status) })) } }))
    } catch (cause) { setResults(previous => ({ ...previous, [sourceId]: { ok: false, message: String(cause) } })) } finally { setTestingId('') }
  }
  const remove = async (sourceId: string): Promise<void> => {
    setDeletingId(sourceId); setError('')
    try {
      const response = await deleteMarketSource(sourceId)
      if (!response.ok || !Array.isArray(response.body.items)) { setError(safeMarketError(response.body, t('marketV2DeleteFailed', { status: String(response.status) }))); return }
      onChanged({ items: response.body.items, activeSourceId: response.body.activeSourceId ?? 'skills-sh' })
      setConfirmId('')
    } catch (cause) { setError(safeMarketError({ error: String(cause) }, t('marketV2DeleteFailed', { status: '-' }))) } finally { setDeletingId('') }
  }
  return <MarketDialog title={t('marketV2ManageSources')} onClose={onClose} t={t} wide footer={<><span className="ss_dialogNote">{t('marketV2DeleteHint')}</span><button className="ss_btn" onClick={onClose}>{t('done')}</button></>}>
    <p className="ss_dialogIntro">{t('marketV2ManageIntro')}</p>
    <div className="ss_managerList">{sources.map(source => {
      const result = results[source.id]
      return <div className="ss_managerRow" key={source.id}><div className="ss_managerCopy"><div className="ss_managerName"><strong>{source.label}</strong><span className="ss_badge">{source.builtIn ? t('marketV2BuiltIn') : source.managed ? t('marketV2Managed') : t('marketV2ThirdParty')}</span></div><div className="ss_managerUrl ss_mono">{source.location}</div><div className={result?.ok === true ? 'ss_ok' : result?.ok === false ? 'ss_err' : 'ss_meta'}>{result?.message ?? (source.status === 'ready' ? t('marketV2TestSuccess') : source.statusDetail ?? t('marketV2Configured'))}</div></div><div className="ss_managerActions"><button className="ss_btn" disabled={testingId !== ''} onClick={() => { void test(source.id) }}>{testingId === source.id ? t('marketV2Testing') : t('marketV2Test')}</button>{!source.builtIn && !source.managed ? <button className="ss_btn danger" disabled={deletingId !== ''} onClick={() => setConfirmId(source.id)}>{t('marketV2Remove')}</button> : null}</div></div>
    })}</div>
    {confirmId !== '' ? <div className="ss_removeConfirm"><span>{t('marketV2RemoveConfirm')}</span><button className="ss_btn" onClick={() => setConfirmId('')}>{t('cancel')}</button><button className="ss_btn danger" data-testid="market-confirm-remove" disabled={deletingId !== ''} onClick={() => { void remove(confirmId) }}>{t('marketV2ConfirmRemove')}</button></div> : null}
    {error !== '' ? <div className="ss_err" role="alert">{error}</div> : null}
    <button className="ss_btn ss_managerAdd" data-testid="market-manager-add" onClick={onAdd}><MarketIcon name="plus" size={12}/>{t('marketV2AddSource')}</button>
  </MarketDialog>
}
