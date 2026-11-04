/**
 * Minimal, host-only client for an employee-scoped Skill Hub API.
 *
 * The renderer must never receive the bearer token. Callers pass trusted
 * configuration/environment values here and expose only the returned catalog
 * records or downloaded archive bytes through their own local API.
 */

/** Relative Skill Hub endpoint used for employee-scoped catalog queries. */
export const SKILLHUB_MARKET_PATH = '/api/v1/market/skills'
/** Relative Skill Hub endpoint used for immutable archive downloads. */
export const SKILLHUB_DOWNLOAD_PATH = '/api/v1/skills/download'
/** Default and maximum request timeout in milliseconds. */
export const SKILLHUB_TIMEOUT_MS = 10_000
/** Default and maximum attempt count for retryable catalog requests. */
export const SKILLHUB_MAX_ATTEMPTS = 3
/** Default and maximum response bytes accepted from Skill Hub. */
export const SKILLHUB_MAX_RESPONSE_BYTES = 64 * 1024 * 1024

const SAFE_PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_USER_ID = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/
const SAFE_TOKEN = /^[\x21-\x7e]{1,16384}$/
const SAFE_TEXT = /^[^\u0000-\u001f\u007f]*$/
const SUCCESS_CODES = new Set([0, 200, '0', '200'])
const ALLOWED_ENVIRONMENTS = new Set(['dev', 'sit', 'uat', 'prd'])

/** Stable error codes emitted by the Skill Hub client. */
export type SkillHubErrorCode =
  | 'ABORTED'
  | 'AUTH_FAILED'
  | 'BUSINESS_ERROR'
  | 'INSECURE_BASE_URL'
  | 'INVALID_ARGUMENT'
  | 'INVALID_CONFIG'
  | 'INVALID_RESPONSE'
  | 'INVALID_USER_ID'
  | 'NETWORK_ERROR'
  | 'NOT_CONFIGURED'
  | 'NOT_FOUND'
  | 'RATE_LIMITED'
  | 'RESPONSE_TOO_LARGE'
  | 'UPSTREAM_REJECTED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_UNAVAILABLE'

interface SkillHubErrorOptions {
  readonly status?: number
  readonly retryable?: boolean
}

/** A deliberately redacted error safe to surface through the local API. */
export class SkillHubError extends Error {
  /** Stable machine-readable reason safe to expose through the local API. */
  readonly code: SkillHubErrorCode
  /** Upstream HTTP status when one is relevant to the failure. */
  readonly status?: number
  /** Whether a caller may retry the request without changing its input. */
  readonly retryable: boolean

  constructor(code: SkillHubErrorCode, message: string, options: SkillHubErrorOptions = {}) {
    super(message)
    this.name = 'SkillHubError'
    this.code = code
    if (options.status !== undefined) this.status = options.status
    this.retryable = options.retryable === true
  }
}

type PlainObject = Record<string, unknown>
type SkillHubEnvironment = Record<string, string | undefined>

/** Trusted host configuration for the Skill Hub HTTP client. */
export interface SkillHubConfigInput {
  readonly [key: string]: unknown
  readonly baseUrl?: string
  readonly baseURL?: string
  readonly apiToken?: string
  readonly token?: string
  readonly userId?: string
  readonly environment?: string
  readonly allowInsecureUat?: boolean | string
  readonly timeoutMs?: number
  readonly maxAttempts?: number
  readonly maxResponseBytes?: number
  readonly backoffBaseMs?: number
}

/** Validated immutable configuration retained by one client. */
export interface ResolvedSkillHubConfig {
  readonly baseUrl: string
  readonly apiToken: string
  readonly userId?: string
  readonly userIdSource?: 'host-config' | 'environment'
  readonly environment?: string
  readonly timeoutMs: number
  readonly maxAttempts: number
  readonly maxResponseBytes: number
  readonly backoffBaseMs: number
}

function ownString(object: PlainObject, key: string): string | undefined {
  const value = object[key]
  return typeof value === 'string' ? value.trim() : undefined
}

function positiveInteger(value: unknown, fallback: number, maximum: number, label: string): number {
  const resolved = value ?? fallback
  if (typeof resolved !== 'number' || !Number.isSafeInteger(resolved) || resolved < 1 || resolved > maximum) {
    throw new SkillHubError('INVALID_CONFIG', `${label} must be a positive integer no greater than ${String(maximum)}`)
  }
  return resolved
}

function environmentBoolean(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value === 'boolean') return value
  return typeof value === 'string' && ['1', 'true', 'yes'].includes(value.trim().toLowerCase())
}

function normalizedBaseUrl(value: unknown, allowInsecureUat: boolean): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SkillHubError('NOT_CONFIGURED', 'Skill Hub base URL is not configured')
  }

  let parsed
  try {
    parsed = new URL(value.trim())
  } catch {
    throw new SkillHubError('INVALID_CONFIG', 'Skill Hub base URL is invalid')
  }

  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new SkillHubError('INVALID_CONFIG', 'Skill Hub base URL must not contain credentials, a query, or a fragment')
  }

  parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/'
  const normalized = parsed.href.replace(/\/$/, '')
  if (parsed.protocol === 'https:') return normalized
  // Plain HTTP is an explicit deployment opt-in (`allowInsecureUat`), never a
  // silent default: an edition that ships no Skill Hub has nothing to fall back
  // to, and an intranet host must be supplied by that deployment.
  if (parsed.protocol === 'http:' && allowInsecureUat) return normalized
  throw new SkillHubError('INSECURE_BASE_URL', 'Skill Hub base URL must use HTTPS')
}

function requiredToken(value: unknown): string {
  if (typeof value !== 'string' || !SAFE_TOKEN.test(value.trim())) {
    throw new SkillHubError('NOT_CONFIGURED', 'Skill Hub API token is not configured or is invalid')
  }
  return value.trim()
}

/**
 * Validate the employee identity placed in X-User-Id.
 * @param value - candidate employee identity.
 * @returns the trimmed valid identity.
 */
export function validateSkillHubUserId(value: unknown): string {
  if (typeof value !== 'string' || !SAFE_USER_ID.test(value.trim())) {
    throw new SkillHubError('INVALID_USER_ID', 'Skill Hub user ID is missing or invalid')
  }
  return value.trim()
}

/**
 * Validate a Skill Hub skill-name or version path segment.
 * @param value - candidate path-segment value.
 * @param label - field name used in a validation error.
 * @returns the valid path segment.
 */
export function validateSkillHubPathSegment(value: unknown, label = 'path segment'): string {
  if (typeof value !== 'string' || !SAFE_PATH_SEGMENT.test(value) || value === '.' || value === '..') {
    throw new SkillHubError('INVALID_ARGUMENT', `Skill Hub ${label} is invalid`)
  }
  return value
}

/**
 * Resolve immutable client settings. Explicit config wins over the supplied
 * environment; no secret is copied into the returned public descriptor.
 * @param config - trusted host configuration.
 * @param env - host environment used for unset configuration fields.
 * @returns validated immutable settings retained by one client.
 */
export function resolveSkillHubConfig(config: SkillHubConfigInput = {}, env: SkillHubEnvironment = process.env): ResolvedSkillHubConfig {
  const allowInsecureUat =
    config.allowInsecureUat !== undefined
      ? environmentBoolean(config.allowInsecureUat)
      : environmentBoolean(env.SKILLHUB_ALLOW_INSECURE_HTTP ?? env.SKILLHUB_ALLOW_INSECURE_UAT)
  const rawEnvironment = ownString(config, 'environment') ?? ownString(env, 'SKILLHUB_ENV') ?? ownString(env, 'AGENTOS_ENV')
  const environment = rawEnvironment?.toLowerCase() === 'test' ? 'uat' : rawEnvironment?.toLowerCase()
  if (environment !== undefined && !ALLOWED_ENVIRONMENTS.has(environment)) {
    throw new SkillHubError('INVALID_CONFIG', 'Skill Hub environment must be dev, sit, uat, or prd')
  }
  const baseUrl = normalizedBaseUrl(
    ownString(config, 'baseUrl') ?? ownString(config, 'baseURL') ?? ownString(env, 'SKILLHUB_BASE_URL'),
    allowInsecureUat && environment === 'uat',
  )
  const apiToken = requiredToken(ownString(config, 'apiToken') ?? ownString(config, 'token') ?? ownString(env, 'SKILLHUB_API_TOKEN'))
  const configuredUserId = ownString(config, 'userId')
  const environmentUserId = ownString(env, 'SKILLHUB_USER_ID') ?? ownString(env, 'EIP_USERNAME')
  const userId =
    configuredUserId !== undefined
      ? validateSkillHubUserId(configuredUserId)
      : environmentUserId !== undefined
        ? validateSkillHubUserId(environmentUserId)
        : undefined
  const userIdSource = configuredUserId !== undefined ? 'host-config' : environmentUserId !== undefined ? 'environment' : undefined
  return Object.freeze({
    baseUrl,
    apiToken,
    ...(userId === undefined ? {} : { userId }),
    ...(userIdSource === undefined ? {} : { userIdSource }),
    ...(environment === undefined ? {} : { environment }),
    timeoutMs: positiveInteger(config.timeoutMs, SKILLHUB_TIMEOUT_MS, SKILLHUB_TIMEOUT_MS, 'timeoutMs'),
    maxAttempts: positiveInteger(config.maxAttempts, SKILLHUB_MAX_ATTEMPTS, SKILLHUB_MAX_ATTEMPTS, 'maxAttempts'),
    maxResponseBytes: positiveInteger(
      config.maxResponseBytes,
      SKILLHUB_MAX_RESPONSE_BYTES,
      SKILLHUB_MAX_RESPONSE_BYTES,
      'maxResponseBytes',
    ),
    backoffBaseMs: positiveInteger(config.backoffBaseMs, 500, 10_000, 'backoffBaseMs'),
  })
}

function plainObject(value: unknown): value is PlainObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalText(value: unknown, label: string, maximum = 512): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || value.length > maximum || !SAFE_TEXT.test(value)) {
    throw new SkillHubError('INVALID_ARGUMENT', `Skill Hub ${label} is invalid`)
  }
  return value
}

/** Search controls accepted by the upstream market endpoint. */
export interface SkillHubSearchOptions {
  readonly page?: number
  readonly pageSize?: number
  readonly keyword?: string
  readonly category?: string
  readonly secondCategory?: string
  readonly sort?: string
  readonly order?: 'asc' | 'desc'
  readonly environment?: string
  readonly env?: string
  readonly signal?: AbortSignal
}

interface SkillHubSearchBody {
  readonly page: number
  readonly pageSize: number
  readonly keyword?: string
  readonly category?: string
  readonly secondCategory?: string
  readonly sort: string
  readonly order: 'asc' | 'desc'
  readonly env?: string
}

function searchBody(input: SkillHubSearchOptions, defaultEnvironment?: string): SkillHubSearchBody {
  if (!plainObject(input)) throw new SkillHubError('INVALID_ARGUMENT', 'Skill Hub search options must be an object')
  const page = positiveInteger(input.page, 1, 1_000_000, 'page')
  const pageSize = positiveInteger(input.pageSize, 36, 200, 'pageSize')
  const keyword = optionalText(input.keyword, 'keyword')
  const category = optionalText(input.category, 'category')
  const secondCategory = optionalText(input.secondCategory, 'secondCategory')
  const sort = optionalText(input.sort, 'sort', 64) ?? 'downloadCount'
  const order = input.order ?? 'desc'
  if (order !== 'asc' && order !== 'desc') {
    throw new SkillHubError('INVALID_ARGUMENT', 'Skill Hub order must be asc or desc')
  }
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(sort)) {
    throw new SkillHubError('INVALID_ARGUMENT', 'Skill Hub sort field is invalid')
  }
  const environment = optionalText(input.environment ?? input.env ?? defaultEnvironment, 'environment', 16)
  if (environment !== undefined && !ALLOWED_ENVIRONMENTS.has(environment)) {
    throw new SkillHubError('INVALID_ARGUMENT', 'Skill Hub environment must be dev, sit, uat, or prd')
  }
  return {
    page,
    pageSize,
    ...(keyword === undefined ? {} : { keyword }),
    ...(category === undefined ? {} : { category }),
    ...(secondCategory === undefined ? {} : { secondCategory }),
    sort,
    order,
    ...(environment === undefined ? {} : { env: environment }),
  }
}

function requestHeaders(token: string, userId: string | undefined, accept: string): Record<string, string> {
  return {
    Accept: accept,
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'X-User-Id': validateSkillHubUserId(userId),
  }
}

function endpoint(baseUrl: string, path: string): string {
  // Paths passed here are constants plus validated/encoded segments. String
  // concatenation intentionally retains the service prefix in baseUrl.
  return `${baseUrl}${path}`
}

function httpError(status: number): SkillHubError {
  if (status === 401 || status === 403) {
    return new SkillHubError('AUTH_FAILED', 'Skill Hub authentication or authorization failed', { status })
  }
  if (status === 408) {
    return new SkillHubError('UPSTREAM_TIMEOUT', 'Skill Hub request timed out', { status })
  }
  if (status === 429) {
    return new SkillHubError('RATE_LIMITED', 'Skill Hub rate limit was reached', { status })
  }
  if (status >= 500) {
    return new SkillHubError('UPSTREAM_UNAVAILABLE', 'Skill Hub is temporarily unavailable', { status, retryable: true })
  }
  if (status === 404) {
    return new SkillHubError('NOT_FOUND', 'The requested Skill Hub resource was not found', { status })
  }
  return new SkillHubError('UPSTREAM_REJECTED', `Skill Hub rejected the request (HTTP ${String(status)})`, { status })
}

function contentLength(response: Response): number | undefined {
  const raw = response.headers.get('content-length')
  if (raw === null || raw === '') return undefined
  if (!/^\d+$/.test(raw)) throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid Content-Length header')
  const value = Number(raw)
  if (!Number.isSafeInteger(value)) throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid Content-Length header')
  return value
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // Best effort only. Never inspect or surface an upstream error body.
  }
}

/**
 * Read a web response incrementally without allowing an oversized allocation.
 * @param response - successful upstream response.
 * @param maxBytes - maximum bytes accepted from headers and the body stream.
 * @returns the complete bounded response bytes.
 */
export async function readSkillHubResponse(response: Response, maxBytes = SKILLHUB_MAX_RESPONSE_BYTES): Promise<Uint8Array> {
  const advertised = contentLength(response)
  if (advertised !== undefined && advertised > maxBytes) {
    await discardBody(response)
    throw new SkillHubError('RESPONSE_TOO_LARGE', 'Skill Hub response exceeds the 64 MB limit')
  }

  const chunks: Uint8Array[] = []
  let total = 0
  const append = async (raw: ArrayBuffer | Uint8Array): Promise<void> => {
    const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
    total += chunk.byteLength
    if (total > maxBytes) {
      await discardBody(response)
      throw new SkillHubError('RESPONSE_TOO_LARGE', 'Skill Hub response exceeds the 64 MB limit')
    }
    chunks.push(chunk)
  }

  if (response.body !== null) {
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        await append(value)
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    await append(await response.arrayBuffer())
  }

  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function unwrapSkillHubData(value: unknown): unknown {
  if (!plainObject(value)) {
    throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid business envelope')
  }
  const businessCode = value.code
  const codeIsSuccess = (typeof businessCode === 'string' || typeof businessCode === 'number') && SUCCESS_CODES.has(businessCode)
  if (value.success !== true || !codeIsSuccess) {
    const codeText = typeof businessCode === 'string' || typeof businessCode === 'number' ? String(businessCode) : ''
    if (codeText === '401' || codeText === '403') {
      throw new SkillHubError('AUTH_FAILED', 'Skill Hub authentication or authorization failed', { status: Number(codeText) })
    }
    throw new SkillHubError('BUSINESS_ERROR', 'Skill Hub reported a business error')
  }
  return value.data
}

/**
 * Validate and unwrap Skill Hub's list `{code, success, data}` envelope.
 * @param value - decoded upstream JSON value.
 * @returns validated catalog records.
 */
export function unwrapSkillHubEnvelope(value: unknown): PlainObject[] {
  const data = unwrapSkillHubData(value)
  if (!Array.isArray(data)) {
    throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid skill list')
  }
  const records: PlainObject[] = []
  for (const item of data) {
    if (!plainObject(item)) throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid skill list')
    records.push(item)
  }
  return records
}

/**
 * Validate and unwrap Skill Hub's exact-detail response.
 * @param value - decoded upstream JSON value.
 * @returns the validated skill detail record.
 */
export function unwrapSkillHubDetailEnvelope(value: unknown): PlainObject {
  const data = unwrapSkillHubData(value)
  if (!plainObject(data)) {
    throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned an invalid skill detail')
  }
  return data
}

function decodeJson(bytes: Uint8Array): unknown {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned invalid UTF-8')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new SkillHubError('INVALID_RESPONSE', 'Skill Hub returned invalid JSON')
  }
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

async function withTimeout<T>(
  timeoutMs: number,
  externalSignal: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (isAborted(externalSignal)) {
    throw new SkillHubError('ABORTED', 'Skill Hub request was cancelled')
  }
  const controller = new AbortController()
  const timeoutReason = new Error('Skill Hub request timed out')
  const abortFromCaller = () => {
    controller.abort(externalSignal?.reason)
  }
  externalSignal?.addEventListener('abort', abortFromCaller, { once: true })
  const timer = setTimeout(() => {
    controller.abort(timeoutReason)
  }, timeoutMs)
  let rejectAbort: ((reason?: unknown) => void) | undefined
  const abortError = (): Error =>
    controller.signal.reason instanceof Error ? controller.signal.reason : new Error('Skill Hub request aborted')
  const onAbort = () => rejectAbort?.(abortError())
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject
    if (controller.signal.aborted) reject(abortError())
    else controller.signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([task(controller.signal), aborted])
  } catch (error) {
    if (error instanceof SkillHubError) throw error
    const timedOut = controller.signal.reason === timeoutReason
    if (isAborted(externalSignal) && !timedOut) {
      throw new SkillHubError('ABORTED', 'Skill Hub request was cancelled')
    }
    if (timedOut) {
      throw new SkillHubError('UPSTREAM_TIMEOUT', 'Skill Hub request timed out', { retryable: true })
    }
    throw new SkillHubError('NETWORK_ERROR', 'Skill Hub could not be reached', { retryable: true })
  } finally {
    clearTimeout(timer)
    controller.signal.removeEventListener('abort', onAbort)
    externalSignal?.removeEventListener('abort', abortFromCaller)
  }
}

async function defaultSleep(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) throw new SkillHubError('ABORTED', 'Skill Hub request was cancelled')
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const timer = setTimeout(finish, delayMs)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new SkillHubError('ABORTED', 'Skill Hub request was cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

type SkillHubFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
type SkillHubSleep = (delayMs: number, signal?: AbortSignal) => Promise<void>

/** Constructor collaborators; transport and sleep are injectable for deterministic tests. */
export interface SkillHubClientOptions {
  readonly config?: SkillHubConfigInput
  readonly env?: SkillHubEnvironment
  readonly fetchImpl?: SkillHubFetch
  readonly sleep?: SkillHubSleep
}

/** Per-request cancellation. */
export interface SkillHubRequestOptions {
  readonly signal?: AbortSignal
}

/** Non-secret client status returned to the local renderer API. */
export interface SkillHubDescription {
  readonly configured: true
  /** Backing market provider; omitted by Skill Hub clients for compatibility. */
  readonly provider?: 'htsc' | 'external'
  readonly hasUserId: boolean
  readonly userIdSource?: 'host-config' | 'environment'
  readonly environment?: string
}

interface InternalRequestOptions<T> {
  readonly attempts: number
  readonly signal: AbortSignal | undefined
  readonly read: (response: Response) => Promise<T> | T
}

/** Direct download arguments accepted in addition to the positional form. */
export interface SkillHubDownloadOptions extends SkillHubRequestOptions {
  readonly skillName: string
  readonly version: string
}

/** Host-side Skill Hub HTTP client. */
export class SkillHubClient {
  readonly #baseUrl: string
  readonly #token: string
  readonly #userId: string | undefined
  readonly #environment: string | undefined
  readonly #userIdSource: 'host-config' | 'environment' | undefined
  readonly #timeoutMs: number
  readonly #maxAttempts: number
  readonly #maxResponseBytes: number
  readonly #backoffBaseMs: number
  readonly #fetch: SkillHubFetch
  readonly #sleep: SkillHubSleep

  constructor(options: SkillHubClientOptions = {}) {
    const config = resolveSkillHubConfig(options.config ?? {}, options.env ?? process.env)
    const fetchImpl = options.fetchImpl ?? globalThis.fetch
    if (typeof fetchImpl !== 'function') throw new SkillHubError('INVALID_CONFIG', 'A fetch implementation is required')
    if (options.sleep !== undefined && typeof options.sleep !== 'function') {
      throw new SkillHubError('INVALID_CONFIG', 'sleep must be a function')
    }
    this.#baseUrl = config.baseUrl
    this.#token = config.apiToken
    this.#userId = config.userId
    this.#environment = config.environment
    this.#userIdSource = config.userIdSource
    this.#timeoutMs = config.timeoutMs
    this.#maxAttempts = config.maxAttempts
    this.#maxResponseBytes = config.maxResponseBytes
    this.#backoffBaseMs = config.backoffBaseMs
    this.#fetch = fetchImpl
    this.#sleep = options.sleep ?? defaultSleep
  }

  /**
   * Return non-secret diagnostics suitable for a local status response.
   * @returns renderer-safe client status.
   */
  describe(): SkillHubDescription {
    return Object.freeze({
      configured: true,
      provider: 'htsc',
      hasUserId: this.#userId !== undefined,
      ...(this.#userIdSource === undefined ? {} : { userIdSource: this.#userIdSource }),
      ...(this.#environment === undefined ? {} : { environment: this.#environment }),
    })
  }

  async #request<T>(path: string, init: RequestInit, { attempts, signal, read }: InternalRequestOptions<T>): Promise<T> {
    let lastError: SkillHubError | undefined
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await withTimeout(this.#timeoutMs, signal, async (requestSignal) => {
          const response = await this.#fetch(endpoint(this.#baseUrl, path), {
            ...init,
            redirect: 'error',
            signal: requestSignal,
          })
          if (!response.ok) {
            const error = httpError(response.status)
            await discardBody(response)
            throw error
          }
          return read(response)
        })
      } catch (error) {
        const safe =
          error instanceof SkillHubError ? error : new SkillHubError('NETWORK_ERROR', 'Skill Hub could not be reached', { retryable: true })
        lastError = safe
        if (!safe.retryable || attempt >= attempts || signal?.aborted === true) throw safe
        await this.#sleep(this.#backoffBaseMs * 2 ** (attempt - 1), signal)
      }
    }
    throw lastError ?? new SkillHubError('NETWORK_ERROR', 'Skill Hub could not be reached')
  }

  /**
   * Query only the skills Skill Hub authorizes for this employee identity.
   * @param options - catalog filters and pagination controls.
   * @param request - per-request cancellation controls.
   * @returns authorized catalog records.
   */
  async searchSkills(options: SkillHubSearchOptions = {}, request: SkillHubRequestOptions = {}): Promise<PlainObject[]> {
    const body = searchBody(options, this.#environment)
    const headers = requestHeaders(this.#token, this.#userId, 'application/json')
    return this.#request(
      SKILLHUB_MARKET_PATH,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      {
        attempts: this.#maxAttempts,
        signal: request.signal ?? options.signal,
        read: async response => unwrapSkillHubEnvelope(decodeJson(await readSkillHubResponse(response, this.#maxResponseBytes))),
      },
    )
  }

  /**
   * Fetch one exact, employee-scoped Skill record for authorization checks.
   * @param skillName - exact Skill Hub record name.
   * @param request - per-request cancellation controls.
   * @returns the authorized detail record.
   */
  async getSkillDetail(skillName: string, request: SkillHubRequestOptions = {}): Promise<PlainObject> {
    const resolvedName = validateSkillHubPathSegment(skillName, 'skill name')
    const headers = requestHeaders(this.#token, this.#userId, 'application/json')
    delete headers['Content-Type']
    const path = `${SKILLHUB_MARKET_PATH}/${encodeURIComponent(resolvedName)}`
    return this.#request(
      path,
      {
        method: 'GET',
        headers,
      },
      {
        attempts: this.#maxAttempts,
        signal: request.signal,
        read: async response => unwrapSkillHubDetailEnvelope(decodeJson(await readSkillHubResponse(response, this.#maxResponseBytes))),
      },
    )
  }

  /**
   * Download one immutable skill version as bounded ZIP bytes; never retries.
   * @param skillOrOptions - skill name or complete download arguments.
   * @param version - exact version used with the positional skill-name form.
   * @param request - per-request cancellation controls for the positional form.
   * @returns bounded archive bytes.
   */
  async downloadSkill(
    skillOrOptions: string | SkillHubDownloadOptions,
    version?: string,
    request: SkillHubRequestOptions = {},
  ): Promise<Uint8Array> {
    const options: SkillHubDownloadOptions =
      typeof skillOrOptions === 'string'
        ? { skillName: skillOrOptions, version: validateSkillHubPathSegment(version, 'version'), ...request }
        : skillOrOptions
    const skillName = validateSkillHubPathSegment(options.skillName, 'skill name')
    const resolvedVersion = validateSkillHubPathSegment(options.version, 'version')
    const headers = requestHeaders(this.#token, this.#userId, 'application/zip')
    delete headers['Content-Type']
    const path = `${SKILLHUB_DOWNLOAD_PATH}/${encodeURIComponent(skillName)}/${encodeURIComponent(resolvedVersion)}`
    return this.#request(
      path,
      {
        method: 'POST',
        headers,
      },
      {
        attempts: 1,
        signal: options.signal,
        read: response => readSkillHubResponse(response, this.#maxResponseBytes),
      },
    )
  }
}

/**
 * Create one host-side Skill Hub client.
 * @param options - trusted configuration and optional test collaborators.
 * @returns a configured Skill Hub client.
 */
export function createSkillHubClient(options: SkillHubClientOptions = {}): SkillHubClient {
  return new SkillHubClient(options)
}

export default createSkillHubClient
