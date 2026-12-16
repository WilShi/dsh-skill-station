import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ZipFile } from 'yazl'

const ROOT = new URL('./', import.meta.url).pathname
const HOME = join(ROOT, 'tmp-home-' + Date.now())
process.env.HOME = HOME
process.env.DSH_HOME = join(HOME, '.dsh')
await mkdir(join(HOME, '.dsh', 'skills'), { recursive: true })
await mkdir(join(HOME, '.agents', 'skills'), { recursive: true })
const { makeApiHandler } = await import('./dist/host-api.mjs')

function doc(name, description, extra = '') {
  return [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    'license: Proprietary. LICENSE.txt has complete terms',
    'allowed-tools: Bash(python *)',
    '---',
    `# ${name.split('--').pop()} guide`,
    '',
    '## Overview',
    '',
    description,
    '',
    '## Quick Start',
    '',
    '- Read the package files before installation.',
    '- Review the source and tool requirements.',
    '',
    '```bash',
    'python scripts/check.py --help',
    '```',
    '',
    '| Capability | Status |',
    '| --- | --- |',
    '| Documents | Included |',
    '',
    extra,
  ].join('\n')
}
const baseRecords = [
  { skillName: 'vercel-labs--skills--find-skills', displayName: 'find-skills', description: 'Discover, evaluate and install open agent skills.', ownerName: 'vercel-labs/skills' },
  { skillName: 'inference-sh--skills--ai-video-generation', displayName: 'ai-video-generation', ownerName: 'inference-sh/skills' },
  { skillName: 'anthropics--skills--pdf', displayName: 'pdf', description: 'Read, merge, split, create and process PDF files.', ownerName: 'anthropics/skills' },
  { skillName: 'anthropics--skills--docx', displayName: 'docx', description: 'Create, read and edit Word documents and templates.', ownerName: 'anthropics/skills' },
].map(record => ({ ...record, latestVersion: 'latest', version: 'latest', versions: [{ version: 'latest' }, { version: '1.0.0' }], type: 1, tags: [] }))
const customRecords = [
  { skillName: 'awspace--pdf', displayName: 'pdf', description: 'PDF tools from a separate registry.', ownerName: 'awspace', latestVersion: '2.0.0', version: '2.0.0', versions: [{ version: '2.0.0' }], type: 1, tags: [] },
]
const manyRecords = process.env.E2E_MARKET_MANY === '1'
  ? Array.from({ length: 20 }, (_, index) => ({ ...baseRecords[index % baseRecords.length], skillName: baseRecords[index % baseRecords.length].skillName + '--copy-' + String(index), displayName: baseRecords[index % baseRecords.length].displayName + ' copy ' + String(index) }))
  : null
function recordsFor(source) { return source.id === 'skills-sh' ? (manyRecords ?? baseRecords) : customRecords }

async function zipOf(files) {
  const zip = new ZipFile()
  for (const [path, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content, 'utf8'), path)
  zip.end()
  return new Promise((resolve, reject) => {
    const chunks = []
    zip.outputStream.on('data', chunk => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
  })
}
function archiveFor(record) {
  const files = { 'SKILL.md': doc(record.skillName, record.description), 'LICENSE.txt': 'Proprietary demo license\n' }
  if (record.skillName.includes('pdf')) {
    files['forms.md'] = '# PDF forms\n\nForm filling instructions.\n'
    files['reference.md'] = '# Advanced PDF reference\n'
    files['scripts/check_pdf.py'] = 'print("ok")\n'
  }
  return zipOf(files)
}
function clientFor(source) {
  return {
    describe: () => ({ configured: true, provider: source.kind === 'htsc' ? 'htsc' : 'external', hasUserId: true }),
    clearCatalogCache: () => {},
    searchSkills: async (options = {}) => {
      const keyword = String(options.keyword ?? '').toLowerCase()
      const page = Number(options.page ?? 1)
      const pageSize = Number(options.pageSize ?? 12)
      const filtered = recordsFor(source).filter(record => !keyword || [record.skillName, record.displayName, record.description, record.ownerName].join(' ').toLowerCase().includes(keyword))
      return filtered.slice((page - 1) * pageSize, page * pageSize)
    },
    getSkillDetail: async skillName => {
      const record = recordsFor(source).find(item => item.skillName === skillName)
      if (!record) throw new Error('not found')
      return record
    },
    downloadSkill: async skillName => {
      const record = recordsFor(source).find(item => item.skillName === skillName)
      if (!record) throw new Error('not found')
      return archiveFor(record)
    },
  }
}
const ctx = { get: () => undefined }
const handler = makeApiHandler(ctx, { market: { mode: 'skills-sh' } }, { marketClientFactory: clientFor })
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8' }
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname.startsWith('/skill-station/api')) { await handler(req, res); return }
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname
    if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
    const body = await readFile(join(ROOT, pathname))
    const extension = pathname.endsWith('.html') ? '.html' : pathname.endsWith('.js') ? '.js' : pathname.endsWith('.css') ? '.css' : ''
    res.writeHead(200, { 'content-type': types[extension] ?? 'text/plain; charset=utf-8' })
    res.end(body)
  } catch (error) {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: String(error) }))
  }
})
server.listen(0, '127.0.0.1', async () => {
  const address = server.address()
  const url = `http://127.0.0.1:${address.port}`
  await writeFile(join(ROOT, 'harness-url.txt'), url)
  await writeFile(join(ROOT, 'harness-home.txt'), HOME)
  console.log('market v2 harness listening on', url, 'home', HOME)
})