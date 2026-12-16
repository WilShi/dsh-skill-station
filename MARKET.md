# Skill market providers

The station ships with one market surface and three interchangeable public
backends plus the original employee-scoped one. The browser UI, the install
pipeline, the conflict policy and the source record are identical for all of
them; only the Host-side client that answers "list / detail / download" changes.

| Provider | `market.mode` / `provider` | Credentials | Discovery | Download |
| --- | --- | --- | --- | --- |
| [skills.sh](https://skills.sh) (default) | `mode: skills-sh` | none | sitemap shards or search | GitHub repository archive |
| [OpenClaw registry](https://clawhub.ai) | `mode: registry` | none | cursor catalog or search | registry ZIP endpoint |
| Static catalog | `mode: catalog` | none | one JSON document | GitHub / npm / archive URL |
| Employee Skill Hub | `provider: htsc` | bearer token + identity | deployment APIs | immutable version ZIP |

## Saved sources and archive inspection

The UI persists multiple sources and an active browsing preference in
`~/.dsh/skill-station/market-sources.json` (mode `0600`). Legacy single-market
configuration is normalized as the built-in `skills-sh` fallback. Adding or
removing a source does not change installed skills or their update provenance.
Every search, detail, refresh and install carries a stable `sourceId`; clients
and caches are isolated by that id.

Opening a card downloads the same canonical archive used by installation and
returns bounded, sanitized `SKILL.md`, frontmatter and file metadata. Detail and
install share a small LRU/TTL cache. Install records use schema 2 with
`provider + sourceId + sourceKind + skillName`, and replacement requires the
same source identity rather than merely the same provider.

See `MARKET_API_CONTRACT.md` for the renderer/Host contract and `e2e/` for the
real renderer + real Host deterministic integration harness.

## skills.sh (default, `mode: skills-sh`)

[skills.sh](https://skills.sh) is the public Agent Skills directory. It exposes
no browse-everything JSON, but it publishes every skill page in its sitemaps
(`robots.txt` points at `/sitemap.xml`, which indexes
`sitemap-skills-N.xml`), and it answers keyword queries through a public
search endpoint:

| Leg | Request | Notes |
| --- | --- | --- |
| Discovery | `GET /sitemap.xml` → `/sitemap-skills-N.xml` | ~20k skill pages; parsed once per `catalogCacheTtlMs` (10 min) |
| Search | `GET /api/search?q=…` | fuzzy search; rows carry `source`, `skillId` and `installs` |
| Archive | `https://codeload.github.com/{owner}/{repo}/zip/HEAD` | the skill payload is the repository's own archive |

Identities are `owner--repo--skillId` (for example
`anthropics--skills--pdf`): a skill id is only unique inside one repository, so
all three coordinates are kept. The archive entry named after `skillId` is
selected (`skills/<skillId>/SKILL.md`, `<skillId>/SKILL.md`), then rebuilt with
the market identity as its `SKILL.md` name.

## OpenClaw registry (`mode: registry`)

`clawhub.ai` serves a cursor catalog and immutable per-version archives, which
is the closest public analogue of a corporate Skill Hub:

| Leg | Request | Notes |
| --- | --- | --- |
| Catalog | `GET /api/v1/skills?limit=168[&cursor=…]` | `{ items, nextCursor }`; pages cached for `catalogCacheTtlMs` |
| Search | `GET /api/v1/search?q=…&limit=50` | `{ results }`; used when the user types a keyword |
| Detail | `GET /api/v1/skills/{slug}?owner={owner}` | resolves one identity before install |
| Archive | `GET /api/v1/download?owner=…&slug=…[&version=…]` | public ZIP; version pinning is enforced upstream |

Identities are `owner--slug` (for example `awspace--pdf`), for the same
uniqueness reason.

## Static catalog (`mode: catalog`)

Reads a JSON document — either this project's `{ "skills": [...] }` shape or the
community directory shape where skills live in
`plugins[].category === "skill"` (default:
`awesome-dsh-plugin.com/plugins.json`). Each row points at a GitHub repository,
an npm package or a direct archive URL, and the Host downloads that payload.

## Employee-scoped Skill Hub (`provider: htsc`)

```yaml
plugins:
  dsh-skill-station:
    market:
      provider: htsc
    skillHub:
      baseUrl: https://skillhub.example.internal/ai_skillhub_service
      apiToken: <deployment-provided token>
      environment: uat
      # Plain HTTP is refused unless the deployment opts in explicitly:
      allowInsecureUat: true
```

This build ships no Skill Hub host default; the base URL, token and environment
must come from the deployment (`skillHub` config or `SKILLHUB_BASE_URL` /
`SKILLHUB_API_TOKEN` / `SKILLHUB_ENV`). Without a valid token or identity the
market reports an actionable unavailable state while the local library and
imports keep working.

## Archive canonicalization

Whatever the backend returns, the Host rebuilds it before installation:

1. decode ZIP or gzip-compressed tarball, dropping unsafe paths;
2. pick the skill directory (`skills/<id>/SKILL.md`, `<id>/SKILL.md`, then the
   shallowest `SKILL.md`);
3. re-emit a ZIP rooted at that directory with one root `SKILL.md`, rewriting
   only its frontmatter `name` when it does not match the market identity;
4. bound the result (5,000 files, 32 MB per file, 64 MB total) and record the
   archive SHA-256 in `.dsh-skillhub.json` next to the installed skill.

The renderer never sees an upstream body, a token, or an archive: it only
receives the sanitized records the local API already produced for Skill Hub.

## Security notes

- Anyone can publish to a public market and upstream moderation is automated
  only. Pinning the version and recording the digest is a local integrity
  check, **not** a trust decision: review third-party instructions before
  enabling an installed skill.
- skills.sh mode reads its published sitemap for discovery (the surface its
  `robots.txt` advertises) and its public search endpoint for keyword queries;
  responses are cached for ten minutes and no page HTML is crawled.
- Market requests are same-origin only; `/market/*` rejects cross-origin calls
  and the install path re-validates every file it writes.
- A source record with a stable source id is written on install and checked on
  replace, so a skill from one source is never silently overwritten by another.
- User-added external sources require public HTTPS and reject private, loopback
  and link-local targets plus unbounded redirects. Public clients perform a DNS
  private-address preflight, but DNS and the connection are not pinned, leaving
  a rebinding TOCTOU limitation. User HTSC sources reject literal private hosts
  and redirects but do not perform a DNS preflight. Legacy managed configuration
  retains its existing HTTP/intranet compatibility.
