/** Host entry for the Skill Station management and Skill Hub surfaces. */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { makeApiHandler } from './api.ts'

/** Stable Loader name retained for existing Desktop profiles and upgrades. */
export const name = 'dsh-skill-station'

/** Host service required before the local HTTP API is mounted. */
export const inject = ['webServer']

/** Runtime-validated Skill Station configuration. */
export interface Config {
  /** Maximum bytes accepted by one local upload request. */
  readonly maxBodyBytes?: number
  /** External skill-library locations exposed as read-only import sources. */
  readonly sources?: Array<{
    /** Stable source identifier used by API requests and saved selections. */
    id: string
    /** User-visible source name. */
    label: string
    /** User-home-relative or absolute directories scanned for skills. */
    userDirs: string[]
    /** Workspace-relative directories scanned for skills. */
    projectDirs: string[]
  }>
  /**
   * Skill market wiring. The default public market needs no credentials; set
   * `provider: 'htsc'` to run the station against an employee-scoped Skill Hub.
   */
  readonly market?: {
    /** Active provider; `external` (default) or `htsc`. */
    provider?: 'external' | 'htsc'
    /** Public market flavor: `skills-sh` (default), `registry` or `catalog`. */
    mode?: 'skills-sh' | 'registry' | 'catalog'
    /** Public registry root. */
    baseUrl?: string
    /** Static catalog document URL, used when `mode` is `catalog`. */
    catalogUrl?: string
    /** npm registry used to resolve package entries. */
    npmRegistry?: string
    /** Per-attempt catalog timeout in milliseconds. */
    timeoutMs?: number
    /** Catalog retry attempts. */
    maxAttempts?: number
    /** Catalog cache lifetime in milliseconds. */
    catalogCacheTtlMs?: number
  }
  /** Optional connection and request policy for the employee-scoped Skill Hub market. */
  readonly skillHub?: {
    /** Skill Hub service root; preferred spelling. */
    baseUrl?: string
    /** Legacy spelling of the Skill Hub service root. */
    baseURL?: string
    /** Bearer token used for Skill Hub requests; preferred spelling. */
    apiToken?: string
    /** Legacy spelling of the Skill Hub bearer token. */
    token?: string
    /** Employee identity sent to Skill Hub when automatic derivation is unsuitable. */
    userId?: string
    /** Deployment environment included in market search requests. */
    environment?: string
    /** Whether plain HTTP is allowed for the built-in UAT endpoint. */
    allowInsecureUat?: boolean | string
    /** Per-attempt Skill Hub request timeout in milliseconds. */
    timeoutMs?: number
    /** Maximum attempts for retryable Skill Hub catalog requests. */
    maxAttempts?: number
    /** Maximum response bytes read from Skill Hub. */
    maxResponseBytes?: number
    /** Initial retry delay in milliseconds before exponential backoff. */
    backoffBaseMs?: number
  }
}

/** Loader configuration schema. */
export const Config: z<Config> = z.object({
  maxBodyBytes: z.number().step(1).min(1),
  sources: z.array(z.object({
    id: z.string().required(),
    label: z.string().required(),
    userDirs: z.array(z.string()).required(),
    projectDirs: z.array(z.string()).required(),
  })),
  market: z.object({
    provider: z.union([z.const('external'), z.const('htsc')]),
    mode: z.union([z.const('skills-sh'), z.const('registry'), z.const('catalog')]),
    baseUrl: z.string(),
    catalogUrl: z.string(),
    npmRegistry: z.string(),
    timeoutMs: z.number().step(1).min(1),
    maxAttempts: z.number().step(1).min(1),
    catalogCacheTtlMs: z.number().step(1).min(1),
    maxPages: z.number().step(1).min(1),
  }),
  skillHub: z.object({
    baseUrl: z.string(),
    baseURL: z.string(),
    apiToken: z.string().role('secret'),
    token: z.string().role('secret'),
    userId: z.string(),
    environment: z.string(),
    allowInsecureUat: z.union([z.boolean(), z.string()]),
    timeoutMs: z.number().step(1).min(1),
    maxAttempts: z.number().step(1).min(1),
    maxResponseBytes: z.number().step(1).min(1),
    backoffBaseMs: z.number().step(1).min(1),
  }),
})

/**
 * Mount the local Skill Station API.
 * @param ctx - Cordis context that owns the route registration.
 * @param config - Loader configuration validated by {@link Config}.
 */
export function apply(ctx: Context, config: Config = {}): void {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/skill-station/api',
    handler: makeApiHandler(ctx, config),
  }), 'dsh-skill-station: api route')
}
