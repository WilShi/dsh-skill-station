# Market v2 API contract

This document coordinates Host and renderer work. All routes are below `/skill-station/api`; mutations use JSON POST and existing same-origin checks. Renderer never receives API tokens or upstream archives.

## Source summary

```ts
type MarketSourceKind = 'skills-sh' | 'registry' | 'catalog' | 'htsc'
interface MarketSourceSummary {
  id: string
  label: string
  kind: MarketSourceKind
  location: string // sanitized base or catalog URL; never credentials
  configured: boolean
  builtIn: boolean
  managed: boolean // deployment-owned; cannot be removed by the user
  status: 'configured' | 'ready' | 'error'
  statusDetail?: string
  testMode?: boolean
}
```

The built-in fallback id is `skills-sh`. Existing single `market` / `skillHub` config is normalized without migration by the user. Custom sources and `activeSourceId` persist Host-side under the station home. Removing a source never uninstalls skills; removing the active source falls back to `skills-sh`.

## Routes

### GET `/market/sources`

Response: `{ items: MarketSourceSummary[], activeSourceId: string }`.

### POST `/market/sources`

Add a user source. Body: `{ label, kind, location, apiToken? }`. `apiToken` is accepted only for `htsc`, stored Host-only with restrictive permissions, and never returned. Response: `{ source: MarketSourceSummary }`.

### POST `/market/sources/activate`

Body: `{ sourceId }`. Persist the browsing preference and return `{ activeSourceId }`.

### POST `/market/sources/test`

Saved source: `{ sourceId }`. Unsaved draft: `{ source: { label, kind, location, apiToken? } }`. Performs a real bounded catalog request. Success: `{ ok: true, checkedAt, capabilities: ['browse','search','detail','download'] }`. Failure uses a sanitized stable error code/message; no token or upstream body leaks.

### POST `/market/sources/delete`

Body: `{ sourceId }`. Built-in and managed sources are rejected. Response: `{ items, activeSourceId }`.

### GET `/market/status?sourceId=…`

Keeps legacy fields and adds `sourceId`, `sourceKind`, `sourceLabel`. `configured` describes configuration, not network health.

### GET `/market/skills?sourceId=…&keyword=…&page=…&pageSize=…[&forceRefresh=1]`

Existing response plus `sourceId`. Each source has an isolated client/cache. `forceRefresh=1` invalidates only this source's catalog cache before the request.

### GET `/market/detail?sourceId=…&skillName=…&version=…`

Loads the same canonical archive used by installation, with a small Host LRU/TTL cache shared with `/market/install`.

```ts
{
  skill: MarketSkill
  inspection: {
    markdown: string // full SKILL.md, bounded to 512 KiB
    body: string // markdown body without frontmatter
    frontmatter: Record<string, unknown> // sanitized scalar / array values only
    files: Array<{ path: string; sizeBytes: number }>
    license?: string
    allowedTools?: string[]
    repoUrl?: string
  } | null
}
```

`inspection: null` is allowed only when a provider cannot supply archive inspection; archive or identity errors should otherwise be surfaced. UI must not treat detail metadata as a trust decision.

### POST `/market/install`

Existing body plus required `sourceId`. Reuses a cached canonical archive when identity and version match. Source record gains `sourceId` and `sourceKind`; replacement requires `provider + sourceId + skillName`. Legacy records without `sourceId` may only be replaced through an explicitly tested conservative compatibility rule, never across arbitrary sources.

## Version and missing-data rules

- `latest` is a backend sentinel, never displayed as `vlatest`; UI says current published version.
- Missing descriptions, downloads, icons, license or versions stay absent, never fabricated as zero or “official”.
- Market record keys in renderer state are `sourceId + ':' + skillName`.
