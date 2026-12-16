/**
 * Host-only client for the public Skill market.
 *
 * The open-source build ships without a corporate Skill Hub. Instead of an
 * employee-scoped catalog behind a bearer token, the station reads a public
 * skill registry — by default `clawhub.ai`, whose `/api/v1` surface offers the
 * same two legs the Skill Hub exposes: a catalog and an immutable per-version
 * ZIP archive. No credential is involved, so the market is always "configured".
 *
 * A static-catalog mode is also supported for directories that publish a JSON
 * list (for example the community DSH plugin directory filtered to its `skill`
 * category, or a hand-curated list). Its rows may point at a GitHub repository,
 * an npm package or a direct archive URL, and the archive leg is rebuilt here
 * into the same canonical shape.
 *
 * Both modes implement the structural interface the local API already consumes
 * (search / detail / download) and return the same sanitized record shape, so
 * the install pipeline and the browser UI stay provider-agnostic. Archives are
 * always rebuilt into one canonical ZIP whose root `SKILL.md` carries the
 * catalog identity, which is exactly what the install pipeline validates.
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { gunzipSync } from 'node:zlib'
import { Open } from 'unzipper'
import { ZipFile } from 'yazl'
import { readSkillMeta, setName } from './frontmatter.js'
import { readSkillHubResponse, SkillHubError, validateSkillHubPathSegment, type SkillHubSearchOptions } from './skillhub.js'

/** Public Agent Skills directory used by default (skills.sh). */
export const SKILLS_SH_URL = 'https://skills.sh'
/** skills.sh keyword search endpoint. */
export const SKILLS_SH_SEARCH_PATH = '/api/search'
/** skills.sh sitemap index; the per-shard `sitemap-skills-N.xml` files list every skill. */
export const SKILLS_SH_SITEMAP_PATH = '/sitemap.xml'
/** Maximum skills retained from the skills.sh sitemap shards. */
export const SKILLS_SH_MAX_SKILLS = 40_000
/** Public OpenClaw registry, used when `mode: registry`. */
export const PUBLIC_REGISTRY_URL = 'https://clawhub.ai'
/** Registry catalog page size; the service caps very large requests. */
export const REGISTRY_PAGE_SIZE = 168
/** Registry pages walked for one browse request (bounds a cold market). */
export const REGISTRY_MAX_PAGES = 8
/** Keyword results requested from the registry search endpoint. */
export const REGISTRY_SEARCH_LIMIT = 50
/** Community static catalog offered as an alternative mode. */
export const PUBLIC_CATALOG_URL = 'https://awesome-dsh-plugin.com/plugins.json'
/** Public npm registry used to resolve package entries in catalog mode. */
export const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org'
/** Catalog/registry request timeout in milliseconds. */
export const EXTERNAL_CATALOG_TIMEOUT_MS = 15_000
/** Archive request timeout in milliseconds. */
export const EXTERNAL_ARCHIVE_TIMEOUT_MS = 60_000
/** Largest catalog document accepted in catalog mode (bytes). */
export const EXTERNAL_CATALOG_MAX_BYTES = 32 * 1024 * 1024
/** Largest skill archive accepted from a publisher (bytes). */
export const EXTERNAL_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024
/** Catalog attempts for retryable failures. */
export const EXTERNAL_CATALOG_MAX_ATTEMPTS = 3
/** How long fetched market data stays warm (10 minutes). */
export const EXTERNAL_CATALOG_TTL_MS = 10 * 60 * 1000
/** Files accepted from one publisher archive. */
export const EXTERNAL_ARCHIVE_MAX_ENTRIES = 5_000
/** Single file accepted from one publisher archive (bytes). */
export const EXTERNAL_ARCHIVE_MAX_FILE_BYTES = 32 * 1024 * 1024
/** Total unpacked bytes accepted from one publisher archive. */
export const EXTERNAL_ARCHIVE_MAX_TOTAL_BYTES = 64 * 1024 * 1024

/** Registry path returning one catalog page. */
const REGISTRY_CATALOG_PATH = '/api/v1/skills'
/** Registry path returning keyword results. */
const REGISTRY_SEARCH_PATH = '/api/v1/search'
/** Registry path returning one immutable archive. */
const REGISTRY_DOWNLOAD_PATH = '/api/v1/download'

/** How the external market obtains its catalog. */
export type ExternalMarketMode = 'skills-sh' | 'registry' | 'catalog'

/** Where one catalog entry publishes its skill payload. */
export type ExternalSkillSource =
  | { readonly kind: 'skills-sh'; readonly owner: string; readonly repo: string; readonly skillId: string }
  | { readonly kind: 'registry'; readonly owner: string; readonly slug: string }
  | { readonly kind: 'github'; readonly owner: string; readonly repo: string }
  | { readonly kind: 'npm'; readonly package: string }
  | { readonly kind: 'archive'; readonly url: string }

/** One normalized public-market skill record. */
export interface ExternalSkillEntry {
  /** Stable identity; also the installed skill directory name. */
  readonly id: string
  /** Human-readable title when the market provides one. */
  readonly displayName?: string
  /** Short English description. */
  readonly description?: string
  /** Short Chinese description. */
  readonly descriptionCn?: string
  /** Published version, or `latest` when the market does not pin one. */
  readonly version: string
  /** Publisher / repository owner. */
  readonly publisher?: string
  readonly tags: readonly string[]
  readonly downloads?: number
  readonly publishedAt?: string
  readonly source: ExternalSkillSource
}

/** Trusted host configuration for the public-market client. */
export interface ExternalMarketConfigInput {
  readonly [key: string]: unknown
  /** Catalog source; defaults to `registry`. */
  readonly mode?: ExternalMarketMode
  /** Live source root; defaults to {@link SKILLS_SH_URL} (skills.sh) or {@link PUBLIC_REGISTRY_URL} (registry). */
  readonly baseUrl?: string
  /** Static catalog document used in `catalog` mode. */
  readonly catalogUrl?: string
  /** npm registry used for package entries in `catalog` mode. */
  readonly npmRegistry?: string
  /** Per-request timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Retry attempts for catalog requests. */
  readonly maxAttempts?: number
  /** Market data cache lifetime in milliseconds. */
  readonly catalogCacheTtlMs?: number
  /** Registry pages walked per browse request. */
  readonly maxPages?: number
  /** Restrict custom sources to public HTTPS destinations and safe redirects. */
  readonly publicOnly?: boolean
}

/** Validated immutable configuration retained by one client. */
export interface ResolvedExternalMarketConfig {
  readonly mode: ExternalMarketMode
  readonly baseUrl: string
  readonly catalogUrl: string
  readonly npmRegistry: string
  readonly timeoutMs: number
  readonly maxAttempts: number
  readonly catalogCacheTtlMs: number
  readonly maxPages: number
  readonly publicOnly: boolean
}

type PlainObject = Record<string, unknown>

function plainObject(value: unknown): value is PlainObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function privateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false
  const [a = 0, b = 0] = parts
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0)
}

function privateHost(value: string): boolean {
  const hostname = value.toLowerCase()
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) return true
  if (!hostname.includes('.') && !hostname.includes(':')) return true
  if (isIP(hostname) === 4) return privateIpv4(hostname)
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const address = hostname.slice(1, -1)
    if (address === '::' || address === '::1') return true
    if (/^(?:f[cd]|fe[89ab]|ff)/u.test(address)) return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(address)
    if (mapped !== null) return privateIpv4(mapped[1] ?? '')
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u.exec(address)
    if (mappedHex !== null) {
      const high = Number.parseInt(mappedHex[1] ?? '0', 16)
      const low = Number.parseInt(mappedHex[2] ?? '0', 16)
      return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
    }
  }
  return false
}

/** Validate a configured or discovered URL, optionally requiring a public HTTPS target. */
export function validateExternalMarketUrl(value: unknown, label: string, publicOnly = false, base = false): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SkillHubError('NOT_CONFIGURED', `${label} is not configured`)
  }
  let parsed: URL
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new SkillHubError('INVALID_CONFIG', `${label} is invalid`)
  }
  if (parsed.protocol !== 'https:' && !(!publicOnly && parsed.protocol === 'http:')) {
    throw new SkillHubError('INVALID_CONFIG', `${label} must use HTTPS`)
  }
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '' || (base && parsed.search !== '')) {
    throw new SkillHubError('INVALID_CONFIG', `${label} contains forbidden URL components`)
  }
  if (publicOnly && privateHost(parsed.hostname)) {
    throw new SkillHubError('INVALID_CONFIG', `${label} must not target a private or local address`)
  }
  return base ? parsed.href.replace(/\/+$/, '') : parsed.href
}

function requiredUrl(value: unknown, label: string, publicOnly = false): string {
  return validateExternalMarketUrl(value, label, publicOnly, true)
}

function boundedInteger(value: unknown, fallback: number, maximum: number, label: string): number {
  const resolved = value ?? fallback
  if (typeof resolved !== 'number' || !Number.isSafeInteger(resolved) || resolved < 1 || resolved > maximum) {
    throw new SkillHubError('INVALID_CONFIG', `${label} must be a positive integer no greater than ${String(maximum)}`)
  }
  return resolved
}

function resolvedMode(value: unknown): ExternalMarketMode {
  if (value === undefined) return 'skills-sh'
  if (value === 'skills-sh' || value === 'registry' || value === 'catalog') return value
  throw new SkillHubError('INVALID_CONFIG', 'market mode must be skills-sh, registry or catalog')
}

function defaultBaseUrl(mode: ExternalMarketMode): string {
  return mode === 'registry' ? PUBLIC_REGISTRY_URL : SKILLS_SH_URL
}

/**
 * Resolve immutable public-market settings.
 * @param config - trusted host configuration.
 * @returns validated settings retained by one client.
 */
export function resolveExternalMarketConfig(config: ExternalMarketConfigInput = {}): ResolvedExternalMarketConfig {
  return Object.freeze({
    mode: resolvedMode(config.mode),
    baseUrl: requiredUrl(config.baseUrl ?? defaultBaseUrl(resolvedMode(config.mode)), 'market source URL', config.publicOnly === true),
    catalogUrl: requiredUrl(config.catalogUrl ?? PUBLIC_CATALOG_URL, 'market catalog URL', config.publicOnly === true),
    npmRegistry: requiredUrl(config.npmRegistry ?? PUBLIC_NPM_REGISTRY, 'npm registry URL', config.publicOnly === true),
    timeoutMs: boundedInteger(config.timeoutMs, EXTERNAL_CATALOG_TIMEOUT_MS, 120_000, 'timeoutMs'),
    maxAttempts: boundedInteger(config.maxAttempts, EXTERNAL_CATALOG_MAX_ATTEMPTS, 5, 'maxAttempts'),
    catalogCacheTtlMs: boundedInteger(config.catalogCacheTtlMs, EXTERNAL_CATALOG_TTL_MS, 24 * 60 * 60 * 1000, 'catalogCacheTtlMs'),
    maxPages: boundedInteger(config.maxPages, REGISTRY_MAX_PAGES, 64, 'maxPages'),
    publicOnly: config.publicOnly === true,
  })
}

function text(value: unknown, maximum = 4096): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed.slice(0, maximum)
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

function localized(value: unknown): { en?: string; zh?: string } {
  if (typeof value === 'string') return { en: text(value) }
  if (!plainObject(value)) return {}
  const en = text(value.en ?? value.description)
  const zh = text(value.zh ?? value.descriptionCn ?? value.description_cn)
  return {
    ...(en === undefined ? {} : { en }),
    ...(zh === undefined ? {} : { zh }),
  }
}

function stringTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter(item => typeof item === 'string' || typeof item === 'number')
      .slice(0, 30)
      .map(item => String(item).trim())
      .filter(item => item !== '')
  }
  // Registry tag maps are `{ key: value }` records, not lists.
  if (plainObject(value)) return Object.keys(value).slice(0, 30)
  return []
}

function isoDate(value: unknown): string | undefined {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : undefined
  if (numeric !== undefined && Number.isFinite(numeric) && numeric > 0) {
    const millis = numeric < 1e12 ? numeric * 1000 : numeric
    const date = new Date(millis)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  return text(value, 64)
}

function safeSegment(value: unknown, label: string): string | undefined {
  const candidate = text(value, 128)
  if (candidate === undefined) return undefined
  try {
    return validateSkillHubPathSegment(candidate, label)
  } catch {
    return undefined
  }
}

/** Separator that keeps `owner/slug` identities addressable as one path segment. */
export const REGISTRY_ID_SEPARATOR = '--'

/**
 * Build the market identity of one registry skill.
 * @param owner - registry owner handle.
 * @param slug - skill slug inside the owner namespace.
 * @returns a path-segment-safe identity.
 */
export function registryId(owner: string, slug: string): string {
  const safeOwner = safeSegment(owner, 'owner') ?? 'owner'
  const safeSlug = safeSegment(slug, 'slug') ?? 'skill'
  return `${safeOwner}${REGISTRY_ID_SEPARATOR}${safeSlug}`.slice(0, 128)
}

/**
 * Split a registry identity back into its owner and slug.
 * @param id - identity produced by {@link registryId}.
 * @returns the two registry coordinates, or undefined for other identities.
 */
export function splitRegistryId(id: string): { owner: string; slug: string } | undefined {
  const index = id.indexOf(REGISTRY_ID_SEPARATOR)
  if (index <= 0) return undefined
  const owner = id.slice(0, index)
  const slug = id.slice(index + REGISTRY_ID_SEPARATOR.length)
  if (owner === '' || slug === '') return undefined
  return { owner, slug }
}

/**
 * Split `owner/repo` (with an optional scheme, `.git` suffix or trailing
 * slash) into its two safe segments.
 * @param value - repository reference from a catalog entry.
 * @returns owner and repository name, or undefined when the shape is unusable.
 */
export function skillsShId(owner: string, repo: string, skillId: string): string {
  const parts = [safeSegment(owner, 'owner') ?? 'owner', safeSegment(repo, 'repo') ?? 'repo', safeSegment(skillId, 'skill') ?? 'skill']
  return parts.join(REGISTRY_ID_SEPARATOR).slice(0, 128)
}

/**
 * Split a skills.sh identity back into its three coordinates.
 * @param id - identity produced by {@link skillsShId}.
 * @returns the coordinates, or undefined when the id has fewer segments.
 */
export function splitSkillsShId(id: string): { owner: string; repo: string; skillId: string } | undefined {
  const first = id.indexOf(REGISTRY_ID_SEPARATOR)
  if (first <= 0) return undefined
  const second = id.indexOf(REGISTRY_ID_SEPARATOR, first + REGISTRY_ID_SEPARATOR.length)
  if (second <= first) return undefined
  const owner = id.slice(0, first)
  const repo = id.slice(first + REGISTRY_ID_SEPARATOR.length, second)
  const skillId = id.slice(second + REGISTRY_ID_SEPARATOR.length)
  if (owner === '' || repo === '' || skillId === '') return undefined
  return { owner, repo, skillId }
}

/**
 * Split an owner/repo reference (with an optional scheme, .git suffix or
 * trailing slash) into its two safe segments.
 * @param value - repository reference from a catalog entry.
 * @returns owner and repository name, or undefined when the shape is unusable.
 */
export function parseRepository(value: string): { owner: string; repo: string } | undefined {
  const trimmed = value.trim()
    .replace(/^https:\/\/(?:www\.)?github\.com\//u, '')
    .replace(/^git\+https:\/\/github\.com\//u, '')
    .replace(/^github:/u, '')
    .replace(/\.git$/u, '')
    .replace(/\/+$/u, '')
  const parts = trimmed.split('/').filter(part => part !== '')
  if (parts.length !== 2) return undefined
  const [owner, repo] = parts as [string, string]
  try {
    validateSkillHubPathSegment(owner, 'repository owner')
    validateSkillHubPathSegment(repo, 'repository name')
  } catch {
    return undefined
  }
  return { owner, repo }
}

function catalogSourceOf(row: { readonly url?: string; readonly npm?: string; readonly owner?: string; readonly repo?: string }): ExternalSkillSource | undefined {
  if (row.owner !== undefined && row.repo !== undefined) {
    const parsed = parseRepository(`${row.owner}/${row.repo}`)
    if (parsed !== undefined) return { kind: 'github', ...parsed }
  }
  if (row.url !== undefined) {
    const parsed = parseRepository(row.url)
    if (parsed !== undefined) return { kind: 'github', ...parsed }
    if (/^https?:\/\//u.test(row.url)) return { kind: 'archive', url: row.url }
  }
  if (row.npm !== undefined) return { kind: 'npm', package: row.npm }
  return undefined
}

/**
 * Normalize one static catalog document into installable skill entries.
 *
 * Two shapes are accepted: this project's own `{ skills: [...] }` document,
 * and the community directory document where skills live in
 * `plugins[].category === "skill"`. Rows that expose no skill identity or no
 * usable payload are skipped rather than surfaced as broken cards.
 * @param value - decoded catalog JSON.
 * @returns normalized entries sorted by popularity then name.
 */
export function normalizeCatalog(value: unknown): ExternalSkillEntry[] {
  if (!plainObject(value)) throw new SkillHubError('INVALID_RESPONSE', 'The market catalog is not a JSON object')
  const rows: PlainObject[] = []
  if (Array.isArray(value.skills)) {
    for (const row of value.skills) if (plainObject(row)) rows.push(row)
  } else if (Array.isArray(value.plugins)) {
    for (const row of value.plugins) {
      if (!plainObject(row)) continue
      const category = text(row.category, 64)?.toLowerCase()
      if (category !== undefined && category !== 'skill' && category !== 'skills') continue
      rows.push(row)
    }
  } else {
    throw new SkillHubError('INVALID_RESPONSE', 'The market catalog lists no skills')
  }

  const seen = new Set<string>()
  const entries: ExternalSkillEntry[] = []
  for (const row of rows) {
    const id = text(row.skillName ?? row.id ?? row.name, 128)
    if (id === undefined || seen.has(id)) continue
    try {
      validateSkillHubPathSegment(id, 'skill name')
    } catch {
      continue
    }
    const source = catalogSourceOf({
      url: text(row.url ?? row.homepage ?? row.repository, 2048),
      npm: text(row.npm ?? row.package, 214),
      owner: text(row.owner ?? row.publisher, 128),
      repo: text(row.repo, 128),
    })
    if (source === undefined) continue
    const description = localized(row.description)
    const displayName = text(row.displayName ?? row.title, 256)
    const publisher = text(row.owner ?? row.publisher, 256)
    const publishedAt = isoDate(row.added ?? row.updatedAt ?? row.publishedAt)
    seen.add(id)
    entries.push(Object.freeze({
      id,
      ...(displayName === undefined ? {} : { displayName }),
      ...(description.en === undefined ? {} : { description: description.en }),
      ...(description.zh === undefined ? {} : { descriptionCn: description.zh }),
      version: text(row.version ?? row.latestVersion ?? row.latest_version, 128) ?? 'latest',
      ...(publisher === undefined ? {} : { publisher }),
      tags: stringTags(row.tags),
      ...((positiveInteger(row.downloads) ?? positiveInteger(row.stars)) === undefined ? {} : { downloads: positiveInteger(row.downloads) ?? positiveInteger(row.stars) }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      source,
    }))
  }
  entries.sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0) || a.id.localeCompare(b.id))
  return entries
}

/**
 * Page through normalized entries with the same controls the local API uses.
 * @param entries - normalized entries.
 * @param options - keyword, page and page-size controls.
 * @returns the requested page of entries.
 */
export function pageEntries(entries: readonly ExternalSkillEntry[], options: SkillHubSearchOptions = {}): ExternalSkillEntry[] {
  const page = Number.isSafeInteger(options.page) && (options.page ?? 0) > 0 ? (options.page as number) : 1
  const pageSize = Number.isSafeInteger(options.pageSize) && (options.pageSize ?? 0) > 0 ? (options.pageSize as number) : 36
  const keyword = text(options.keyword ?? undefined, 512)?.toLowerCase()
  const filtered = keyword === undefined
    ? entries
    : entries.filter((entry) =>
      entry.id.toLowerCase().includes(keyword)
      || (entry.displayName ?? '').toLowerCase().includes(keyword)
      || (entry.description ?? '').toLowerCase().includes(keyword)
      || (entry.descriptionCn ?? '').toLowerCase().includes(keyword)
      || (entry.publisher ?? '').toLowerCase().includes(keyword)
      || entry.tags.some(tag => tag.toLowerCase().includes(keyword)))
  return filtered.slice((page - 1) * pageSize, page * pageSize)
}

/**
 * Project one normalized entry onto the record shape the local API sanitizes.
 * @param entry - normalized market entry.
 * @returns remote-record-compatible fields.
 */
export function toMarketRecord(entry: ExternalSkillEntry): Record<string, unknown> {
  return {
    skillName: entry.id,
    ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
    ...(entry.description === undefined ? {} : { description: entry.description }),
    ...(entry.descriptionCn === undefined ? {} : { descriptionCn: entry.descriptionCn }),
    latestVersion: entry.version,
    version: entry.version,
    // Public markets install one concrete revision (or their moving `latest`)
    // rather than a Skill Hub version history.
    versions: [{ version: entry.version, ...(entry.publishedAt === undefined ? {} : { publishedAt: entry.publishedAt }) }],
    category: 'skill',
    tags: [...entry.tags],
    ...(entry.publisher === undefined ? {} : { ownerName: entry.publisher }),
    ...(entry.downloads === undefined ? {} : { downloadCount: entry.downloads }),
    status: 'published',
    type: 1,
    permission: { role: 'user' },
  }
}

/**
 * Normalize one registry catalog item or search result.
 * @param value - registry item.
 * @returns the normalized entry, or undefined when the item is unusable.
 */
export function normalizeRegistryItem(value: unknown): ExternalSkillEntry | undefined {
  if (!plainObject(value)) return undefined
  // Search results flatten the publisher and version onto the row; catalog
  // items nest them under `latestVersion` / `stats`.
  const owner = text(value.ownerHandle ?? (plainObject(value.owner) ? value.owner.handle : undefined), 128)
  const slug = text(value.slug ?? value.skillId, 128)
  if (owner === undefined || slug === undefined) return undefined
  if (safeSegment(owner, 'owner') === undefined || safeSegment(slug, 'slug') === undefined) return undefined
  const latest = plainObject(value.latestVersion) ? text(value.latestVersion.version, 128) : undefined
  const stats = plainObject(value.stats) ? value.stats : undefined
  const description = text(value.summary ?? value.description ?? (plainObject(value.skill) ? value.skill.summary : undefined))
  const displayName = text(value.displayName ?? (plainObject(value.skill) ? value.skill.displayName : undefined), 256)
  const updatedAt = isoDate(value.updatedAt)
  const source: ExternalSkillSource = { kind: 'registry', owner, slug }
  return Object.freeze({
    id: registryId(owner, slug),
    ...(displayName === undefined ? {} : { displayName }),
    ...(description === undefined ? {} : { description }),
    version: text(value.version, 128) ?? latest ?? 'latest',
    publisher: owner,
    tags: stringTags(value.topics ?? value.tags),
    ...((positiveInteger(stats?.downloads) ?? positiveInteger(value.downloads)) === undefined ? {} : { downloads: positiveInteger(stats?.downloads) ?? positiveInteger(value.downloads) }),
    ...(updatedAt === undefined ? {} : { publishedAt: updatedAt }),
    source,
  })
}

/** One decoded archive member. */
interface ArchiveFile {
  readonly path: string
  readonly content: Uint8Array
}

function isSafeArchivePath(path: string): boolean {
  if (path === '' || path.length > 1024) return false
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false
  const normalized = path.replace(/\\/gu, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/u.test(normalized)) return false
  return normalized.split('/').every(segment => segment !== '..' && segment !== '')
}

function archiveLimits(files: readonly ArchiveFile[]): void {
  if (files.length > EXTERNAL_ARCHIVE_MAX_ENTRIES) {
    throw new SkillHubError('INVALID_RESPONSE', 'The skill archive lists too many files')
  }
  let total = 0
  for (const file of files) {
    if (file.content.byteLength > EXTERNAL_ARCHIVE_MAX_FILE_BYTES) {
      throw new SkillHubError('INVALID_RESPONSE', 'The skill archive contains an oversized file')
    }
    total += file.content.byteLength
    if (total > EXTERNAL_ARCHIVE_MAX_TOTAL_BYTES) {
      throw new SkillHubError('INVALID_RESPONSE', 'The skill archive is too large once unpacked')
    }
  }
}

function readTarEntries(bytes: Uint8Array): ArchiveFile[] {
  const files: ArchiveFile[] = []
  const decoder = new TextDecoder('utf-8')
  const cstr = (start: number, length: number): string => {
    const slice = bytes.subarray(start, start + length)
    const end = slice.indexOf(0)
    return decoder.decode(end === -1 ? slice : slice.subarray(0, end))
  }
  const octal = (start: number, length: number): number => {
    const raw = cstr(start, length).trim()
    if (raw === '') return 0
    const parsed = Number.parseInt(raw, 8)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  }

  let offset = 0
  let pendingPath: string | undefined
  let pendingPaxPath: string | undefined
  while (offset + 512 <= bytes.byteLength) {
    const block = bytes.subarray(offset, offset + 512)
    if (block.every(byte => byte === 0)) break
    const size = octal(offset + 124, 12)
    const typeFlag = String.fromCharCode(bytes[offset + 156] ?? 0)
    const prefix = cstr(offset + 345, 155)
    const name = cstr(offset + 0, 100)
    const bodyStart = offset + 512
    const bodyEnd = bodyStart + size
    if (bodyEnd > bytes.byteLength) break
    const body = bytes.subarray(bodyStart, bodyEnd)

    if (typeFlag === 'L') {
      pendingPath = decoder.decode(body).replace(/\0+$/u, '')
    } else if (typeFlag === 'x' || typeFlag === 'X') {
      for (const record of decoder.decode(body).split('\n')) {
        const match = /^\d+ path=([\s\S]*)$/u.exec(record)
        if (match !== null) pendingPaxPath = match[1]
      }
    } else if (typeFlag === '0' || typeFlag === '\0' || typeFlag === '') {
      const rawPath = pendingPaxPath ?? pendingPath ?? (prefix === '' ? name : `${prefix}/${name}`)
      const path = rawPath.replace(/^\.\//u, '')
      if (isSafeArchivePath(path)) files.push({ path, content: body })
      pendingPath = undefined
      pendingPaxPath = undefined
    }
    offset = bodyStart + Math.ceil(size / 512) * 512
  }
  return files
}

async function readZipEntries(bytes: Uint8Array): Promise<ArchiveFile[]> {
  const directory = await Open.buffer(Buffer.from(bytes))
  const files: ArchiveFile[] = []
  for (const entry of directory.files) {
    if (entry.type === 'Directory') continue
    if (!isSafeArchivePath(entry.path)) continue
    files.push({ path: entry.path.replace(/\\/gu, '/'), content: await entry.buffer() })
  }
  return files
}

/**
 * Decode a publisher archive into its regular files.
 * @param bytes - raw archive bytes (ZIP or gzip-compressed tar).
 * @returns safe archive members.
 */
export async function readArchive(bytes: Uint8Array): Promise<ArchiveFile[]> {
  const isZip = bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04
  const isGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
  let files: ArchiveFile[]
  if (isZip) {
    try {
      files = await readZipEntries(bytes)
    } catch {
      throw new SkillHubError('INVALID_RESPONSE', 'The skill archive is not a readable ZIP file')
    }
  } else if (isGzip) {
    let inflated: Uint8Array
    try {
      inflated = new Uint8Array(gunzipSync(Buffer.from(bytes)))
    } catch {
      throw new SkillHubError('INVALID_RESPONSE', 'The skill archive is not a readable gzip file')
    }
    if (inflated.byteLength > EXTERNAL_ARCHIVE_MAX_TOTAL_BYTES * 4) {
      throw new SkillHubError('INVALID_RESPONSE', 'The skill archive is too large once unpacked')
    }
    files = readTarEntries(inflated)
  } else {
    throw new SkillHubError('INVALID_RESPONSE', 'The skill archive format is not supported')
  }
  archiveLimits(files)
  return files
}

function stripCommonPrefix(files: readonly ArchiveFile[]): ArchiveFile[] {
  if (files.length === 0) return []
  const first = files[0]!.path.split('/')[0]
  if (first === undefined || first === '') return [...files]
  if (!files.every(file => file.path.startsWith(`${first}/`))) return [...files]
  return files.map(file => ({ path: file.path.slice(first.length + 1), content: file.content }))
}

function chooseSkillFile(files: readonly ArchiveFile[], id: string, hint?: string, strict = false): string | undefined {
  const candidates = files
    .filter(file => file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md'))
    .map(file => file.path)
  if (candidates.length === 0) return undefined
  const names = hint === undefined || hint === id ? [id] : [hint, id]
  const preferred = names.flatMap(name => [`skills/${name}/SKILL.md`, `${name}/SKILL.md`]).concat('SKILL.md')
  for (const path of preferred) if (candidates.includes(path)) return path
  // Fall back to a directory named after one of the candidates, then to the
  // shallowest SKILL.md in the archive.
  const named = candidates.filter(path => names.some(name => path.split('/').includes(name)))
  if (named.length > 0) return named.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0]
  // A live-market identity asserts "this repository publishes this skill id", so
  // an archive that only carries some other (or template) skill must not be
  // installed under that identity.
  if (strict) return undefined
  return candidates.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0]
}

/**
 * Rebuild one publisher archive into the canonical skill ZIP the installer
 * expects: skill-root-relative files, one root `SKILL.md` whose frontmatter
 * name equals the market identity, and no pre-existing source record.
 * @param bytes - raw publisher archive.
 * @param id - market identity of the skill.
 * @param maxBytes - accepted archive size cap.
 * @returns canonical ZIP bytes.
 */
export async function buildSkillArchive(
  bytes: Uint8Array,
  id: string,
  options: { readonly hint?: string; readonly maxBytes?: number; readonly requireIdentity?: boolean } = {},
): Promise<Uint8Array> {
  validateSkillHubPathSegment(id, 'skill name')
  const maxBytes = options.maxBytes ?? EXTERNAL_ARCHIVE_MAX_BYTES
  if (bytes.byteLength > maxBytes) throw new SkillHubError('RESPONSE_TOO_LARGE', 'The skill archive exceeds the size limit')
  const stripped = stripCommonPrefix(await readArchive(bytes))
  const skillFile = chooseSkillFile(stripped, id, options.hint, options.requireIdentity === true)
  if (skillFile === undefined) {
    throw new SkillHubError('NOT_FOUND', options.requireIdentity === true
      ? 'The repository publishes no skill with this identity'
      : 'The published archive carries no SKILL.md and cannot be installed as a skill')
  }
  const root = skillFile.includes('/') ? skillFile.slice(0, skillFile.lastIndexOf('/')) : ''
  const prefix = root === '' ? '' : `${root}/`
  const selected: ArchiveFile[] = []
  for (const file of stripped) {
    if (prefix !== '' && !file.path.startsWith(prefix)) continue
    const relative = prefix === '' ? file.path : file.path.slice(prefix.length)
    if (relative === '' || relative === '.dsh-skillhub.json') continue
    selected.push({ path: relative, content: file.content })
  }
  const manifest = selected.find(file => file.path === 'SKILL.md')
  if (manifest === undefined) throw new SkillHubError('NOT_FOUND', 'The published archive carries no SKILL.md and cannot be installed as a skill')
  const decoded = new TextDecoder('utf-8').decode(manifest.content)
  const meta = readSkillMeta(decoded)
  const normalized = meta?.name === id ? decoded : setName(decoded, id)
  if (normalized !== decoded) {
    const index = selected.findIndex(file => file.path === 'SKILL.md')
    selected[index] = { path: 'SKILL.md', content: new TextEncoder().encode(normalized) }
  }

  const zip = new ZipFile()
  for (const file of selected) zip.addBuffer(Buffer.from(file.content), file.path, { compress: true })
  zip.end()
  const chunks: Buffer[] = []
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => { resolve() })
  })
  const archive = Buffer.concat(chunks)
  if (archive.byteLength > EXTERNAL_ARCHIVE_MAX_BYTES) {
    throw new SkillHubError('RESPONSE_TOO_LARGE', 'The rebuilt skill archive exceeds the size limit')
  }
  return archive
}

type MarketFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** Constructor collaborators; transport is injectable for deterministic tests. */
export interface ExternalMarketClientOptions {
  readonly config?: ExternalMarketConfigInput
  readonly fetchImpl?: MarketFetch
  readonly now?: () => number
  readonly lookup?: MarketLookup
}

/** Non-secret client status returned to the local renderer API. */
export interface ExternalMarketDescription {
  readonly configured: true
  readonly provider: 'external'
  readonly mode: ExternalMarketMode
  readonly hasUserId: false
  readonly source: string
}

export type MarketLookup = (hostname: string) => Promise<Array<{ address: string }>>

interface BoundedFetchOptions {
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly accept: string
  readonly method?: 'GET' | 'POST'
  readonly body?: string
  readonly publicOnly: boolean
  readonly lookup?: MarketLookup
}

async function fetchBounded(fetchImpl: MarketFetch, url: string, options: BoundedFetchOptions): Promise<Uint8Array> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('market request timed out')) }, options.timeoutMs)
  let current = url
  let redirects = 0
  try {
    for (;;) {
      current = validateExternalMarketUrl(current, 'market request URL', options.publicOnly)
      const parsed = new URL(current)
      const bareHostname = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname
      if (options.publicOnly && options.lookup !== undefined && isIP(bareHostname) === 0) {
        const addresses = await options.lookup(bareHostname)
        if (addresses.length === 0 || addresses.some(({ address }) => privateHost(isIP(address) === 6 ? `[${address}]` : address))) {
          throw new SkillHubError('INVALID_CONFIG', 'market request URL resolves to a private or local address')
        }
      }
      const response = await fetchImpl(current, {
        method: options.method ?? 'GET',
        headers: {
          Accept: options.accept,
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(options.body === undefined ? {} : { body: options.body }),
        redirect: 'manual',
        signal: controller.signal,
      })
      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location !== null) {
        try {
          await response.body?.cancel()
        } catch {
          // Redirect responses are discarded without reading upstream content.
        }
        if (redirects >= 3) throw new SkillHubError('UPSTREAM_REJECTED', 'The market returned too many redirects')
        current = new URL(location, current).href
        redirects += 1
        continue
      }
      if (!response.ok) {
        try {
          await response.body?.cancel()
        } catch {
          // Best effort only; upstream bodies are never surfaced.
        }
        if (response.status === 404) throw new SkillHubError('NOT_FOUND', 'The market resource was not found', { status: 404 })
        if (response.status === 409) throw new SkillHubError('INVALID_ARGUMENT', 'The market could not resolve this identity', { status: 409 })
        if (response.status === 429) throw new SkillHubError('RATE_LIMITED', 'The market rate limit was reached', { status: 429 })
        if (response.status >= 500) throw new SkillHubError('UPSTREAM_UNAVAILABLE', 'The market is temporarily unavailable', { status: response.status, retryable: true })
        throw new SkillHubError('UPSTREAM_REJECTED', `The market rejected the request (HTTP ${String(response.status)})`, { status: response.status })
      }
      return await readSkillHubResponse(response, options.maxBytes)
    }
  } catch (error) {
    if (error instanceof SkillHubError) throw error
    if (controller.signal.aborted) throw new SkillHubError('UPSTREAM_TIMEOUT', 'The market request timed out', { retryable: true })
    throw new SkillHubError('NETWORK_ERROR', 'The market could not be reached', { retryable: true })
  } finally {
    clearTimeout(timer)
  }
}

/** Extract the `<loc>` values of one sitemap document. */
function sitemapLocations(xml: string): string[] {
  const locations: string[] = []
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/gu)) {
    const value = match[1]?.trim()
    if (value !== undefined && value !== '') locations.push(value)
  }
  return locations
}

/**
 * Normalize one skills.sh skill page URL (`/owner/repo/skillId`).
 * @param value - absolute URL from the sitemap.
 * @returns the normalized entry, or undefined when the path is unusable.
 */
export function skillsShEntryFromUrl(value: string): ExternalSkillEntry | undefined {
  let path: string
  try {
    path = new URL(value).pathname
  } catch {
    return undefined
  }
  const segments = path.split('/').filter(segment => segment !== '')
  if (segments.length < 3) return undefined
  const [owner, repo, skillId] = segments as [string, string, string]
  if (safeSegment(owner, 'owner') === undefined || safeSegment(repo, 'repo') === undefined || safeSegment(skillId, 'skill') === undefined) {
    return undefined
  }
  const source: ExternalSkillSource = { kind: 'skills-sh', owner, repo, skillId }
  return Object.freeze({
    id: skillsShId(owner, repo, skillId),
    displayName: skillId,
    version: 'latest',
    publisher: `${owner}/${repo}`,
    tags: [],
    source,
  })
}

/**
 * Normalize one skills.sh search hit.
 * @param value - decoded search row.
 * @returns the normalized entry, or undefined when the row is unusable.
 */
export function skillsShEntryFromSearch(value: unknown): ExternalSkillEntry | undefined {
  if (!plainObject(value)) return undefined
  const source = text(value.source ?? value.id, 512)
  const skillId = text(value.skillId ?? value.name, 128)
  if (source === undefined || skillId === undefined) return undefined
  const parsed = parseRepository(source)
  if (parsed === undefined) return undefined
  if (safeSegment(skillId, 'skill') === undefined) return undefined
  const installs = positiveInteger(value.installs) ?? positiveInteger(value.downloads)
  const resolved: ExternalSkillSource = { kind: 'skills-sh', owner: parsed.owner, repo: parsed.repo, skillId }
  return Object.freeze({
    id: skillsShId(parsed.owner, parsed.repo, skillId),
    displayName: text(value.name, 256) ?? skillId,
    version: 'latest',
    publisher: source,
    tags: [],
    ...(installs === undefined ? {} : { downloads: installs }),
    source: resolved,
  })
}

function decodeJson(bytes: Uint8Array, label: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new SkillHubError('INVALID_RESPONSE', `${label} is not valid JSON`)
  }
}

/** Host-side public-market client (registry or static catalog). */
export class ExternalMarketClient {
  readonly #config: ResolvedExternalMarketConfig
  readonly #fetch: MarketFetch
  readonly #now: () => number
  readonly #lookup: MarketLookup | undefined
  /** Registry entries walked so far, in cursor order. */
  #registryEntries: ExternalSkillEntry[] = []
  /** Cursor that yields the page after {@link #registryEntries}. */
  #registryCursor: string | undefined
  #registryExhausted = false
  #registryAt = 0
  #catalogEntries: ExternalSkillEntry[] | undefined
  #catalogAt = 0
  /** skills.sh sitemap catalog, loaded on first browse. */
  #skillsShEntries: ExternalSkillEntry[] = []
  #skillsShAt = 0

  constructor(options: ExternalMarketClientOptions = {}) {
    this.#config = resolveExternalMarketConfig(options.config ?? {})
    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') throw new SkillHubError('INVALID_CONFIG', 'A fetch implementation is required')
    this.#fetch = fetchImpl
    this.#now = options.now ?? Date.now
    this.#lookup = options.lookup ?? (this.#config.publicOnly && options.fetchImpl === undefined
      ? async hostname => dnsLookup(hostname, { all: true, verbatim: true })
      : undefined)
  }

  /**
   * Return renderer-safe diagnostics; the public market never needs a token.
   * @returns status descriptor.
   */
  describe(): ExternalMarketDescription {
    return Object.freeze({
      configured: true,
      provider: 'external',
      mode: this.#config.mode,
      hasUserId: false,
      source: this.#config.mode === 'catalog' ? this.#config.catalogUrl : this.#config.baseUrl,
    })
  }

  #fetchBounded(url: string, options: Omit<BoundedFetchOptions, 'publicOnly' | 'lookup'>): Promise<Uint8Array> {
    return fetchBounded(this.#fetch, url, { ...options, publicOnly: this.#config.publicOnly, lookup: this.#lookup })
  }

  /** Invalidate only this client's catalog state, retaining no cross-source state. */
  clearCatalogCache(): void {
    this.#registryEntries = []
    this.#registryCursor = undefined
    this.#registryExhausted = false
    this.#registryAt = 0
    this.#catalogEntries = undefined
    this.#catalogAt = 0
    this.#skillsShEntries = []
    this.#skillsShAt = 0
  }

  #warm(): boolean {
    const at = this.#config.mode === 'registry'
      ? this.#registryAt
      : this.#config.mode === 'skills-sh'
        ? this.#skillsShAt
        : this.#catalogAt
    return at > 0 && this.#now() - at < this.#config.catalogCacheTtlMs
  }

  async #retry<T>(task: () => Promise<T>): Promise<T> {
    let lastError: SkillHubError | undefined
    for (let attempt = 1; attempt <= this.#config.maxAttempts; attempt += 1) {
      try {
        return await task()
      } catch (error) {
        const safe = error instanceof SkillHubError ? error : new SkillHubError('NETWORK_ERROR', 'The market could not be reached', { retryable: true })
        lastError = safe
        if (!safe.retryable || attempt >= this.#config.maxAttempts) throw safe
      }
    }
    throw lastError ?? new SkillHubError('NETWORK_ERROR', 'The market could not be reached')
  }

  /** Resolve one immutable archive for an entry, per source kind. */
  async #resolveArchive(entry: ExternalSkillEntry, version: string): Promise<Uint8Array> {
    const timeoutMs = EXTERNAL_ARCHIVE_TIMEOUT_MS
    const maxBytes = EXTERNAL_ARCHIVE_MAX_BYTES
    if (entry.source.kind === 'registry') {
      const query = new URLSearchParams({ owner: entry.source.owner, slug: entry.source.slug })
      if (version !== '' && version !== 'latest') query.set('version', version)
      return this.#fetchBounded(`${this.#config.baseUrl}${REGISTRY_DOWNLOAD_PATH}?${query.toString()}`, {
        timeoutMs,
        maxBytes,
        accept: 'application/zip',
      })
    }
    if (entry.source.kind === 'skills-sh') {
      // skills.sh indexes GitHub repositories; the skill payload is the
      // repository's own archive, so no proxy or token is involved.
      const url = `https://codeload.github.com/${encodeURIComponent(entry.source.owner)}/${encodeURIComponent(entry.source.repo)}/zip/HEAD`
      return this.#fetchBounded(url, { timeoutMs, maxBytes, accept: 'application/zip' })
    }
    if (entry.source.kind === 'github') {
      const url = `https://codeload.github.com/${encodeURIComponent(entry.source.owner)}/${encodeURIComponent(entry.source.repo)}/zip/HEAD`
      return this.#fetchBounded(url, { timeoutMs, maxBytes, accept: 'application/zip' })
    }
    if (entry.source.kind === 'archive') {
      return this.#fetchBounded(entry.source.url, {
        timeoutMs,
        maxBytes,
        accept: 'application/zip, application/gzip, application/octet-stream',
      })
    }
    const packageName = entry.source.package
    const metadataUrl = `${this.#config.npmRegistry}/${packageName.startsWith('@') ? packageName.replace('/', '%2f') : packageName}`
    const metadata = decodeJson(await this.#fetchBounded(metadataUrl, {
      timeoutMs,
      maxBytes,
      accept: 'application/json',
    }), 'The npm metadata for this skill')
    if (!plainObject(metadata) || !plainObject(metadata.versions)) {
      throw new SkillHubError('INVALID_RESPONSE', 'The npm metadata for this skill is incomplete')
    }
    const versions = metadata.versions
    const tags = plainObject(metadata['dist-tags']) ? metadata['dist-tags'] : undefined
    const pinned = version !== '' && version !== 'latest' && versions[version] !== undefined ? version : text(tags?.latest, 128)
    const manifest = pinned === undefined ? undefined : versions[pinned]
    const tarball = plainObject(manifest) && plainObject(manifest.dist) ? text(manifest.dist.tarball, 2048) : undefined
    if (tarball === undefined) throw new SkillHubError('NOT_FOUND', 'The npm package for this skill publishes no tarball')
    return this.#fetchBounded(tarball, {
      timeoutMs,
      maxBytes,
      accept: 'application/gzip, application/octet-stream',
    })
  }

  async #registryPage(cursor: string | undefined): Promise<{ items: ExternalSkillEntry[]; cursor: string | undefined }> {
    const query = new URLSearchParams({ limit: String(REGISTRY_PAGE_SIZE) })
    if (cursor !== undefined) query.set('cursor', cursor)
    const bytes = await this.#retry(async () => this.#fetchBounded(`${this.#config.baseUrl}${REGISTRY_CATALOG_PATH}?${query.toString()}`, {
      timeoutMs: this.#config.timeoutMs,
      maxBytes: EXTERNAL_CATALOG_MAX_BYTES,
      accept: 'application/json',
    }))
    const decoded = decodeJson(bytes, 'The market catalog')
    if (!plainObject(decoded) || !Array.isArray(decoded.items)) {
      throw new SkillHubError('INVALID_RESPONSE', 'The market catalog lists no skills')
    }
    const items = decoded.items.map(normalizeRegistryItem).filter((entry): entry is ExternalSkillEntry => entry !== undefined)
    return { items, cursor: text(decoded.nextCursor, 4096) }
  }

  /**
   * Walk registry pages until the requested window is covered.
   * @param needed - number of entries required to answer the request.
   */
  async #registryWindow(needed: number): Promise<ExternalSkillEntry[]> {
    const warm = this.#registryAt > 0 && this.#now() - this.#registryAt < this.#config.catalogCacheTtlMs
    if (!warm) {
      this.#registryEntries = []
      this.#registryCursor = undefined
      this.#registryExhausted = false
    }
    let pages = 0
    while (!this.#registryExhausted && this.#registryEntries.length < needed && pages < this.#config.maxPages) {
      const page = await this.#registryPage(this.#registryCursor)
      pages += 1
      this.#registryEntries.push(...page.items)
      this.#registryCursor = page.cursor
      if (page.cursor === undefined || page.items.length === 0) this.#registryExhausted = true
    }
    this.#registryAt = this.#now()
    return this.#registryEntries
  }

  /**
   * Load the skills.sh catalog from its published sitemap shards.
   *
   * skills.sh has no browse-everything JSON endpoint, but it publishes every
   * skill page in `sitemap-skills-N.xml`; that is the discovery surface the
   * site itself advertises in `robots.txt`.
   */
  async #skillsShCatalog(): Promise<ExternalSkillEntry[]> {
    const warm = this.#skillsShAt > 0 && this.#now() - this.#skillsShAt < this.#config.catalogCacheTtlMs
    if (warm && this.#skillsShEntries.length > 0) return this.#skillsShEntries
    const readXml = async (url: string): Promise<string> => {
      const bytes = await this.#fetchBounded(url, {
        timeoutMs: this.#config.timeoutMs,
        maxBytes: EXTERNAL_CATALOG_MAX_BYTES,
        accept: 'application/xml, text/xml',
      })
      return new TextDecoder('utf-8').decode(bytes)
    }
    const indexXml = await this.#retry(async () => readXml(`${this.#config.baseUrl}${SKILLS_SH_SITEMAP_PATH}`))
    const shards = sitemapLocations(indexXml).filter(url => url.includes('/sitemap-skills'))
    const entries: ExternalSkillEntry[] = []
    const seen = new Set<string>()
    for (const shard of shards) {
      if (entries.length >= SKILLS_SH_MAX_SKILLS) break
      const xml = await this.#retry(async () => readXml(shard))
      for (const location of sitemapLocations(xml)) {
        if (entries.length >= SKILLS_SH_MAX_SKILLS) break
        const entry = skillsShEntryFromUrl(location)
        if (entry === undefined || seen.has(entry.id)) continue
        seen.add(entry.id)
        entries.push(entry)
      }
    }
    if (entries.length === 0) throw new SkillHubError('INVALID_RESPONSE', 'The market catalog lists no skills')
    this.#skillsShEntries = entries
    this.#skillsShAt = this.#now()
    return entries
  }

  /** Keyword search against the skills.sh search endpoint. */
  async #skillsShSearch(keyword: string): Promise<ExternalSkillEntry[]> {
    const query = new URLSearchParams({ q: keyword })
    const bytes = await this.#retry(async () => this.#fetchBounded(`${this.#config.baseUrl}${SKILLS_SH_SEARCH_PATH}?${query.toString()}`, {
      timeoutMs: this.#config.timeoutMs,
      maxBytes: EXTERNAL_CATALOG_MAX_BYTES,
      accept: 'application/json',
    }))
    const decoded = decodeJson(bytes, 'The market search response')
    const rows = plainObject(decoded) && Array.isArray(decoded.skills)
      ? decoded.skills
      : plainObject(decoded) && Array.isArray(decoded.results)
        ? decoded.results
        : undefined
    if (rows === undefined) throw new SkillHubError('INVALID_RESPONSE', 'The market search returned no result list')
    return rows.map(skillsShEntryFromSearch).filter((entry): entry is ExternalSkillEntry => entry !== undefined)
  }

  async #catalog(): Promise<ExternalSkillEntry[]> {
    if (this.#catalogEntries !== undefined && this.#warm()) return this.#catalogEntries
    const bytes = await this.#retry(async () => this.#fetchBounded(this.#config.catalogUrl, {
      timeoutMs: this.#config.timeoutMs,
      maxBytes: EXTERNAL_CATALOG_MAX_BYTES,
      accept: 'application/json',
    }))
    const entries = normalizeCatalog(decodeJson(bytes, 'The market catalog'))
    this.#catalogEntries = entries
    this.#catalogAt = this.#now()
    return entries
  }

  async #registrySearch(keyword: string): Promise<ExternalSkillEntry[]> {
    const query = new URLSearchParams({ q: keyword, limit: String(REGISTRY_SEARCH_LIMIT) })
    const bytes = await this.#retry(async () => this.#fetchBounded(`${this.#config.baseUrl}${REGISTRY_SEARCH_PATH}?${query.toString()}`, {
      timeoutMs: this.#config.timeoutMs,
      maxBytes: EXTERNAL_CATALOG_MAX_BYTES,
      accept: 'application/json',
    }))
    const decoded = decodeJson(bytes, 'The market search response')
    const rows = plainObject(decoded) && Array.isArray(decoded.results)
      ? decoded.results
      : plainObject(decoded) && Array.isArray(decoded.items)
        ? decoded.items
        : undefined
    if (rows === undefined) throw new SkillHubError('INVALID_RESPONSE', 'The market search returned no result list')
    return rows.map(normalizeRegistryItem).filter((entry): entry is ExternalSkillEntry => entry !== undefined)
  }

  /**
   * Search the public market.
   * @param options - keyword and page controls.
   * @returns remote-record-compatible entries.
   */
  async searchSkills(options: SkillHubSearchOptions = {}): Promise<Record<string, unknown>[]> {
    const page = Number.isSafeInteger(options.page) && (options.page ?? 0) > 0 ? (options.page as number) : 1
    const pageSize = Number.isSafeInteger(options.pageSize) && (options.pageSize ?? 0) > 0 ? (options.pageSize as number) : 36
    const keyword = text(options.keyword ?? undefined, 512)
    let entries: ExternalSkillEntry[]
    if (this.#config.mode === 'catalog') {
      entries = pageEntries(await this.#catalog(), options)
    } else if (this.#config.mode === 'skills-sh') {
      // skills.sh serves keyword search but no browse-all JSON: browse walks
      // the published sitemap shards, search uses the search endpoint.
      entries = keyword !== undefined
        ? page === 1 ? pageEntries(await this.#skillsShSearch(keyword), { page: 1, pageSize }) : []
        : pageEntries(await this.#skillsShCatalog(), options)
    } else if (keyword !== undefined) {
      // Keyword queries use the registry search endpoint; paging past the
      // first page would need a cursor the local API cannot carry.
      entries = page === 1 ? pageEntries(await this.#registrySearch(keyword), { page: 1, pageSize }) : []
    } else {
      entries = pageEntries(await this.#registryWindow(page * pageSize), options)
    }
    return entries.map(toMarketRecord)
  }

  /**
   * Fetch one exact market record.
   * @param skillName - market identity.
   * @returns the remote record.
   */
  async getSkillDetail(skillName: string): Promise<Record<string, unknown>> {
    const id = validateSkillHubPathSegment(skillName, 'skill name')
    if (this.#config.mode === 'catalog') {
      const entry = (await this.#catalog()).find(candidate => candidate.id === id)
      if (entry === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
      return toMarketRecord(entry)
    }
    if (this.#config.mode === 'skills-sh') {
      const cached = this.#skillsShEntries.find(candidate => candidate.id === id)
      if (cached !== undefined) return toMarketRecord(cached)
      const split = splitSkillsShId(id)
      if (split === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
      return toMarketRecord(this.#skillsShEntryFromIdentity(id, split))
    }
    const split = splitRegistryId(id)
    if (split === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
    const bytes = await this.#retry(async () => this.#fetchBounded(
      `${this.#config.baseUrl}/api/v1/skills/${encodeURIComponent(split.slug)}?owner=${encodeURIComponent(split.owner)}`,
      { timeoutMs: this.#config.timeoutMs, maxBytes: EXTERNAL_CATALOG_MAX_BYTES, accept: 'application/json' },
    ))
    const decoded = decodeJson(bytes, 'The market detail response')
    const row = plainObject(decoded) && plainObject(decoded.skill)
      ? { ...decoded.skill, latestVersion: decoded.latestVersion, ownerHandle: split.owner }
      : decoded
    const entry = normalizeRegistryItem(row === undefined ? { ownerHandle: split.owner, slug: split.slug } : { ...row, ownerHandle: split.owner, slug: split.slug })
    if (entry === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
    return toMarketRecord(entry)
  }

  /**
   * Download one market skill and rebuild it as an installable ZIP.
   * @param skillName - market identity.
   * @param version - exact version, or `latest`.
   * @returns canonical ZIP bytes.
   */
  async downloadSkill(skillName: string, version: string): Promise<Uint8Array> {
    const id = validateSkillHubPathSegment(skillName, 'skill name')
    const requested = typeof version === 'string' && version !== '' ? version : 'latest'
    const entries = this.#config.mode === 'catalog'
      ? await this.#catalog()
      : this.#config.mode === 'skills-sh'
        ? this.#skillsShEntries
        : this.#registryEntries
    const entry = entries.find(candidate => candidate.id === id)
    const source: ExternalSkillEntry = entry ?? this.#entryFromIdentity(id)
    const archive = await this.#resolveArchive(source, requested)
    // skills.sh indexes whole repositories, so the skill directory is named
    // after its own skill id rather than after the composite market identity.
    const hint = source.source.kind === 'skills-sh' ? source.source.skillId : undefined
    return hint === undefined
      ? buildSkillArchive(archive, id)
      : buildSkillArchive(archive, id, { hint, requireIdentity: true })
  }

  #entryFromIdentity(id: string): ExternalSkillEntry {
    if (this.#config.mode === 'skills-sh') {
      const split = splitSkillsShId(id)
      if (split === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
      return this.#skillsShEntryFromIdentity(id, split)
    }
    if (this.#config.mode === 'catalog') {
      throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
    }
    const split = splitRegistryId(id)
    if (split === undefined) throw new SkillHubError('NOT_FOUND', 'The requested market skill was not found', { status: 404 })
    const source: ExternalSkillSource = { kind: 'registry', owner: split.owner, slug: split.slug }
    return Object.freeze({
      id,
      version: 'latest',
      tags: [],
        source,
    })
  }

  #skillsShEntryFromIdentity(id: string, split: { owner: string; repo: string; skillId: string }): ExternalSkillEntry {
    const source: ExternalSkillSource = { kind: 'skills-sh', owner: split.owner, repo: split.repo, skillId: split.skillId }
    return Object.freeze({
      id,
      displayName: split.skillId,
      version: 'latest',
      publisher: `${split.owner}/${split.repo}`,
      tags: [],
        source,
    })
  }
}

/**
 * Create one host-side public-market client.
 * @param options - trusted configuration and optional test collaborators.
 * @returns a configured public-market client.
 */
export function createExternalMarketClient(options: ExternalMarketClientOptions = {}): ExternalMarketClient {
  return new ExternalMarketClient(options)
}

export default createExternalMarketClient
