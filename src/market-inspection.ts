/** Canonical archive reuse shared by market detail and installation. */

import { readSkillMeta, splitFrontmatter } from './frontmatter.js'
import { stripCommonPrefix } from './importer.js'
import { SkillHubError } from './skillhub.js'
import { zipToUploadFiles } from './zip.js'

const ARCHIVE_LIMITS = { maxEntries: 2000, maxFileBytes: 32 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 } as const
const MARKDOWN_CAP = 512 * 1024
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024

export interface MarketInspection {
  readonly markdown: string
  readonly body: string
  readonly frontmatter: Record<string, unknown>
  readonly files: Array<{ path: string; sizeBytes: number }>
  readonly license?: string
  readonly allowedTools?: string[]
  readonly repoUrl?: string
}

interface CacheEntry { readonly bytes: Uint8Array; expiresAt: number }

export interface MarketArchiveCacheOptions {
  readonly maxEntries?: number
  readonly maxTotalBytes?: number
  readonly ttlMs?: number
  readonly now?: () => number
}

export class MarketArchiveCache {
  readonly #maxEntries: number
  readonly #maxTotalBytes: number
  readonly #ttlMs: number
  readonly #now: () => number
  readonly #entries = new Map<string, CacheEntry>()
  readonly #pending = new Map<string, Promise<Uint8Array>>()
  #totalBytes = 0

  constructor(options: MarketArchiveCacheOptions = {}) {
    this.#maxEntries = options.maxEntries ?? 4
    this.#maxTotalBytes = options.maxTotalBytes ?? 128 * 1024 * 1024
    this.#ttlMs = options.ttlMs ?? 300000
    this.#now = options.now ?? Date.now
  }

  #remove(key: string): void {
    const entry = this.#entries.get(key)
    if (entry === undefined) return
    this.#entries.delete(key)
    this.#totalBytes -= entry.bytes.byteLength
  }

  #evict(): void {
    while (this.#entries.size > this.#maxEntries || this.#totalBytes > this.#maxTotalBytes) {
      const oldest = this.#entries.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.#remove(oldest)
    }
  }

  async get(sourceId: string, skillName: string, version: string, loader: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const key = JSON.stringify([sourceId, skillName, version])
    const cached = this.#entries.get(key)
    if (cached !== undefined) {
      if (cached.expiresAt > this.#now()) {
        this.#entries.delete(key)
        this.#entries.set(key, cached)
        return cached.bytes
      }
      this.#remove(key)
    }
    const running = this.#pending.get(key)
    if (running !== undefined) return running
    const promise = (async () => {
      const loaded = await loader()
      if (!(loaded instanceof Uint8Array) || loaded.byteLength < 4) {
        throw new SkillHubError('INVALID_RESPONSE', 'The market returned an invalid skill archive')
      }
      if (loaded.byteLength > MAX_ARCHIVE_BYTES) {
        throw new SkillHubError('RESPONSE_TOO_LARGE', 'The market archive exceeds the size limit')
      }
      const bytes = loaded.slice()
      this.#entries.set(key, { bytes, expiresAt: this.#now() + this.#ttlMs })
      this.#totalBytes += bytes.byteLength
      this.#evict()
      return bytes
    })()
    this.#pending.set(key, promise)
    try {
      return await promise
    } finally {
      this.#pending.delete(key)
    }
  }

  deleteSource(sourceId: string): void {
    const prefix = JSON.stringify([sourceId]).slice(0, -1)
    for (const key of this.#entries.keys()) {
      if (key.startsWith(prefix + ',')) this.#remove(key)
    }
  }
}

function safeScalar(value: unknown): string | number | boolean | null | undefined {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.slice(0, 64 * 1024)
  return undefined
}

function sensitiveKey(key: string): boolean {
  return /(?:token|secret|password|passwd|credential|authorization|cookie|api[-_]?key)/iu.test(key)
}

export function sanitizeInspectionFrontmatter(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [rawKey, rawValue] of Object.entries(value).slice(0, 100)) {
    const key = rawKey.slice(0, 128)
    if (key === '' || /[\u0000-\u001f\u007f]/u.test(key) || sensitiveKey(key)) continue
    if (Array.isArray(rawValue)) {
      result[key] = rawValue.slice(0, 100).map(safeScalar).filter(item => item !== undefined)
      continue
    }
    const scalar = safeScalar(rawValue)
    if (scalar !== undefined) result[key] = scalar
  }
  return result
}

function redactMarkdownCredentials(markdown: string): string {
  const lines = markdown.split('\n')
  if (lines[0]?.trim() !== '---') return markdown
  let close = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === '---') { close = index; break }
  }
  if (close === -1) return markdown
  for (let index = 1; index < close; index += 1) {
    const line = lines[index] ?? ''
    const match = /^(\s*)([A-Za-z][\w-]*)(\s*:\s*).*$/u.exec(line)
    if (match !== null && sensitiveKey(match[2] ?? '')) {
      lines[index] = `${match[1] ?? ''}${match[2] ?? ''}${match[3] ?? ': '}"[redacted]"`
    }
  }
  return lines.join('\n')
}

function markdownBody(markdown: string): string {
  const lines = markdown.split('\n')
  if (lines[0]?.trim() !== '---') return markdown
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === '---') return lines.slice(index + 1).join('\n')
  }
  return markdown
}

function stringList(value: unknown): string[] | undefined {
  const values = Array.isArray(value) ? value : [value]
  const result = values.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(item => item !== '').slice(0, 100)
  return result.length === 0 ? undefined : result
}

function safeRepoUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return undefined
    parsed.search = ''
    parsed.hash = ''
    return parsed.href
  } catch {
    return undefined
  }
}

export async function inspectMarketArchive(bytes: Uint8Array, skillName: string): Promise<MarketInspection> {
  let files
  try {
    files = stripCommonPrefix(await zipToUploadFiles(bytes, ARCHIVE_LIMITS))
  } catch {
    throw new SkillHubError('INVALID_RESPONSE', 'The market returned an invalid skill archive')
  }
  if (files.some(file => file.path.toLowerCase() === '.dsh-skillhub.json')) {
    throw new SkillHubError('INVALID_RESPONSE', 'The market archive contains a reserved source record')
  }
  const manifest = files.find(file => file.path === 'SKILL.md')
  if (manifest === undefined) throw new SkillHubError('INVALID_RESPONSE', 'The market archive has no root SKILL.md')
  const markdownBytes = Buffer.from(manifest.contentBase64, 'base64')
  if (markdownBytes.byteLength > MARKDOWN_CAP) {
    throw new SkillHubError('RESPONSE_TOO_LARGE', 'SKILL.md exceeds the 512 KiB inspection limit')
  }
  let markdown: string
  try {
    markdown = redactMarkdownCredentials(new TextDecoder('utf-8', { fatal: true }).decode(markdownBytes))
  } catch {
    throw new SkillHubError('INVALID_RESPONSE', 'SKILL.md is not valid UTF-8')
  }
  const meta = readSkillMeta(markdown)
  if (meta?.name !== skillName) throw new SkillHubError('INVALID_RESPONSE', 'Downloaded skill identity does not match the request')
  const split = splitFrontmatter(markdown)
  const frontmatter = sanitizeInspectionFrontmatter(split?.data ?? {
    ...(meta.name === undefined ? {} : { name: meta.name }),
    ...(meta.description === undefined ? {} : { description: meta.description }),
  })
  const license = typeof frontmatter.license === 'string' && frontmatter.license !== '' ? frontmatter.license : undefined
  const allowedTools = stringList(frontmatter['allowed-tools'] ?? frontmatter.allowedTools)
  const repoUrl = safeRepoUrl(frontmatter.repoUrl ?? frontmatter.repository)
  return {
    markdown,
    body: split?.body ?? markdownBody(markdown),
    frontmatter,
    files: files
      .map(file => ({ path: file.path, sizeBytes: Buffer.from(file.contentBase64, 'base64').byteLength }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    ...(license === undefined ? {} : { license }),
    ...(allowedTools === undefined ? {} : { allowedTools }),
    ...(repoUrl === undefined ? {} : { repoUrl }),
  }
}
