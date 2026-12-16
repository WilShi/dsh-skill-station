import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ZipFile } from 'yazl'
import { makeApiHandler } from '../src/api.js'
import { inspectMarketArchive } from '../src/market-inspection.js'
import { SkillHubError, type SkillHubSearchOptions } from '../src/skillhub.js'
import type { MarketSource } from '../src/market-sources.js'

function zipOf(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new ZipFile()
  for (const [path, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), path)
  zip.end()
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
  })
}

async function callApi(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method,
    url: path,
    headers: {
      host: 'localhost',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
  }) as IncomingMessage
  let status = 0
  let payload = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(value?: string) { payload = value ?? ''; return this },
  } as unknown as ServerResponse
  await handler(req, res)
  return { status, body: payload === '' ? {} : JSON.parse(payload) }
}

class FakeMarketClient {
  readonly source: MarketSource
  readonly archive: Uint8Array
  searches = 0
  downloads = 0
  invalidations = 0

  constructor(source: MarketSource, archive: Uint8Array) {
    this.source = source
    this.archive = archive
  }

  describe() {
    return {
      configured: true as const,
      provider: this.source.kind === 'htsc' ? 'htsc' as const : 'external' as const,
      hasUserId: true,
      environment: 'prd',
    }
  }

  clearCatalogCache(): void { this.invalidations += 1 }

  async searchSkills(_options: SkillHubSearchOptions = {}): Promise<Record<string, unknown>[]> {
    this.searches += 1
    if (this.source.label === 'broken') {
      throw new SkillHubError('UPSTREAM_REJECTED', 'upstream body leaked-token must not escape')
    }
    return [{
      skillName: 'same-skill',
      ownerName: this.source.id,
      latestVersion: '1.0.0',
      version: '1.0.0',
      versions: [{ version: '1.0.0' }],
      type: 1,
      permission: { role: 'user' },
      apiToken: 'upstream-token-must-not-escape',
    }]
  }

  async getSkillDetail(skillName: string): Promise<Record<string, unknown>> {
    return {
      skillName,
      ownerName: this.source.id,
      latestVersion: '1.0.0',
      version: '1.0.0',
      versions: [{ version: '1.0.0' }],
      type: 1,
      permission: { role: 'user' },
      apiToken: 'upstream-token-must-not-escape',
    }
  }

  async downloadSkill(_skillName: string, _version: string): Promise<Uint8Array> {
    this.downloads += 1
    return this.archive
  }
}

describe('market v2 Host API', () => {
  let home: string
  let previousHome: string | undefined
  let archive: Uint8Array
  let clients: Map<string, FakeMarketClient>
  let handler: ReturnType<typeof makeApiHandler>

  const makeHandler = (): ReturnType<typeof makeApiHandler> => makeApiHandler(
    { get: () => undefined },
    {},
    {
      marketClientFactory(source) {
        const client = new FakeMarketClient(source, archive)
        clients.set(source.id, client)
        return client
      },
      now: () => 1_000,
    },
  )

  const addSource = async (label: string, location = 'https://' + label + '.test'): Promise<string> => {
    const response = await callApi(handler, 'POST', '/market/sources', { label, kind: 'registry', location })
    expect(response.status).toBe(200)
    return response.body.source.id as string
  }

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'station-market-api-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    archive = await zipOf({
      'SKILL.md': [
        '---',
        'name: same-skill',
        'description: Shared name',
        'license: MIT',
        'allowed-tools: [Read, Write]',
        'apiToken: frontmatter-token-must-not-escape',
        'nested: { omitted: true }',
        '---',
        '',
        '# Instructions',
        '',
      ].join('\n'),
      'docs/reference.md': 'reference',
    })
    clients = new Map()
    handler = makeHandler()
  })

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  it('keeps legacy source-free calls on the built-in source', async () => {
    const status = await callApi(handler, 'GET', '/market/status')
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ sourceId: 'skills-sh', sourceKind: 'skills-sh', configured: true })
    const skills = await callApi(handler, 'GET', '/market/skills?page=1&pageSize=12')
    expect(skills.status).toBe(200)
    expect(skills.body.sourceId).toBe('skills-sh')
    expect(skills.body.items[0].skillName).toBe('same-skill')
    expect(JSON.stringify(skills.body)).not.toContain('upstream-token-must-not-escape')
  })

  it('persists activation, tests real catalogs, and falls back after deletion', async () => {
    const id = await addSource('one')
    const activated = await callApi(handler, 'POST', '/market/sources/activate', { sourceId: id })
    expect(activated.body.activeSourceId).toBe(id)
    handler = makeHandler()
    const listed = await callApi(handler, 'GET', '/market/sources')
    expect(listed.body.activeSourceId).toBe(id)
    expect(listed.body.items).toHaveLength(2)
    const tested = await callApi(handler, 'POST', '/market/sources/test', { sourceId: id })
    expect(tested.status).toBe(200)
    expect(tested.body.capabilities).toEqual(['browse', 'search', 'detail', 'download'])
    expect(clients.get(id)?.searches).toBe(1)
    expect(clients.get(id)?.invalidations).toBe(1)
    const deleted = await callApi(handler, 'POST', '/market/sources/delete', { sourceId: id })
    expect(deleted.body.activeSourceId).toBe('skills-sh')
    expect(deleted.body.items.map((item: { id: string }) => item.id)).toEqual(['skills-sh'])
    expect((await callApi(handler, 'POST', '/market/sources/delete', { sourceId: id })).status).toBe(404)
    expect((await callApi(handler, 'POST', '/market/sources/delete', { sourceId: 'skills-sh' })).status).toBe(403)
  })

  it('never returns a saved Skill Hub token to the renderer', async () => {
    const added = await callApi(handler, 'POST', '/market/sources', {
      label: 'secret-hub',
      kind: 'htsc',
      location: 'https://hub.test',
      apiToken: 'renderer-secret-token',
    })
    expect(added.status).toBe(200)
    expect(JSON.stringify(added.body)).not.toContain('renderer-secret-token')
    const listed = await callApi(handler, 'GET', '/market/sources')
    expect(JSON.stringify(listed.body)).not.toContain('renderer-secret-token')
    const status = await callApi(handler, 'GET', '/market/status?sourceId=' + added.body.source.id)
    expect(JSON.stringify(status.body)).not.toContain('renderer-secret-token')
  })

  it('rejects unknown and duplicate source ids and sanitizes failed tests', async () => {
    expect((await callApi(handler, 'GET', '/market/skills?sourceId=missing')).status).toBe(404)
    expect((await callApi(handler, 'GET', '/market/skills?sourceId=skills-sh&sourceId=other')).status).toBe(400)
    expect((await callApi(handler, 'POST', '/market/install', { skillName: 'same-skill', version: '1.0.0' })).status).toBe(400)
    const failed = await callApi(handler, 'POST', '/market/sources/test', {
      source: { label: 'broken', kind: 'registry', location: 'https://broken.test', apiToken: 'not-allowed-here' },
    })
    expect(failed.status).toBe(400)
    const upstream = await callApi(handler, 'POST', '/market/sources/test', {
      source: { label: 'broken', kind: 'registry', location: 'https://broken.test' },
    })
    expect(upstream.status).toBe(502)
    expect(upstream.body.ok).toBe(false)
    expect(JSON.stringify(upstream.body)).not.toContain('leaked-token')
  })

  it('routes equal names by source and isolates catalog and archive caches', async () => {
    const one = await addSource('one')
    const two = await addSource('two')
    const first = await callApi(handler, 'GET', '/market/skills?sourceId=' + one)
    const second = await callApi(handler, 'GET', '/market/skills?sourceId=' + two)
    expect(first.body.items[0].ownerName).toBe(one)
    expect(second.body.items[0].ownerName).toBe(two)
    await callApi(handler, 'GET', '/market/skills?sourceId=' + one + '&forceRefresh=1')
    expect(clients.get(one)?.invalidations).toBe(1)
    expect(clients.get(two)?.invalidations).toBe(0)
    expect(clients.get(one)?.searches).toBe(2)
    expect(clients.get(two)?.searches).toBe(1)

    const detailPath = '/market/detail?skillName=same-skill&version=1.0.0&sourceId='
    const detail = await callApi(handler, 'GET', detailPath + one)
    expect(detail.status).toBe(200)
    expect(detail.body.inspection.body).toContain('# Instructions')
    expect(detail.body.inspection.files).toHaveLength(2)
    expect(detail.body.inspection.files).toEqual(expect.arrayContaining([
      { path: 'SKILL.md', sizeBytes: expect.any(Number) },
      { path: 'docs/reference.md', sizeBytes: 9 },
    ]))
    expect(detail.body.inspection.allowedTools).toEqual(['Read', 'Write'])
    expect(detail.body.inspection.frontmatter.apiToken).toBeUndefined()
    expect(detail.body.inspection.frontmatter.nested).toBeUndefined()
    expect(JSON.stringify(detail.body)).not.toContain('frontmatter-token-must-not-escape')
    await callApi(handler, 'GET', detailPath + one)
    await callApi(handler, 'GET', detailPath + two)
    expect(clients.get(one)?.downloads).toBe(1)
    expect(clients.get(two)?.downloads).toBe(1)
  })

  it.each(['Bash(python *)', 'Bash(belt *)'])('preserves scalar allowed-tools declaration %s', async declaration => {
    const input = await zipOf({
      'SKILL.md': ['---', 'name: same-skill', 'allowed-tools: ' + declaration, '---', '', '# Body', ''].join('\n'),
    })
    const inspection = await inspectMarketArchive(input, 'same-skill')
    expect(inspection.allowedTools).toEqual([declaration])
  })

  it('shares detail archives with install and writes source provenance', async () => {
    const id = await addSource('one')
    await callApi(handler, 'GET', '/market/detail?skillName=same-skill&version=1.0.0&sourceId=' + id)
    const installed = await callApi(handler, 'POST', '/market/install', {
      sourceId: id,
      skillName: 'same-skill',
      version: '1.0.0',
      targetRoot: 'user-dsh',
      conflict: 'skip',
    })
    expect(installed.status).toBe(200)
    expect(clients.get(id)?.downloads).toBe(1)
    const record = JSON.parse(await readFile(join(home, 'skills', 'same-skill', '.dsh-skillhub.json'), 'utf8'))
    expect(record).toMatchObject({ schemaVersion: 2, provider: 'external-market', sourceId: id, sourceKind: 'registry', skillName: 'same-skill' })
  })

  it('rejects cross-source replace and allows only built-in legacy replacement', async () => {
    const one = await addSource('one')
    const two = await addSource('two')
    const install = (sourceId: string) => callApi(handler, 'POST', '/market/install', {
      sourceId,
      skillName: 'same-skill',
      version: '1.0.0',
      targetRoot: 'user-dsh',
      conflict: 'replace',
    })
    expect((await install(one)).status).toBe(200)
    const cross = await install(two)
    expect(cross.status).toBe(409)
    expect(cross.body.code).toBe('SOURCE_CONFLICT')
    const recordPath = join(home, 'skills', 'same-skill', '.dsh-skillhub.json')
    expect(JSON.parse(await readFile(recordPath, 'utf8')).sourceId).toBe(one)

    await writeFile(recordPath, JSON.stringify({ schemaVersion: 1, provider: 'external-market', skillName: 'same-skill', version: '1.0.0' }))
    expect((await install(two)).status).toBe(409)
    expect((await install('skills-sh')).status).toBe(200)
    expect(JSON.parse(await readFile(recordPath, 'utf8')).sourceId).toBe('skills-sh')
  })
})
