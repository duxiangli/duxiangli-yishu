# AGENTS.md

Instructions for AI coding agents working on **Yishu / dsh-yanfield**. Read this file before changing anything. If a request conflicts with these rules, stop and ask the repository owner.

## 1. What this project is

Yishu is a local-first long-form fiction writing desk built around three shared runtime targets:
1. **DeepSeek Harness (DSH) plugin** (`src/host.ts`, `client/`): adds a shelf of books, three-column editor (contents · prose · AI assistant), outlines, character/world/location/foreshadowing notes, story archives, and reviewable AI revisions to the Harness sidebar.
2. **Standalone local web server** (`standalone/server.ts`, `standalone/cli.ts`, `standalone/main.tsx`): runs the same `/yanfield/api/*` route table and React/Shadow-DOM UI on a loopback HTTP server (`127.0.0.1`) protected by a per-run CSPRNG session token (`yf_session` cookie / `x-yanfield-token`).
3. **Electron desktop shell** (`desktop/main.ts`, `electron-builder.yml`): embeds the standalone local server inside a sandboxed `BrowserWindow` with tray, single-instance lock, `.yanfield` file association, OS keychain encryption (`safeStorage`), portable data mode, and opt-in GitHub Releases update checks (`origin` = `duxiangli/dsh-yanfield` for desktop releases; `upstream` = `ZzimaR/dsh-yanfield` for DSH plugin metadata).

The product is **bilingual (Simplified Chinese and English)**. The UI follows the DSH or app language setting; the sidebar/app entry is 「易书」 in Chinese and **Yanfield** in English. Manuscripts, book titles, chapter titles, and other author content are never translated. The AI replies in the language the author writes in.

Data is local-first: SQLite (`node:sqlite`, WAL, versioned migrations) stores books, notes, conversations, AI runs, and settings; provider API keys live in an independent encrypted vault (`secrets.enc.json` via OS keychain or local AES-256-GCM master key) or DSH host credentials, never in plaintext database backups or snapshots.

## 2. Repository structure

```
client/                 DSH browser half: Shadow DOM mount, slot registration, CSS entry
  index.tsx             Attaches the shadow root, injects CSS, mounts React, registers slots
  app.tsx               Root React tree: toast/save-guard providers, page routing
  app.css               Tailwind entry + generated styles import
standalone/             Standalone local server (HTTP + loopback session token) and web entry
desktop/                Electron desktop shell (main, preload, preferences, update-policy)
site/                   Static landing/marketing site build inputs
src/
  host.ts               DSH host half: plugin manifest, /yanfield router, model/account bridge
  http.ts               HTTP plumbing: auth, JSON, errors, SSE backpressure
  generated/routes.js   Generated route table (git-ignored, do not edit)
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
      ai/                 Agent loop, prompts, providers, probes, RAG, presets, cost, errors
      backup/             Recovery journal, atomic restore transactions, preflight checks
      db/                 SQLite schema/migrations (WAL + SAVEPOINT tx) and repositories
      i18n/               Runtime + English dictionaries (see §5.4)
      import/             Multi-format / zip-bomb-safe manuscript import pipeline
      locks/              Locked-quote anchors and mutation guards
      mcp/                Read-only stdio MCP manager (realpath + shell-wrapper guards)
      memes/              Meme library, subscriptions, and triggers
      secrets/            Encrypted provider vault (secrets.enc.json) and legacy migration
      client/api.ts       Browser API client (REST + SSE, ApiError)
      types.ts            Shared domain types
      defaults.ts         Built-in presets, demo data, provider defaults
      seed.ts             Demo books
scripts/                build*, check*, check-i18n, check-arch, smoke*, unit tests
locale/{en,zh}.json     Plugin-market metadata (title/description)
docs/                   Chinese docs; docs/en/ English docs; docs/screenshots/
dist/                   Build output (git-ignored, never edit by hand)
cordis.patch.yml        DSH composition patch (plugin id: yanfield)
electron-builder.yml    Electron NSIS packaging & desktop update feed config
tsconfig.json           Strict full-repo TypeScript check config (`noEmit`)
```

Path alias: `@/` means `src/yanfield/`. Use this alias for imports from the writing desk.

## 3. How it runs

- **Browser half** (`client/index.tsx` / `standalone/main.tsx`): attaches an open Shadow DOM to the host element, injects compiled CSS, mounts React, and registers DSH slots (or owns the window in standalone/desktop). Menus, dialogs, and toasts render into `.yf-portal` inside the shadow root. Clicks outside overlays use `composedPath()` because Shadow DOM retargets `event.target`.
- **Host / Server**:
  - DSH (`src/host.ts`): exports `{ name, apply }`; mounts `/yanfield/*` on the DSH `webServer`, reuses Harness session auth, and bridges models/account lazily via `ctx.inject(["llm"], …)`.
  - Standalone (`standalone/server.ts`): serves static shell with strict CSP + security headers and enforces loopback Host, Origin, `Sec-Fetch-Site`, and per-run CSPRNG token (`yf_session` cookie or `x-yanfield-token`).
- **Routes**: `src/yanfield/app/api/**/route.ts` are scanned by `scripts/build.mjs` into `src/generated/routes.js`. `src/http.ts` dispatches to them.
- **Database & Recovery**: SQLite (`$DSH_HOME/yanfield/yanfield.db` in DSH, userData in standalone/desktop, override with `YANFIELD_DB_PATH` or `dataDir`) with `busy_timeout = 5000`, `WAL`, and `SAVEPOINT`-reentrant `tx()`. Whole-workspace restores use Recovery Journal + `WorkspaceMutationLock`.
- **AI & MCP flow**: SSE endpoint → `runAgent` native tool loop (max 20 rounds) → search/read material and stage changes → candidates streamed to the UI → the author keeps or reverts each prose block or note change. Stdio MCP tools are strictly read-only, require `enabled && trusted`, validate `realpath()` against Windows wrappers/shells, and treat tool output as untrusted data.

## 4. Build, test, and local development

Requirements: Node.js ≥ 22.19 and (for DSH mode) DSH ≥ 0.2.1-rc.5.

```bash
npm ci
npm run build             # routes → CSS → dist/host.js + dist/client.js
npm run typecheck         # strict tsc --noEmit across src/, client/, standalone/, desktop/
npm run check             # manifest, README, i18n, architecture boundaries, typecheck
npm run smoke             # boots the DSH host handler in a temp dir and exercises endpoints
npm test                  # unit tests + build + check + DSH smoke
npm run test:p0           # P0 lock, recovery journal/transaction, trial-pack, vault, import tests
npm run test:standalone   # standalone build + M3–M5.3, meme, import, recovery, offline smokes
npm run test:desktop      # desktop build + Electron smoke (keychain, portable, single-instance)
```

- `npm run build` writes `src/generated/routes.js`, `client/styles.generated.css`, and `dist/`. These are generated; never edit or commit them.
- The DSH dev server caches the loaded client bundle. After `npm run build`, restart the dev instance and disable the browser cache before judging UI changes.
- `node scripts/check-i18n.mjs` and `node scripts/check-arch.mjs` are part of `npm run check`. They fail on missing English entries, duplicate dictionary keys, browser imports of server/SQLite modules, raw `node:sqlite` in routes, or new circular imports in `src/yanfield/lib/`.
- When patching files with Python, always write `newline="\n"`. Python text mode otherwise flips files to CRLF and creates huge diffs.
- Keep pure/client helpers free of `node:sqlite`/server imports, or the browser bundle and `check-arch.mjs` will fail.

## 5. Engineering rules

### 5.1 TypeScript and React

- Match the surrounding style: TypeScript, two-space indentation, double quotes, no semicolons, `function` declarations for components where the file does so.
- Client components start with `"use client"`. Server-only code must not leak into the browser bundle.
- Use the shared primitives in `src/yanfield/components/ui/kit.tsx` (Button, IconButton, Dialog, Sheet, Select, Toast, ConfirmDialog, Spinner, Tooltip) instead of ad-hoc overlays.
- Keep components accessible: every icon-only control needs an `aria-label`, every dialog a title, every destructive action a confirmation.
- Do not rename domain fields or database columns casually; they cross the host/client boundary and existing databases.

### 5.2 Styling and Shadow DOM

- Use the existing design tokens and Tailwind utilities (`text-ink`, `bg-surface`, `border-line`, `text-ink-2`, …). Do not introduce raw hex colors or a second styling system.
- The whole UI lives in a shadow root. Do not rely on `document.body` for layout, and do not attach global listeners that assume light-DOM targets.
- Menus/dialogs/toasts must render into the existing `.yf-portal` container; fixed overlays are positioned from the panel bounds.
- Test both themes (rice paper / night sail) and both narrow (≈860 px) and desktop (≈1440 px) widths when touching layout.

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
- Verify both directions: switch DSH to English and Chinese, reload, and check the sidebar entry, shelf, overview, editor chrome, AI panel, settings, dialogs, toasts, and empty states. English chrome must contain no CJK except author content and the brand name 「易书」 where the Chinese name is intentional.

### 5.5 AI prompts and presets

- Built-in presets have Chinese names and Chinese prompt bodies in `lib/defaults.ts`; English prompt bodies live in `lib/ai/preset-en.ts`, keyed by the exact Chinese preset name. Keep placeholder sets identical between the two (`{{novelTitle}}`, `{{context}}`, `{{message}}`, `{{words}}`, …).
- `resolvePreset(..., locale)` selects the English body when the request locale is `en`; the browser sends `locale` from `getYanfieldLocale()`.
- Every system prompt gets a language directive via `withLanguageDirective(prompt, locale)`. Do not add prompts that force a Chinese web-novel style; describe craft, not a language market.
- Do not translate the JSON keys or enum values inside archive-extraction templates.

### 5.6 Documentation and screenshots

- Keep `README.md` and `README.en.md` in sync. English docs live in `docs/en/`; Chinese docs in `docs/`.
- Use **American English** in English docs (color, license, organize, normalize, center, catalog).
- Refer to real UI labels. If the English UI says **New book**, **Balance**, **AI & context**, the docs must say the same. Do not invent error messages; quote what the code actually emits.
- Screenshots: 1440×900 PNG, under ~300 KB, English UI for `docs/screenshots/en-*.png`; keep `docs/screenshots/README.md` in sync.
- Every relative link in README/docs must resolve in the repository. Check both languages after editing.
- Do not claim features that are not implemented. If behavior differs between languages, document the difference.

## 6. Git, PR, and release rules

These are hard rules. The repository owner has final say.

1. **Never merge a pull request on your own.** Creating a PR is fine when asked; merging requires an explicit instruction from the owner for that specific PR.
2. **Never push a tag.** A tag push triggers `.github/workflows/release.yml`, which creates a GitHub Release and publishes to npm. Only the owner decides when to release.
3. **Never publish to npm**, run `npm publish`, or bump versions as part of routine work unless asked.
4. **Never rewrite public history** (`push --force`, reset `main`, delete merged commits). If something went wrong, add a revert commit and explain it.
5. By default: work on a branch, run `npm test`, show the diff, and wait for review. Push to `main` only when the owner explicitly says to push directly.
6. Do not commit `dist/`, `src/generated/`, `client/styles.generated.css`, `.tmp-test/`, or `.acl-recovery/`.
7. Keep commits focused and messages imperative; match the existing language of recent commits (Chinese is common) or use English if the owner prefers.
8. Before any release: version bump in a PR, merge, then tag the merged commit on `main`. A PR merge alone never publishes.

## 7. Before you call it done

- [ ] `npm test` passes (build, manifest check, i18n check, smoke).
- [ ] Both Chinese and English UIs were opened and visually checked; no untranslated chrome, no truncated buttons, no overlapping text.
- [ ] Narrow (~860 px) and desktop (~1440 px) layouts checked for the screens touched.
- [ ] New user-visible strings have English dictionary entries; `node scripts/check-i18n.mjs` reports 0 missing.
- [ ] Author content is still untranslated; AI output follows the author's language.
- [ ] Docs updated in both languages; links resolve; screenshots match the real UI.
- [ ] No generated files or secrets in the diff.
- [ ] The diff and test output are shown to the owner before any push, merge, tag, or publish.
