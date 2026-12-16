import React, { type JSX } from 'react'
import type { MarketInspection, MarketSkill, MarketSourceSummary } from './api.ts'
import { MarkdownView } from './MarketMarkdown.tsx'
import type { MarketTranslate } from './market-types.ts'
import {
  formatMarketBytes,
  isMovingVersion,
  marketDescription,
  marketDisplayName,
  marketSkillName,
  marketVersions,
  scalarFrontmatter,
} from './market-utils.ts'

const MAX_VISIBLE_FILES = 40

interface MarketDetailProps {
  skill: MarketSkill
  source: MarketSourceSummary
  inspection: MarketInspection | null
  loading: boolean
  error: string
  installed: boolean
  version: string
  t: MarketTranslate
  onBack: () => void
  onInstall: () => void
  onRetry: () => void
  onVersionChange: (version: string) => void
}

function fileExtension(path: string): string {
  const name = path.split('/').pop() ?? path
  const parts = name.split('.')
  return parts.length > 1 ? parts.pop()!.slice(0, 5).toUpperCase() : 'FILE'
}

/** Full, source-aware market detail with real archive documentation. */
export function MarketDetail(props: MarketDetailProps): JSX.Element {
  const { skill, source, inspection, t } = props
  const name = marketDisplayName(skill)
  const description = marketDescription(skill)
  const versions = marketVersions(skill)
  const allowedTools = inspection?.allowedTools?.length
    ? inspection.allowedTools.join(', ')
    : scalarFrontmatter(inspection?.frontmatter['allowed-tools'])
  const license = inspection?.license ?? scalarFrontmatter(inspection?.frontmatter.license)
  const visibleFiles = (inspection?.files ?? []).slice(0, MAX_VISIBLE_FILES)
  const hiddenFiles = Math.max(0, (inspection?.files.length ?? 0) - visibleFiles.length)
  return <section className="ss_marketDetailPage">
    <div className="ss_marketDetailTop">
      <button className="ss_btn ss_backBtn" data-testid="market-detail-back" onClick={props.onBack}>← {t('marketV2Back')}</button>
      <span className="ss_meta">{t('marketV2Source')} · {source.label}</span>
    </div>
    <header className="ss_marketDetailHead">
      <div className="ss_marketDetailTitle">
        <div className="ss_cardHead"><h1>{name}</h1>{props.installed ? <span className="ss_installed">{t('marketV2Installed')}</span> : null}</div>
        <div className="ss_meta">{skill.ownerName ?? marketSkillName(skill)}</div>
      </div>
      <button className="ss_btn primary" data-testid="market-detail-install" disabled={props.loading || skill.installable !== true || props.installed} onClick={props.onInstall}>
        {props.installed ? t('marketV2Installed') : isMovingVersion(props.version) ? t('marketV2InstallCurrent') : t('marketV2InstallVersion', { version: props.version })}
      </button>
    </header>
    {props.loading ? <div className="ss_empty">{t('marketV2DetailLoading')}</div> : null}
    {!props.loading && props.error !== '' ? <div className="ss_marketNotice"><div className="ss_err">{props.error}</div><button className="ss_btn" onClick={props.onRetry}>{t('marketRetry')}</button></div> : null}
    {!props.loading && props.error === '' ? <div className="ss_marketDetailColumns">
      <main className="ss_marketDoc">
        {description !== '' ? <section className="ss_marketSummary"><h2>{t('marketV2Overview')}</h2><p>{description}</p></section> : null}
        {inspection !== null ? <>
          <MarkdownView markdown={inspection.body}/>
          <details className="ss_marketRaw"><summary>{t('marketV2Raw')}</summary><pre>{inspection.markdown}</pre></details>
        </> : <div className="ss_marketNotice"><div className="ss_desc">{t('marketV2InspectionUnavailable')}</div></div>}
      </main>
      <aside className="ss_marketSide">
        <section className="ss_marketSideBlock">
          <h2>{t('marketV2InstallInfo')}</h2>
          <dl>
            <div><dt>{t('marketV2Source')}</dt><dd>{source.label}</dd></div>
            <div><dt>{t('marketV2Version')}</dt><dd>{versions.length > 1 ? <select className="ss_select" value={props.version} onChange={event => props.onVersionChange(event.target.value)} aria-label={t('marketV2Version')}>{versions.map(version => <option key={version} value={version}>{isMovingVersion(version) ? t('marketV2CurrentVersion') : version}</option>)}</select> : isMovingVersion(props.version) ? t('marketV2CurrentVersion') : props.version}</dd></div>
            {allowedTools !== '' ? <div><dt>{t('marketV2AllowedTools')}</dt><dd>{allowedTools}</dd></div> : null}
            {license !== '' ? <div><dt>{t('marketV2License')}</dt><dd>{license}</dd></div> : null}
            <div><dt>{t('marketV2Identity')}</dt><dd className="ss_mono">{marketSkillName(skill)}</dd></div>
          </dl>
          {inspection?.repoUrl !== undefined ? <a className="ss_marketRepo" href={inspection.repoUrl} target="_blank" rel="noreferrer noopener">{t('marketV2Repository')} ↗</a> : null}
        </section>
        {inspection !== null ? <section className="ss_marketSideBlock">
          <h2>{t('marketV2Files')}<span className="ss_badge">{inspection.files.length}</span></h2>
          <div className="ss_marketFiles">{visibleFiles.map(file => <div className="ss_marketFile" key={file.path}><span className="ss_fileType">{fileExtension(file.path)}</span><span className="ss_filePath" title={file.path}>{file.path}</span><span className="ss_fileSize">{formatMarketBytes(file.sizeBytes)}</span></div>)}</div>
          {hiddenFiles > 0 ? <div className="ss_meta ss_moreFiles">{t('marketV2MoreFiles', { count: String(hiddenFiles) })}</div> : null}
        </section> : null}
      </aside>
    </div> : null}
  </section>
}
