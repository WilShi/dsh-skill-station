/**
 * HTTP API: route dispatch, request validation, and same-origin enforcement
 * for the `/skill-station/api` prefix. All handlers answer JSON; mutating
 * methods require a same-origin or non-browser request.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { diagnoseRoot } from './diagnose.js'
import { skillToZip } from './export.js'
import { readSkillMeta, repairFrontmatter, setFlag, setName, splitFrontmatter, type FlagKey } from './frontmatter.js'
import { importItems, installUpload, isSkillName, stripCommonPrefix, type ConflictPolicy, type UploadFile } from './importer.js'
import {
  assertSafeRelative,
  ensureRoot,
  enumerateRoot,
  expandHome,
  rootById,
  writableRoots,
  type DiskSkill,
  type SkillRoot,
} from './roots.js'
import { DEFAULT_SOURCES, scanSources, type SourceSpec } from './scanner.js'
import { assignScene, qualify, readScenes, unassignScene, type QualifiedSkill } from './scenes.js'
import {
  SkillHubError,
  createSkillHubClient,
  validateSkillHubPathSegment,
  type SkillHubConfigInput,
  type SkillHubDescription,
  type SkillHubSearchOptions,
} from './skillhub.js'
import { createExternalMarketClient } from './external-market.js'
import { MarketArchiveCache, inspectMarketArchive } from './market-inspection.js'
import {
  MarketSourceError,
  MarketSourceStore,
  normalizeBuiltInMarketSource,
  toMarketSourceSummary,
  type MarketSource,
  type MarketSourceSummary,
} from './market-sources.js'
import { emptyTrash, listTrash, moveToTrash, restoreTrash } from './trash.js'
import { zipToUploadFiles } from './zip.js'

/** Plugin configuration accepted from cordis.yml. */
export interface StationConfig {
  /** External scan sources; defaults cover Claude/Codex/Cursor/Gemini. */
  readonly sources?: SourceSpec[]
  /** Maximum accepted request body in bytes (uploads ride JSON). */
  readonly maxBodyBytes?: number
  /** Trusted Host-only Skill Hub settings. Renderer responses never expose the token. */
  readonly skillHub?: SkillHubConfigInput
  /**
   * Skill market wiring. The open-source build defaults to the public market,
   * which needs no credentials; deployments that run an employee-scoped Skill
   * Hub opt back in with `provider: 'htsc'`.
   */
  readonly market?: MarketConfigInput
}

/** Skill market provider selection and public-market overrides. */
export interface MarketConfigInput {
  /** Active provider. Defaults to the credential-free public market. */
  readonly provider?: 'external' | 'htsc'
  /** Public market flavor: skills.sh (default), a live registry, or a static catalog. */
  readonly mode?: 'skills-sh' | 'registry' | 'catalog'
  /** Public registry root; defaults to the community skill registry. */
  readonly baseUrl?: string
  /** Static catalog document, used when `mode` is `catalog`. */
  readonly catalogUrl?: string
  /** npm registry used to resolve package entries. */
  readonly npmRegistry?: string
  /** Per-attempt catalog timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Catalog retry attempts. */
  readonly maxAttempts?: number
  /** Catalog cache lifetime in milliseconds. */
  readonly catalogCacheTtlMs?: number
  /** Registry pages walked per browse request. */
  readonly maxPages?: number
}

/** Provider identity written into every installed skill's source record. */
const MARKET_PROVIDER_RECORD = {
  external: 'external-market',
  htsc: 'htsc-skillhub',
} as const

const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024
const API_PREFIX = '/skill-station/api'
const MARKET_SOURCE_RECORD_FILE = '.dsh-skillhub.json'

/**
 * Minimal structural view of one host workspace record. DSH 0.3 stores its
 * directory on the workspace (`path`); DSH 0.4 (workspace store v3) replaces
 * it with `defaultEnvironmentId`, whose environment owns the main directory.
 */
interface WorkspaceLike {
  /** 0.3 and earlier: the workspace directory. Removed by the 0.4 workspace store. */
  path?: string
  /** 0.4 and later: the default environment the workspace owns. */
  defaultEnvironmentId?: string
  title?: string
}

/** Minimal structural view of the host workspace registry (optional service). */
interface WorkspaceRegistryLike {
  list(): WorkspaceLike[]
  /** 0.4 environment store; absent on 0.3, where `Workspace.path` is used instead. */
  environments?: {
    /** Main directory of an environment (the directory a new Session starts in). */
    mainDirectory(id: string): string
  }
}

/**
 * Resolve the directory a workspace stands for: the 0.3 `path` when present,
 * otherwise the main directory of its 0.4 default environment.
 */
function workspaceDirectory(registry: WorkspaceRegistryLike, ws: WorkspaceLike): string | undefined {
  if (typeof ws.path === 'string' && ws.path.length > 0) return ws.path
  if (typeof ws.defaultEnvironmentId === 'string' && ws.defaultEnvironmentId.length > 0) {
    try {
      const path = registry.environments?.mainDirectory(ws.defaultEnvironmentId)
      if (typeof path === 'string' && path.length > 0) return path
    } catch {
      // An environment that cannot be read must not hide the other workspaces.
    }
  }
  return undefined
}

/** Minimal structural view of the host skill registry. */
interface SkillRegistryLike {
  list(options: { cwd?: string }): Promise<{ name: string; source: string; provider: string }[]>
}

interface SkillHubClientLike {
  describe?(): Partial<SkillHubDescription>
  clearCatalogCache?(): void
  searchSkills(options?: SkillHubSearchOptions): Promise<Record<string, unknown>[]>
  getSkillDetail(skillName: string): Promise<Record<string, unknown>>
  downloadSkill(skillName: string, version: string): Promise<Uint8Array>
}

/** Context face used by the API; optional registries are resolved lazily by name. */
export interface StationContextLike {
  /** Return one registered Host service, or undefined when the composition omits it. */
  get(name: string): unknown
}

/** Host-only collaborators injected by composition tests or a managed deployment. */
export interface StationDependencies {
  readonly skillHubClient?: SkillHubClientLike
  /** Optional per-source factory used by deterministic Host composition tests. */
  readonly marketClientFactory?: (source: MarketSource) => SkillHubClientLike
  /** Injected transport for loopback tests; production uses global fetch. */
  readonly fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  readonly now?: () => number
}

/**
 * Build the prefix handler serving the station API.
 * @param ctx - host context; workspace and skill services are read lazily.
 * @param config - validated plugin configuration.
 * @param dependencies - optional managed collaborators used by composition tests and deployments.
 * @returns the node:http handler for the `/skill-station/api` prefix route.
 */
export function makeApiHandler(
  ctx: StationContextLike,
  config: StationConfig,
  dependencies: StationDependencies = {},
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const sources = config.sources ?? [...DEFAULT_SOURCES]
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  const workspaces = (): { path: string; title: string }[] => {
    const registry = ctx.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
    if (registry === undefined) return []
    try {
      const seen = new Set<string>()
      const rows: { path: string; title: string }[] = []
      for (const ws of registry.list()) {
        const path = workspaceDirectory(registry, ws)
        // This API addresses a workspace by its directory. 0.4 allows several
        // workspaces to share a main directory; collapse those to one row.
        if (path === undefined || seen.has(path)) continue
        seen.add(path)
        rows.push({ path, title: ws.title ?? path })
      }
      return rows
    } catch {
      return []
    }
  }

  const knownWorkspace = (requested: unknown): string | undefined => {
    if (typeof requested !== 'string' || requested.length === 0) return undefined
    const list = workspaces()
    // Without a registry (headless compositions) trust the caller's path.
    if (list.length === 0) return requested
    const match = list.find(ws => ws.path === requested)?.path
    if (match === undefined) throw new ApiError(400, 'UNKNOWN_WORKSPACE', 'unknown workspace')
    return match
  }

  const rootsFor = (workspace?: string): SkillRoot[] => writableRoots(workspace !== undefined ? [workspace] : [])

  const skillRegistry = (): SkillRegistryLike | undefined => ctx.get('skills') as SkillRegistryLike | undefined

  const trustedMarketSettings = trustedSkillHubSettings(config.skillHub)
  const marketSources = new MarketSourceStore({
    builtIn: normalizeBuiltInMarketSource(
      config.market,
      config.skillHub,
      trustedMarketSettings.environment,
      trustedMarketSettings.userIdSource,
    ),
  })
  const marketClients = new Map<string, SkillHubClientLike>()
  const marketSourceStates = new Map<string, { status: 'configured' | 'ready' | 'error'; statusDetail?: string }>()
  const marketArchives = new MarketArchiveCache({ now: dependencies.now })

  const newMarketClient = (source: MarketSource): SkillHubClientLike => {
    if (source.builtIn && dependencies.skillHubClient !== undefined) return dependencies.skillHubClient
    if (dependencies.marketClientFactory !== undefined) return dependencies.marketClientFactory(source)
    if (source.kind === 'htsc') {
      return createSkillHubClient({
        config: source.skillHub ?? {},
        env: source.environment,
        fetchImpl: dependencies.fetchImpl,
      })
    }
    return createExternalMarketClient({
      config: source.external,
      fetchImpl: dependencies.fetchImpl,
      now: dependencies.now,
    })
  }

  const marketClient = (source: MarketSource): SkillHubClientLike => {
    const cached = marketClients.get(source.id)
    if (cached !== undefined) return cached
    const client = newMarketClient(source)
    if (source.id !== 'draft') marketClients.set(source.id, client)
    return client
  }

  const sourceSummary = (source: MarketSource): MarketSourceSummary => {
    let configured = true
    let testMode: boolean | undefined
    try {
      const description = marketClient(source).describe?.() ?? { configured: true }
      const isExternal = source.kind !== 'htsc'
      configured = isExternal
        ? true
        : source.builtIn && dependencies.skillHubClient !== undefined
          ? description.hasUserId !== false
          : description.hasUserId === true
      testMode = isExternal ? undefined : description.environment !== 'prd'
    } catch (error) {
      const mapped = publicMarketError(error)
      return toMarketSourceSummary(source, { status: 'error', statusDetail: mapped.message }, false)
    }
    return toMarketSourceSummary(
      source,
      marketSourceStates.get(source.id) ?? { status: 'configured' },
      configured,
      testMode,
    )
  }

  const sourceSummaries = (items: MarketSource[]): MarketSourceSummary[] => items.map(sourceSummary)

  const marketRecordProvider = (source: MarketSource): string =>
    source.kind === 'htsc' ? MARKET_PROVIDER_RECORD.htsc : MARKET_PROVIDER_RECORD.external

  const knownMarketWorkspace = (requested: unknown): string | undefined => {
    if (requested === undefined) return undefined
    if (typeof requested !== 'string' || requested.length === 0 || requested.length > 32768) {
      throw new ApiError(400, 'UNKNOWN_WORKSPACE', 'unknown workspace')
    }
    const match = workspaces().find(ws => ws.path === requested)?.path
    if (match === undefined) throw new ApiError(400, 'UNKNOWN_WORKSPACE', 'unknown workspace')
    return match
  }

  const authorizeMarketDownload = async (source: MarketSource, skillName: string, version: string) => {
    const client = marketClient(source)
    const record = await client.getSkillDetail(skillName)
    if (record.skillName !== skillName) {
      throw new ApiError(502, 'SKILL_IDENTITY_MISMATCH', 'The market returned a different skill identity')
    }
    if (!canDownloadMarketSkill(record.type, record.permission)) {
      throw new ApiError(403, 'AUTHORIZATION_REQUIRED', 'This Skill requires authorization before it can be installed')
    }
    if (!marketSkillVersions(record).has(version)) {
      throw new ApiError(404, 'VERSION_NOT_FOUND', 'The requested Skill version is not available')
    }
    return { client, record }
  }

  const canonicalMarketArchive = (
    source: MarketSource,
    client: SkillHubClientLike,
    skillName: string,
    version: string,
  ): Promise<Uint8Array> => marketArchives.get(source.id, skillName, version, () => client.downloadSkill(skillName, version))

  const moveInstalledSkillToTrash = async (path: string, name: string, rootId: string): Promise<() => Promise<void>> => {
    const trashId = await moveToTrash(path, name, rootId)
    return async () => {
      const restoreError = await restoreTrash(trashId)
      if (restoreError !== null) throw new Error(restoreError)
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.startsWith(API_PREFIX) ? url.pathname.slice(API_PREFIX.length) : url.pathname
    try {
      if (path.startsWith('/market/') && !isSameOrigin(req)) {
        sendJson(res, 403, { code: 'CROSS_ORIGIN_REJECTED', error: 'cross-origin request rejected' })
        return
      }
      if (req.method === 'GET') {
        if (path === '/market/sources') {
          const { items, activeSourceId } = await marketSources.list()
          sendJson(res, 200, { items: sourceSummaries(items), activeSourceId })
          return
        }
        if (path === '/market/status') {
          assertMarketStatusQuery(url.searchParams)
          const source = await marketSources.resolve(url.searchParams.get('sourceId') ?? undefined)
          const provider = source.kind === 'htsc' ? 'htsc' : 'external'
          const sourceFields = { sourceId: source.id, sourceKind: source.kind, sourceLabel: source.label }
          try {
            const description = marketClient(source).describe?.() ?? { configured: true }
            const isExternal = source.kind !== 'htsc'
            const identityConfigured = isExternal
              ? true
              : source.builtIn && dependencies.skillHubClient !== undefined
                ? description.hasUserId !== false
                : description.hasUserId === true
            sendJson(res, 200, {
              configured: identityConfigured,
              provider: description.provider ?? provider,
              testMode: !isExternal && description.environment !== 'prd',
              ...sourceFields,
              ...(identityConfigured && (description.userIdSource ?? source.userIdSource) !== undefined
                ? { userIdSource: description.userIdSource ?? source.userIdSource }
                : source.builtIn && dependencies.skillHubClient !== undefined && identityConfigured
                  ? { userIdSource: 'host-service' }
                  : {}),
            })
            return
          } catch {
            sendJson(res, 200, { configured: false, provider, ...sourceFields })
            return
          }
        }
        if (path === '/market/skills') {
          assertMarketQuery(url.searchParams)
          const source = await marketSources.resolve(url.searchParams.get('sourceId') ?? undefined)
          const page = queryInteger(url.searchParams.get('page'), 1, 1_000_000, 'page')
          const pageSize = queryInteger(url.searchParams.get('pageSize'), 12, 50, 'pageSize')
          const keyword = queryText(url.searchParams.get('keyword'), 512, 'keyword')
          const category = queryText(url.searchParams.get('category'), 512, 'category')
          const secondCategory = queryText(url.searchParams.get('secondCategory'), 512, 'secondCategory')
          const search: SkillHubSearchOptions = {
            page,
            pageSize,
            ...(keyword === undefined ? {} : { keyword }),
            ...(category === undefined ? {} : { category }),
            ...(secondCategory === undefined ? {} : { secondCategory }),
            sort: 'downloadCount',
            order: 'desc',
          }
          const client = marketClient(source)
          if (url.searchParams.get('forceRefresh') === '1') client.clearCatalogCache?.()
          const records = await client.searchSkills(search)
          sendJson(res, 200, {
            items: records.map(publicMarketSkill),
            page,
            pageSize,
            hasMore: records.length >= pageSize && page < 1_000_000,
            sourceId: source.id,
          })
          return
        }
        if (path === '/market/detail') {
          assertMarketDetailQuery(url.searchParams)
          const source = await marketSources.resolve(url.searchParams.get('sourceId') ?? undefined)
          const skillName = validateSkillHubPathSegment(url.searchParams.get('skillName'), 'skill name')
          const version = validateSkillHubPathSegment(url.searchParams.get('version'), 'version')
          const { client, record } = await authorizeMarketDownload(source, skillName, version)
          const archive = await canonicalMarketArchive(source, client, skillName, version)
          const inspection = await inspectMarketArchive(archive, skillName)
          sendJson(res, 200, { skill: publicMarketSkill(record), inspection })
          return
        }
        if (path === '/roots') {
          sendJson(res, 200, { workspaces: workspaces(), sources: sources.map(s => ({ id: s.id, label: s.label })) })
          return
        }
        if (path === '/skills') {
          const workspace = knownWorkspace(url.searchParams.get('workspace') ?? undefined)
          const roots = rootsFor(workspace)
          const groups = []
          for (const root of roots) {
            groups.push({
              rootId: root.id,
              label: root.label,
              path: root.path,
              workspace: root.workspace ?? null,
              skills: await enumerateRoot(root),
            })
          }
          const registry = skillRegistry()
          const catalog =
            registry !== undefined && workspace !== undefined
              ? await registry.list({ cwd: workspace })
              : registry !== undefined
                ? await registry.list({})
                : []
          sendJson(res, 200, { groups, registry: catalog })
          return
        }
        if (path === '/skill') {
          const workspace = knownWorkspace(url.searchParams.get('workspace') ?? undefined)
          const rootId = url.searchParams.get('root') ?? ''
          const name = url.searchParams.get('name') ?? ''
          const root = rootById(rootsFor(workspace), rootId)
          if (root === undefined) {
            sendJson(res, 404, { error: 'unknown root' })
            return
          }
          const skill = (await enumerateRoot(root)).find(s => s.name === name)
          if (skill === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          sendJson(res, 200, await skillDetail(skill.path, skill.kind))
          return
        }
        if (path === '/trash') {
          sendJson(res, 200, { entries: await listTrash() })
          return
        }
        if (path === '/scenes') {
          sendJson(res, 200, { scenes: await readScenes() })
          return
        }
        if (path === '/diagnose') {
          const workspace = knownWorkspace(url.searchParams.get('workspace') ?? undefined)
          const diagnoses = (await Promise.all(rootsFor(workspace).map(diagnoseRoot))).flat()
          sendJson(res, 200, { diagnoses })
          return
        }
        if (path === '/file') {
          const workspace = knownWorkspace(url.searchParams.get('workspace') ?? undefined)
          const found = await findSkill(rootsFor(workspace), url.searchParams.get('root') ?? '', url.searchParams.get('name') ?? '')
          if (found === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          const rel = url.searchParams.get('path') ?? ''
          const base = found.kind === 'file' ? dirname(found.path) : found.path
          const target = resolve(base, rel)
          if (!isPathInside(base, target)) {
            sendJson(res, 400, { error: 'path escapes the skill directory' })
            return
          }
          const stat = await lstat(target).catch(() => null)
          if (stat === null || !stat.isFile()) {
            sendJson(res, 404, { error: 'file not found' })
            return
          }
          const VIEW_CAP = 512 * 1024
          const content = await readFile(target)
          const truncated = content.byteLength > VIEW_CAP
          const body = content.subarray(0, VIEW_CAP).toString('utf8')
          sendJson(res, 200, { path: rel, content: body, truncated, bytes: stat.size })
          return
        }
        if (path === '/export') {
          const workspace = knownWorkspace(url.searchParams.get('workspace') ?? undefined)
          const found = await findSkill(rootsFor(workspace), url.searchParams.get('root') ?? '', url.searchParams.get('name') ?? '')
          if (found === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          const archive = await skillToZip(found)
          // A manually placed skill's directory name is not kebab-validated, so
          // strip control bytes (CR/LF/NUL) that Node rejects from a header.
          const archiveName = found.name.replace(/[\r\n\u0000-\u001f]/gu, '')
          res.writeHead(200, {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="${archiveName}.zip"`,
            'content-length': archive.byteLength,
          })
          res.end(archive)
          return
        }
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'not found' }))
        return
      }

      if (!isSameOrigin(req)) {
        sendJson(res, 403, { error: 'cross-origin request rejected' })
        return
      }
      if (!isJsonRequest(req)) {
        sendJson(res, 415, { error: 'application/json content type required' })
        return
      }
      const body = await readJsonBody(req, maxBodyBytes)

      if (req.method === 'POST') {
        if (path === '/market/sources') {
          assertBodyKeys(body, ['label', 'kind', 'location', 'apiToken'], 'market source')
          const source = await marketSources.add(body)
          sendJson(res, 200, { source: sourceSummary(source) })
          return
        }
        if (path === '/market/sources/activate') {
          assertBodyKeys(body, ['sourceId'], 'market source activation')
          const activeSourceId = await marketSources.activate(body.sourceId)
          sendJson(res, 200, { activeSourceId })
          return
        }
        if (path === '/market/sources/test') {
          assertBodyKeys(body, ['sourceId', 'source'], 'market source test')
          if ((body.sourceId === undefined) === (body.source === undefined)) {
            throw new ApiError(400, 'INVALID_ARGUMENT', 'Provide either sourceId or an unsaved source')
          }
          const saved = body.sourceId !== undefined
          const source = saved
            ? await marketSources.resolve(body.sourceId)
            : marketSources.draft(assertSourceDraftKeys(body.source))
          try {
            const client = marketClient(source)
            client.clearCatalogCache?.()
            await client.searchSkills({ page: 1, pageSize: 1, sort: 'downloadCount', order: 'desc' })
            if (saved) marketSourceStates.set(source.id, { status: 'ready' })
            sendJson(res, 200, {
              ok: true,
              checkedAt: new Date().toISOString(),
              capabilities: ['browse', 'search', 'detail', 'download'],
            })
          } catch (error) {
            const mapped = publicMarketError(error)
            if (saved) marketSourceStates.set(source.id, { status: 'error', statusDetail: mapped.message })
            sendJson(res, mapped.status, {
              ok: false,
              checkedAt: new Date().toISOString(),
              code: mapped.code,
              error: mapped.message,
            })
          }
          return
        }
        if (path === '/market/sources/delete') {
          assertBodyKeys(body, ['sourceId'], 'market source deletion')
          const result = await marketSources.delete(body.sourceId)
          marketClients.delete(result.deletedId)
          marketSourceStates.delete(result.deletedId)
          marketArchives.deleteSource(result.deletedId)
          sendJson(res, 200, { items: sourceSummaries(result.items), activeSourceId: result.activeSourceId })
          return
        }
        if (path === '/scan') {
          const workspace = knownWorkspace(body.workspace)
          const installed = (await Promise.all(rootsFor(workspace).map(enumerateRoot))).flat()
          sendJson(res, 200, { reports: await scanSources(sources, installed, workspace) })
          return
        }
        if (path === '/import') {
          const workspace = knownWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.targetRoot === 'string' ? body.targetRoot : '')
          if (root === undefined) {
            sendJson(res, 400, { error: 'unknown target root' })
            return
          }
          const conflict = toConflict(body.conflict)
          if (!Array.isArray(body.items)) {
            sendJson(res, 400, { error: 'items must be an array' })
            return
          }
          const items = body.items
            .filter(
              (item): item is { sourcePath: string; rename?: string } =>
                typeof item === 'object' && item !== null && typeof (item as Record<string, unknown>).sourcePath === 'string',
            )
            .map(item => ({
              sourcePath: expandHome(item.sourcePath),
              ...(typeof item.rename === 'string' && item.rename.length > 0 ? { rename: item.rename } : {}),
            }))
          if (items.length === 0 || items.length > 200) {
            sendJson(res, 400, { error: 'provide between 1 and 200 items' })
            return
          }
          const outcomes = await importItems(root, items, conflict, moveInstalledSkillToTrash)
          sendJson(res, 200, { outcomes })
          return
        }
        if (path === '/upload') {
          const workspace = knownWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.targetRoot === 'string' ? body.targetRoot : '')
          if (root === undefined) {
            sendJson(res, 400, { error: 'unknown target root' })
            return
          }
          if (!Array.isArray(body.files)) {
            sendJson(res, 400, { error: 'files must be an array' })
            return
          }
          const files: UploadFile[] = []
          for (const raw of body.files) {
            if (typeof raw !== 'object' || raw === null) {
              sendJson(res, 400, { error: 'malformed file entry' })
              return
            }
            const entry = raw as Record<string, unknown>
            if (typeof entry.path !== 'string' || typeof entry.contentBase64 !== 'string') {
              sendJson(res, 400, { error: 'malformed file entry' })
              return
            }
            try {
              files.push({ path: assertSafeRelative(entry.path), contentBase64: entry.contentBase64 })
            } catch (error) {
              sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
              return
            }
          }
          const outcome = await installUpload(root, files, toConflict(body.conflict), moveInstalledSkillToTrash)
          sendJson(res, outcome.status === 'skipped' && outcome.error !== undefined ? 409 : 200, { outcome })
          return
        }
        if (path === '/upload-zip') {
          const workspace = knownWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.targetRoot === 'string' ? body.targetRoot : '')
          if (root === undefined) {
            sendJson(res, 400, { error: 'unknown target root' })
            return
          }
          if (typeof body.zipBase64 !== 'string' || body.zipBase64.length === 0) {
            sendJson(res, 400, { error: 'zipBase64 must be a non-empty string' })
            return
          }
          let zipFiles: UploadFile[]
          try {
            zipFiles = await zipToUploadFiles(Buffer.from(body.zipBase64, 'base64'))
          } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
            return
          }
          const outcome = await installUpload(root, zipFiles, toConflict(body.conflict), moveInstalledSkillToTrash)
          sendJson(res, outcome.status === 'skipped' && outcome.error !== undefined ? 409 : 200, { outcome })
          return
        }
        if (path === '/market/install') {
          assertMarketInstallBody(body)
          const source = await marketSources.resolve(body.sourceId)
          const workspace = knownMarketWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.targetRoot === 'string' ? body.targetRoot : '')
          if (root === undefined) {
            sendJson(res, 400, { code: 'UNKNOWN_ROOT', error: 'unknown target root' })
            return
          }
          const skillName = typeof body.skillName === 'string' ? body.skillName : ''
          const version = typeof body.version === 'string' ? body.version : ''
          validateSkillHubPathSegment(skillName, 'skill name')
          validateSkillHubPathSegment(version, 'version')
          const conflict = body.conflict ?? 'skip'
          if (conflict !== 'skip' && conflict !== 'rename' && conflict !== 'replace') {
            sendJson(res, 400, { code: 'INVALID_CONFLICT', error: 'invalid conflict policy' })
            return
          }
          if (conflict === 'rename') {
            sendJson(res, 409, { code: 'RENAME_NOT_SUPPORTED', error: 'Rename conflict handling is not supported for downloaded skills' })
            return
          }
          const { client } = await authorizeMarketDownload(source, skillName, version)
          const archive = Buffer.from(await canonicalMarketArchive(source, client, skillName, version))
          if (archive.length < 4 || archive[0] !== 0x50 || archive[1] !== 0x4b || archive[2] !== 0x03 || archive[3] !== 0x04) {
            sendJson(res, 502, { code: 'INVALID_ARCHIVE', error: 'Skill Hub returned an invalid skill archive' })
            return
          }
          let files: UploadFile[]
          try {
            files = await zipToUploadFiles(archive, {
              maxEntries: 2_000,
              maxFileBytes: 32 * 1024 * 1024,
              maxTotalBytes: 64 * 1024 * 1024,
            })
          } catch {
            sendJson(res, 502, { code: 'INVALID_ARCHIVE', error: 'Skill Hub returned an invalid skill archive' })
            return
          }
          const normalized = stripCommonPrefix(files)
          const skillFile = normalized.find(file => file.path === 'SKILL.md')
          const downloadedMeta =
            skillFile === undefined ? null : readSkillMeta(Buffer.from(skillFile.contentBase64, 'base64').toString('utf8'))
          if (downloadedMeta?.name !== skillName) {
            sendJson(res, 502, { code: 'SKILL_IDENTITY_MISMATCH', error: 'Downloaded skill identity does not match the requested Skill' })
            return
          }
          const localName = skillHubLocalName(skillName)
          const localFiles =
            localName === skillName
              ? normalized
              : normalized.map(file =>
                file.path === 'SKILL.md'
                  ? {
                    ...file,
                    contentBase64: Buffer.from(
                      setName(Buffer.from(file.contentBase64, 'base64').toString('utf8'), localName),
                      'utf8',
                    ).toString('base64'),
                  }
                  : file,
              )
          if (localFiles.some(file => file.path.toLowerCase() === MARKET_SOURCE_RECORD_FILE)) {
            sendJson(res, 502, { code: 'INVALID_ARCHIVE', error: 'Skill Hub returned an invalid skill archive' })
            return
          }
          const sourceConflict = await marketReplacementConflict(root, localName, skillName, conflict, source)
          if (sourceConflict !== null) {
            sendJson(res, 409, { code: 'SOURCE_CONFLICT', error: sourceConflict })
            return
          }
          const sha256 = createHash('sha256').update(archive).digest('hex')
          const sourceRecord = {
            schemaVersion: 2,
            provider: marketRecordProvider(source),
            sourceId: source.id,
            sourceKind: source.kind,
            skillName,
            version,
            sha256,
            installedAt: new Date().toISOString(),
          }
          const installFiles = [
            ...localFiles,
            {
              path: MARKET_SOURCE_RECORD_FILE,
              contentBase64: Buffer.from(`${JSON.stringify(sourceRecord, null, 2)}\n`, 'utf8').toString('base64'),
            },
          ]
          const outcome = await installUpload(root, installFiles, conflict, moveInstalledSkillToTrash)
          if (outcome.status === 'skipped') {
            if (outcome.error === undefined) {
              sendJson(res, 409, { code: 'SKILL_EXISTS', error: 'A skill with this name is already installed' })
              return
            }
            sendJson(res, 422, { code: 'INSTALL_FAILED', error: 'The downloaded skill archive could not be installed' })
            return
          }
          sendJson(res, 200, { outcome, skillName, localName, version, sha256, sourceId: source.id })
          return
        }
        if (path === '/toggle' || path === '/delete') {
          const workspace = knownWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.rootId === 'string' ? body.rootId : '')
          if (root === undefined) {
            sendJson(res, 400, { error: 'unknown root' })
            return
          }
          const name = typeof body.name === 'string' ? body.name : ''
          const skill = (await enumerateRoot(root)).find(s => s.name === name)
          if (skill === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          if (path === '/delete') {
            await moveToTrash(skill.path, skill.name, root.id)
            sendJson(res, 200, { deleted: skill.name })
            return
          }
          const flag = flagForToggle(body)
          if (flag === null) {
            sendJson(res, 400, { error: 'toggle needs modelInvocable or userInvocable' })
            return
          }
          if (skill.kind === 'file') {
            const text = await readFile(skill.path, 'utf8')
            await writeFile(skill.path, setFlag(text, flag.key, flag.value), 'utf8')
          } else {
            const skillFile = join(skill.path, 'SKILL.md')
            const text = await readFile(skillFile, 'utf8')
            await writeFile(skillFile, setFlag(text, flag.key, flag.value), 'utf8')
          }
          sendJson(res, 200, { toggled: skill.name })
          return
        }
        if (path === '/trash-restore') {
          const error = await restoreTrash(typeof body.id === 'string' ? body.id : '')
          if (error === null) sendJson(res, 200, { restored: true })
          else sendJson(res, 409, { error })
          return
        }
        if (path === '/scenes/assign' || path === '/scenes/unassign') {
          const workspace = knownWorkspace(body.workspace)
          const scene = typeof body.scene === 'string' ? body.scene : ''
          const rootId = typeof body.rootId === 'string' ? body.rootId : ''
          const name = typeof body.name === 'string' ? body.name : ''
          const found = await findSkill(rootsFor(workspace), rootId, name)
          if (found === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          const skillId: QualifiedSkill = qualify(rootId, name)
          try {
            const scenes = path === '/scenes/assign' ? await assignScene(scene, skillId) : await unassignScene(scene, skillId)
            sendJson(res, 200, { scenes })
            return
          } catch (error) {
            sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
            return
          }
        }
        if (path === '/save-file') {
          const workspace = knownWorkspace(body.workspace)
          const found = await findSkill(
            rootsFor(workspace),
            typeof body.rootId === 'string' ? body.rootId : '',
            typeof body.name === 'string' ? body.name : '',
          )
          if (found === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          const rel = typeof body.path === 'string' ? body.path : ''
          if (typeof body.content !== 'string') {
            sendJson(res, 400, { error: 'content must be a string' })
            return
          }
          const SAVE_CAP = 2 * 1024 * 1024
          if (Buffer.byteLength(body.content, 'utf8') > SAVE_CAP) {
            sendJson(res, 400, { error: 'content exceeds the 2MB edit cap' })
            return
          }
          const base = found.kind === 'file' ? dirname(found.path) : found.path
          const target = resolve(base, rel)
          if (!isPathInside(base, target)) {
            sendJson(res, 400, { error: 'path escapes the skill directory' })
            return
          }
          const stat = await lstat(target).catch(() => null)
          if (stat === null || !stat.isFile()) {
            sendJson(res, 404, { error: 'file not found' })
            return
          }
          await writeFile(target, body.content, 'utf8')
          // SKILL.md edits may change name/flags; report the fresh meta.
          const meta =
            target === resolve(found.kind === 'file' ? found.path : join(found.path, 'SKILL.md')) ? readSkillMeta(body.content) : null
          sendJson(res, 200, { saved: rel, meta })
          return
        }
        if (path === '/repair') {
          const workspace = knownWorkspace(body.workspace)
          const found = await findSkill(
            rootsFor(workspace),
            typeof body.rootId === 'string' ? body.rootId : '',
            typeof body.name === 'string' ? body.name : '',
          )
          if (found === undefined) {
            sendJson(res, 404, { error: 'skill not found' })
            return
          }
          const file = found.kind === 'file' ? found.path : join(found.path, 'SKILL.md')
          const repaired = repairFrontmatter(await readFile(file, 'utf8'))
          if (repaired === null) {
            sendJson(res, 409, { error: '该技能的 frontmatter 无法自动修复' })
            return
          }
          await writeFile(file, repaired, 'utf8')
          sendJson(res, 200, { repaired: found.name })
          return
        }
        if (path === '/scaffold') {
          const workspace = knownWorkspace(body.workspace)
          const root = rootById(rootsFor(workspace), typeof body.targetRoot === 'string' ? body.targetRoot : '')
          if (root === undefined) {
            sendJson(res, 400, { error: 'unknown target root' })
            return
          }
          const name = typeof body.name === 'string' ? body.name.trim() : ''
          if (!isSkillName(name)) {
            sendJson(res, 400, { error: `name "${name}" 不是合法的 kebab-case 技能名` })
            return
          }
          const description = typeof body.description === 'string' ? body.description.trim() : ''
          if (description === '') {
            sendJson(res, 400, { error: 'description 不能为空' })
            return
          }
          const taken = new Set((await enumerateRoot(root)).map(skill => skill.name))
          if (taken.has(name)) {
            sendJson(res, 409, { error: `技能 \"${name}\" 已存在` })
            return
          }
          const bodyText = typeof body.body === 'string' && body.body.trim() !== '' ? body.body : '# 用法\n\n在这里编写技能的详细说明。\n'
          await ensureRoot(root)
          const dir = join(root.path, name)
          const { mkdir } = await import('node:fs/promises')
          await mkdir(dir, { recursive: true })
          const skillMd = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${bodyText}\n`
          await writeFile(join(dir, 'SKILL.md'), skillMd, 'utf8')
          sendJson(res, 200, { created: name, path: dir })
          return
        }
        if (path === '/trash-empty') {
          await emptyTrash()
          sendJson(res, 200, { emptied: true })
          return
        }
      }
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'method not allowed' }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'request body too large') {
        const mb = Math.round(maxBodyBytes / 1024 / 1024)
        sendJson(res, 413, {
          error: `请求体超过上传上限（${String(mb)}MB）。如果文件夹就在本机，请改用「本地路径安装」——直接读盘拷贝，没有大小限制。`,
        })
        return
      }
      if (path.startsWith('/market/') || error instanceof ApiError || error instanceof SkillHubError) {
        const mapped = publicMarketError(error)
        sendJson(res, mapped.status, { code: mapped.code, error: mapped.message })
        return
      }
      sendJson(res, 500, { error: String(error) })
    }
  }
}

interface TrustedSkillHubSettings {
  readonly config: SkillHubConfigInput
  readonly environment: Record<string, string | undefined>
  readonly userIdSource?: string
}

function trustedSkillHubSettings(config: SkillHubConfigInput | undefined): TrustedSkillHubSettings {
  // A Skill Hub deployment supplies its own host and environment: this build
  // ships no intranet default, so an unconfigured `htsc` market reports itself
  // unavailable instead of silently calling a company host.
  const environment: Record<string, string | undefined> = { ...process.env }
  if (config?.userId !== undefined) return { config, environment, userIdSource: 'host-config' }
  if (environment.SKILLHUB_USER_ID !== undefined) return { config: config ?? {}, environment, userIdSource: 'environment' }
  try {
    const account = userInfo().homedir.split(/[\\/]/u).filter(Boolean).at(-1)?.trim() ?? ''
    if (/^[0-9]{4,12}$/.test(account)) {
      environment.SKILLHUB_USER_ID = account
      return { config: config ?? {}, environment, userIdSource: 'os-user-home' }
    }
  } catch {
    // Host identity remains unconfigured when the operating system lookup fails.
  }
  return { config: config ?? {}, environment }
}

function assertQueryKeys(searchParams: URLSearchParams, allowed: Set<string>, label: string): void {
  for (const key of searchParams.keys()) {
    if (!allowed.has(key) || searchParams.getAll(key).length !== 1) {
      throw new ApiError(400, 'INVALID_ARGUMENT', `invalid ${label} parameters`)
    }
  }
}

function assertMarketStatusQuery(searchParams: URLSearchParams): void {
  assertQueryKeys(searchParams, new Set(['sourceId']), 'market status')
}

function assertMarketDetailQuery(searchParams: URLSearchParams): void {
  assertQueryKeys(searchParams, new Set(['sourceId', 'skillName', 'version']), 'market detail')
}

function assertMarketQuery(searchParams: URLSearchParams): void {
  assertQueryKeys(searchParams, new Set(['sourceId', 'forceRefresh', 'page', 'pageSize', 'keyword', 'category', 'secondCategory']), 'market search')
  const forceRefresh = searchParams.get('forceRefresh')
  if (forceRefresh !== null && forceRefresh !== '1') {
    throw new ApiError(400, 'INVALID_ARGUMENT', 'forceRefresh must be 1')
  }
}

function assertBodyKeys(body: Record<string, unknown>, keys: string[], label: string): void {
  const allowed = new Set(keys)
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) throw new ApiError(400, 'INVALID_ARGUMENT', `invalid ${label} request`)
  }
}

function assertSourceDraftKeys(value: unknown): Record<string, unknown> {
  if (!plainObject(value)) throw new ApiError(400, 'INVALID_SOURCE', 'Market source must be an object')
  assertBodyKeys(value, ['label', 'kind', 'location', 'apiToken'], 'market source')
  return value
}

function assertMarketInstallBody(body: Record<string, unknown>): void {
  assertBodyKeys(body, ['sourceId', 'skillName', 'version', 'targetRoot', 'conflict', 'workspace'], 'Skill Hub install')
  if (typeof body.sourceId !== 'string' || body.sourceId === '') {
    throw new ApiError(400, 'INVALID_SOURCE_ID', 'Market install requires sourceId')
  }
}

class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

function queryInteger(value: string | null, fallback: number, maximum: number, name: string): number {
  if (value === null || value === '') return fallback
  if (!/^\d+$/.test(value)) throw new ApiError(400, 'INVALID_ARGUMENT', `${name} must be a positive integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new ApiError(400, 'INVALID_ARGUMENT', `${name} is out of range`)
  }
  return parsed
}

function queryText(value: string | null, maximum: number, name: string): string | undefined {
  if (value === null || value === '') return undefined
  if (value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ApiError(400, 'INVALID_ARGUMENT', `${name} is invalid`)
  }
  return value
}

type PlainObject = Record<string, unknown>

function plainObject(value: unknown): value is PlainObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function publicMarketSkill(record: PlainObject): PlainObject {
  const text = (value: unknown, maximum = 4096): string | undefined => (typeof value === 'string' ? value.slice(0, maximum) : undefined)
  const skillName = text(record.skillName, 128)
  let validIdentity = false
  if (skillName !== undefined) {
    try {
      validateSkillHubPathSegment(skillName, 'skill name')
      validIdentity = true
    } catch {
      // Invalid remote identities remain visible but cannot be installed.
    }
  }
  const versions = Array.isArray(record.versions)
    ? record.versions
      .slice(0, 100)
      .filter(plainObject)
      .map(item => ({
        version: text(item.version, 128),
        description: text(item.description),
        descriptionCn: text(item.descriptionCn),
        publishedAt: text(item.publishedAt, 128),
      }))
      .filter(item => item.version !== undefined)
    : undefined
  const canDownload = canDownloadMarketSkill(record.type, record.permission)
  const permissionRole = plainObject(record.permission) ? text(record.permission.role, 64) : undefined
  const tags = (
    Array.isArray(record.tags)
      ? record.tags
      : plainObject(record.tags)
        ? Object.values(record.tags)
        : typeof record.tags === 'string'
          ? record.tags.split(/[,，]/u)
          : []
  )
    .filter(tag => typeof tag === 'string' || typeof tag === 'number')
    .slice(0, 30)
    .map(tag => String(tag).trim().slice(0, 128))
    .filter(tag => tag !== '')
  const type = Number.isInteger(record.type) ? record.type : undefined
  const permissionApplicationStatus = Number.isInteger(record.permissionApplicationStatus) ? record.permissionApplicationStatus : undefined
  return {
    skillName,
    skillNameCn: text(record.skillNameCn ?? record.skill_name_cn, 256),
    displayName: text(record.displayName, 256),
    description: text(record.description),
    descriptionCn: text(record.descriptionCn),
    latestVersion: text(record.latestVersion, 128),
    version: text(record.version, 128),
    ...(versions === undefined ? {} : { versions }),
    category: text(record.category, 256),
    secondCategory: text(record.secondCategory, 256),
    tags,
    ownerName: text(record.ownerName, 256),
    ...(typeof record.downloadCount === 'number' && Number.isFinite(record.downloadCount) && record.downloadCount >= 0
      ? { downloadCount: record.downloadCount }
      : {}),
    status: text(record.status, 64),
    type,
    permission: permissionRole === undefined ? undefined : { role: permissionRole },
    permissionApplicationStatus,
    canDownload,
    requiresAuthorization: validIdentity && !canDownload,
    installable: validIdentity && canDownload,
  }
}

function marketSkillVersions(record: PlainObject): Set<string> {
  const values: unknown[] = [record.latestVersion, record.latest_version, record.version]
  if (Array.isArray(record.versions)) {
    for (const item of record.versions) {
      values.push(plainObject(item) ? (item.version ?? item.versionName ?? item.versionNo) : item)
    }
  }
  return new Set(
    values
      .filter(value => typeof value === 'string' || typeof value === 'number')
      .map(value => String(value).trim())
      .filter(value => value !== ''),
  )
}

/**
 * Match Skill Hub's download authorization rule.
 * @param type - remote skill visibility type.
 * @param permission - employee-specific permission record.
 * @returns whether the selected employee may download the skill.
 */
export function canDownloadMarketSkill(type: unknown, permission: unknown): boolean {
  if (type === 1 || type === 3 || type === 4) return true
  if (type !== 0 && type !== 2) return false
  const role = plainObject(permission) ? permission.role : undefined
  return role === 'user' || role === 'owner'
}

/**
 * Map a valid Skill Hub identity onto DSH's kebab-case skill grammar.
 * @param skillName - exact remote identity used for authorization and download.
 * @returns deterministic local skill directory name.
 */
export function skillHubLocalName(skillName: string): string {
  validateSkillHubPathSegment(skillName, 'skill name')
  if (isSkillName(skillName)) return skillName
  const stem = skillName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  // Market identities use a multi-character separator (`owner--repo--skill`),
  // so project them onto DSH's single-hyphen skill grammar before falling back
  // to a digest-suffixed name: `anthropics--skills--pdf` installs as
  // `anthropics-skills-pdf`.
  if (stem !== '' && stem.length <= 68 && isSkillName(stem)) return stem
  const digest = createHash('sha256').update(skillName, 'utf8').digest('hex').slice(0, 10)
  return `${stem === '' ? 'skillhub' : stem.slice(0, 68).replace(/-+$/gu, '')}-${digest}`
}

async function marketReplacementConflict(
  root: SkillRoot,
  localName: string,
  remoteName: string,
  conflict: ConflictPolicy,
  source: MarketSource,
): Promise<string | null> {
  if (conflict !== 'replace') return null
  const existing = (await enumerateRoot(root)).find(skill => skill.name === localName)
  if (existing === undefined) return null
  if (existing.kind !== 'directory') return 'The existing local Skill was not installed from Skill Hub and will not be replaced'
  const provider = source.kind === 'htsc' ? MARKET_PROVIDER_RECORD.htsc : MARKET_PROVIDER_RECORD.external
  try {
    const value: unknown = JSON.parse(await readFile(join(existing.path, MARKET_SOURCE_RECORD_FILE), 'utf8'))
    if (!plainObject(value)) return 'The existing local Skill has no valid Skill Hub source record and will not be replaced'
    const legacyCompatible = value.sourceId === undefined && source.builtIn && source.id === 'skills-sh'
    const sameSource = value.sourceId === source.id || legacyCompatible
    if (value.provider !== provider || !sameSource || value.skillName !== remoteName) {
      return 'The existing local Skill belongs to a different source and will not be replaced'
    }
    return null
  } catch {
    return 'The existing local Skill has no valid Skill Hub source record and will not be replaced'
  }
}

function publicMarketError(error: unknown): { status: number; code: string; message: string } {
  if (error instanceof MarketSourceError) return { status: error.status, code: error.code, message: error.message }
  if (error instanceof ApiError) return { status: error.status, code: error.code, message: error.message }
  if (!(error instanceof SkillHubError)) {
    return { status: 500, code: 'INTERNAL_ERROR', message: 'Skill market request failed' }
  }
  const statusByCode: Record<string, number> = {
    INVALID_ARGUMENT: 400,
    INVALID_USER_ID: 503,
    NOT_CONFIGURED: 503,
    INVALID_CONFIG: 503,
    INSECURE_BASE_URL: 503,
    AUTH_FAILED: error.status === 403 ? 403 : 401,
    NOT_FOUND: 404,
    RATE_LIMITED: 429,
    UPSTREAM_TIMEOUT: 504,
    RESPONSE_TOO_LARGE: 502,
    INVALID_RESPONSE: 502,
    BUSINESS_ERROR: 502,
    UPSTREAM_REJECTED: 502,
    UPSTREAM_UNAVAILABLE: 503,
    NETWORK_ERROR: 503,
    ABORTED: 499,
  }
  const messageByCode: Record<string, string> = {
    INVALID_ARGUMENT: 'Invalid Skill Hub request',
    INVALID_USER_ID: 'Skill Hub user identity is not configured',
    NOT_CONFIGURED: 'Skill Hub is not configured',
    INVALID_CONFIG: 'Skill Hub is not configured correctly',
    INSECURE_BASE_URL: 'Skill Hub transport is not configured securely',
    AUTH_FAILED: 'Skill Hub authorization failed',
    NOT_FOUND: 'The requested Skill Hub resource was not found',
    RATE_LIMITED: 'Skill Hub rate limit was reached',
    UPSTREAM_TIMEOUT: 'Skill Hub request timed out',
    RESPONSE_TOO_LARGE: 'Skill Hub returned an oversized response',
    INVALID_RESPONSE: 'Skill Hub returned an invalid response',
    BUSINESS_ERROR: 'Skill Hub rejected the request',
    UPSTREAM_REJECTED: 'Skill Hub rejected the request',
    UPSTREAM_UNAVAILABLE: 'Skill Hub is temporarily unavailable',
    NETWORK_ERROR: 'Skill Hub could not be reached',
    ABORTED: 'Skill Hub request was cancelled',
  }
  return {
    status: statusByCode[error.code] ?? 502,
    code: error.code,
    message: messageByCode[error.code] ?? 'Skill Hub request failed',
  }
}

/**
 * Map a toggle request body to the frontmatter flag it rewrites.
 * @param body - parsed request body.
 * @returns flag key and target value, or null when neither flag is present.
 */
export function flagForToggle(body: Record<string, unknown>): { key: FlagKey; value: boolean } | null {
  if (typeof body.modelInvocable === 'boolean') {
    return { key: 'disable-model-invocation', value: !body.modelInvocable }
  }
  if (typeof body.userInvocable === 'boolean') {
    return { key: 'user-invocable', value: body.userInvocable }
  }
  return null
}

function toConflict(value: unknown): ConflictPolicy {
  return value === 'rename' || value === 'replace' ? value : 'skip'
}

/** Resolve one disk skill by root id and name. */
async function findSkill(roots: SkillRoot[], rootId: string, name: string): Promise<DiskSkill | undefined> {
  const root = rootById(roots, rootId)
  if (root === undefined) return undefined
  return (await enumerateRoot(root)).find(skill => skill.name === name)
}

async function skillDetail(path: string, kind: 'directory' | 'file'): Promise<Record<string, unknown>> {
  if (kind === 'file') {
    const content = await readFile(path, 'utf8')
    return { kind, path, content, files: [] }
  }
  const content = await readFile(join(path, 'SKILL.md'), 'utf8')
  const { readdir } = await import('node:fs/promises')
  const files: string[] = []
  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > 4 || files.length > 500) return
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) await walk(join(dir, entry.name), rel, depth + 1)
      else if (entry.isFile()) files.push(rel)
    }
  }
  await walk(path, '', 0)
  files.sort()
  const meta = readSkillMeta(content)
  const split = splitFrontmatter(content)
  return { kind, path, content, files, meta: meta ?? null, frontmatter: split?.data ?? null }
}

/**
 * Enforce same-origin for browser mutations: an absent Origin header means a
 * non-browser caller; otherwise the Origin host must match the request host.
 * @param req - inbound request.
 * @returns whether the request may mutate state.
 */
export function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  const host = typeof req.headers.host === 'string' ? req.headers.host : ''
  const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'] : undefined
  if (origin === undefined) return fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none'
  try {
    const parsed = new URL(origin)
    return parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname) && parsed.host === host
  } catch {
    return false
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

function isPathInside(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function isJsonRequest(req: IncomingMessage): boolean {
  const value = req.headers['content-type']
  return typeof value === 'string' && value.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.byteLength
    if (size > maxBytes) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be a JSON object')
  return parsed as Record<string, unknown>
}
