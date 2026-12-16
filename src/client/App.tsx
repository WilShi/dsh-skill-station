/**
 * Station main UI: tabs for the skill library, external import, drag-and-drop
 * install, and the trash. Shared between the sidebar drawer and the settings
 * section. Product copy comes from the injected locale namespace.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  assignScene,
  deleteSkill,
  emptyTrash,
  exportUrl,
  fetchDiagnoses,
  fetchRoots,
  fetchScenes,
  fetchSkillDetail,
  fetchSkillFile,
  fetchSkills,
  fetchTrash,
  importSkills,
  qualify,
  repairSkill,
  restoreTrash,
  scanSources,
  scaffoldSkill,
  toggleSkill,
  unassignScene,
  saveSkillFile,
  uploadFiles,
  uploadZip,
  type Diagnosis,
  type FileView,
  type ImportOutcome,
  type RegistryRow,
  type ScanCandidate,
  type SceneMap,
  type SkillDetail,
  type SkillGroup,
  type SourceScan,
  type TrashEntry,
  type WorkspaceRow,
} from './api.ts'
import { MarketTab } from './MarketTab.tsx'

/** Root ids that always exist (global targets). */
const GLOBAL_ROOTS = [
  { id: 'user-dsh', label: 'root.userDsh' },
  { id: 'user-agents', label: 'root.userAgents' },
] as const
const SKILL_FILE_NAME = 'SKILL.md'

type Translate = PropsLocale<'skillStation'>['t']

/** Format a byte count for display.
 * @param bytes - size in bytes.
 * @returns human-readable size string. */
function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** Close the active station modal before an outer drawer handles Escape.
 * @param onClose - callback that dismisses the modal.
 * @param enabled - whether the modal is currently mounted. */
function useModalEscape(onClose: () => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
    }
  }, [enabled, onClose])
}

/** The station root component.
 * @param props - optional fixed workspace (unused for now; reserved). */
export function StationApp(props: { embedded?: boolean } & PropsLocale<'skillStation'>): JSX.Element {
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([])
  const [workspace, setWorkspace] = useState('')
  const [tab, setTab] = useState<'library' | 'market' | 'import' | 'install' | 'trash'>('library')
  const [rootError, setRootError] = useState('')

  useEffect(() => {
    setRootError('')
    void fetchRoots()
      .then((r) => {
        if (r.ok) setWorkspaces(r.body.workspaces)
        else setRootError(props.t('loadFailed', { status: String(r.status) }))
      })
      .catch((error: unknown) => {
        setRootError(String(error))
      })
  }, [props.t])

  const wsParam = workspace

  return (
    <div
      data-skill-station="true"
      data-embedded={props.embedded === true ? 'true' : undefined}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
    >
      <div className="ss_tabs" role="tablist">
        {(
          [
            ['library', 'tab.library'],
            ['market', 'tab.market'],
            ['import', 'tab.import'],
            ['install', 'tab.install'],
            ['trash', 'tab.trash'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            className="ss_tab"
            id={`ss-tab-${id}`}
            data-on={tab === id ? 'true' : undefined}
            role="tab"
            aria-selected={tab === id}
            aria-controls="ss-tabpanel"
            onClick={() => {
              setTab(id)
            }}
          >
            {props.t(label)}
          </button>
        ))}
      </div>
      {tab !== 'trash' && tab !== 'market' ? (
        <div className="ss_wsBar">
          <span className="ss_meta">{props.t('scope')}</span>
          <select
            className="ss_select"
            aria-label={props.t('scope')}
            value={workspace}
            onChange={(e) => {
              setWorkspace(e.target.value)
            }}
          >
            <option value="">{props.t('scope.global')}</option>
            {workspaces.map(ws => (
              <option key={ws.path} value={ws.path}>
                {ws.title}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div
        className={`ss_body${tab === 'market' ? ' ss_bodyMarket' : ''}`}
        id="ss-tabpanel"
        role="tabpanel"
        aria-labelledby={`ss-tab-${tab}`}
      >
        {rootError !== '' ? <div className="ss_err">{rootError}</div> : null}
        {tab === 'library' ? <LibraryTab workspace={wsParam} t={props.t} /> : null}
        {tab === 'market' ? <MarketTab workspace={wsParam} t={props.t} /> : null}
        {tab === 'import' ? <ImportTab workspace={wsParam} t={props.t} /> : null}
        {tab === 'install' ? <InstallTab workspace={wsParam} t={props.t} /> : null}
        {tab === 'trash' ? <TrashTab t={props.t} /> : null}
      </div>
    </div>
  )
}

/** Target root + conflict policy selector shared by import and install tabs.
 * @param props - current values, workspace, and change callbacks. */
function TargetSelector(props: {
  t: Translate
  workspace: string
  targetRoot: string
  conflict: string
  onTarget: (value: string) => void
  onConflict: (value: string) => void
}): JSX.Element {
  return (
    <div className="ss_row" style={{ justifyContent: 'space-between' }}>
      <select
        className="ss_select"
        aria-label={props.t('importTarget')}
        value={props.targetRoot}
        onChange={(e) => {
          props.onTarget(e.target.value)
        }}
        title={props.t('importTarget')}
      >
        {GLOBAL_ROOTS.map(root => (
          <option key={root.id} value={root.id}>
            {props.t(root.label)}
          </option>
        ))}
        {props.workspace !== ''
          ? [
            <option key="project-dsh" value={`project-dsh:${props.workspace}`}>
              {props.t('root.projectDsh')}
            </option>,
            <option key="project-agents" value={`project-agents:${props.workspace}`}>
              {props.t('root.projectAgents')}
            </option>,
          ]
          : null}
      </select>
      <select
        className="ss_select"
        aria-label={props.t('conflictPolicy')}
        style={{ flex: 'none', width: 120 }}
        value={props.conflict}
        onChange={(e) => {
          props.onConflict(e.target.value)
        }}
        title={props.t('conflictPolicy')}
      >
        <option value="skip">{props.t('conflictSkip')}</option>
        <option value="rename">{props.t('conflictRename')}</option>
        <option value="replace">{props.t('conflictReplace')}</option>
      </select>
    </div>
  )
}

/** Skill library tab: browse, toggle, and delete installed skills.
 * @param props - the workspace scope to display. */
function LibraryTab(props: { workspace: string; t: Translate }): JSX.Element {
  const [groups, setGroups] = useState<SkillGroup[]>([])
  const [registry, setRegistry] = useState<RegistryRow[]>([])
  const [diagnoses, setDiagnoses] = useState<Diagnosis[]>([])
  const [scenes, setScenes] = useState<SceneMap>({})
  const [activeScene, setActiveScene] = useState('')
  const [tagEditor, setTagEditor] = useState<{ rootId: string; name: string } | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [detail, setDetail] = useState<{ rootId: string; name: string } | null>(null)
  const [wizard, setWizard] = useState(false)

  const load = useCallback(() => {
    setError('')
    void fetchSkills(props.workspace)
      .then((r) => {
        if (r.ok) {
          setGroups(r.body.groups)
          setRegistry(r.body.registry)
        } else setError(props.t('loadFailed', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
    void fetchDiagnoses(props.workspace)
      .then((r) => {
        if (r.ok) setDiagnoses(r.body.diagnoses)
      })
      .catch(() => {})
    void fetchScenes()
      .then((r) => {
        if (r.ok) setScenes(r.body.scenes)
      })
      .catch(() => {})
  }, [props.t, props.workspace])

  useEffect(() => {
    load()
  }, [load])

  const onToggle = (rootId: string, name: string, modelInvocable: boolean): void => {
    setBusy(`${rootId}/${name}`)
    void toggleSkill({ rootId, name, ...(props.workspace !== '' ? { workspace: props.workspace } : {}), modelInvocable })
      .then((r) => {
        if (!r.ok) setError(props.t('toggleFailed', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy('')
        load()
      })
  }

  const onDelete = (rootId: string, name: string): void => {
    if (!window.confirm(props.t('confirmDelete', { name }))) return
    setBusy(`${rootId}/${name}`)
    void deleteSkill({ rootId, name, ...(props.workspace !== '' ? { workspace: props.workspace } : {}) })
      .then((r) => {
        if (!r.ok) setError(props.t('deleteFailed', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy('')
        load()
      })
  }

  const filtered = useMemo(
    () =>
      groups.map(group => ({
        ...group,
        skills: group.skills.filter(
          skill =>
            (activeScene === '' || (scenes[activeScene] ?? []).includes(qualify(group.rootId, skill.name))) &&
            (query === '' || skill.name.includes(query) || (skill.meta?.description ?? '').toLowerCase().includes(query.toLowerCase())),
        ),
      })),
    [groups, query, scenes, activeScene],
  )
  const bundled = useMemo(
    () =>
      registry.filter(
        skill =>
          skill.source === 'bundled' &&
          (query === '' ||
            skill.name.toLowerCase().includes(query.toLowerCase()) ||
            (skill.description ?? '').toLowerCase().includes(query.toLowerCase())),
      ),
    [query, registry],
  )

  return (
    <>
      <input
        className="ss_search"
        placeholder={props.t('searchSkills')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
        }}
      />
      {Object.keys(scenes).length > 0 ? (
        <div className="ss_row" style={{ flexWrap: 'wrap', gap: 4 }}>
          <button
            className="ss_badge info"
            style={{
              cursor: 'pointer',
              border: 'none',
              background: activeScene === '' ? 'var(--dsw-alias-state-business-primary)' : undefined,
              color: activeScene === '' ? 'var(--dsw-alias-bg-layer-1)' : undefined,
            }}
            onClick={() => {
              setActiveScene('')
            }}
          >
            {props.t('all')}
          </button>
          {Object.entries(scenes).map(([scene, ids]) => (
            <button
              key={scene}
              className="ss_badge info"
              style={{
                cursor: 'pointer',
                border: 'none',
                background: activeScene === scene ? 'var(--dsw-alias-state-business-primary)' : undefined,
                color: activeScene === scene ? 'var(--dsw-alias-bg-layer-1)' : undefined,
              }}
              onClick={() => {
                setActiveScene(current => (current === scene ? '' : scene))
              }}
            >
              {props.t('sceneFilter', { name: scene, count: String(ids.length) })}
            </button>
          ))}
        </div>
      ) : null}
      <div className="ss_row" style={{ justifyContent: 'space-between' }}>
        <span className="ss_meta">{props.t('libraryHint')}</span>
        <div className="ss_actions">
          <button
            className="ss_btn"
            onClick={() => {
              setWizard(true)
            }}
          >
            {props.t('newSkill')}
          </button>
          <button className="ss_btn" onClick={load}>
            {props.t('refresh')}
          </button>
        </div>
      </div>
      {error !== '' ? <div className="ss_err">{error}</div> : null}
      {diagnoses.length > 0 ? (
        <div className="ss_card">
          <div className="ss_cardHead">
            <span className="ss_name">⚠️ {props.t('diagnosesCount', { count: String(diagnoses.length) })}</span>
          </div>
          {diagnoses.map(d => (
            <div className="ss_row" key={`${d.rootId}/${d.path}`}>
              <span className="ss_badge warn">{d.reason}</span>
              <span className="ss_meta" title={d.path}>
                {d.name} — {d.detail}
              </span>
              {d.reason === 'invalid-yaml' ? (
                <button
                  className="ss_btn"
                  disabled={busy === `repair:${d.rootId}/${d.name}`}
                  onClick={() => {
                    setBusy(`repair:${d.rootId}/${d.name}`)
                    void repairSkill({ rootId: d.rootId, name: d.name, ...(props.workspace !== '' ? { workspace: props.workspace } : {}) })
                      .then((r) => {
                        if (!r.ok) setError(props.t('repairFailed', { detail: String((r.body as { error?: string }).error ?? r.status) }))
                      })
                      .catch((e: unknown) => {
                        setError(String(e))
                      })
                      .finally(() => {
                        setBusy('')
                        load()
                      })
                  }}
                >
                  {props.t('repair')}
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {bundled.length === 0 && filtered.every(group => group.skills.length === 0) ? (
        <div className="ss_empty">{props.t('emptyLibrary')}</div>
      ) : null}
      {bundled.length === 0 ? null : (
        <div>
          <div className="ss_groupTitle">{props.t('bundledSkills')}</div>
          {bundled.map(skill => (
            <div className="ss_card" key={`registry/${skill.provider}/${skill.name}`}>
              <div className="ss_cardHead">
                <span className="ss_name" title={skill.path}>
                  {skill.name}
                </span>
                <span className="ss_badge on">{props.t('bundledReadOnly')}</span>
                {skill.invocation?.modelInvocable === false ? <span className="ss_badge off">{props.t('bundledUserOnly')}</span> : null}
              </div>
              <div className="ss_desc">
                {skill.description !== undefined && skill.description !== '' ? skill.description : props.t('noDescription')}
              </div>
              <div className="ss_meta">{props.t('bundledManaged')}</div>
            </div>
          ))}
        </div>
      )}
      {filtered.map(group =>
        group.skills.length === 0 ? null : (
          <div key={group.rootId}>
            <div className="ss_groupTitle">{group.label}</div>
            {group.skills.map((skill) => {
              const enabled = skill.meta?.modelInvocable ?? true
              return (
                <div className="ss_card" key={`${group.rootId}/${skill.name}`}>
                  <div className="ss_cardHead">
                    <span className="ss_name" title={skill.path}>
                      {skill.name}
                    </span>
                    <span className={`ss_badge ${enabled ? 'on' : 'off'}`}>{props.t(enabled ? 'modelInvocable' : 'disabled')}</span>
                    {skill.kind === 'file' ? <span className="ss_badge">{props.t('singleFile')}</span> : null}
                  </div>
                  {skill.meta?.description !== undefined && skill.meta.description !== '' ? (
                    <div className="ss_desc">{skill.meta.description}</div>
                  ) : (
                    <div className="ss_desc">{props.t('noDescription')}</div>
                  )}
                  <div className="ss_actions">
                    <button
                      className="ss_switch"
                      data-on={enabled ? 'true' : undefined}
                      role="switch"
                      aria-checked={enabled}
                      title={props.t(enabled ? 'disableSkill' : 'enableSkill')}
                      disabled={busy === `${group.rootId}/${skill.name}`}
                      onClick={() => {
                        onToggle(group.rootId, skill.name, !enabled)
                      }}
                    >
                      <span className="ss_switchThumb" />
                    </button>
                    <span className="ss_meta">{props.t(enabled ? 'enabled' : 'disabled')}</span>
                    <span style={{ flex: 1 }} />
                    <button
                      className="ss_btn"
                      onClick={() => {
                        setTagEditor({ rootId: group.rootId, name: skill.name })
                      }}
                    >
                      {props.t('tags')}
                    </button>
                    <button
                      className="ss_btn"
                      onClick={() => {
                        setDetail({ rootId: group.rootId, name: skill.name })
                      }}
                    >
                      {props.t('detail')}
                    </button>
                    <button
                      className="ss_btn"
                      onClick={() => {
                        window.open(exportUrl(group.rootId, skill.name, props.workspace), '_blank')
                      }}
                    >
                      {props.t('export')}
                    </button>
                    <button
                      className="ss_btn danger"
                      disabled={busy === `${group.rootId}/${skill.name}`}
                      onClick={() => {
                        onDelete(group.rootId, skill.name)
                      }}
                    >
                      {props.t('delete')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ),
      )}
      {detail !== null ? (
        <SkillDetailModal
          rootId={detail.rootId}
          name={detail.name}
          workspace={props.workspace}
          t={props.t}
          onClose={() => {
            setDetail(null)
          }}
          onChanged={load}
        />
      ) : null}
      {wizard ? (
        <WizardModal
          workspace={props.workspace}
          t={props.t}
          onClose={() => {
            setWizard(false)
          }}
          onCreated={() => {
            setWizard(false)
            load()
          }}
        />
      ) : null}
      {tagEditor !== null ? (
        <TagEditorModal
          rootId={tagEditor.rootId}
          name={tagEditor.name}
          workspace={props.workspace}
          t={props.t}
          scenes={scenes}
          onScenes={setScenes}
          onClose={() => {
            setTagEditor(null)
          }}
        />
      ) : null}
    </>
  )
}

/** External import tab: scan other agents' skill libraries and import.
 * @param props - the workspace scope for project-level directories. */
function ImportTab(props: { workspace: string; t: Translate }): JSX.Element {
  const [reports, setReports] = useState<SourceScan[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [targetRoot, setTargetRoot] = useState('user-dsh')
  const [conflict, setConflict] = useState('skip')
  const [outcomes, setOutcomes] = useState<ImportOutcome[] | null>(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)

  const scan = useCallback(
    (keepOutcomes = false): void => {
      setScanning(true)
      setError('')
      if (!keepOutcomes) setOutcomes(null)
      void scanSources(props.workspace)
        .then((r) => {
          if (r.ok) {
            setReports(r.body.reports)
            setSelected(new Set())
          } else setError(props.t('scanFailed', { status: String(r.status) }))
        })
        .catch((e: unknown) => {
          setError(String(e))
        })
        .finally(() => {
          setScanning(false)
        })
    },
    [props.t, props.workspace],
  )

  useEffect(() => {
    scan()
  }, [scan])

  const keyOf = (candidate: ScanCandidate): string => candidate.path

  const togglePick = (candidate: ScanCandidate): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      const key = keyOf(candidate)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const doImport = (): void => {
    if (reports === null || selected.size === 0) return
    const items = reports
      .flatMap(report => report.candidates)
      .filter(candidate => selected.has(keyOf(candidate)))
      .map(candidate => ({ sourcePath: candidate.path }))
    setImporting(true)
    setError('')
    void importSkills({ items, targetRoot, conflict, ...(props.workspace !== '' ? { workspace: props.workspace } : {}) })
      .then((r) => {
        if (r.ok) {
          setOutcomes(r.body.outcomes)
          setSelected(new Set())
          scan(true)
        } else setError(props.t('importFailed', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setImporting(false)
      })
  }

  return (
    <>
      <div className="ss_row" style={{ justifyContent: 'space-between' }}>
        <span className="ss_desc">{props.t('importDescription')}</span>
        <button
          className="ss_btn"
          onClick={() => {
            scan()
          }}
          disabled={scanning}
        >
          {props.t(scanning ? 'scanning' : 'rescan')}
        </button>
      </div>
      <TargetSelector
        t={props.t}
        workspace={props.workspace}
        targetRoot={targetRoot}
        conflict={conflict}
        onTarget={setTargetRoot}
        onConflict={setConflict}
      />
      {error !== '' ? <div className="ss_err">{error}</div> : null}
      {outcomes !== null ? (
        <div className="ss_card">
          <div className="ss_cardHead">
            <span className="ss_name">{props.t('importResult')}</span>
          </div>
          {outcomes.map(outcome => (
            <div className="ss_row" key={outcome.sourcePath}>
              <span className={`ss_badge ${outcome.status === 'skipped' ? 'warn' : 'on'}`}>{props.t(outcome.status === 'skipped' ? 'skipped' : 'imported')}</span>
              <span className="ss_meta">
                {outcome.name !== '' ? outcome.name : outcome.sourcePath}
                {outcome.error !== undefined ? ` — ${outcome.error}` : ''}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {reports === null ? (
        <div className="ss_empty">{props.t(scanning ? 'scanning' : 'scanStart')}</div>
      ) : reports.every(report => report.candidates.length === 0) ? (
        <div className="ss_empty">{props.t('importNothingFound')}</div>
      ) : (
        <>
          {reports.filter(report => report.candidates.length > 0).map(report => (
            <div key={report.source.id}>
              <div className="ss_groupTitle">
                {props.t('sourceSkillCount', { label: report.source.label, count: String(report.candidates.length) })}
              </div>
              {report.candidates.map(candidate => (
                <div className="ss_card" key={candidate.path}>
                  <div className="ss_cardHead">
                    <input
                      type="checkbox"
                      checked={selected.has(keyOf(candidate))}
                      onChange={() => {
                        togglePick(candidate)
                      }}
                    />
                    <span className="ss_name">{candidate.name}</span>
                    {candidate.conflict ? <span className="ss_badge warn">{props.t('nameConflict')}</span> : null}
                    <span className="ss_badge">{props.t(candidate.scope === 'project' ? 'project' : 'user')}</span>
                    <span className="ss_meta">{fmtSize(candidate.sizeBytes)}</span>
                  </div>
                  {candidate.description !== '' ? <div className="ss_desc">{candidate.description}</div> : null}
                  <div className="ss_meta">{candidate.path}</div>
                </div>
              ))}
            </div>
          ))}
          {reports.some(report => report.candidates.length === 0) ? (
            <div className="ss_meta">
              {props.t('importEmptySources', {
                sources: reports.filter(report => report.candidates.length === 0).map(report => report.source.label).join(' · '),
              })}
            </div>
          ) : null}
        </>
      )}
      {reports !== null && reports.some(report => report.candidates.length > 0) ? (
        <button className="ss_btn primary" onClick={doImport} disabled={importing || selected.size === 0}>
          {props.t(importing ? 'importing' : 'importSelected', { count: String(selected.size) })}
        </button>
      ) : null}
    </>
  )
}

/** One confirmed install payload: a file list from a folder drop/pick, or one zip archive. */
type PendingInstall =
  | { kind: 'files'; source: string; files: { path: string; contentBase64: string }[] }
  | { kind: 'zip'; source: string; name: string; sizeBytes: number; zipBase64: string }

/** Drag-and-drop install tab.
 * @param props - the workspace scope for project targets. */
function InstallTab(props: { workspace: string; t: Translate }): JSX.Element {
  const [targetRoot, setTargetRoot] = useState('user-dsh')
  const [conflict, setConflict] = useState('skip')
  const [pending, setPending] = useState<PendingInstall | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null)
  const [over, setOver] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const [pathInput, setPathInput] = useState('')
  useModalEscape(() => {
    setPending(null)
  }, pending !== null)

  /** Install from a local folder path: the server copies disk-to-disk, no upload size limit. */
  const onPathInstall = (): void => {
    const sourcePath = pathInput.trim()
    if (sourcePath === '') return
    setBusy(true)
    setError('')
    setOutcome(null)
    void importSkills({
      items: [{ sourcePath }],
      targetRoot,
      conflict,
      ...(props.workspace !== '' ? { workspace: props.workspace } : {}),
    })
      .then((r) => {
        const first = r.body.outcomes[0]
        if (first !== undefined) setOutcome(first)
        if (!r.ok) {
          const serverError = (r.body as { error?: string }).error
          setError(
            serverError !== undefined
              ? props.t('installFailedDetail', { detail: serverError })
              : props.t('installHttp', { status: String(r.status) }),
          )
        } else if (first !== undefined && first.status !== 'skipped') {
          setPathInput('')
        }
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
      })
  }

  /** Shared result handling for both install channels; surfaces the server's own message. */
  const handleResult = (r: { ok: boolean; status: number; body: { outcome?: ImportOutcome } }): void => {
    setOutcome(r.body.outcome ?? null)
    const serverError = (r.body as { error?: string }).error
    if (!r.ok && r.body.outcome?.error === undefined) {
      setError(
        serverError !== undefined
          ? props.t('installFailedDetail', { detail: serverError })
          : props.t('installHttp', { status: String(r.status) }),
      )
    }
  }

  const submit = (install: PendingInstall): void => {
    setBusy(true)
    setError('')
    const scope = props.workspace !== '' ? { workspace: props.workspace } : {}
    const request =
      install.kind === 'zip'
        ? uploadZip({ zipBase64: install.zipBase64, targetRoot, conflict, ...scope })
        : uploadFiles({ files: install.files, targetRoot, conflict, ...scope })
    void request
      .then(handleResult)
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
        setPending(null)
      })
  }

  const onDrop = (event: React.DragEvent): void => {
    event.preventDefault()
    setOver(false)
    setError('')
    setOutcome(null)
    const items = Array.from(event.dataTransfer.items)
    const entries = items
      .map(item => item.webkitGetAsEntry())
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    if (entries.length === 0) {
      setError(props.t('unsupportedDrop'))
      return
    }
    const single = entries.length === 1 ? (entries[0] as { isFile?: boolean; name?: string }) : undefined
    if (single?.isFile === true && single.name?.toLowerCase().endsWith('.zip') === true) {
      void zipEntryToPayload(single, props.t('unsupportedDrop'))
        .then((zip) => {
          setPending({ kind: 'zip', source: props.t('sourceDrop'), ...zip })
        })
        .catch((e: unknown) => {
          setError(String(e))
        })
      return
    }
    void collectEntries(entries, props.t('tooManyFiles'), props.t('unsupportedDrop'))
      .then(async (files) => {
        if (files.length === 0) {
          setError(props.t('dropNoFiles'))
          return
        }
        setPending({ kind: 'files', source: props.t('sourceDrop'), files: await dropFilesToPayloads(files) })
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
  }

  const onPick = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setError('')
    setOutcome(null)
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) return
    void Promise.all(files.map(fileToPayload))
      .then((payloads) => {
        setPending({ kind: 'files', source: props.t('sourceFolder'), files: payloads })
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
    event.target.value = ''
  }

  const onPickZip = (event: React.ChangeEvent<HTMLInputElement>): void => {
    setError('')
    setOutcome(null)
    const file = event.target.files?.[0]
    if (file === undefined) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError(props.t('zipRequired'))
      event.target.value = ''
      return
    }
    void zipFileToPayload(file)
      .then((zip) => {
        setPending({ kind: 'zip', source: props.t('sourceZip'), ...zip })
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
    event.target.value = ''
  }

  return (
    <>
      <TargetSelector
        t={props.t}
        workspace={props.workspace}
        targetRoot={targetRoot}
        conflict={conflict}
        onTarget={setTargetRoot}
        onConflict={setConflict}
      />
      <div
        className="ss_drop"
        data-over={over ? 'true' : undefined}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => {
          setOver(false)
        }}
        onDrop={onDrop}
      >
        <div style={{ fontSize: 26 }} aria-hidden="true">
          🗂️
        </div>
        <div>{props.t('dropTitle')}</div>
        <div className="ss_meta">{props.t('dropHint')}</div>
        <div className="ss_actions" style={{ justifyContent: 'center' }}>
          <button className="ss_btn" onClick={() => inputRef.current?.click()}>
            {props.t('selectFolder')}
          </button>
          <button className="ss_btn" onClick={() => zipInputRef.current?.click()}>
            {props.t('selectZip')}
          </button>
        </div>
        {/* webkitdirectory is non-standard; the cast keeps TS happy. */}
        <input
          ref={inputRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={onPick}
        />
        <input ref={zipInputRef} type="file" accept=".zip,application/zip" style={{ display: 'none' }} onChange={onPickZip} />
      </div>
      <div className="ss_row">
        <input
          className="ss_select"
          style={{ flex: 1 }}
          placeholder={props.t('pathPlaceholder')}
          value={pathInput}
          onChange={(e) => {
            setPathInput(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onPathInstall()
          }}
        />
        <button className="ss_btn" onClick={onPathInstall} disabled={busy || pathInput.trim() === ''}>
          {props.t('pathInstall')}
        </button>
      </div>
      {error !== '' ? <div className="ss_err">{error}</div> : null}
      {outcome !== null ? (
        <div className={`ss_${outcome.status === 'skipped' ? 'err' : 'ok'}`}>
          {outcome.status === 'skipped'
            ? props.t('notInstalled', { detail: outcome.error ?? outcome.status })
            : props.t('installedAt', { name: outcome.name, path: outcome.targetPath ?? '' })}
        </div>
      ) : null}
      {pending !== null ? (
        <div
          className="ss_dialog"
          onClick={() => {
            setPending(null)
          }}
        >
          <div
            className="ss_dialogBox"
            role="dialog"
            aria-modal="true"
            aria-label={
              pending.kind === 'zip'
                ? props.t('confirmZip', { source: pending.source })
                : props.t('confirmFiles', { source: pending.source, count: String(pending.files.length) })
            }
            onClick={(e) => {
              e.stopPropagation()
            }}
          >
            {pending.kind === 'zip' ? (
              <>
                <div className="ss_dialogTitle">{props.t('confirmZip', { source: pending.source })}</div>
                <div className="ss_pre">
                  {pending.name}
                  {'\n'}
                  {fmtSize(pending.sizeBytes)}
                </div>
                <div className="ss_meta">{props.t('confirmZipHint')}</div>
              </>
            ) : (
              <>
                <div className="ss_dialogTitle">
                  {props.t('confirmFiles', { source: pending.source, count: String(pending.files.length) })}
                </div>
                <div className="ss_pre">
                  {pending.files
                    .slice(0, 50)
                    .map(file => file.path)
                    .join('\n')}
                  {pending.files.length > 50 ? `\n${props.t('remainingFiles', { count: String(pending.files.length - 50) })}` : ''}
                </div>
                <div className="ss_meta">{props.t('confirmFilesHint')}</div>
              </>
            )}
            <div className="ss_actions" style={{ justifyContent: 'flex-end' }}>
              <button
                className="ss_btn"
                onClick={() => {
                  setPending(null)
                }}
                disabled={busy}
              >
                {props.t('cancel')}
              </button>
              <button
                className="ss_btn primary"
                onClick={() => {
                  submit(pending)
                }}
                disabled={busy}
              >
                {props.t(busy ? 'installing' : 'confirmInstall')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Trash tab: restore or permanently empty. */
function TrashTab(props: { t: Translate }): JSX.Element {
  const [entries, setEntries] = useState<TrashEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    setError('')
    void fetchTrash()
      .then((r) => {
        if (r.ok) setEntries(r.body.entries)
        else setError(props.t('loadFailed', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
  }, [props.t])

  useEffect(() => {
    load()
  }, [load])

  const onRestore = (id: string): void => {
    setBusy(true)
    setError('')
    void restoreTrash(id)
      .then((r) => {
        if (!r.ok) setError((r.body as { error?: string }).error ?? props.t('restoreHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
        load()
      })
  }

  const onEmpty = (): void => {
    if (!window.confirm(props.t('emptyTrashConfirm'))) return
    setBusy(true)
    setError('')
    void emptyTrash()
      .then((r) => {
        if (!r.ok) setError(props.t('actionHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
        load()
      })
  }

  return (
    <>
      <div className="ss_row" style={{ justifyContent: 'space-between' }}>
        <span className="ss_desc">{props.t('trashHelp')}</span>
        <div className="ss_actions">
          <button className="ss_btn" onClick={load}>
            {props.t('refresh')}
          </button>
          <button className="ss_btn danger" onClick={onEmpty} disabled={busy || entries.length === 0}>
            {props.t('emptyTrash')}
          </button>
        </div>
      </div>
      {error !== '' ? <div className="ss_err">{error}</div> : null}
      {entries.length === 0 ? (
        <div className="ss_empty">{props.t('trashEmpty')}</div>
      ) : (
        entries.map(entry => (
          <div className="ss_card" key={entry.id}>
            <div className="ss_cardHead">
              <span className="ss_name">{entry.manifest.name}</span>
              <span className="ss_meta">{entry.manifest.deletedAt}</span>
            </div>
            <div className="ss_meta">{props.t('fromPath', { path: entry.manifest.from })}</div>
            <div className="ss_actions" style={{ justifyContent: 'flex-end' }}>
              <button
                className="ss_btn"
                onClick={() => {
                  onRestore(entry.id)
                }}
                disabled={busy}
              >
                {props.t('restore')}
              </button>
            </div>
          </div>
        ))
      )}
    </>
  )
}

/** Detail modal: SKILL.md body plus a browsable file list, with in-place editing.
 * @param props - skill identity, workspace scope, close callback, and post-save refresh callback. */
function SkillDetailModal(props: {
  rootId: string
  name: string
  workspace: string
  t: Translate
  onClose: () => void
  onChanged: () => void
}): JSX.Element {
  const [detail, setDetail] = useState<SkillDetail | null>(null)
  const [view, setView] = useState<FileView | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saveState, setSaveState] = useState<'' | 'saving' | 'saved'>('')
  useModalEscape(props.onClose)

  useEffect(() => {
    void fetchSkillDetail(props.rootId, props.name, props.workspace)
      .then((r) => {
        if (r.ok) setDetail(r.body)
        else setError(props.t('loadingHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
  }, [props.name, props.rootId, props.t, props.workspace])

  const openFile = (path: string): void => {
    void fetchSkillFile(props.rootId, props.name, path, props.workspace)
      .then((r) => {
        if (r.ok) setView(r.body)
        else setError(props.t('readHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
  }

  const shown = view !== null ? view.content : (detail?.content ?? '')
  /** Relative path of the file currently shown (SKILL.md or a tree entry). */
  const currentPath = view !== null ? view.path : detail?.kind === 'file' ? (detail.path.split('/').pop() ?? 'SKILL.md') : 'SKILL.md'
  const shownPath = currentPath + (view?.truncated === true ? props.t('truncated') : '')

  const startEdit = (): void => {
    setDraft(shown)
    setEditing(true)
    setSaveState('')
  }

  const save = (): void => {
    setSaveState('saving')
    setError('')
    void saveSkillFile({ rootId: props.rootId, name: props.name, path: currentPath, content: draft, workspace: props.workspace })
      .then((r) => {
        if (r.ok) {
          setSaveState('saved')
          setEditing(false)
          if (view !== null) setView({ ...view, content: draft })
          if (detail !== null && currentPath === 'SKILL.md') setDetail({ ...detail, content: draft })
          props.onChanged()
        } else {
          setSaveState('')
          setError(props.t('saveFailed', { detail: String((r.body as { error?: string }).error ?? r.status) }))
        }
      })
      .catch((e: unknown) => {
        setSaveState('')
        setError(String(e))
      })
  }

  return (
    <div className="ss_dialog" onClick={props.onClose}>
      <div
        className="ss_dialogBox"
        style={{ maxWidth: 640 }}
        role="dialog"
        aria-modal="true"
        aria-label={props.name}
        onClick={(e) => {
          e.stopPropagation()
        }}
      >
        <div className="ss_dialogTitle">
          {props.name}
          {detail?.kind === 'file' ? <span className="ss_badge">{props.t('singleFile')}</span> : null}
        </div>
        {detail !== null ? <div className="ss_meta">{detail.path}</div> : null}
        {error !== '' ? <div className="ss_err">{error}</div> : null}
        {detail !== null && detail.files.length > 0 ? (
          <div className="ss_row" style={{ flexWrap: 'wrap', gap: 4 }}>
            <button
              className="ss_btn"
              onClick={() => {
                setView(null)
                setEditing(false)
              }}
            >
              {SKILL_FILE_NAME}
            </button>
            {detail.files
              .filter(f => f !== 'SKILL.md')
              .slice(0, 30)
              .map(f => (
                <button
                  key={f}
                  className="ss_btn"
                  onClick={() => {
                    openFile(f)
                    setEditing(false)
                  }}
                >
                  {f}
                </button>
              ))}
          </div>
        ) : null}
        <div className="ss_meta">
          {shownPath}
          {saveState === 'saved' ? ` · ${props.t('saved')}` : ''}
        </div>
        {editing ? (
          <textarea
            className="ss_pre"
            style={{ maxHeight: 380, minHeight: 240, overflow: 'auto', width: '100%', resize: 'vertical' }}
            aria-label={shownPath}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
            }}
          />
        ) : (
          <div className="ss_pre" style={{ maxHeight: 380, overflow: 'auto' }}>
            {shown}
          </div>
        )}
        <div className="ss_actions" style={{ justifyContent: 'flex-end' }}>
          {editing ? (
            <>
              <button
                className="ss_btn"
                onClick={() => {
                  setEditing(false)
                }}
                disabled={saveState === 'saving'}
              >
                {props.t('cancel')}
              </button>
              <button className="ss_btn primary" onClick={save} disabled={saveState === 'saving'}>
                {props.t(saveState === 'saving' ? 'saving' : 'save')}
              </button>
            </>
          ) : (
            <>
              <button className="ss_btn" onClick={startEdit} disabled={detail === null || view?.truncated === true}>
                {props.t('edit')}
              </button>
              <button className="ss_btn" onClick={props.onClose}>
                {props.t('close')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** Scene tag editor: checkboxes over existing scenes plus a new-scene input.
 * @param props - skill identity, workspace scope, scene map, map setter, close callback. */
function TagEditorModal(props: {
  rootId: string
  name: string
  workspace: string
  t: Translate
  scenes: SceneMap
  onScenes: (map: SceneMap) => void
  onClose: () => void
}): JSX.Element {
  const [newScene, setNewScene] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const skillId = qualify(props.rootId, props.name)
  useModalEscape(props.onClose)

  const toggle = (scene: string, assigned: boolean): void => {
    setBusy(true)
    setError('')
    const scope = props.workspace !== '' ? { workspace: props.workspace } : {}
    const request = assigned
      ? unassignScene({ scene, rootId: props.rootId, name: props.name, ...scope })
      : assignScene({ scene, rootId: props.rootId, name: props.name, ...scope })
    void request
      .then((r) => {
        if (r.ok) props.onScenes(r.body.scenes)
        else setError((r.body as { error?: string }).error ?? props.t('actionHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
      })
  }

  const addScene = (): void => {
    const scene = newScene.trim()
    if (scene === '') return
    setNewScene('')
    toggle(scene, false)
  }

  return (
    <div className="ss_dialog" onClick={props.onClose}>
      <div
        className="ss_dialogBox"
        role="dialog"
        aria-modal="true"
        aria-label={props.t('sceneTitle', { name: props.name })}
        onClick={(e) => {
          e.stopPropagation()
        }}
      >
        <div className="ss_dialogTitle">{props.t('sceneTitle', { name: props.name })}</div>
        {Object.keys(props.scenes).length === 0 ? <div className="ss_meta">{props.t('noScenes')}</div> : null}
        {Object.entries(props.scenes).map(([scene, ids]) => (
          <label key={scene} className="ss_row" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={ids.includes(skillId)}
              disabled={busy}
              onChange={() => {
                toggle(scene, ids.includes(skillId))
              }}
            />
            <span>{scene}</span>
            <span className="ss_meta">{props.t('sceneSkillCount', { count: String(ids.length) })}</span>
          </label>
        ))}
        <div className="ss_row">
          <input
            className="ss_select"
            style={{ flex: 1 }}
            placeholder={props.t('scenePlaceholder')}
            value={newScene}
            onChange={(e) => {
              setNewScene(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addScene()
            }}
          />
          <button className="ss_btn" onClick={addScene} disabled={busy || newScene.trim() === ''}>
            {props.t('createAndJoin')}
          </button>
        </div>
        {error !== '' ? <div className="ss_err">{error}</div> : null}
        <div className="ss_actions" style={{ justifyContent: 'flex-end' }}>
          <button className="ss_btn primary" onClick={props.onClose}>
            {props.t('done')}
          </button>
        </div>
      </div>
    </div>
  )
}
/** New-skill wizard: name + description + optional body into a writable root.
 * @param props - workspace scope, close callback, and created callback. */
function WizardModal(props: { workspace: string; t: Translate; onClose: () => void; onCreated: () => void }): JSX.Element {
  const [targetRoot, setTargetRoot] = useState('user-dsh')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useModalEscape(props.onClose)

  const submit = (): void => {
    setBusy(true)
    setError('')
    void scaffoldSkill({
      targetRoot,
      name: name.trim(),
      description: description.trim(),
      ...(body.trim() !== '' ? { body } : {}),
      ...(props.workspace !== '' ? { workspace: props.workspace } : {}),
    })
      .then((r) => {
        if (r.ok) props.onCreated()
        else setError((r.body as { error?: string }).error ?? props.t('createHttp', { status: String(r.status) }))
      })
      .catch((e: unknown) => {
        setError(String(e))
      })
      .finally(() => {
        setBusy(false)
      })
  }

  return (
    <div className="ss_dialog" onClick={props.onClose}>
      <div
        className="ss_dialogBox"
        role="dialog"
        aria-modal="true"
        aria-label={props.t('newSkill')}
        onClick={(e) => {
          e.stopPropagation()
        }}
      >
        <div className="ss_dialogTitle">{props.t('newSkill')}</div>
        <div className="ss_row">
          <span className="ss_meta">{props.t('target')}</span>
          <select
            className="ss_select"
            aria-label={props.t('target')}
            value={targetRoot}
            onChange={(e) => {
              setTargetRoot(e.target.value)
            }}
          >
            {GLOBAL_ROOTS.map(root => (
              <option key={root.id} value={root.id}>
                {props.t(root.label)}
              </option>
            ))}
            {props.workspace !== ''
              ? [
                <option key="project-dsh" value={`project-dsh:${props.workspace}`}>
                  {props.t('root.projectDsh')}
                </option>,
                <option key="project-agents" value={`project-agents:${props.workspace}`}>
                  {props.t('root.projectAgents')}
                </option>,
              ]
              : null}
          </select>
        </div>
        <input
          className="ss_search"
          placeholder={props.t('namePlaceholder')}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
          }}
        />
        <input
          className="ss_search"
          placeholder={props.t('descriptionPlaceholder')}
          value={description}
          onChange={(e) => {
            setDescription(e.target.value)
          }}
        />
        <textarea
          className="ss_search"
          style={{ minHeight: 120, fontFamily: 'inherit', resize: 'vertical' }}
          placeholder={props.t('bodyPlaceholder')}
          value={body}
          onChange={(e) => {
            setBody(e.target.value)
          }}
        />
        {error !== '' ? <div className="ss_err">{error}</div> : null}
        <div className="ss_actions" style={{ justifyContent: 'flex-end' }}>
          <button className="ss_btn" onClick={props.onClose} disabled={busy}>
            {props.t('cancel')}
          </button>
          <button className="ss_btn primary" onClick={submit} disabled={busy || name.trim() === '' || description.trim() === ''}>
            {props.t(busy ? 'creating' : 'create')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Read one dropped .zip entry into an install payload.
 * @param entry - the single dropped FileSystemFileEntry-like node.
 * @returns archive name, size, and base64 content. */
async function zipEntryToPayload(
  entry: unknown,
  unsupportedMessage: string,
): Promise<{ name: string; sizeBytes: number; zipBase64: string }> {
  const node = entry as {
    name?: string
    file?: (ok: (f: File) => void, err: (e: unknown) => void) => void
  }
  const read = node.file
  if (read === undefined) throw new Error(unsupportedMessage)
  const file = await new Promise<File>((resolve, reject) => {
    read.call(node, resolve, reject)
  })
  return zipFileToPayload(file)
}

/** Encode one picked .zip File into an install payload.
 * @param file - the picked archive.
 * @returns archive name, size, and base64 content. */
async function zipFileToPayload(file: File): Promise<{ name: string; sizeBytes: number; zipBase64: string }> {
  return {
    name: file.name,
    sizeBytes: file.size,
    zipBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
  }
}

/** Walk dropped FileSystemEntries into flat relative-path file lists.
 * @param entries - top-level entries from the drop.
 * @returns relative path plus File for every dropped file. */
async function collectEntries(
  entries: unknown[],
  tooManyMessage: string,
  unsupportedMessage: string,
): Promise<{ path: string; file: File }[]> {
  const out: { path: string; file: File }[] = []
  const walk = async (entry: unknown, prefix: string): Promise<void> => {
    if (out.length >= 10000) throw new Error(tooManyMessage)
    const node = entry as {
      isFile?: boolean
      isDirectory?: boolean
      name: string
      file?: (ok: (f: File) => void, err: (e: unknown) => void) => void
      createReader?: () => {
        readEntries: (ok: (batch: unknown[]) => void, err: (e: unknown) => void) => void
      }
    }
    if (node.isFile === true) {
      const file = await new Promise<File>((resolve, reject) => {
        if (node.file === undefined) reject(new Error(unsupportedMessage))
        else node.file(resolve, reject)
      })
      out.push({ path: `${prefix}${node.name}`, file })
    } else if (node.isDirectory === true && node.createReader !== undefined) {
      const reader = node.createReader()
      for (;;) {
        const batch = await new Promise<unknown[]>((resolve, reject) => {
          reader.readEntries(resolve, reject)
        })
        if (batch.length === 0) break
        for (const child of batch) await walk(child, `${prefix}${node.name}/`)
      }
    }
  }
  for (const entry of entries) await walk(entry, '')
  return out
}

/** Convert one picked File (with webkitRelativePath) into an upload payload.
 * @param file - file from a webkitdirectory input.
 * @returns relative path plus base64 content. */
async function fileToPayload(file: File): Promise<{ path: string; contentBase64: string }> {
  const path = file.webkitRelativePath !== '' ? file.webkitRelativePath : file.name
  const buffer = await file.arrayBuffer()
  return { path, contentBase64: bytesToBase64(new Uint8Array(buffer)) }
}

/** Encode bytes to base64 without blowing the call stack.
 * @param bytes - content bytes.
 * @returns base64 string. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** Convert dropped files into upload payloads (install tab helper).
 * @param files - dropped files with relative paths.
 * @returns upload payloads. */
export async function dropFilesToPayloads(files: { path: string; file: File }[]): Promise<{ path: string; contentBase64: string }[]> {
  return Promise.all(
    files.map(async ({ path, file }) => ({
      path,
      contentBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
    })),
  )
}
