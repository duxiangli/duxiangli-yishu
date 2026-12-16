# Architecture

## Runtime shapes

Yishu mounts one domain core into four runtime targets: a standalone local web server, an Electron desktop shell, a containerized Cloud Hub, and an Android Capacitor shell.

| Target | Location | Launch | Access control |
| --- | --- | --- | --- |
| Standalone web | `standalone/` | `node dist/standalone/server.mjs` | Loopback listener plus a random per-run session token |
| Desktop | `desktop/` | `electron dist/desktop/main.cjs` | Embeds the same local server; the window receives the token automatically |
| Cloud Hub | `deploy/cloud-hub/` | Long-lived container behind a reverse proxy | Non-loopback binds require `YANFIELD_ACCESS_TOKEN` (16+ characters) or fail closed |
| Android | `mobile/` | Capacitor shell | QR pairing against the same frontend |

- The standalone server binds `127.0.0.1:4780` by default and prints an `authUrl` carrying a one-time token; opening the bare address is rejected.
- The desktop shell hosts the same service inside a sandboxed `BrowserWindow` and adds a tray icon, single-instance lock, `.yanfield` file association, OS-keychain encryption, and opt-in update checks.
- Cloud Hub places the identical service on a non-loopback interface and enforces the token gate before anything else.
- The mobile tree contains only the shell project, build scripts, and platform settings; UI and logic are shared with the main repository.

## Frontend shell and Shadow DOM

The whole React tree lives inside an **open shadow root** so styles stay isolated from the host page:

1. Compiled CSS defines design tokens on `:host`, `.yf-app`, and `.yf-portal`.
2. Theme changes go through `setThemeRoots([host, mount, portal])` and `applyTheme`, which write `data-theme` on every root.
3. The standalone and desktop builds read the initial theme from localStorage or the OS preference; the mobile shell uses the same settings.

Browser behaviors that shape the code:

- **`@property` registration.** Chrome ignores `@property` rules declared inside a shadow root, yet Tailwind v4 utilities such as `border-*`, `shadow-*`, and `ring-*` rely on `var(--tw-*)` without fallbacks. The entry copies the `@property` blocks into `document.head` once (`registerAtProperties`); without this, borders and shadows vanish.
- **Overlay host.** Menus, dialogs, and toasts render into `.yf-portal`. Because that container sits below the document root, overlay placement and backdrops are computed from the panel host's `getBoundingClientRect()` (`yanfieldPanelBounds()`) instead of viewport-fixed assumptions.
- **Retargeted events.** Document-level listeners see `event.target` retargeted to the shadow host, so "click outside to close" checks use `event.composedPath()` (`isInsideComposedPath`).

## HTTP pipeline and build

`src/yanfield/app/api/**/route.ts` files follow the Next.js route convention (exporting `GET`, `POST`, `PATCH`, or `DELETE`). The build runs in stages:

1. `scripts/build.mjs` scans those files and writes the route table to `src/generated/routes.js`.
2. The same script compiles `client/app.css` (Tailwind plus app styles) with `@tailwindcss/cli` into `client/styles.generated.css` and appends a few module-level styles.
3. `scripts/build-standalone.mjs` uses esbuild to emit `dist/standalone/server.mjs` (Node) and `dist/standalone/app.js` (browser), then enforces an offline-resource gate.
4. `scripts/build-desktop.mjs` adds `dist/desktop/main.cjs` and `preload.cjs`.

At runtime `src/http.ts` resolves `/yanfield/api/*` with a **Trie route tree** (`ROUTE_TREE` and `matchRoute`), preferring static segments over parameter branches, and then applies token auth, error wrapping, JSON serialization, and SSE streaming. The `@/` alias maps to `src/yanfield/`.

## Storage

SQLite via `node:sqlite`; connection logic is split under `src/yanfield/lib/db/`:

- `connection.ts`: process-wide singleton, `busy_timeout = 5000`, WAL, re-entrant SAVEPOINT transactions, schema upgrades, query helpers.
- `schema.ts`: base tables; `migrations.ts`: versioned upgrades (`SCHEMA_VERSION = 19`), snapshotting before migration.
- `backup*.ts`: whole-database backup validation, table manifests, and reference remapping.

The default database path is `Yanfield/yanfield.db` under the user data directory; override it with `YANFIELD_DB_PATH`.

**Do not confuse the two directories:**

| Path | Contents | Notes |
| --- | --- | --- |
| `Yanfield/` under the user data directory | Manuscript database and encrypted credential store | The Data settings page shows the real path; backups follow this directory |
| The desktop shell's pinned `userData` directory | Desktop preferences and OS-encrypted keys | Pinned in `desktop/main.ts` via `app.setName` + `app.setPath("userData", …)`; **never rename, move, or delete** |

Main tables:

| Table | Role |
| --- | --- |
| `novels` / `volumes` / `chapters` | Books, volumes, chapters (HTML prose) |
| `novel_outlines` / `volume_outlines` / `chapter_blueprints` | Three-level outlines and chapter briefs |
| `characters` / `world_settings` / `foreshadows` | Character, world, and foreshadowing cards |
| `story_archives` | Story archive summaries, states, changes, timelines, conflicts |
| `chat_sessions` / `chat_messages` | Assistant conversations and messages |
| `agent_runs` | Multi-step run records, pending changes, statuses |
| `providers` / `app_settings` / `prompt_presets` | Model services, settings, prompt presets |
| `ai_logs` / `word_snapshots` / `writing_daily` | Usage logs, word snapshots, daily net changes (UTC day boundary) |
| `memes` / `meme_subscriptions` / `meme_usages` | Meme library, subscriptions, and usage traces (including the four-axis coordinates and fermentation stage) |

The memory engine derives a separate SQLite database per book at `books/<novelId>/memory.db`, holding character, relationship, and event extractions. Extraction is replayable and can be rebuilt cold. The database is the single source of truth; the UI keeps no draft copies, and pending AI review state is recovered from server run records.

## An AI revision, end to end

```
Author message
  -> POST /yanfield/api/ai/agent (SSE)
  -> runAgent tool loop
       |- read-only lookups: outlines, notes, prior prose, archives
       |- propose_*: prose patches or note patches become pending candidates
       |- round, budget, and retry guards
  -> UI streams reasoning, steps, and candidates
  -> author reviews paragraph by paragraph: keep or revert
  -> explicit apply -> server checks versions and writes in a transaction
  -> undo is available (op:"undo")
```

Writing requests serialize stable reference material first and the current prose plus the immediate task last, with duplicated prose removed, to maximize prefix-cache hits. Agent V2 and the chief-editor mode layer multi-stage orchestration over the same loop and share a 300k token budget across stages; any stage that exceeds the budget is skipped and recorded truthfully.

## Boundaries and guarantees

- **Five-protocol gateway.** `lib/ai/providers/` contains `openai-chat`, `openai-responses`, `anthropic`, `gemini`, and `ollama` adapters; `router.ts` selects routes, `gateway-timeouts.ts` normalizes timeouts, and `security.ts` guards against SSRF. The browser never holds credentials or calls model endpoints directly.
- **Separate credential store.** API keys live in `secrets.enc.json` (OS keychain or AES-256-GCM master key), never in the manuscript database or ordinary backups.
- **Safe merging.** `lib/sync/` implements a diff3 three-way merge; same-paragraph conflicts show a merge preview and keep both sides instead of overwriting silently.
- **Privacy.** No telemetry and no manuscript uploads; context is sent only to the model service you choose when you start an AI request.
- **Iteration.** Server changes need a process restart; browser-only changes reload normally because asset URLs carry content hashes.

See the [architecture decision records](../adr/README.md) for background and [the desktop guide](desktop.md) for shell details.
