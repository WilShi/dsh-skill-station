import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeApiHandler } from '../src/api.js'

interface WorkspaceRowLike {
  path?: string
  defaultEnvironmentId?: string
  title?: string
}

async function callApi(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  method: string,
  path: string,
): Promise<{ status: number; body: any }> {
  const req = Object.assign(Readable.from([]), {
    method,
    url: path,
    headers: { host: 'localhost' },
  }) as unknown as IncomingMessage
  let status = 0
  let payload = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(value?: string) { payload = value ?? ''; return this },
  } as unknown as ServerResponse
  await handler(req, res)
  return { status, body: payload === '' ? {} : JSON.parse(payload) }
}

function handlerFor(
  workspaces: WorkspaceRowLike[],
  mainDirectories: Record<string, string> = {},
): ReturnType<typeof makeApiHandler> {
  const registry = {
    list: () => workspaces,
    environments: {
      mainDirectory(id: string): string {
        const directory = mainDirectories[id]
        if (directory === undefined) throw new Error('unknown environment')
        return directory
      },
    },
  }
  return makeApiHandler({ get: name => (name === 'workspaceRegistry' ? registry : undefined) }, {})
}

describe('workspace registry compatibility', () => {
  let home: string
  let previousHome: string | undefined
  let workspaceDir: string

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'station-workspace-api-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    workspaceDir = join(home, 'workspace')
    await mkdir(workspaceDir, { recursive: true })
  })

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  it('reads the main directory of a DSH 0.4 default environment', async () => {
    const handler = handlerFor(
      [{ title: 'Alpha', defaultEnvironmentId: 'env-alpha' }],
      { 'env-alpha': workspaceDir },
    )
    const roots = await callApi(handler, 'GET', '/roots')
    expect(roots.status).toBe(200)
    expect(roots.body.workspaces).toEqual([{ path: workspaceDir, title: 'Alpha' }])
  })

  it('keeps the DSH 0.3 workspace path fallback', async () => {
    const handler = makeApiHandler({
      get: name => name === 'workspaceRegistry' ? { list: () => [{ path: workspaceDir, title: 'Legacy' }] } : undefined,
    }, {})
    const roots = await callApi(handler, 'GET', '/roots')
    expect(roots.status).toBe(200)
    expect(roots.body.workspaces).toEqual([{ path: workspaceDir, title: 'Legacy' }])
  })

  it('uses the resolved directory when the workspace has no title', async () => {
    const handler = handlerFor([{ defaultEnvironmentId: 'env-alpha' }], { 'env-alpha': workspaceDir })
    const roots = await callApi(handler, 'GET', '/roots')
    expect(roots.body.workspaces).toEqual([{ path: workspaceDir, title: workspaceDir }])
  })

  it('collapses workspaces that share one main directory', async () => {
    const handler = handlerFor(
      [
        { title: 'First', defaultEnvironmentId: 'env-first' },
        { title: 'Second', defaultEnvironmentId: 'env-second' },
      ],
      { 'env-first': workspaceDir, 'env-second': workspaceDir },
    )
    const roots = await callApi(handler, 'GET', '/roots')
    expect(roots.body.workspaces).toEqual([{ path: workspaceDir, title: 'First' }])
  })

  it('skips a workspace whose default environment cannot be read', async () => {
    const handler = handlerFor(
      [
        { title: 'Broken', defaultEnvironmentId: 'env-missing' },
        { title: 'Alpha', defaultEnvironmentId: 'env-alpha' },
      ],
      { 'env-alpha': workspaceDir },
    )
    const roots = await callApi(handler, 'GET', '/roots')
    expect(roots.status).toBe(200)
    expect(roots.body.workspaces).toEqual([{ path: workspaceDir, title: 'Alpha' }])
  })

  it('accepts the 0.4 main directory in workspace-scoped routes', async () => {
    const handler = handlerFor(
      [{ title: 'Alpha', defaultEnvironmentId: 'env-alpha' }],
      { 'env-alpha': workspaceDir },
    )
    const skills = await callApi(handler, 'GET', `/skills?workspace=${encodeURIComponent(workspaceDir)}`)
    expect(skills.status).toBe(200)
    expect(
      skills.body.groups.some((group: { rootId: string }) => group.rootId === `project-dsh:${workspaceDir}`),
    ).toBe(true)
    const missing = await callApi(handler, 'GET', '/skills?workspace=%2Fnot-a-workspace')
    expect(missing.status).toBe(400)
    expect(missing.body.code).toBe('UNKNOWN_WORKSPACE')
  })
})
