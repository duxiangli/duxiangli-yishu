# Development guide

## Requirements

Node.js 22.19 or newer is required for building, self-checks, the local server, and the test suites.

```bash
npm ci
```

Dev dependencies cover esbuild, Tailwind CLI, React, Tiptap, and TypeScript. For mobile builds, install the mobile dependencies as well:

```bash
npm ci --prefix mobile
```

## Command reference

| Command | Purpose |
| --- | --- |
| `npm run build` | Generate routes, compile CSS, bundle `dist/standalone/` |
| `npm run build:standalone` / `npm run start:standalone` | Build or launch the standalone server |
| `npm run build:desktop` / `npm run start:desktop` | Build or launch the Electron shell |
| `npm run check` | `check.mjs` + i18n + architecture boundaries + `tsc --noEmit` |
| `npm run check:cleanroom` | Reconcile the clean-room manifest with files actually in the repo |
| `npm test` | Unit tests + build + `check.mjs` + standalone smoke |
| `npm run test:cleanroom` | Phase contract tests (exports, browser boundaries, static guards, SSR) |
| `npm run test:p0` | Locks, recovery transactions, trial packs, credential vault, imports |
| `npm run test:audit` | Security audit regressions (three batches) |
| `npm run test:memory` | Memory engine, arc compaction, context evaluation, cold rebuild |
| `npm run test:sync` | Sync merge and desktop sync |
| `npm run test:extended` | Agent V2, multi-provider, ZIP AI, meme library, mobile stages, PBT |
| `npm run test:e2e:ui` | Real-browser E2E for settings and the meme library |
| `npm run test:standalone` | Full standalone regression (smoke suite + import + recovery + offline) |
| `npm run test:desktop` | Desktop build plus Electron smoke |
| `npm run eval:ai` | Retrieval and context evaluation |

## Build pipeline

1. **Routes.** `scripts/build.mjs` scans `src/yanfield/app/api/**/route.ts` and writes `src/generated/routes.js`, mapping paths to handlers. `src/http.ts` loads it into its Trie matcher. This file is generated and ignored; never edit or commit it.
2. **Styles.** `client/app.css` imports Tailwind, declares `@source` roots under `src/yanfield`, and pulls in `src/yanfield/app/globals.css`. `@tailwindcss/cli --minify` produces `client/styles.generated.css`, with module styles such as `EditorStatusBar.module.css` appended.
3. **Bundles.** `scripts/build-standalone.mjs` uses esbuild to produce `dist/standalone/server.mjs` (Node) and `dist/standalone/app.js` (browser), and runs the offline-resource gate that rejects external assets or blocked CDN hosts. `scripts/build-desktop.mjs` additionally builds `dist/desktop/main.cjs` and `preload.cjs`.
4. **Aliases.** `@/` resolves to `src/yanfield/`. During bundling `@/package.json` points at the root manifest so the API and the About dialog read the same version.

## Running a scratch instance

Avoid pointing experiments at your real manuscript database. Start an isolated instance instead:

```bash
npm run build:standalone
YANFIELD_PORT=4761 YANFIELD_DB_PATH=.tmp-test/dataA/yanfield.db npm run start:standalone
```

The terminal prints an **authenticated URL** like `http://127.0.0.1:4761/?token=…`. The plain address lacks the session token and is rejected, so always copy the printed link. Rebuild with `npm run build:standalone` after changing runtime code and restart the process.

## Checking the UI

No browser automation is required for day-to-day work, but headless Chrome can grab quick screenshots:

```bash
chrome --headless=new --no-sandbox --disable-gpu --disable-crash-reporter \
  --user-data-dir=.tmp-test/profile --hide-scrollbars \
  --window-size=1400,950 --screenshot=out.png "http://127.0.0.1:4761/?token=<token>"
```

For interactions such as clicks or streaming output, connect to the `webSocketDebuggerUrl` from `/json/version` and drive CDP with `Runtime.evaluate` and `Input.dispatchMouseEvent`.

## Pitfalls to avoid

**Server modules leaking into the browser bundle.** When exporting helpers from a client component, check what that module imports. If it reaches `repo` (`node:sqlite`), esbuild fails with `Could not resolve "node:sqlite"`. Keep pure helpers in dependency-free modules.

**Encoding and line endings.** Batch edits with scripts must specify UTF-8 and LF explicitly: `io.open(path, "w", encoding="utf-8", newline="\n")`. Avoid Windows PowerShell `Get-Content -Raw` plus `WriteAllText`, which decodes as ANSI and silently corrupts non-ASCII characters.

**Electron as Node.** Some host environments export `ELECTRON_RUN_AS_NODE=1`, turning Electron into plain Node. Clear that variable before `build:desktop`, `test:desktop`, or any Electron smoke test.

## Release checklist

Routine pushes and pull requests only run CI. Bump the version inside a PR:

```bash
npm version patch --no-git-tag-version   # updates package.json and the lockfile only
```

After the PR is merged, tag the merge commit on `main`:

```bash
git checkout main
git pull origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

Only pushing a `v*` tag triggers the [release workflow](../../.github/workflows/release.yml):

1. Verify the tag matches `package.json`.
2. On Linux, install main and mobile dependencies, then run `npm test` and `npm run check`.
3. Generate the SBOM and upload `yishu-sbom.cdx.json`.
4. On Windows, run `test:desktop`, package the NSIS installer with `dist:win -- --publish never`, and write `SHA256SUMS-win.txt`.
5. Publish a GitHub Release from the collected artifacts (tags containing a hyphen are marked prerelease).

`dist/` and `release/` are build outputs and never committed.

## Repository map

```
client/            Shared web shell (app.tsx, app.css, shims)
standalone/        Standalone local server and browser entry
desktop/           Electron main process, preload, update policy
mobile/            Capacitor Android shell and build scripts
deploy/cloud-hub/  Container and reverse-proxy templates
scripts/           Build, check, smoke, and test scripts
src/http.ts        HTTP plumbing (Trie router, auth, JSON, SSE)
src/yanfield/
  app/             Pages and API routes
  components/      UI components grouped by domain
  lib/             Domain logic, SQLite, AI, memory, sync, import/export
docs/              Chinese docs; docs/en/ English docs; docs/adr/ decision records
```

Desktop encryption, the two data directories, `.yanfield` file association, and the updater are described in [Desktop development and distribution](desktop.md).
