# Development

## 1. Requirements

- Node.js ≥ 22.19 (used for building, checks, and running the local service).

```bash
npm ci
```

Build dependencies only (esbuild, Tailwind CLI, React types). Installing never runs lifecycle scripts.

## 2. Commands

| Command | What it does |
| --- | --- |
| `npm run build` | generate routes → compile CSS → bundle `dist/standalone/` |
| `npm run check` | manifest checks (package.json, LICENSE notice, brand assets, English dictionary, `dist/standalone` artefacts) + i18n + architecture boundaries + typecheck |
| `npm test` | unit tests + build + `check.mjs` + standalone smoke |
| `npm run build:standalone` / `npm run start:standalone` | build / start the local standalone service only |
| `npm run build:desktop` / `npm run start:desktop` | build / start the Electron desktop shell |
| `npm run test:p0` | locks, recovery journal / transaction, trial pack, vault, import |
| `npm run test:audit` | three batches of security audit regressions |
| `npm run test:memory` | memory engine, arc compaction, context eval, cold rebuild |
| `npm run test:sync` | sync merge and desktop sync |
| `npm run test:extended` | Agent V2, multi-provider, ZIP AI, meme library, mobile stages, PBT |
| `npm run test:e2e:ui` | real-browser E2E for settings and meme library |
| `npm run test:standalone` | full standalone regression (M3–M5.3, import, recovery, offline) |
| `npm run test:desktop` | desktop build + Electron smoke |

## 3. Build chain

`scripts/build.mjs` does three things:

1. **Routes**: scan `src/yanfield/app/api/**/route.ts` and emit `src/generated/routes.js` (`{ path: { GET, POST, … } }`). Generated, git-ignored.
2. **Styles**: `client/app.css` imports Tailwind, `@source`s `src/yanfield`, then imports the writing desk's `globals.css`; `@tailwindcss/cli --minify` writes `client/styles.generated.css` and the module CSS is appended.
3. **Alias**: `@/` points to `src/yanfield/`, for imports from the writing desk and every entry point.

`scripts/build-standalone.mjs` bundles `dist/standalone/server.mjs` (Node) and `dist/standalone/app.js` (browser) with esbuild and runs the offline resource gate (no external resources, no banned CDN domains in the artifacts). `scripts/build-desktop.mjs` adds `dist/desktop/main.cjs` and `preload.cjs`.

The build resolves `@/package.json` to the root manifest, so the API and the About page share one version number.

## 4. Two traps

**1. Do not drag server modules into the browser bundle.**
When exporting helpers used by client components, check the module's imports. A helper living next to `repo` (`node:sqlite`) makes esbuild fail with `Could not resolve "node:sqlite"`. Keep pure helpers in dependency-free modules.

**2. Always write explicit encoding and LF from scripts.**
When patching sources with Python, use `io.open(path, "w", encoding="utf-8", newline="\n")`; otherwise the whole file flips to CRLF and the diff explodes. **Never rewrite files through PowerShell `Get-Content -Raw` + `[IO.File]::WriteAllText`** — that pair decodes UTF-8 as the ANSI code page and silently corrupts every non-ASCII character.

## 5. Local development instance

Run a separate instance so you never touch the one you actually use.

1. Build and start the service:

   ```bash
   npm run build:standalone
   YANFIELD_PORT=4761 YANFIELD_DB_PATH=.tmp-test/dataA/yanfield.db npm run start:standalone
   ```

   Point `YANFIELD_DB_PATH` at an isolated database so your real manuscript is never touched.

2. The log prints a **tokenized URL** (`http://127.0.0.1:4761/?token=…`). The bare address is rejected, so use that link.

3. Run `npm run build:standalone` and restart the instance after changing runtime code.

## 6. Visual verification (optional)

The repo does not depend on browser automation, but a headless Chrome screenshot is handy:

```bash
chrome --headless=new --no-sandbox --disable-gpu --disable-crash-reporter \
  --user-data-dir=.tmp-test/profile --hide-scrollbars \
  --window-size=1400,950 --screenshot=out.png "http://127.0.0.1:4761/?token=<token>"
```

For interaction (clicks, waiting on streaming output) drive CDP directly: connect to the `webSocketDebuggerUrl` from `/json/version` and send `Runtime.evaluate` / `Input.dispatchMouseEvent`.

## 7. Release checklist

Branch pushes and PRs run CI. Bump the version in the PR itself (never on `main` after the fact):

```bash
npm version patch --no-git-tag-version   # updates package.json and the lockfile only
```

Merge the PR first, then tag the merged commit:

```bash
git checkout main
git pull origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

**Pushing the tag is what triggers the release**; a PR merge alone never publishes.

Pushing a `v*` tag makes the [release workflow](../../.github/workflows/release.yml) verify the tag against the package version, then run `npm ci` / `npm test` / `npm run check` and generate the SBOM on Linux, run `test:desktop` and `dist:win` on Windows to produce the installer and checksums, and finally create the GitHub Release. Bump with `patch` / `minor` / `major` as needed.

`dist/` is generated by the build and never committed.

## 8. Layout

```
client/            shared web shell: app.tsx, app.css, shims/
standalone/        standalone local server and web entry
desktop/           Electron desktop shell
mobile/            Capacitor Android shell and build scripts
deploy/cloud-hub/  container and reverse-proxy templates for the Cloud Hub
scripts/           build / check / smoke / tests
src/http.ts        HTTP plumbing: auth, JSON, errors, SSE
src/yanfield/
  app/             pages and API routes (Next-style)
  components/      UI: editor / ai / library / settings / ui(kit)
  lib/             domain types, SQLite, repo, AI provider / agent / diff / memory / sync
docs/              features, AI and cost, architecture, development, FAQ, desktop, ADRs
```

## 9. Standalone and desktop builds

See [Desktop development and distribution](desktop.md) for OS key encryption, the data directory split, `.yanfield` file association, updates, and distribution.
