/**
 * Host-owned market sources: legacy configuration normalization, validated
 * user source drafts, and atomic persistence below the Skill Station home.
 * Renderer-facing summaries are projected separately and never include tokens.
 */

import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  PUBLIC_CATALOG_URL,
  PUBLIC_REGISTRY_URL,
  SKILLS_SH_URL,
  resolveExternalMarketConfig,
  validateExternalMarketUrl,
  type ExternalMarketConfigInput,
} from './external-market.js'
import type { SkillHubConfigInput } from './skillhub.js'
import { stationHome } from './trash.js'

export type MarketSourceKind = 'skills-sh' | 'registry' | 'catalog' | 'htsc'

export interface MarketSourceDraft {
  readonly label: string
  readonly kind: MarketSourceKind
  readonly location: string
  readonly apiToken?: string
}

/** Internal source record. apiToken and client settings remain Host-only. */
export interface MarketSource {
  readonly id: string
  readonly label: string
  readonly kind: MarketSourceKind
  readonly location: string
  readonly apiToken?: string
  readonly builtIn: boolean
  readonly managed: boolean
  readonly external?: ExternalMarketConfigInput
  readonly skillHub?: SkillHubConfigInput
  readonly environment?: Record<string, string | undefined>
  readonly userIdSource?: string
}

export interface MarketSourceSummary {
  readonly id: string
  readonly label: string
  readonly kind: MarketSourceKind
  readonly location: string
  readonly configured: boolean
  readonly builtIn: boolean
  readonly managed: boolean
  readonly status: 'configured' | 'ready' | 'error'
  readonly statusDetail?: string
  readonly testMode?: boolean
}

export interface LegacyMarketConfig {
  readonly provider?: 'external' | 'htsc'
  readonly mode?: 'skills-sh' | 'registry' | 'catalog'
  readonly baseUrl?: string
  readonly catalogUrl?: string
  readonly npmRegistry?: string
  readonly timeoutMs?: number
  readonly maxAttempts?: number
  readonly catalogCacheTtlMs?: number
  readonly maxPages?: number
}

export class MarketSourceError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'MarketSourceError'
    this.status = status
    this.code = code
  }
}

interface PersistedState {
  readonly activeSourceId: string
  readonly sources: MarketSource[]
}

export interface MarketSourceStoreOptions {
  readonly builtIn: MarketSource
  readonly filePath?: string
  readonly idFactory?: () => string
}

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u
const SAFE_TOKEN = /^[\x21-\x7e]{1,16384}$/u
const MAX_SOURCES = 100
const MAX_STORE_BYTES = 1024 * 1024

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function labelOf(value: unknown): string {
  if (typeof value !== 'string') throw new MarketSourceError(400, 'INVALID_SOURCE', 'Market source label is required')
  const label = value.trim()
  if (label === '' || label.length > 128 || /[\u0000-\u001f\u007f]/u.test(label)) {
    throw new MarketSourceError(400, 'INVALID_SOURCE', 'Market source label is invalid')
  }
  return label
}

function kindOf(value: unknown): MarketSourceKind {
  if (value === 'skills-sh' || value === 'registry' || value === 'catalog' || value === 'htsc') return value
  throw new MarketSourceError(400, 'INVALID_SOURCE', 'Market source kind is invalid')
}

function normalizedLocation(value: unknown, kind: MarketSourceKind): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 4096) {
    throw new MarketSourceError(400, 'INVALID_SOURCE_LOCATION', 'Market source location is required')
  }
  const location = value.trim()
  if (kind !== 'htsc') {
    try {
      const resolved = resolveExternalMarketConfig({
        mode: kind,
        ...(kind === 'catalog' ? { catalogUrl: location } : { baseUrl: location }),
        publicOnly: true,
      })
      return kind === 'catalog' ? resolved.catalogUrl : resolved.baseUrl
    } catch {
      throw new MarketSourceError(400, 'INVALID_SOURCE_LOCATION', 'Market source must be a public HTTPS URL without credentials')
    }
  }
  let parsed: URL
  try {
    parsed = new URL(location)
  } catch {
    throw new MarketSourceError(400, 'INVALID_SOURCE_LOCATION', 'Skill Hub location must be an HTTPS URL')
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== ''
  ) {
    throw new MarketSourceError(400, 'INVALID_SOURCE_LOCATION', 'Skill Hub location must be an HTTPS URL without credentials, a query, or a fragment')
  }
  try {
    return validateExternalMarketUrl(location, 'Skill Hub location', true, true)
  } catch {
    throw new MarketSourceError(400, 'INVALID_SOURCE_LOCATION', 'Skill Hub location must target a public HTTPS address')
  }
}

/** Validate one unsaved or persisted custom source without exposing secrets. */
export function validateMarketSourceDraft(value: unknown): MarketSourceDraft {
  if (!plainObject(value)) throw new MarketSourceError(400, 'INVALID_SOURCE', 'Market source must be an object')
  const kind = kindOf(value.kind)
  const apiToken = value.apiToken
  if (apiToken !== undefined && (kind !== 'htsc' || typeof apiToken !== 'string' || !SAFE_TOKEN.test(apiToken.trim()))) {
    throw new MarketSourceError(400, 'INVALID_SOURCE_CREDENTIALS', 'An API token is accepted only for Skill Hub sources')
  }
  return Object.freeze({
    label: labelOf(value.label),
    kind,
    location: normalizedLocation(value.location, kind),
    ...(apiToken === undefined ? {} : { apiToken: (apiToken as string).trim() }),
  })
}

function sourceFromDraft(id: string, draft: MarketSourceDraft): MarketSource {
  const environment = { ...process.env }
  // A user-selected host must never inherit the deployment's bearer token.
  // Identity and non-secret environment defaults may still be used.
  delete environment.SKILLHUB_API_TOKEN
  if (draft.kind === 'htsc') {
    return Object.freeze({
      id,
      ...draft,
      builtIn: false,
      managed: false,
      skillHub: {
        baseUrl: draft.location,
        ...(draft.apiToken === undefined ? {} : { apiToken: draft.apiToken }),
        allowInsecureUat: false,
      },
      environment,
    })
  }
  return Object.freeze({
    id,
    ...draft,
    builtIn: false,
    managed: false,
    external: {
      mode: draft.kind,
      ...(draft.kind === 'catalog' ? { catalogUrl: draft.location } : { baseUrl: draft.location }),
      publicOnly: true,
    },
  })
}

function validId(value: unknown): string {
  if (typeof value !== 'string' || !SOURCE_ID.test(value) || value === '.' || value === '..') {
    throw new MarketSourceError(400, 'INVALID_SOURCE_ID', 'Market source id is invalid')
  }
  return value
}

/** Strip credentials and other non-location URL components from legacy config. */
function publicLocation(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return ''
  try {
    const parsed = new URL(value)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    return parsed.href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

function defaultLabel(kind: MarketSourceKind): string {
  if (kind === 'skills-sh') return 'skills.sh'
  if (kind === 'registry') return 'Skill Registry'
  if (kind === 'catalog') return 'Skill Catalog'
  return 'Skill Hub'
}

/** Normalize the old single market / skillHub configuration as the built-in source. */
export function normalizeBuiltInMarketSource(
  market: LegacyMarketConfig | undefined,
  skillHub: SkillHubConfigInput | undefined,
  environment: Record<string, string | undefined> = { ...process.env },
  userIdSource?: string,
): MarketSource {
  const kind: MarketSourceKind = market?.provider === 'htsc' ? 'htsc' : market?.mode ?? 'skills-sh'
  const rawLocation = kind === 'htsc'
    ? skillHub?.baseUrl ?? skillHub?.baseURL ?? environment.SKILLHUB_BASE_URL ?? ''
    : kind === 'catalog'
      ? market?.catalogUrl ?? PUBLIC_CATALOG_URL
      : market?.baseUrl ?? (kind === 'registry' ? PUBLIC_REGISTRY_URL : SKILLS_SH_URL)
  const external: ExternalMarketConfigInput | undefined = kind === 'htsc' ? undefined : {
    ...(kind === undefined ? {} : { mode: kind }),
    ...(market?.baseUrl === undefined ? {} : { baseUrl: market.baseUrl }),
    ...(market?.catalogUrl === undefined ? {} : { catalogUrl: market.catalogUrl }),
    ...(market?.npmRegistry === undefined ? {} : { npmRegistry: market.npmRegistry }),
    ...(market?.timeoutMs === undefined ? {} : { timeoutMs: market.timeoutMs }),
    ...(market?.maxAttempts === undefined ? {} : { maxAttempts: market.maxAttempts }),
    ...(market?.catalogCacheTtlMs === undefined ? {} : { catalogCacheTtlMs: market.catalogCacheTtlMs }),
    ...(market?.maxPages === undefined ? {} : { maxPages: market.maxPages }),
  }
  return Object.freeze({
    id: 'skills-sh',
    label: defaultLabel(kind),
    kind,
    location: publicLocation(rawLocation),
    ...(kind === 'htsc' && (skillHub?.apiToken ?? skillHub?.token) !== undefined
      ? { apiToken: skillHub?.apiToken ?? skillHub?.token }
      : {}),
    builtIn: true,
    managed: market !== undefined || skillHub !== undefined,
    ...(external === undefined ? {} : { external }),
    ...(kind === 'htsc' ? { skillHub: skillHub ?? {}, environment } : {}),
    ...(userIdSource === undefined ? {} : { userIdSource }),
  })
}

export function toMarketSourceSummary(
  source: MarketSource,
  state: { status: 'configured' | 'ready' | 'error'; statusDetail?: string } = { status: 'configured' },
  configured = true,
  testMode?: boolean,
): MarketSourceSummary {
  return {
    id: source.id,
    label: source.label,
    kind: source.kind,
    location: source.location,
    configured,
    builtIn: source.builtIn,
    managed: source.managed,
    status: state.status,
    ...(state.statusDetail === undefined ? {} : { statusDetail: state.statusDetail }),
    ...(testMode === undefined ? {} : { testMode }),
  }
}

/** Atomic, serialized persistence for user sources and active browsing preference. */
export class MarketSourceStore {
  readonly #builtIn: MarketSource
  readonly #filePath: string
  readonly #idFactory: () => string
  #loaded: PersistedState | undefined
  #loading: Promise<PersistedState> | undefined
  #writes: Promise<void> = Promise.resolve()

  constructor(options: MarketSourceStoreOptions) {
    if (options.builtIn.id !== 'skills-sh') throw new Error('built-in market fallback must use skills-sh')
    this.#builtIn = options.builtIn
    this.#filePath = options.filePath ?? join(stationHome(), 'market-sources.json')
    this.#idFactory = options.idFactory ?? (() => `source-${randomUUID()}`)
  }

  async #read(): Promise<PersistedState> {
    if (this.#loaded !== undefined) return this.#loaded
    if (this.#loading !== undefined) return this.#loading
    this.#loading = (async () => {
      let parsed: unknown
      try {
        const text = await readFile(this.#filePath, 'utf8')
        if (Buffer.byteLength(text, 'utf8') > MAX_STORE_BYTES) throw new Error('too large')
        parsed = JSON.parse(text)
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') {
          this.#loaded = { activeSourceId: this.#builtIn.id, sources: [] }
          return this.#loaded
        }
        throw new MarketSourceError(500, 'SOURCE_STORE_INVALID', 'Saved market sources could not be read')
      }
      if (!plainObject(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.sources) || parsed.sources.length > MAX_SOURCES) {
        throw new MarketSourceError(500, 'SOURCE_STORE_INVALID', 'Saved market sources are invalid')
      }
      const sources: MarketSource[] = []
      const ids = new Set<string>([this.#builtIn.id])
      try {
        for (const raw of parsed.sources) {
          if (!plainObject(raw)) throw new Error('invalid source')
          const id = validId(raw.id)
          if (ids.has(id)) throw new MarketSourceError(500, 'SOURCE_STORE_INVALID', 'Saved market sources contain duplicate ids')
          ids.add(id)
          const draft = validateMarketSourceDraft(raw)
          sources.push(sourceFromDraft(id, draft))
        }
      } catch (error) {
        if (error instanceof MarketSourceError && error.status === 500) throw error
        throw new MarketSourceError(500, 'SOURCE_STORE_INVALID', 'Saved market sources are invalid')
      }
      const requestedActive = parsed.activeSourceId === undefined ? this.#builtIn.id : validId(parsed.activeSourceId)
      const activeSourceId = requestedActive === this.#builtIn.id || sources.some(source => source.id === requestedActive)
        ? requestedActive
        : this.#builtIn.id
      this.#loaded = { activeSourceId, sources }
      return this.#loaded
    })()
    try {
      return await this.#loading
    } finally {
      this.#loading = undefined
    }
  }

  async #persist(state: PersistedState): Promise<void> {
    await mkdir(dirname(this.#filePath), { recursive: true, mode: 0o700 })
    const tmp = `${this.#filePath}.${randomUUID()}.tmp`
    const serialized = {
      schemaVersion: 1,
      activeSourceId: state.activeSourceId,
      sources: state.sources.map(source => ({
        id: source.id,
        label: source.label,
        kind: source.kind,
        location: source.location,
        ...(source.apiToken === undefined ? {} : { apiToken: source.apiToken }),
      })),
    }
    try {
      await writeFile(tmp, `${JSON.stringify(serialized, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, this.#filePath)
      await chmod(this.#filePath, 0o600)
    } catch (error) {
      await unlink(tmp).catch(() => {})
      throw error
    }
    this.#loaded = state
  }

  async #mutate<T>(task: (state: PersistedState) => Promise<{ state: PersistedState; value: T }>): Promise<T> {
    const run = this.#writes.then(async () => {
      const result = await task(await this.#read())
      await this.#persist(result.state)
      return result.value
    })
    this.#writes = run.then(() => undefined, () => undefined)
    return run
  }

  async list(): Promise<{ items: MarketSource[]; activeSourceId: string }> {
    const state = await this.#read()
    return { items: [this.#builtIn, ...state.sources], activeSourceId: state.activeSourceId }
  }

  async resolve(sourceId?: unknown): Promise<MarketSource> {
    const { items, activeSourceId } = await this.list()
    const id = sourceId === undefined ? activeSourceId : validId(sourceId)
    const source = items.find(item => item.id === id)
    if (source === undefined) throw new MarketSourceError(404, 'UNKNOWN_MARKET_SOURCE', 'Unknown market source')
    return source
  }

  async add(value: unknown): Promise<MarketSource> {
    const draft = validateMarketSourceDraft(value)
    return this.#mutate(async state => {
      if (state.sources.length >= MAX_SOURCES) throw new MarketSourceError(409, 'SOURCE_LIMIT_REACHED', 'Market source limit reached')
      const id = validId(this.#idFactory())
      if (id === this.#builtIn.id || state.sources.some(source => source.id === id)) {
        throw new MarketSourceError(409, 'DUPLICATE_MARKET_SOURCE', 'Market source id already exists')
      }
      const source = sourceFromDraft(id, draft)
      return { state: { ...state, sources: [...state.sources, source] }, value: source }
    })
  }

  async activate(value: unknown): Promise<string> {
    const id = validId(value)
    return this.#mutate(async state => {
      if (id !== this.#builtIn.id && !state.sources.some(source => source.id === id)) {
        throw new MarketSourceError(404, 'UNKNOWN_MARKET_SOURCE', 'Unknown market source')
      }
      return { state: { ...state, activeSourceId: id }, value: id }
    })
  }

  async delete(value: unknown): Promise<{ items: MarketSource[]; activeSourceId: string; deletedId: string }> {
    const id = validId(value)
    return this.#mutate(async state => {
      if (id === this.#builtIn.id) throw new MarketSourceError(403, 'MANAGED_MARKET_SOURCE', 'The built-in market source cannot be removed')
      const source = state.sources.find(item => item.id === id)
      if (source === undefined) throw new MarketSourceError(404, 'UNKNOWN_MARKET_SOURCE', 'Unknown market source')
      if (source.managed) throw new MarketSourceError(403, 'MANAGED_MARKET_SOURCE', 'This managed market source cannot be removed')
      const next = {
        sources: state.sources.filter(item => item.id !== id),
        activeSourceId: state.activeSourceId === id ? this.#builtIn.id : state.activeSourceId,
      }
      return {
        state: next,
        value: { items: [this.#builtIn, ...next.sources], activeSourceId: next.activeSourceId, deletedId: id },
      }
    })
  }

  /** Build an ephemeral source for a real connectivity test; nothing is saved. */
  draft(value: unknown): MarketSource {
    return sourceFromDraft('draft', validateMarketSourceDraft(value))
  }
}
