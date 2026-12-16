import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MarketSourceStore,
  normalizeBuiltInMarketSource,
  toMarketSourceSummary,
  validateMarketSourceDraft,
} from '../src/market-sources.js'

describe('market source persistence and validation', () => {
  let dir: string
  let filePath: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'market-sources-'))
    filePath = join(dir, 'market-sources.json')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function store(idFactory?: () => string): MarketSourceStore {
    return new MarketSourceStore({
      builtIn: normalizeBuiltInMarketSource(undefined, undefined, {}),
      filePath,
      ...(idFactory === undefined ? {} : { idFactory }),
    })
  }

  it('normalizes legacy public and Skill Hub config without exposing credentials', () => {
    const registry = normalizeBuiltInMarketSource({ mode: 'registry', baseUrl: 'https://legacy.test' }, undefined, {})
    expect(registry).toMatchObject({ id: 'skills-sh', kind: 'registry', location: 'https://legacy.test', builtIn: true })
    expect(registry.external).toMatchObject({ mode: 'registry', baseUrl: 'https://legacy.test' })

    const secret = 'legacy-host-token'
    const hub = normalizeBuiltInMarketSource(
      { provider: 'htsc' },
      { baseUrl: 'https://hub.test', apiToken: secret, userId: 'employee', environment: 'prd' },
      {},
      'host-config',
    )
    const summary = toMarketSourceSummary(hub, { status: 'configured' }, true, false)
    expect(summary).toMatchObject({ id: 'skills-sh', kind: 'htsc', location: 'https://hub.test', testMode: false })
    expect(JSON.stringify(summary)).not.toContain(secret)
  })

  it('persists custom sources and activation with restrictive file permissions', async () => {
    const first = store(() => 'custom-one')
    const source = await first.add({
      label: 'Company Hub',
      kind: 'htsc',
      location: 'https://hub.test',
      apiToken: 'host-only-token',
    })
    expect(source.id).toBe('custom-one')
    expect(JSON.stringify(toMarketSourceSummary(source))).not.toContain('host-only-token')
    await first.activate(source.id)

    const mode = (await stat(filePath)).mode & 0o777
    expect(mode).toBe(0o600)
    const persisted = await readFile(filePath, 'utf8')
    expect(persisted).toContain('host-only-token')

    const reloaded = store()
    const listed = await reloaded.list()
    expect(listed.activeSourceId).toBe('custom-one')
    expect(listed.items.map(item => item.id)).toEqual(['skills-sh', 'custom-one'])
    const deleted = await reloaded.delete('custom-one')
    expect(deleted.activeSourceId).toBe('skills-sh')
    expect(deleted.items.map(item => item.id)).toEqual(['skills-sh'])
  })

  it('does not inherit a deployment token for a user-selected Skill Hub', async () => {
    const previous = process.env.SKILLHUB_API_TOKEN
    process.env.SKILLHUB_API_TOKEN = 'deployment-secret'
    try {
      const source = await store(() => 'custom-hub').add({ label: 'hub', kind: 'htsc', location: 'https://hub.test' })
      expect(source.environment?.SKILLHUB_API_TOKEN).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.SKILLHUB_API_TOKEN
      else process.env.SKILLHUB_API_TOKEN = previous
    }
  })

  it('rejects unknown, duplicate and managed source ids', async () => {
    const duplicate = store(() => 'skills-sh')
    await expect(duplicate.add({ label: 'bad', kind: 'registry', location: 'https://bad.test' })).rejects.toMatchObject({
      code: 'DUPLICATE_MARKET_SOURCE',
    })
    await expect(duplicate.activate('missing')).rejects.toMatchObject({ code: 'UNKNOWN_MARKET_SOURCE' })
    await expect(duplicate.delete('skills-sh')).rejects.toMatchObject({ code: 'MANAGED_MARKET_SOURCE' })

    await writeFile(filePath, JSON.stringify({
      schemaVersion: 1,
      activeSourceId: 'skills-sh',
      sources: [
        { id: 'duplicate', label: 'one', kind: 'registry', location: 'https://one.test' },
        { id: 'duplicate', label: 'two', kind: 'registry', location: 'https://two.test' },
      ],
    }))
    await expect(store().list()).rejects.toMatchObject({ code: 'SOURCE_STORE_INVALID' })
  })

  it('rejects insecure, private and credential-bearing custom locations', () => {
    const locations = [
      'http://public.test',
      'https://127.0.0.1',
      'https://10.0.0.2',
      'https://169.254.169.254/latest',
      'https://[::1]',
      'https://user:secret@public.test',
      'file:///etc/passwd',
    ]
    for (const location of locations) {
      expect(() => validateMarketSourceDraft({ label: 'bad', kind: 'registry', location })).toThrowError(/HTTPS|credentials|public/iu)
    }
    expect(() => validateMarketSourceDraft({
      label: 'bad', kind: 'registry', location: 'https://public.test', apiToken: 'not-allowed',
    })).toThrowError(/only for Skill Hub/iu)
    expect(() => validateMarketSourceDraft({ label: 'bad', kind: 'htsc', location: 'https://127.0.0.1' })).toThrowError(/public HTTPS/iu)
    expect(validateMarketSourceDraft({ label: 'ok', kind: 'registry', location: 'https://public.test/' }).location).toBe('https://public.test')
  })
})
