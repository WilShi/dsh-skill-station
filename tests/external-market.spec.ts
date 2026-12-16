/** Public skill market: catalog normalization, paging and archive rebuilding. */

import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { ZipFile } from 'yazl'
import {
  buildSkillArchive,
  createExternalMarketClient,
  normalizeCatalog,
  pageEntries,
  parseRepository,
  readArchive,
  registryId,
  skillsShEntryFromUrl,
  skillsShId,
  splitRegistryId,
  splitSkillsShId,
  toMarketRecord,
  type ExternalSkillEntry,
} from '../src/external-market.js'

const SAMPLE_CATALOG = {
  name: 'awesome-dsh-plugin',
  updated: '2026-11-03',
  plugins: [
    {
      name: 'no-ai-style',
      owner: '01NGVI-QINGYI',
      url: 'https://github.com/01NGVI-QINGYI/no-ai-style',
      category: 'skill',
      description: { en: 'Prose editing skill', zh: '文风编辑技能' },
      npm: null,
      version: null,
      stars: 7,
      install: 'dsh plugin --profile web add github:01NGVI-QINGYI/no-ai-style',
      added: '2026-10-19',
    },
    {
      name: 'dsh-fact-check',
      owner: 'pgzxb',
      url: 'https://github.com/pgzxb/dsh-fact-check',
      category: 'skill',
      description: { en: 'Fact checking skill' },
      npm: 'dsh-fact-check',
      version: '1.5.1',
      downloads: 120,
    },
    {
      name: 'theme-pack',
      owner: 'someone',
      url: 'https://github.com/someone/theme-pack',
      category: 'theme',
      description: { en: 'Not a skill' },
      npm: 'theme-pack',
    },
    {
      name: 'bad name!',
      owner: 'someone',
      url: 'https://github.com/someone/bad',
      category: 'skill',
      description: { en: 'Invalid identity' },
    },
    {
      name: 'no-ai-style',
      owner: 'duplicate',
      url: 'https://github.com/duplicate/no-ai-style',
      category: 'skill',
      description: { en: 'Duplicate identity' },
    },
  ],
}

function zipOf(files: Record<string, string>): Promise<Uint8Array> {
  const zip = new ZipFile()
  for (const [path, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content, 'utf8'), path)
  zip.end()
  const chunks: Buffer[] = []
  return new Promise((resolve, reject) => {
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
  })
}

function tarHeader(name: string, size: number): Buffer {
  const block = Buffer.alloc(512)
  block.write(name.slice(0, 99), 0, 100, 'utf8')
  block.write('0000644\0', 100, 8)
  block.write('0000000\0', 108, 8)
  block.write('0000000\0', 116, 8)
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12)
  block.write('00000000000\0', 136, 12)
  block.write('        ', 148, 8)
  block.write('0', 156, 1)
  block.write('ustar\0', 257, 6)
  block.write('00', 263, 2)
  let sum = 0
  for (const byte of block) sum += byte
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8)
  return block
}

function tgzOf(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = []
  for (const [path, content] of Object.entries(files)) {
    const body = Buffer.from(content, 'utf8')
    parts.push(tarHeader(path, body.byteLength), body)
    const padding = (512 - (body.byteLength % 512)) % 512
    if (padding > 0) parts.push(Buffer.alloc(padding))
  }
  parts.push(Buffer.alloc(1024))
  return new Uint8Array(gzipSync(Buffer.concat(parts)))
}

function skill(name: string, description = 'A skill'): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# Body\n`
}

describe('parseRepository', () => {
  it('accepts owner/repo, URLs, github: prefixes and .git suffixes', () => {
    expect(parseRepository('owner/repo')).toEqual({ owner: 'owner', repo: 'repo' })
    expect(parseRepository('https://github.com/owner/repo')).toEqual({ owner: 'owner', repo: 'repo' })
    expect(parseRepository('github:owner/repo')).toEqual({ owner: 'owner', repo: 'repo' })
    expect(parseRepository('https://github.com/owner/repo.git')).toEqual({ owner: 'owner', repo: 'repo' })
  })

  it('rejects shapes it cannot address safely', () => {
    expect(parseRepository('owner')).toBeUndefined()
    expect(parseRepository('owner/repo/extra')).toBeUndefined()
    expect(parseRepository('../etc/passwd')).toBeUndefined()
  })
})

describe('normalizeCatalog', () => {
  it('keeps skill rows only, normalizes both description languages and dedupes', () => {
    const entries = normalizeCatalog(SAMPLE_CATALOG)
    expect(entries.map(entry => entry.id)).toEqual(['dsh-fact-check', 'no-ai-style'])
    const [factCheck, noAiStyle] = entries as [ExternalSkillEntry, ExternalSkillEntry]
    expect(factCheck.source).toEqual({ kind: 'github', owner: 'pgzxb', repo: 'dsh-fact-check' })
    expect(factCheck.publisher).toBe('pgzxb')
    expect(factCheck.version).toBe('1.5.1')
    expect(factCheck.downloads).toBe(120)
    expect(noAiStyle.description).toBe('Prose editing skill')
    expect(noAiStyle.descriptionCn).toBe('文风编辑技能')
    expect(noAiStyle.version).toBe('latest')
    expect(noAiStyle.downloads).toBe(7)
  })

  it('accepts this project own catalog shape with explicit sources', () => {
    const entries = normalizeCatalog({
      skills: [
        { id: 'alpha', description: 'A', version: '1.0.0', source: undefined, owner: 'o', repo: 'alpha' },
        { id: 'beta', description: 'B', npm: '@scope/beta', version: '2.0.0' },
        { id: 'gamma', description: 'C', url: 'https://example.com/gamma.zip', version: '3.0.0' },
      ],
    })
    expect(entries.map(entry => entry.source)).toEqual([
      { kind: 'github', owner: 'o', repo: 'alpha' },
      { kind: 'npm', package: '@scope/beta' },
      { kind: 'archive', url: 'https://example.com/gamma.zip' },
    ])
  })

  it('treats an empty catalog as empty rather than broken', () => {
    expect(normalizeCatalog({ plugins: [] })).toEqual([])
    expect(normalizeCatalog({ skills: [] })).toEqual([])
  })

  it('rejects documents that list nothing addressable', () => {
    expect(() => normalizeCatalog('nope')).toThrow(/JSON object/iu)
    expect(() => normalizeCatalog({})).toThrow(/no skills/iu)
  })
})

describe('pageEntries', () => {
  const entries = normalizeCatalog(SAMPLE_CATALOG)

  it('pages through sorted entries', () => {
    expect(pageEntries(entries, { page: 1, pageSize: 1 }).map(entry => entry.id)).toEqual(['dsh-fact-check'])
    expect(pageEntries(entries, { page: 2, pageSize: 1 }).map(entry => entry.id)).toEqual(['no-ai-style'])
  })

  it('matches keywords across identity, description and publisher', () => {
    expect(pageEntries(entries, { keyword: 'fact' }).map(entry => entry.id)).toEqual(['dsh-fact-check'])
    expect(pageEntries(entries, { keyword: '文风' }).map(entry => entry.id)).toEqual(['no-ai-style'])
    expect(pageEntries(entries, { keyword: '01NGVI' }).map(entry => entry.id)).toEqual(['no-ai-style'])
    expect(pageEntries(entries, { keyword: 'missing' })).toEqual([])
  })
})

describe('toMarketRecord', () => {
  it('marks public entries downloadable without authorization', () => {
    const [entry] = normalizeCatalog(SAMPLE_CATALOG) as [ExternalSkillEntry]
    const record = toMarketRecord(entry)
    expect(record.skillName).toBe('dsh-fact-check')
    expect(record.type).toBe(1)
    expect(record.latestVersion).toBe('1.5.1')
    expect(record.versions).toEqual([{ version: '1.5.1' }])
  })
})

describe('readArchive', () => {
  it('reads ZIP members', async () => {
    const archive = await zipOf({ 'a/SKILL.md': skill('a'), 'a/notes.md': 'notes' })
    const files = await readArchive(archive)
    expect(files.map(file => file.path).sort()).toEqual(['a/SKILL.md', 'a/notes.md'])
  })

  it('reads gzip-compressed tar members and drops unsafe paths', async () => {
    const files = await readArchive(tgzOf({ 'package/SKILL.md': skill('a'), '../escape.md': 'x', '/absolute.md': 'y' }))
    expect(files.map(file => file.path)).toEqual(['package/SKILL.md'])
  })

  it('rejects payloads that are neither ZIP nor gzip', async () => {
    await expect(readArchive(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/not supported/iu)
  })
})

describe('buildSkillArchive', () => {
  it('picks the matching skill directory and rebuilds a canonical ZIP', async () => {
    const archive = await zipOf({
      'repo-main/README.md': '# repo',
      'repo-main/skills/alpha/SKILL.md': skill('alpha'),
      'repo-main/skills/alpha/extra.md': 'extra',
      'repo-main/skills/beta/SKILL.md': skill('beta'),
    })
    const built = await buildSkillArchive(archive, 'alpha')
    const files = await readArchive(built)
    expect(files.map(file => file.path).sort()).toEqual(['SKILL.md', 'extra.md'])
  })

  it('rewrites a mismatched SKILL.md name onto the catalog identity', async () => {
    const archive = await zipOf({ 'root/SKILL.md': skill('different-name'), 'root/doc.md': 'doc' })
    const built = await buildSkillArchive(archive, 'catalog-name')
    const files = await readArchive(built)
    const manifest = files.find(file => file.path === 'SKILL.md')
    expect(manifest).toBeDefined()
    expect(new TextDecoder().decode(manifest!.content)).toContain('name: catalog-name')
    expect(files.map(file => file.path).sort()).toEqual(['SKILL.md', 'doc.md'])
  })

  it('handles npm-style tarballs', async () => {
    const built = await buildSkillArchive(tgzOf({ 'package/SKILL.md': skill('pkg-skill'), 'package/notes.md': 'n' }), 'pkg-skill')
    expect((await readArchive(built)).map(file => file.path).sort()).toEqual(['SKILL.md', 'notes.md'])
  })

  it('refuses archives without a SKILL.md', async () => {
    await expect(buildSkillArchive(await zipOf({ 'a/README.md': 'x' }), 'a')).rejects.toThrow(/no SKILL\.md/iu)
  })
})

describe('ExternalMarketClient (static catalog mode)', () => {
  function client(fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
    return createExternalMarketClient({
      config: { mode: 'catalog', catalogUrl: 'https://catalog.test/skills.json', npmRegistry: 'https://npm.test' },
      fetchImpl,
      now: () => 1_000,
    })
  }

  it('describes itself as a credential-free public provider', () => {
    const description = client(vi.fn()).describe()
    expect(description.configured).toBe(true)
    expect(description.provider).toBe('external')
    expect(description.hasUserId).toBe(false)
  })

  it('caches the catalog across searches and pages it', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(SAMPLE_CATALOG), { status: 200 }))
    const market = client(fetchImpl)
    const first = await market.searchSkills({ page: 1, pageSize: 12 })
    const second = await market.searchSkills({ page: 1, pageSize: 12 })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(first.map(record => record.skillName)).toEqual(['dsh-fact-check', 'no-ai-style'])
    expect(second).toEqual(first)
  })

  it('reports unknown identities as NOT_FOUND', async () => {
    const market = client(async () => new Response(JSON.stringify(SAMPLE_CATALOG), { status: 200 }))
    await expect(market.getSkillDetail('missing')).rejects.toThrow(/not found/iu)
  })

  it('downloads a GitHub entry through codeload and rebuilds the archive', async () => {
    const repoZip = await zipOf({ 'repo-HEAD/skills/dsh-fact-check/SKILL.md': skill('dsh-fact-check') })
    const seen: string[] = []
    const market = client(async (input) => {
      const url = String(input)
      seen.push(url)
      if (url === 'https://catalog.test/skills.json') return new Response(JSON.stringify(SAMPLE_CATALOG), { status: 200 })
      return new Response(repoZip as unknown as BodyInit, { status: 200 })
    })
    const built = await market.downloadSkill('dsh-fact-check', 'latest')
    expect(seen).toContain('https://codeload.github.com/pgzxb/dsh-fact-check/zip/HEAD')
    expect((await readArchive(built)).map(file => file.path)).toEqual(['SKILL.md'])
  })

  it('resolves npm entries through registry metadata', async () => {
    const registry = {
      'dist-tags': { latest: '1.5.1' },
      versions: {
        '1.5.1': { dist: { tarball: 'https://npm.test/dsh-fact-check/-/dsh-fact-check-1.5.1.tgz' } },
      },
    }
    const tgz = tgzOf({ 'package/SKILL.md': skill('dsh-fact-check') })
    const market = client(async (input) => {
      const url = String(input)
      if (url === 'https://catalog.test/skills.json') return new Response(JSON.stringify({ plugins: [SAMPLE_CATALOG.plugins[1]] }), { status: 200 })
      if (url === 'https://npm.test/dsh-fact-check') return new Response(JSON.stringify(registry), { status: 200 })
      return new Response(tgz as unknown as BodyInit, { status: 200 })
    })
    const built = await market.downloadSkill('dsh-fact-check', '1.5.1')
    expect((await readArchive(built)).map(file => file.path)).toEqual(['SKILL.md'])
  })

  it('surfaces upstream failures as market errors', async () => {
    const market = client(async () => new Response('nope', { status: 404 }))
    await expect(market.searchSkills()).rejects.toThrow(/not found/iu)
  })
})
describe('registry identities', () => {
  it('keeps owner and slug addressable as one path segment', () => {
    expect(registryId('awspace', 'pdf')).toBe('awspace--pdf')
    expect(splitRegistryId('awspace--pdf')).toEqual({ owner: 'awspace', slug: 'pdf' })
    expect(splitRegistryId('owner--two--parts')).toEqual({ owner: 'owner', slug: 'two--parts' })
    expect(splitRegistryId('plain')).toBeUndefined()
  })
})

describe('ExternalMarketClient (public registry mode)', () => {
  const CATALOG_PAGE_ONE = {
    items: [
      { ownerHandle: 'vargai', slug: 'video-moodboard', displayName: 'video-moodboard', summary: 'Sets the mood', topics: ['video'], stats: { downloads: 12 }, latestVersion: { version: '1.0.2' }, updatedAt: 1793763930605 },
      { ownerHandle: 'awspace', slug: 'pdf', displayName: 'Pdf', summary: 'PDF toolkit', tags: { latest: 'x' }, stats: { downloads: 51618 }, latestVersion: { version: '0.1.0' } },
    ],
    nextCursor: 'cursor-2',
  }
  const CATALOG_PAGE_TWO = {
    items: [
      { ownerHandle: 'danielgwilson', slug: 'luxin', displayName: 'luxin', summary: 'Luxin skill', stats: { downloads: 3 }, latestVersion: { version: '2.0.0' } },
    ],
    nextCursor: null,
  }

  function client(fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
    return createExternalMarketClient({
      config: { mode: 'registry', baseUrl: 'https://registry.test' },
      fetchImpl,
      now: () => 1_000,
    })
  }

  function catalogFetch(): (input: string | URL | Request) => Promise<Response> {
    return async (input) => {
      const url = String(input)
      if (url.includes('cursor-2')) return new Response(JSON.stringify(CATALOG_PAGE_TWO), { status: 200 })
      if (url.includes('/api/v1/skills?')) return new Response(JSON.stringify(CATALOG_PAGE_ONE), { status: 200 })
      return new Response('unexpected', { status: 500 })
    }
  }

  it('describes itself as a credential-free public registry', () => {
    const description = client(vi.fn()).describe()
    expect(description.configured).toBe(true)
    expect(description.provider).toBe('external')
    expect(description.mode).toBe('registry')
    expect(description.hasUserId).toBe(false)
  })

  it('walks cursor pages and serves stable local pages', async () => {
    const fetchImpl = vi.fn(catalogFetch())
    const market = client(fetchImpl)
    const first = await market.searchSkills({ page: 1, pageSize: 2 })
    // The registry serves its own order (recently active); the market must not
    // re-sort it, or paging would skip or repeat entries.
    expect(first.map(record => record.skillName)).toEqual(['vargai--video-moodboard', 'awspace--pdf'])
    const second = await market.searchSkills({ page: 2, pageSize: 2 })
    expect(second.map(record => record.skillName)).toEqual(['danielgwilson--luxin'])
    // Page one is served from the warm window: exactly one catalog request plus
    // the cursor walk, and the repeated page does not refetch.
    const before = fetchImpl.mock.calls.length
    await market.searchSkills({ page: 1, pageSize: 2 })
    expect(fetchImpl.mock.calls.length).toBe(before)
  })

  it('normalizes registry tags maps, versions and download counts', async () => {
    const market = client(catalogFetch())
    const [, pdf] = await market.searchSkills({ page: 1, pageSize: 2 })
    expect(pdf).toMatchObject({
      skillName: 'awspace--pdf',
      displayName: 'Pdf',
      latestVersion: '0.1.0',
      downloadCount: 51618,
      tags: ['latest'],
      type: 1,
      permission: { role: 'user' },
    })
  })

  it('uses the search endpoint for keyword queries', async () => {
    const seen: string[] = []
    const market = client(async (input) => {
      const url = String(input)
      seen.push(url)
      if (url.includes('/api/v1/search')) {
        return new Response(JSON.stringify({ results: [{ ownerHandle: 'awspace', slug: 'pdf', displayName: 'Pdf', summary: 'PDF', downloads: 9 }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 })
    })
    const results = await market.searchSkills({ keyword: 'pdf', page: 1, pageSize: 12 })
    expect(results.map(record => record.skillName)).toEqual(['awspace--pdf'])
    expect(seen.some(url => url.includes('/api/v1/search?q=pdf'))).toBe(true)
  })

  it('resolves detail through the registry detail endpoint', async () => {
    const market = client(async (input) => {
      const url = String(input)
      if (url.includes('/api/v1/skills/pdf?owner=awspace')) {
        return new Response(JSON.stringify({
          skill: { slug: 'pdf', displayName: 'Pdf', summary: 'PDF toolkit', stats: { downloads: 42 } },
          latestVersion: { version: '0.1.0' },
        }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })
    const detail = await market.getSkillDetail('awspace--pdf')
    expect(detail.skillName).toBe('awspace--pdf')
    expect(detail.latestVersion).toBe('0.1.0')
    expect(detail.downloadCount).toBe(42)
  })

  it('downloads through the registry archive endpoint and canonicalizes the name', async () => {
    const archive = await zipOf({ 'SKILL.md': skill('pdf'), '_meta.json': '{}' })
    const seen: string[] = []
    const market = client(async (input) => {
      const url = String(input)
      seen.push(url)
      if (url.includes('/api/v1/download')) return new Response(archive as unknown as BodyInit, { status: 200 })
      return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 })
    })
    const built = await market.downloadSkill('awspace--pdf', '0.1.0')
    const files = await readArchive(built)
    const manifest = files.find(file => file.path === 'SKILL.md')
    expect(new TextDecoder().decode(manifest!.content)).toContain('name: awspace--pdf')
    expect(seen.some(url => url.includes('owner=awspace') && url.includes('version=0.1.0'))).toBe(true)
  })

  it('surfaces registry failures as market errors', async () => {
    const market = client(async () => new Response('nope', { status: 404 }))
    await expect(market.searchSkills()).rejects.toThrow(/not found/iu)
  })
})
describe('skills.sh identities and sitemap rows', () => {
  it('keeps owner, repository and skill id addressable as one segment', () => {
    expect(skillsShId('anthropics', 'skills', 'pdf')).toBe('anthropics--skills--pdf')
    expect(splitSkillsShId('anthropics--skills--pdf')).toEqual({ owner: 'anthropics', repo: 'skills', skillId: 'pdf' })
    expect(splitSkillsShId('only--two')).toBeUndefined()
  })

  it('normalizes a skill page URL from the sitemap', () => {
    const entry = skillsShEntryFromUrl('https://www.skills.sh/anthropics/skills/pdf')
    expect(entry?.id).toBe('anthropics--skills--pdf')
    expect(entry?.displayName).toBe('pdf')
    expect(entry?.publisher).toBe('anthropics/skills')
    expect(entry?.source).toEqual({ kind: 'skills-sh', owner: 'anthropics', repo: 'skills', skillId: 'pdf' })
    expect(skillsShEntryFromUrl('https://www.skills.sh/short')).toBeUndefined()
  })
})

describe('ExternalMarketClient (skills.sh mode)', () => {
  const SITEMAP_INDEX = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>https://www.skills.sh/sitemap-misc.xml</loc></sitemap>
  <sitemap><loc>https://www.skills.sh/sitemap-skills-1.xml</loc></sitemap>
</sitemapindex>`
  const SITEMAP_SKILLS = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://www.skills.sh/anthropics/skills/pdf</loc></url>
  <url><loc>https://www.skills.sh/vercel-labs/skills/find-skills</loc></url>
</urlset>`

  function client(fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>) {
    return createExternalMarketClient({
      config: { mode: 'skills-sh' },
      fetchImpl,
      now: () => 1_000,
    })
  }

  it('is the default mode and reports skills.sh as its source', () => {
    const description = createExternalMarketClient({ fetchImpl: vi.fn() }).describe()
    expect(description.mode).toBe('skills-sh')
    expect(description.source).toBe('https://skills.sh')
    expect(createExternalMarketClient({ fetchImpl: vi.fn(), config: { baseUrl: 'https://mirror.test' } }).describe().source).toBe('https://mirror.test')
  })

  it('browses the published sitemap shards', async () => {
    const seen: string[] = []
    const market = client(async (input) => {
      const url = String(input)
      seen.push(url)
      if (url === 'https://skills.sh/sitemap.xml') return new Response(SITEMAP_INDEX, { status: 200 })
      if (url === 'https://www.skills.sh/sitemap-skills-1.xml') return new Response(SITEMAP_SKILLS, { status: 200 })
      return new Response('unexpected', { status: 500 })
    })
    const page = await market.searchSkills({ page: 1, pageSize: 12 })
    expect(page.map(record => record.skillName)).toEqual(['anthropics--skills--pdf', 'vercel-labs--skills--find-skills'])
    expect(seen).toContain('https://skills.sh/sitemap.xml')
  })

  it('uses the search endpoint for keywords', async () => {
    const market = client(async (input) => {
      const url = String(input)
      if (url.startsWith('https://skills.sh/api/search?q=pdf')) {
        return new Response(JSON.stringify({ skills: [{ id: 'anthropics/skills/pdf', source: 'anthropics/skills', skillId: 'pdf', name: 'pdf', installs: 222304 }], count: 1 }), { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })
    const hits = await market.searchSkills({ keyword: 'pdf', page: 1, pageSize: 12 })
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ skillName: 'anthropics--skills--pdf', downloadCount: 222304, type: 1 })
  })

  it('derives a detail record from its identity when the catalog is cold', async () => {
    const market = client(async () => new Response('unexpected', { status: 500 }))
    const detail = await market.getSkillDetail('anthropics--skills--pdf')
    expect(detail).toMatchObject({ skillName: 'anthropics--skills--pdf', displayName: 'pdf', latestVersion: 'latest', type: 1 })
  })

  it('installs the skill directory named after its own id from the repository archive', async () => {
    const repoZip = await zipOf({
      'skills-HEAD/README.md': '# repo',
      'skills-HEAD/skills/pdf/SKILL.md': skill('pdf'),
      'skills-HEAD/skills/pdf/reference.md': 'ref',
      'skills-HEAD/skills/pptx/SKILL.md': skill('pptx'),
    })
    const seen: string[] = []
    const market = client(async (input) => {
      const url = String(input)
      seen.push(url)
      if (url.startsWith('https://codeload.github.com/anthropics/skills/zip/HEAD')) {
        return new Response(repoZip as unknown as BodyInit, { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })
    const built = await market.downloadSkill('anthropics--skills--pdf', 'latest')
    const files = await readArchive(built)
    expect(files.map(file => file.path).sort()).toEqual(['SKILL.md', 'reference.md'])
    const manifest = new TextDecoder().decode(files.find(file => file.path === 'SKILL.md')!.content)
    expect(manifest).toContain('name: anthropics--skills--pdf')
    expect(seen[0]).toContain('codeload.github.com/anthropics/skills')
  })

  it('refuses to install an identity the repository does not publish', async () => {
    // A real repository that only carries a template skill: a fabricated
    // identity must not fall back to whatever SKILL.md happens to be shallowest.
    const repoZip = await zipOf({
      'skills-HEAD/template/SKILL.md': skill('template', 'Replace with the skill description'),
      'skills-HEAD/skills/pdf/SKILL.md': skill('pdf'),
    })
    const market = client(async (input) => {
      const url = String(input)
      if (url.startsWith('https://codeload.github.com/anthropics/skills/zip/HEAD')) {
        return new Response(repoZip as unknown as BodyInit, { status: 200 })
      }
      return new Response('unexpected', { status: 500 })
    })
    await expect(market.downloadSkill('anthropics--skills--not-a-real-skill', 'latest')).rejects.toThrow(/publishes no skill with this identity/iu)
    // The genuine identity in the same archive still installs.
    await expect(market.downloadSkill('anthropics--skills--pdf', 'latest')).resolves.toBeInstanceOf(Uint8Array)
  })
})

describe('custom source transport protections', () => {
  function custom(fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>, lookup?: (hostname: string) => Promise<Array<{ address: string }>>) {
    return createExternalMarketClient({
      config: { mode: 'catalog', catalogUrl: 'https://catalog.test/skills.json', publicOnly: true, maxAttempts: 1 },
      fetchImpl,
      ...(lookup === undefined ? {} : { lookup }),
    })
  }

  it('rejects plain HTTP and private entry URLs before fetching', () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    expect(() => createExternalMarketClient({ config: { catalogUrl: 'http://catalog.test/skills.json', publicOnly: true }, fetchImpl })).toThrow(/HTTPS/iu)
    expect(() => createExternalMarketClient({ config: { catalogUrl: 'https://127.0.0.1/skills.json', publicOnly: true }, fetchImpl })).toThrow(/private|local/iu)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects a redirect to a private target without leaking its response body', async () => {
    const fetchImpl = vi.fn(async () => new Response('redirect-secret-token', {
      status: 302,
      headers: { location: 'https://127.0.0.1/private' },
    }))
    const market = custom(fetchImpl)
    let error: unknown
    try {
      await market.searchSkills()
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({ code: 'INVALID_CONFIG' })
    expect(String(error)).not.toContain('redirect-secret-token')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('manual')
  })

  it('rejects hostnames whose DNS preflight resolves privately', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'))
    const market = custom(fetchImpl, async () => [{ address: '10.0.0.8' }])
    await expect(market.searchSkills()).rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('follows a bounded safe HTTPS redirect', async () => {
    const seen: string[] = []
    const market = custom(async input => {
      const url = String(input)
      seen.push(url)
      if (url === 'https://catalog.test/skills.json') {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.test/skills.json' } })
      }
      return new Response(JSON.stringify({ plugins: [] }), { status: 200 })
    })
    await expect(market.searchSkills()).resolves.toEqual([])
    expect(seen).toEqual(['https://catalog.test/skills.json', 'https://cdn.test/skills.json'])
  })

  it('invalidates only the selected client catalog cache', async () => {
    const oneFetch = vi.fn(async () => new Response(JSON.stringify({ plugins: [] })))
    const twoFetch = vi.fn(async () => new Response(JSON.stringify({ plugins: [] })))
    const one = custom(oneFetch)
    const two = custom(twoFetch)
    await one.searchSkills()
    await two.searchSkills()
    one.clearCatalogCache()
    await one.searchSkills()
    await two.searchSkills()
    expect(oneFetch).toHaveBeenCalledTimes(2)
    expect(twoFetch).toHaveBeenCalledTimes(1)
  })

  it('does not fabricate a zero download count', () => {
    const entry: ExternalSkillEntry = {
      id: 'no-count',
      version: 'latest',
      tags: [],
      source: { kind: 'archive', url: 'https://example.test/no-count.zip' },
    }
    expect('downloadCount' in toMarketRecord(entry)).toBe(false)
  })
})
