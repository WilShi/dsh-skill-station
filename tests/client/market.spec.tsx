import React from 'react'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MarketDetail } from '../../src/client/MarketDetail.tsx'
import { MarkdownView } from '../../src/client/MarketMarkdown.tsx'
import type { MarketInspection, MarketSkill, MarketSourceSummary } from '../../src/client/api.ts'
import type { MarketTranslate } from '../../src/client/market-types.ts'
import { appendMarketSkills, marketVersions } from '../../src/client/market-utils.ts'

const t = ((key: string, params?: Record<string, string>) => key.replace('{version}', params?.version ?? '')) as MarketTranslate
const source: MarketSourceSummary = {
  id: 'skills-sh', label: 'skills.sh', kind: 'skills-sh', location: 'https://skills.sh',
  configured: true, builtIn: true, managed: true, status: 'configured',
}
const skill: MarketSkill = {
  skillName: 'anthropics--skills--pdf', displayName: 'pdf', description: 'Process PDF files',
  ownerName: 'anthropics/skills', version: 'latest', versions: [{ version: 'latest' }], installable: true,
}
const inspection: MarketInspection = {
  markdown: '---\nname: pdf\n---\n# PDF Processing Guide',
  body: '# PDF Processing Guide\n\n## Quick Start\n\nUse **pypdf**.',
  frontmatter: { name: 'pdf', 'allowed-tools': 'Bash(python *)' },
  files: [{ path: 'SKILL.md', sizeBytes: 8072 }, { path: 'forms.md', sizeBytes: 11854 }],
  license: 'Proprietary', allowedTools: ['Bash(python *)'], repoUrl: 'https://github.com/anthropics/skills',
}

describe('MarketMarkdown', () => {
  it('renders documentation blocks without injecting HTML or unsafe links', () => {
    const html = renderToStaticMarkup(<MarkdownView markdown={'# Guide\n\n- **safe**\n- [bad](javascript:alert(1))\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```bash\necho ok\n```\n\n<img src=x onerror=alert(1)>'}/>)
    expect(html).toContain('<h2>Guide</h2>')
    expect(html).toContain('<strong>safe</strong>')
    expect(html).toContain('<table>')
    expect(html).toContain('echo ok')
    expect(html).not.toContain('javascript:alert')
    expect(html).not.toContain('<img src=x')
  })

  it('turns remote images into explicit links instead of loading them', () => {
    const html = renderToStaticMarkup(<MarkdownView markdown={'![Diagram](https://example.com/a.png)'}/>)
    expect(html).toContain('Diagram')
    expect(html).toContain('href="https://example.com/a.png"')
    expect(html).not.toContain('<img')
  })
})

describe('MarketDetail', () => {
  it('shows real documentation, files, requirements and source identity', () => {
    const html = renderToStaticMarkup(<MarketDetail skill={skill} source={source} inspection={inspection} loading={false} error="" installed={false} version="latest" t={t} onBack={() => {}} onInstall={() => {}} onRetry={() => {}} onVersionChange={() => {}}/>)
    expect(html).toContain('PDF Processing Guide')
    expect(html).toContain('forms.md')
    expect(html).toContain('Bash(python *)')
    expect(html).toContain('anthropics--skills--pdf')
    expect(html).toContain('marketV2CurrentVersion')
    expect(html).not.toContain('vlatest')
  })

  it('renders an actual version selector only when multiple versions exist', () => {
    const multiple = { ...skill, versions: [{ version: '1.2.0' }, { version: '1.1.0' }] }
    const html = renderToStaticMarkup(<MarketDetail skill={multiple} source={source} inspection={inspection} loading={false} error="" installed={false} version="1.2.0" t={t} onBack={() => {}} onInstall={() => {}} onRetry={() => {}} onVersionChange={() => {}}/>)
    expect(html).toContain('<select')
    expect(html).toContain('1.1.0')
    expect(html).toContain('marketV2InstallVersion')
  })
})

describe('market helpers', () => {
  it('deduplicates versions while keeping the current release first', () => {
    expect(marketVersions({ versions: [{ version: '1.1.0' }, { version: '1.0.0' }, { version: '1.1.0' }], latestVersion: '1.1.0' })).toEqual(['1.1.0', '1.0.0'])
  })

  it('deduplicates only repeated identities inside one result set', () => {
    expect(appendMarketSkills([{ skillName: 'a' }], [{ skillName: 'a' }, { skillName: 'b' }]).map(item => item.skillName)).toEqual(['a', 'b'])
  })
})
