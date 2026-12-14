# Architecture

## 1. Shape

Yishu is a local-first long-form writing desk. One domain core, four runtime targets:

```
src/yanfield/            the desk itself (React + domain logic + SQLite access)
├── standalone/          standalone local web server: loopback + one-time session token per run
├── desktop/             Electron shell embedding that same local server
├── deploy/cloud-hub/    Cloud Hub: long-lived container behind a fail-closed token gate
└── mobile/              Capacitor Android shell reusing the same frontend, QR-code pairing
```

- **Standalone web**: `standalone/server.ts` serves the static shell and `/yanfield/api/*` on `127.0.0.1` (default `4780`). The `authUrl` printed at startup carries a one-time token; the bare address is rejected.
- **Desktop shell**: `desktop/main.ts` starts the same server inside a sandboxed `BrowserWindow` and attaches the token automatically, plus tray, single-instance lock, `.yanfield` file association, keychain encryption, and opt-in update checks.
- **Cloud Hub**: the same service on a non-loopback bind. It requires `YANFIELD_ACCESS_TOKEN` (≥ 16 chars) or it fails closed without ever opening the database.
- **Mobile**: `mobile/` holds only the shell project and build scripts; UI and logic come from the main repository.

## 2. Why Shadow DOM

The whole React tree lives in an open shadow root, which keeps the style world isolated from the host page and makes the theme one controllable layer:

1. every design token is defined on `:host, .yf-app, .yf-portal`;
2. theming writes `data-theme` onto each root via `setThemeRoots([host, mount, portal])` + `applyTheme`;
3. standalone and desktop read the theme from localStorage / system preference; the mobile shell follows the same setting.

**Browser quirk worth knowing**: Chrome does not register `@property` rules declared inside a shadow root. Tailwind v4 utilities such as `border-*`, `shadow-*` and `ring-*` compile to `var(--tw-*)` with no fallback, so the entry copies every `@property` block from the CSS into `document.head` once (`registerAtProperties`). Without that, all borders and shadows disappear.

Menus, dialogs and toasts render into `.yf-portal` (a fixed container inside the shadow root). Because it is not a direct child of the document, positioning and overlay bounds are computed from the panel host element's `getBoundingClientRect()` (`yanfieldPanelBounds()`); otherwise fixed overlays would cover the whole window.

Shadow DOM also retargets `event.target` for document-level listeners, so "click outside to close" would treat clicks inside an overlay as outside. Those components use `event.composedPath()` instead (`isInsideComposedPath`).

## 3. Routes and build

`src/yanfield/app/api/**/route.ts` are Next.js-style route files exporting `GET` / `POST` / `PATCH` / `DELETE`. `scripts/build.mjs`:

1. scans them and generates `src/generated/routes.js` (a `path → handlers` table);
2. compiles `client/app.css` (Tailwind + the writing desk's `globals.css`) with `@tailwindcss/cli` into `client/styles.generated.css` and appends a small module CSS file;
3. aliases `@/` to `src/yanfield/`, for imports from the writing desk and every entry point.

`scripts/build-standalone.mjs` then bundles `dist/standalone/server.mjs` (Node) and `dist/standalone/app.js` (browser) with esbuild and runs the offline resource gate (no external resources, no banned CDN domains in the artifacts). `scripts/build-desktop.mjs` adds `dist/desktop/main.cjs` and `preload.cjs`.

`src/http.ts` maps `/yanfield/api/*` onto that table, with auth, error wrapping and SSE streaming.

## 4. Data

SQLite (`node:sqlite`, WAL + SAVEPOINT), default `Yanfield/yanfield.db` under the user data directory; override with `YANFIELD_DB_PATH`. `SCHEMA_VERSION = 19`.

**Two data directories — do not conflate them:**

| Directory | Contents | Notes |
| --- | --- | --- |
| `Yanfield/` under the user data directory | Manuscript database and encrypted credential vault | `Settings → Data` shows the real path |
| `%APPDATA%\dsh-yanfield` | Desktop preferences and DPAPI keys | Pinned by `desktop/main.ts` via `app.setName` + `app.setPath("userData", …)`; **never rename or relocate it** |

| Table | Contents |
| --- | --- |
| `novels` / `volumes` / `chapters` | novels, volumes, chapters (prose as HTML) |
| `novel_outlines` / `volume_outlines` / `chapter_blueprints` | three-level outline and blueprints |
| `characters` / `world_settings` / `foreshadows` | notes |
| `story_archives` | summaries, states, changes, timeline, conflicts |
| `chat_sessions` / `chat_messages` | AI conversations |
| `agent_runs` (with change payloads) | multi-step runs, candidate changes, state |
| `providers` / `app_settings` / `prompt_presets` | model services, settings, presets |
| `ai_logs` / `word_snapshots` | usage log, global word snapshots |
| `writing_daily` | per-book daily net manuscript changes; UTC day boundaries, included in book backups |
| `memes` / `meme_subscriptions` / `meme_usages` | meme library, category subscriptions, and occurrence trail; since v19 `memes` carries 4D coordinates and the fermentation stage, and `meme_usages` carries scene summary, linked characters, and physical anchor (all added columns are nullable, so older rows stay valid) |

**The memory engine** derives a separate SQLite database per work outside the main one: `books/<novelId>/memory.db`, holding extracted characters, relationships, and events. Extraction is replayable and can be cold-rebuilt after deletion.

The database is the single source of truth; the UI keeps no draft copy (review state is restored from the run record on the server).

## 5. One AI edit, end to end

```
user message
  → POST /yanfield/api/ai/agent (SSE)
  → runAgent decision loop
      ├─ read notes (read-only, on demand)
      ├─ propose_changes (prose diff / note patches → pending candidates)
      └─ round, budget and repeated-failure guards
  → UI streams progress and candidates
  → inline review: keep / revert per paragraph
  → confirm → POST /yanfield/api/ai/agent/:id/apply (version check + transaction)
  → optional undo (op:"undo")
```

Prose requests are serialized with stable notes first, current prose and task last, deduplicating repeated prose to improve prefix-cache hits.

Agent V2 and Chief Editor mode layer multi-stage orchestration on top of that loop: a 300k token budget is shared across stages, and over-budget stages are skipped and recorded honestly.

## 6. Boundaries

- **Five-protocol AI gateway**: `src/yanfield/lib/ai/providers/` holds OpenAI Chat, OpenAI Responses, Anthropic, Gemini, and Ollama adapters plus their compatible endpoints; `router.ts` unifies routing, `gateway-timeouts.ts` unifies timeouts and the error contract, and `security.ts` handles SSRF guards. The browser never sees credentials and never talks to a model service directly.
- **Credentials**: API keys live in the independent encrypted vault `secrets.enc.json` (OS keychain or a local AES-256-GCM master key), never in the manuscript database or ordinary backups.
- **Sync**: `src/yanfield/lib/sync/` is a diff3 three-way merge engine; same-paragraph conflicts produce a merge preview and keep both ends instead of overwriting silently.
- No telemetry, no upload of manuscripts. Context is only sent when you actually send an AI request, to the model service you selected.
- Server-side changes require restarting the service process; browser-side changes only need a refresh (asset URLs carry a content hash).
- Key security and engineering decisions are documented in [Architecture Decision Records (ADRs)](../adr/README.md).
