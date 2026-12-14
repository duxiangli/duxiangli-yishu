# AGENTS.md

Instructions for AI coding agents working on **易书 Yishu**. Read this file before changing anything. If a request conflicts with these rules, stop and ask the repository owner.

## 1. What this project is

Yishu is a local-first long-form fiction writing desk: a shelf of books, a three-column editor (contents · prose · AI assistant), outlines, character/world/location/foreshadowing notes, story archives, and reviewable AI revisions. One domain core, four runtime targets:

1. **Standalone local web server** (`standalone/server.ts`, `standalone/cli.ts`, `standalone/main.tsx`): runs the `/yanfield/api/*` route table and the React/Shadow-DOM UI on a loopback HTTP server (`127.0.0.1`, default port `4780`) protected by a per-run CSPRNG session token (`yf_session` cookie / `x-yanfield-token`).
2. **Electron desktop shell** (`desktop/main.ts`, `electron-builder.yml`): embeds the standalone local server inside a sandboxed `BrowserWindow` with tray, single-instance lock, `.yanfield` file association, OS keychain encryption (`safeStorage`), portable data mode, and opt-in GitHub Releases update checks.
3. **Cloud Hub** (`deploy/cloud-hub/`): the same service run as a long-lived container behind a reverse proxy, with a fail-closed token gate, so the phone can reconnect at any time.
4. **Android mobile** (`mobile/`): a Capacitor shell that reuses the same frontend, with offline drafts, resume-after-disconnect, and QR-code pairing.

The product is **bilingual (Simplified Chinese and English)**. The UI follows the app language setting; the entry is 「易书」 in Chinese and **Yishu** in English. Manuscripts, book titles, chapter titles, and other author content are never translated. The AI replies in the language the author writes in.

Data is local-first: SQLite (`node:sqlite`, WAL, versioned migrations, `SCHEMA_VERSION = 19`) stores books, notes, conversations, AI runs, and settings; provider API keys live in an independent encrypted vault (`secrets.enc.json` via OS keychain or local AES-256-GCM master key), never in plaintext database backups or snapshots.

## 2. Repository structure

```
client/                 Shared web shell: app.tsx (root React tree), app.css (Tailwind entry),
                        shims/ (next/link + next/navigation stand-ins)
standalone/             Standalone local server (HTTP + loopback session token) and web entry
desktop/                Electron desktop shell (main, preload, preferences, update-policy)
mobile/                 Capacitor Android shell, build scripts, android/ platform project
deploy/cloud-hub/       Container + reverse-proxy templates for the Cloud Hub
src/
  http.ts               HTTP plumbing: auth, JSON, errors, SSE backpressure
  generated/routes.js   Generated route table (git-ignored, do not edit)
  shims/                next/server stand-in used by the bundlers
  yanfield/
    app/                  Pages and API route files
      api/**/route.ts     GET/POST/PATCH/DELETE handlers, discovered at build time
      library/            Shelf page
      novel/[novelId]/    Book overview
      editor/[novelId]/   Three-column editor
      settings/           Settings page
    components/           UI by domain: ai, editor, library, outline, cards, archives,
                          settings, layout, ui (shared kit), brand, diff, landing, home
    lib/                  Domain logic; no JSX except a few helpers
      ai/                 Agent loop, prompts, cost, errors
        providers/          OpenAI Chat, OpenAI Responses, Anthropic, Gemini, Ollama,
                            router, gateway timeouts, SSRF guards
        agent/v2/           Agent V2 loop, builtin tools, chief editor, MCP bridge
      backup/             Recovery journal, atomic restore transactions, preflight checks
      db/                 SQLite schema/migrations (WAL + SAVEPOINT tx) and repositories
      memory/             Deterministic memory engine (books/<novelId>/memory.db)
      sync/               diff3 three-way merge sync engine
      i18n/               Runtime + English dictionaries (see §5.4)
      import/             Multi-format / zip-bomb-safe manuscript import pipeline
      export/             EPUB 3 export
      locks/              Locked-quote anchors and mutation guards
      mcp/                Read-only stdio MCP manager (realpath + shell-wrapper guards)
      memes/              Meme library, subscriptions, and triggers
      secrets/            Encrypted provider vault (secrets.enc.json) and legacy migration
      client/api.ts       Browser API client (REST + SSE, ApiError)
      types.ts            Shared domain types
      defaults.ts         Built-in presets, demo data, provider defaults
      seed.ts             Demo books
scripts/                build*, check*, check-i18n, check-arch, smoke*, unit tests
docs/                   Chinese docs; docs/en/ English docs; docs/adr/ decision records
assets/brand/           Icons, tray images, web manifest
dist/                   Build output (git-ignored, never edit by hand)
electron-builder.yml    Electron NSIS packaging & desktop update feed config
tsconfig.json           Strict full-repo TypeScript check config (`noEmit`)
```

Path alias: `@/` means `src/yanfield/`. Use this alias for imports from the writing desk.

## 3. How it runs

- **Browser half** (`standalone/main.tsx`, and `mobile/src/main.tsx` for the Capacitor shell): attaches an open Shadow DOM to the host element, injects compiled CSS, mounts React, and owns the window. Menus, dialogs, and toasts render into `.yf-portal` inside the shadow root. Clicks outside overlays use `composedPath()` because Shadow DOM retargets `event.target`.
- **Server** (`standalone/server.ts`): serves the static shell with strict CSP + security headers and enforces loopback Host, Origin, `Sec-Fetch-Site`, and a per-run CSPRNG token (`yf_session` cookie or `x-yanfield-token`). The printed `authUrl` carries the token; the bare `http://127.0.0.1:4780` is rejected. Non-loopback binds fail closed unless `YANFIELD_ACCESS_TOKEN` (≥ 16 chars) is set.
- **Routes**: `src/yanfield/app/api/**/route.ts` are scanned by `scripts/build.mjs` into `src/generated/routes.js`. `src/http.ts` dispatches to them.
- **Database & Recovery**: SQLite with `busy_timeout = 5000`, `WAL`, and `SAVEPOINT`-reentrant `tx()`. Whole-workspace restores use Recovery Journal + `WorkspaceMutationLock` (three-phase atomic rollback).
- **Two data directories** — do not conflate them:
  - The manuscript database and the key vault live under `Yanfield/` in the user data directory (override with `YANFIELD_DB_PATH`).
  - Desktop preferences and DPAPI keys live in `%APPDATA%\dsh-yanfield`. `desktop/main.ts` pins this path with `app.setName("dsh-yanfield")` + `app.setPath("userData", …)`. **Never change it** — renaming or relocating breaks the local manuscript database and the encrypted keys.
- **AI & MCP flow**: SSE endpoint → `runAgent` native tool loop (max 20 rounds) → search/read material and stage changes → candidates streamed to the UI → the author keeps or reverts each prose block or note change. Stdio MCP tools are strictly read-only, require `enabled && trusted`, validate `realpath()` against Windows wrappers/shells, and treat tool output as untrusted data.

## 4. Build, test, and local development

Requirements: Node.js ≥ 22.19.

```bash
npm ci
npm run build             # routes → CSS → dist/standalone (server.mjs + app.js + index.html)
npm run typecheck         # strict tsc --noEmit across src/, client/, standalone/, desktop/
npm run check             # manifest, i18n, architecture boundaries, typecheck
npm test                  # unit tests + build + check + standalone smoke
npm run test:p0           # P0 lock, recovery journal/transaction, trial-pack, vault, import tests
npm run test:audit        # three batches of security audit regressions
npm run test:memory       # memory engine, arc compaction, context eval, cold rebuild
npm run test:sync         # sync merge + desktop sync
npm run test:extended     # Agent V2, multi-provider, ZIP AI, meme library, mobile stages, PBT
npm run test:e2e:ui       # real-browser E2E for settings and meme library
npm run test:standalone   # standalone build + M3–M5.3, meme, import, recovery, offline smokes
npm run test:desktop      # desktop build + Electron smoke (keychain, portable, single-instance)
npm run build:desktop     # standalone + desktop bundles
npm run start:standalone  # node dist/standalone/server.mjs
npm run start:desktop     # electron dist/desktop/main.cjs
```

- `npm run build` writes `src/generated/routes.js`, `client/styles.generated.css`, and `dist/`. These are generated; never edit or commit them.
- `node scripts/check-i18n.mjs` and `node scripts/check-arch.mjs` are part of `npm run check`. They fail on missing English entries, duplicate dictionary keys, browser imports of server/SQLite modules, raw `node:sqlite` in routes, or new circular imports in `src/yanfield/lib/`.
- When patching files with Python, always write `newline="\n"`. Python text mode otherwise flips files to CRLF and creates huge diffs.
- **Never rewrite files through PowerShell `Get-Content -Raw` + `[IO.File]::WriteAllText`.** That pair decodes UTF-8 as the ANSI code page and silently corrupts every non-ASCII character. Use the editor's UTF-8 read/write path, or Node's `fs` with an explicit `"utf8"` encoding.
- Keep pure/client helpers free of `node:sqlite`/server imports, or the browser bundle and `check-arch.mjs` will fail.
- The harness may inject `ELECTRON_RUN_AS_NODE=1`, which turns `electron` into plain Node. Strip it before running `build:desktop`, `test:desktop`, or any Electron smoke.

## 5. Engineering rules

### 5.1 TypeScript and React

- Match the surrounding style: TypeScript, two-space indentation, double quotes, no semicolons, `function` declarations for components where the file does so.
- Client components start with `"use client"`. Server-only code must not leak into the browser bundle.
- Use the shared primitives in `src/yanfield/components/ui/kit.tsx` (Button, IconButton, Dialog, Sheet, Select, Toast, ConfirmDialog, Spinner, Tooltip) instead of ad-hoc overlays.
- Keep components accessible: every icon-only control needs an `aria-label`, every dialog a title, every destructive action a confirmation.
- Do not rename domain fields or database columns casually; they cross the server/client boundary and existing databases.

### 5.2 Styling and Shadow DOM

- Use the existing design tokens and Tailwind utilities (`text-ink`, `bg-surface`, `border-line`, `text-ink-2`, …). Do not introduce raw hex colors or a second styling system.
- The whole UI lives in a shadow root. Do not rely on `document.body` for layout, and do not attach global listeners that assume light-DOM targets.
- Menus/dialogs/toasts must render into the existing `.yf-portal` container; fixed overlays are positioned from the panel bounds.
- Test both themes (宣纸 / 夜航) and both narrow (≈860 px) and desktop (≈1440 px) widths when touching layout.

### 5.3 Data and HTTP

- Put SQL in `src/yanfield/lib/db/` repositories, not in components or route files.
- Route handlers return JSON and throw `ApiError` / `notFound()` / `bad()`; `src/http.ts` wraps them into `{ error }`.
- Server error strings are Chinese source strings today. When you add one, also add an English entry in `lib/i18n/en/server.ts`; the client translates at display time (`parseResponse` → `t(message)`). Use `{name}` placeholders, not string concatenation.
- Never expose secrets, API keys, or absolute user paths in errors, logs, or telemetry.
- Long-running AI work streams over SSE; keep cancellation and cleanup paths intact.

### 5.4 Internationalization (highest priority)

Every user-visible string must exist in both languages.

- **Dictionary keys are the Chinese source strings.** English values live in `src/yanfield/lib/i18n/en/<domain>.ts` (`common`, `library`, `editor`, `ai`, `settings`, `cards`, `outline`, `archives`, `landing`, `presets`, `server`). `en.ts` merges them; a later module overrides an earlier one, so do not duplicate a key across domains without checking `node scripts/check-i18n.mjs`.
- In React: `import { useT } from "@/lib/i18n"`, then `const tr = useT()` at the top of the component and `tr("中文原文")` in JSX. Call `tr` during render.
- Outside React (helpers, API client): `import { t } from "@/lib/i18n/core"` and call `t("中文原文")` at the call site. **Never call `t()` at module top level** — it freezes the language at import time.
- Module-level constants (nav items, sort options, help text) keep their Chinese `label`; translate when rendering: `tr(item.label)`.
- Interpolate with named placeholders: `tr("共 {count} 部作品", { count })`. English and Chinese must use the same placeholder names. For plurals use a dictionary value `{ one, other }` and pass `count` (or `n`).
- Do not translate author content: book/volume/chapter titles, manuscript prose, character names, demo manuscripts, or user-entered text. The bundled sample books are Chinese demos by design.
- Verify both directions: switch the app to English and Chinese, reload, and check the shelf, overview, editor chrome, AI panel, settings, dialogs, toasts, and empty states. English chrome must contain no CJK except author content and the brand name 「易书」 where the Chinese name is intentional.

### 5.5 AI prompts and presets

- Built-in presets have Chinese names and Chinese prompt bodies in `lib/defaults.ts`; English prompt bodies live in `lib/ai/preset-en.ts`, keyed by the exact Chinese preset name. Keep placeholder sets identical between the two (`{{novelTitle}}`, `{{context}}`, `{{message}}`, `{{words}}`, …).
- `resolvePreset(..., locale)` selects the English body when the request locale is `en`; the browser sends `locale` from `getYanfieldLocale()`.
- Every system prompt gets a language directive via `withLanguageDirective(prompt, locale)`. Do not add prompts that force a Chinese web-novel style; describe craft, not a language market.
- Do not translate the JSON keys or enum values inside archive-extraction templates.

### 5.6 Documentation

- Keep `README.md` and `README.en.md` in sync. English docs live in `docs/en/`; Chinese docs in `docs/`.
- Use **American English** in English docs (color, license, organize, normalize, center, catalog).
- Refer to real UI labels. If the English UI says **New book**, **Balance**, **AI & context**, the docs must say the same. Do not invent error messages; quote what the code actually emits.
- Every relative link in README/docs must resolve in the repository. Check both languages after editing.
- Do not claim features that are not implemented. If behavior differs between languages, document the difference.

## 6. Git, PR, and release rules

These are hard rules. The repository owner has final say.

1. **Never merge a pull request on your own.** Creating a PR is fine when asked; merging requires an explicit instruction from the owner for that specific PR.
2. **Never push a tag.** A tag push triggers `.github/workflows/release.yml`, which builds the SBOM and the Windows installer and creates a GitHub Release. Only the owner decides when to release.
3. **Never publish to npm**, run `npm publish`, or bump versions as part of routine work unless asked.
4. **Never rewrite public history** (`push --force`, reset `main`, delete merged commits). If something went wrong, add a revert commit and explain it.
5. By default: work on a branch, run `npm test`, show the diff, and wait for review. Push to `main` only when the owner explicitly says to push directly.
6. Do not commit `dist/`, `src/generated/`, `client/styles.generated.css`, `.tmp-test/`, or `.acl-recovery/`.
7. Keep commits focused and messages imperative; match the existing language of recent commits (Chinese is common) or use English if the owner prefers.
8. Before any release: version bump in a PR, merge, then tag the merged commit on `main`. A PR merge alone never publishes.

## 7. Before you call it done

- [ ] `npm test` passes (build, manifest check, i18n check, standalone smoke).
- [ ] Both Chinese and English UIs were opened and visually checked; no untranslated chrome, no truncated buttons, no overlapping text.
- [ ] Narrow (~860 px) and desktop (~1440 px) layouts checked for the screens touched.
- [ ] New user-visible strings have English dictionary entries; `node scripts/check-i18n.mjs` reports 0 missing.
- [ ] Author content is still untranslated; AI output follows the author's language.
- [ ] Docs updated in both languages; every relative link resolves.
- [ ] No generated files or secrets in the diff.
- [ ] The diff and test output are shown to the owner before any push, merge, tag, or publish.

## 8. License and upstream attribution

This project is licensed under [PolyForm Noncommercial 1.0.0](LICENSE) and is a multi-runtime fork of [Yanfield](https://github.com/ZzimaR/Yanfield). The root `LICENSE` file must stay byte-identical, including its required notice:

> Required Notice: Copyright ZzimaR (https://github.com/ZzimaR/Yanfield)

`scripts/check.mjs` enforces that string on every `npm run check`. Thanks to upstream [ZzimaR/Yanfield](https://github.com/ZzimaR/Yanfield) for the interface and domain logic this project is built on.
