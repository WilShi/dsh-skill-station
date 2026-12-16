import React, { useState, type JSX } from 'react'
import { installMarketSkill, type ImportOutcome, type MarketSkill, type MarketSourceSummary } from './api.ts'
import { MarketDialog } from './MarketDialog.tsx'
import type { MarketTranslate } from './market-types.ts'
import { isMovingVersion, marketDisplayName, marketSkillName, safeMarketError } from './market-utils.ts'

export function MarketInstallDialog({ skill, source, version, workspace, t, onClose, onInstalled }: {
  skill: MarketSkill
  source: MarketSourceSummary
  version: string
  workspace: string
  t: MarketTranslate
  onClose: () => void
  onInstalled: (skill: MarketSkill) => void
}): JSX.Element {
  const [targetRoot, setTargetRoot] = useState(() => {
    try { return localStorage.getItem('skill-station.market-target') ?? 'user-dsh' } catch { return 'user-dsh' }
  })
  const [phase, setPhase] = useState<'confirm' | 'installing' | 'success' | 'error'>('confirm')
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [outcome, setOutcome] = useState<ImportOutcome | undefined>()
  const [digest, setDigest] = useState('')
  const name = marketDisplayName(skill)
  const install = async (conflict: 'skip' | 'replace'): Promise<void> => {
    setPhase('installing'); setError(''); setErrorCode('')
    try {
      const result = await installMarketSkill({
        sourceId: source.id,
        skillName: marketSkillName(skill),
        version,
        targetRoot,
        conflict,
        ...(workspace === '' ? {} : { workspace }),
      })
      if (!result.ok) {
        setErrorCode(result.body.code ?? '')
        setError(safeMarketError(result.body, t('marketInstallFailed', { status: String(result.status) })))
        setPhase('error')
        return
      }
      setOutcome(result.body.outcome)
      setDigest(result.body.sha256 ?? '')
      setPhase('success')
      onInstalled(skill)
    } catch (cause) {
      setError(safeMarketError({ error: String(cause) }, t('marketInstallFailed', { status: '-' })))
      setPhase('error')
    }
  }
  const chooseTarget = (value: string): void => {
    setTargetRoot(value)
    try { localStorage.setItem('skill-station.market-target', value) } catch { /* optional preference */ }
  }
  if (phase === 'success') return <MarketDialog title={t('marketV2InstallComplete')} onClose={onClose} t={t} footer={<button className="ss_btn primary" data-testid="market-install-done" onClick={onClose}>{t('done')}</button>}>
    <div className="ss_installSuccess"><span className="ss_successMark">✓</span><h3>{name}</h3><p>{t('marketV2InstallSuccess')}</p>{outcome?.targetPath !== undefined ? <p className="ss_mono">{outcome.targetPath}</p> : null}{digest !== '' ? <p className="ss_meta">SHA-256 {digest.slice(0, 16)}…</p> : null}</div>
  </MarketDialog>
  return <MarketDialog title={t('marketV2ConfirmInstall')} onClose={onClose} t={t} footer={<><span className="ss_dialogNote">{t('marketV2InstallHostNote')}</span><button className="ss_btn" onClick={onClose}>{t('cancel')}</button><button className="ss_btn primary" data-testid="market-install-confirm" disabled={phase === 'installing' || skill.installable !== true} onClick={() => { void install('skip') }}>{phase === 'installing' ? t('installing') : t('confirmInstall')}</button></>}>
    <div className="ss_installSkill"><strong>{name}</strong><span>{isMovingVersion(version) ? t('marketV2CurrentVersion') : version} · {skill.ownerName ?? marketSkillName(skill)}</span></div>
    <label className="ss_field"><span>{t('importTarget')}</span><select data-testid="market-target-root" value={targetRoot} onChange={event => chooseTarget(event.target.value)}><option value="user-dsh">{t('root.userDsh')}</option><option value="user-agents">{t('root.userAgents')}</option>{workspace !== '' ? <><option value={`project-dsh:${workspace}`}>{t('root.projectDsh')}</option><option value={`project-agents:${workspace}`}>{t('root.projectAgents')}</option></> : null}</select><small>{t('marketV2ConflictDefault')}</small></label>
    <dl className="ss_installMeta"><div><dt>{t('marketV2Source')}</dt><dd>{source.label}</dd></div><div><dt>{t('marketV2Identity')}</dt><dd className="ss_mono">{source.id} / {marketSkillName(skill)}</dd></div></dl>
    {phase === 'error' ? <div className="ss_installError" role="alert"><div className="ss_err">{error}</div>{errorCode === 'SKILL_EXISTS' ? <><p>{t('marketV2ReplaceHint')}</p><button className="ss_btn danger" data-testid="market-install-replace" onClick={() => { void install('replace') }}>{t('marketV2ReplaceInstall')}</button></> : null}</div> : null}
    <div className="ss_trustNote">{t('marketV2InstallTrust')}</div>
  </MarketDialog>
}
