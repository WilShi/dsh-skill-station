# Market v2 integration harness

This directory mounts the **real production renderer bundle** against the **real Host API handler**. Only upstream market clients are deterministic mocks. No real market request is made and no file is written to the user's actual `~/.dsh`.

## Covered flows

- Two-column market cards and source-scoped search/refresh
- Canonical archive detail, Markdown, raw SKILL.md, versions, tools and files
- Real installation into an isolated HOME, including `.dsh-skillhub.json` sourceId/sourceKind
- Adding, testing, activating, listing and removing sources
- Credential-free source summaries and built-in fallback after removal
- 720px two-column and 560px single-column/detail layouts

## Run

From the repository root (after installing dependencies):

```bash
npm run build
node e2e/build.mjs
node e2e/server.mjs
```

The server prints an ephemeral URL and an isolated HOME. In another shell:

```bash
node e2e/verify.mjs <printed-url> <printed-home>
```

The script writes `verification.json` and screenshots into `e2e/screenshots/`. Generated bundles, temporary homes, URLs and screenshots are gitignored.

## Files

- `build.mjs`: copies the production client and builds Host/React harness bundles.
- `server.mjs`: starts the real Host handler with deterministic upstream clients.
- `verify.mjs`: Playwright end-to-end flows and source-record assertions.
