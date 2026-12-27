# Changelog

## 0.5.0 — 2026-12-27

**DSH 0.4.0-rc.1 compatibility.** Workspace records are now read through the 0.4 workspace store v3 environment model.

- `engines.dsh` is now `">=0.2.1-rc.5 <0.5.0-0"` (0.3.0-rc.2 and 0.2.2-rc.5 remain accepted).
- Workspace discovery now resolves a workspace directory with
  `ctx.workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`;
  it keeps reading `Workspace.path` as the 0.3 (and 0.2.x) fallback. Every
  workspace-scoped route (`/roots`, `/skills`, `/diagnose`, `/file`, `/export`,
  imports, installs and market requests) uses the same resolution.
- Several 0.4 workspaces that share a main directory collapse to one picker row,
  because this API addresses a workspace by directory. A workspace whose
  environment cannot be read is skipped instead of failing the whole list.
- Added `tests/workspace-api.spec.ts` (6 cases) covering the 0.4 model, the 0.3
  fallback, duplicate directories, an unreadable environment and
  workspace-scoped routing.
- Verified on an isolated DSH 0.4.0-rc.1 profile: Host row active, `/roots`
  returns all five workspace paths, workspace-scoped `/skills` is 200, and the
  drawer and Settings section render with zero console errors. See README
  "Verified evidence".

## 0.4.0 — 2026-12-16

- DSH 0.3.0-rc.2 support: `engines.dsh: >=0.2.1-rc.5 <0.4.0-0` (0.2.2-rc.5 still
  accepted); slot and locale APIs unchanged.
- Skill market v2: named sources, per-source search and cache, canonical archive
  detail, source records, and a two-column market layout.

Earlier releases are recorded in the git history.
