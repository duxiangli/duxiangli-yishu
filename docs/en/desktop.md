# Standalone and desktop builds

This document covers Yishu's two local runtime forms: the plain local web service and the Electron desktop shell. Both share the same domain core and route table; the desktop shell simply wraps the local service in a sandboxed window.

## Build and run

Requirements: Node.js ≥ 22.19. The current pins are Electron 45.5.0 (Node 24.22.3 with working `node:sqlite`) and electron-builder 26.18.0.

- `npm ci`: install dependencies.
- `npm run build:desktop`: build the standalone web app and desktop shell into `dist/desktop/` and `dist/standalone/`.
- `npm run start:desktop`: launch Electron in development mode.
- `npm run test:desktop`: build and run the desktop smoke test (OS encryption, key codec, staged backup, single-instance lock).
- `npm run dist:win`: produce a Windows NSIS installer in `release/`.

Plain local service: run `npm run build:standalone`, then `npm run start:standalone`. **Open the tokenized link printed in the terminal** (`http://127.0.0.1:4780/?token=…`). The bare address `http://127.0.0.1:4780` carries no one-time session token and is rejected. A fresh token is generated on every start.

## Desktop shell behavior

- The main process runs a loopback-only server bound to `127.0.0.1`. The renderer uses Chromium with context isolation and sandboxing; the page has no Node access.
- Single-instance lock: a second launch focuses the existing window. Windows file arguments and macOS `open-file` events are forwarded to that instance.
- Closing the window hides it to the tray by default. Quit from the tray or application menu to end the process.
- The application menu provides Open backup, Reload, Zoom, Full screen, Check for updates, Documentation, and About.
- The desktop window attaches the session token automatically, so there is no link to paste.

## Data directory split

| Directory | Contents | Notes |
| --- | --- | --- |
| `%APPDATA%\Yanfield` | Manuscript database `yanfield.db` and encrypted vault `secrets.enc.json` | `YANFIELD_DB_PATH` overrides the database file |
| `%APPDATA%\dsh-yanfield` | Desktop preferences and DPAPI keys (Electron `userData`) | Pinned by `desktop/main.ts` via `app.setName("dsh-yanfield")` + `app.setPath("userData", …)`; **never rename or relocate it** |

Database schema version: `SCHEMA_VERSION = 19`.

## API key vault

Provider API keys are no longer written to SQLite. The `providers.api_key` column remains for schema compatibility but is always empty; keys are stored by `provider.id` in `secrets.enc.json` in the data directory, physically separate from the manuscript database.

- **Desktop**: keys are encrypted with the system `safeStorage` service (Windows DPAPI / macOS Keychain / Linux libsecret), `secretStorageMode=os_keychain`. If system encryption is unavailable, Yishu falls back to a local master-key file (AES-256-GCM) with an explicit warning instead of storing plaintext.
- **Standalone**: AES-256-GCM with `secrets.master.key` in the same folder (`local_encrypted_vault`). Keeping the key and ciphertext together protects against accidentally backing up or copying the database/WAL, but **not against copying the whole data directory**. Set `YANFIELD_SECRET_KEY` to inject the master key externally (`env_master_key`); no master-key file is written in that mode.
- **Cloud Hub / container**: with `YANFIELD_IN_DSH=1`, `DEEPSEEK_API_KEY` is never written to the database or vault; it is resolved read-only from the environment at runtime (`host_env`). Custom provider keys saved by the user still go to the separate vault.
- On cold start, legacy `providers.api_key` values are moved into the vault, verified by reading them back, then cleared from SQLite with `wal_checkpoint(TRUNCATE)` + `VACUUM` to remove residual plaintext.
- Changing `YANFIELD_SECRET_KEY`, a missing master-key file, or a decryption failure fails closed: Yishu refuses to overwrite the vault and returns `SECRET_STORE_UNAVAILABLE` / `SECRET_DECRYPT_FAILED`; re-enter the key.
- On POSIX, `secrets.enc.json` and `secrets.master.key` are restricted to `0600`. Windows relies on the current user's directory ACL; it does not claim POSIX `0600` semantics.
- A backup containing keys requires full-library scope, explicit `includeKeys=true`, and a password of at least 8 characters. Export injects plaintext from the vault; import writes keys back to the vault while the database stays empty. A keyless restore keeps a local key with the same provider id or endpoint.
- The vault is not migrated with the database. Use a key-inclusive backup to move keys, or re-enter them on the target machine.
- **MCP `args`, AI log previews, chats, and manuscript text are outside the vault**: never put secrets in MCP arguments or prose. Keyless backups redact common secret forms in MCP arguments but do not scan author text; treat key-inclusive backups as sensitive files.
- Provider endpoints cannot contain usernames/passwords or secret query parameters, and remote plaintext HTTP with a key is rejected. Changing the endpoint or service type requires re-entering the API key so a stored key is never forwarded to a new endpoint.
- Electron 45 deprecates the synchronous `safeStorage` API. The current major pin uses the synchronous interface; a later upgrade should move to an async codec.

## `.yanfield` file association

The NSIS installer registers `.yanfield`. Double-clicking a backup works as follows:

1. The existing instance receives the file path, or the app starts if it is not running.
2. The main process stages the file in memory (unguessable ID, five-entry cap, ten-minute TTL, never persisted).
3. The renderer fetches it through `#import-backup=<id>` and opens Settings → Data → Import backup.
4. The normal preview, fingerprint check, and confirmation flow still applies; nothing is restored automatically.

The plain local service has no staged entries, so the endpoint returns 404 there.

## First-run wizard

The standalone/desktop app shows a wizard on first launch: choose the official DeepSeek API, a local OpenAI-compatible service, or offline demo. Local services accept a base URL, model ID, context window, and optional key, with a capability probe before saving. Completion is stored in `AppSettings.standaloneSetupCompleted`, so it survives port changes and restarts; it can be skipped.

## Capability probing and degradation

`POST /api/providers/probe` checks connectivity, streaming, native tool calls, and context metadata. Results are stored on the model's `capabilities`.

- Tools supported: the normal multi-step read/propose/review loop runs.
- Tools unsupported: the app falls back to a single-pass reply and never changes manuscripts automatically.
- Non-streaming only: the provider retries with non-streaming completion and converts it back into the normal event stream.
- The official DeepSeek endpoint requires a key; local/custom compatible endpoints may use a blank key.

## Portable mode

Settings → Data includes a portable-mode switch through a narrow preload IPC bridge:

- Enable: SQLite `VACUUM INTO` copies the current database consistently to `data/yanfield.db` beside the app, writes `portable-mode.json`, and restarts.
- Disable: the marker is removed and the app restarts on the system user data directory; the portable folder and existing data are kept.
- Development mode uses a folder under Electron userData. Tests can override it with `YANFIELD_PORTABLE_DIR` / `YANFIELD_PORTABLE_MARKER`.

## Scheduled backups

Settings → Data → Scheduled backups supports daily/weekly frequency, run time, keeping 3/7/14/30 files, and Back up now. The app checks once a minute while running. Files are written atomically to `backups/` under the data directory and old files are pruned.

Scheduled backups **exclude API keys**. Use the manual encrypted backup for a complete migration.

## Full-text search (FTS5)

Book-wide search uses a SQLite FTS5 trigram index for Chinese substring matching and BM25 ranking. Triggers keep novels, chapters, characters, world settings, locations, foreshadows, and archives in sync. Queries shorter than three characters fall back to LIKE. The editor's Ctrl/⌘ + K command palette uses the same endpoint.

## Local RAG

Settings → AI & context → Local RAG configures an OpenAI-compatible embedding service, model, and recall count, with per-book index rebuilding.

- Prose is chunked into roughly 900-character overlapping passages; vectors are stored as TEXT JSON for backup compatibility.
- Indexing sends text chunks to the selected embedding service, as disclosed in the UI.
- Recall defaults to passages before the current chapter to avoid future spoilers; stale chunks are filtered by content hash.
- Both the agent's initial context and prose-writing subcalls receive semantic reference material. Missing indexes or unavailable services fall back to the original flow.

## Knowledge graph and timeline

The editor's left panel has a new Story tab: character relationships, world/location hierarchy, and foreshadow planting/payoff edges with explicit structural bases. Dangling references, orphan archives, and duplicate archives appear as data notes. The timeline follows current volume/chapter order and preserves each archive's story time and events. This first version is read-only and does not infer relationships from free text.

## Multi-model comparison

The AI panel header has a Multi-model comparison Sheet. Choose 2–4 models to generate the same prompt in parallel and inspect results side by side. Results are temporary, never written to sessions, and never applied automatically. Each lane has independent error/timeout handling; stopping cancels every in-flight request.

## High-frequency writing enhancements (M4.1)

- **Spark inbox**: global, book, and chapter-scoped notes with manual or dictated input, editing, completion, deletion, and one-click conversion to golden snippets. Notes work offline and travel in backups.
- **Dictation**: browser/OS SpeechRecognition with a text-input fallback. The UI discloses that an online recognition service may be used and never sends dictation to AI automatically.
- **Ambient sound and sprint**: locally generated rain, waves, and study noise; 15/25/45/60-minute sprints with word targets. Timing uses a monotonic clock and stays accurate after background throttling.
- **Read-aloud proofreading**: sentence-level playback of the live draft with rate, system voice, and character voice rotation. Click a sentence to jump; stopping or changing chapters cancels playback.
- **Tear-out reference windows**: outlines, reference packs, archives, and golden snippets can be detached into draggable, resizable, minimizable FloatWindows owned by the workbench rather than the left drawer.
- **Style assets**: global style DNA, forbidden words, and private golden snippets are injected into agents and prose-writing calls with a total prompt budget. Snippets guide style only and never override author instructions.

## Story workbench (M4.2)

- **Foreshadow board**: four columns for planted, advancing, paid, and dropped items. Drag cards or use status buttons; saves reuse the foreshadow API's timestamp conflict checks.
- **Story lanes**: compare main-plot beats and each foreshadow's planted-to-payoff span in global volume/chapter order.
- **Pacing chart**: overlay chapter word count, estimated story intensity, and archive conflicts. Intensity combines suspense, twists, word count, and conflicts; chapters without an authored outline have no intensity point.
- **Graph timeline slider**: hide future chapters and foreshadows by chapter progress in the relationship-graph Sheet and filter the story timeline with it. Book data is never modified.
- **Scene pack**: gather revealed characters, places, related world settings, active foreshadows, and the previous chapter's archive from the current scene plan. Hidden, unrevealed, resolved, and future materials are excluded.
- **Send to AI**: the pack travels as a separate context field, not as author instructions or chat history. The author confirms before sending, AI changes still require review, and retries restore the original pack.

Narrative data is derived read-only without new database tables. The board changes existing foreshadow statuses but does not persist within-column ordering or lane layouts. Scene characters and places use exact name/alias matching; ambiguous or unmatched content is reported conservatively. Intensity is a pacing aid, not a writing-quality score.

## Universes, maps, and assets (M4.3)

- **Universe library**: cross-book universes, member books, shared rules, and shared entities linked to existing characters, places, lore, or story items.
- **World map**: book-private or universe-shared nodes with source places, parent hierarchy, coordinate dragging, pan/zoom, and keyboard movement.
- **Character migrations**: location history by character, chapter, origin/destination, and story time, ordered by global chapter order and story time.
- **Story item ledger**: dedicated item definitions and acquired, transferred, lost, used, or changed entries linked to existing item lore, chapters, and characters.
- **Moodboards**: private image/text cards with tags, notes, and drag layouts. PNG/JPEG/WebP images are supported up to 5 MB each.
- **Asset safety**: server-side signature, dimension, pixel, size, and SHA-256 validation. The database stores only safe relative paths, and moodboard assets stay out of AI context by default.
- **Backup and portable mode**: v11 tables and image bytes travel in `.yanfield` backups. Book-copy imports remap universe, map, item, moodboard, and asset IDs. Desktop portable mode and legacy-database adoption also copy assets.

A map node can project an existing place card or stand alone. The item ledger uses dedicated entries that may link to existing `item` lore. Migration and ledger history is preserved rather than overwritten by a single current location. Missing or damaged assets are reported explicitly; backup export never silently omits images.

## Continuity audits, local provenance, and reader review (M4.4)

- **Continuity audit**: rules inspect archive conflicts, stale archives, foreshadow endpoints/statuses, and references that appear before their planned reveal chapter; the model audits a bounded evidence pack and returns structured issues, evidence, confidence, and suggestions.
- **Read-only auditing**: model quotes must exist verbatim in server-side sources, so hallucinated evidence is discarded. Rules and model findings can be combined. Cancellation or failure preserves completed rule results and never labels an unfinished audit as “no issues.”
- **Revision candidates**: audit reports never edit the manuscript directly. Generate revision candidates through the existing Agent review/apply flow.
- **Local provenance**: chapter-level SHA-256 chains store normalized text, algorithm identifiers, source update time, and the previous hash. Current chapters and historical versions can be recorded, verified, and exported as JSON evidence packages.
- **Evidence boundary**: local integrity evidence does not prove authorship, originality, creation time, or ownership, and is not notarization or a trusted timestamp. Chapters/books with provenance records cannot be deleted until those records are exported or removed.
- **Trial packs**: exports contain only chapter titles and sanitized manuscript text in JSON; v2 also records paragraph offsets and fingerprints, never API keys, absolute paths, outlines, cards, archives, chats, or AI logs.
- **Reader comments**: comments anchor to text ranges and quotes, support one reply level, open/resolved states, and anchor status. After edits, returned comments relocate by exact range, paragraph fingerprint, or a unique fuzzy match; unmatched comments become chapter notes. Imports are transactional, deduplicated by external ID, and reject conflicts without editing the manuscript.

The first model audit uses a bounded chapter sample and clearly marks truncation for very long books; rules still cover the full book. Trial packs over 500 chapters are rejected and should be split.

## Writers' room, story sandbox, and style arena (M4.5)

- **Story sandbox**: explore branches from saved manuscript text and currently visible notes. Each branch stores a premise, consequences, recommendation, and source. Generated results stay temporary until the author explicitly saves them; they never edit the manuscript or write to the main conversation.
- **Writers' room**: the same chat model runs in parallel as lead editor, fiction writer, and continuity editor, each producing one first-round option. Roles fail independently, and cancellation stops in-flight requests and persists an aborted state.
- **Style arena**: two lanes share the same model, factual context, and task; only their style instructions differ. Each lane streams independently and can be stopped, copied, or sent to Agent review. Adopting a lane still uses the normal proposal flow and never writes prose directly.
- **Branch integrity**: saving checks an input fingerprint and returns 409 after the chapter or story question changes. Parents cannot create cycles, and each sandbox has at most one selected branch. Startup and backup restore convert leftover `running` sandboxes to `aborted`.
- **Backups**: v13 adds `story_sandboxes` and `sandbox_branches` to `.yanfield` files. Book-copy imports remap book, chapter, sandbox, and parent-branch IDs and reject cycles, duplicate selections, and malformed JSON.

## MCP read-only reference plugins (M4.5)

Settings has a separate **MCP** section. The first version is a stdio client only: `initialize`, `tools/list`, `tools/call`, and cancellation notifications. Streamable HTTP, resources, prompts, sampling, elicitation, and in-process dynamic plugins are not supported.

- Servers start disabled and untrusted. Use an absolute executable path and explicitly confirm the full command, arguments, and permissions before testing a connection. Windows `.cmd` / `.bat` wrappers are rejected by default.
- Every server has its own tool allowlist. Write-like names and tools explicitly marked non-read-only or destructive are denied. Allowlists and name filters are host policy, not an operating-system sandbox.
- Protocol frames, tool counts, input, output, timeouts, and idle connections are bounded. stdout accepts newline-delimited JSON-RPC only; stderr never enters the protocol. One crashed or timed-out server does not take down the others.
- MCP tool descriptions and results are **untrusted reference data**. They enter restricted tool receipts, never system instructions, and never trigger commands, paths, links, or manuscript writes. If the Agent proposes a change from that material, normal author review and apply are still required.
- A stdio MCP server is arbitrary code running as the current user, **not a security sandbox**. Do not run untrusted commands; real isolation requires a container or OS sandbox. The first version does not auto-install servers or run `npx package@latest`.
- Configuration lives in local `app_settings`. Backups carry only a portable manifest and restore it as `disabled` / `untrusted` with an empty tool allowlist. Resolved secrets are never stored or exported.

## EPUB 3 export (M5.1)

- **Export EPUB** in the novel overview supports the whole book or a chosen chapter; book cards provide a whole-book shortcut. The API also supports `volume` and closed `range` scopes in `volumes → looseChapters` reading order.
- The package contains a first, uncompressed `mimetype`, `META-INF/container.xml`, OPF, EPUB 3 `nav.xhtml`, compatibility `toc.ncx`, CSS, and one XHTML file per chapter. Spine order matches the table of contents.
- Content language uses an explicit BCP 47 tag and defaults to `und`; it is never inferred from the interface language. Book titles, authors, chapter titles, and manuscript text are not translated.
- The server sanitizes manuscript HTML with `sanitize-html`, removing scripts, event attributes, remote images, and dangerous URLs. FFlate produces deterministic ZIP bytes, and metadata time uses the latest selected book/chapter update.
- The first version embeds no cover image, audio, blueprints, notes, comments, chats, AI logs, API keys, or local paths. Export uses `GET /api/export/{novelId}`; the renderer only triggers a browser download.

## Writing statistics (M5.2)

- v14 adds `writing_daily(novel_id,date,words)` and records `next.wordCount - current.wordCount` in the manuscript commit path. Normal saves, chapter creation with prose, imports, version restores, and Agent applies share the same chain; identical saves are not counted twice.
- Word snapshots use UTC day boundaries. Current manuscript totals still come from `chapters.word_count`, while daily writing is a net change; the two are never mixed. Chapter deletion records a negative change, daily totals are clamped at zero, and demo data or backup restores do not backfill history.
- The novel overview shows today/7-day/30-day totals, daily and weekly trends, writing streaks, average/median/longest chapter lengths, status distribution, daily/book goals, and completion forecasts.
- Charts use pure SVG and existing theme tokens, with no chart library. Reports export as JSON or CSV with a UTF-8 BOM and spreadsheet-formula neutralization.
- `writing_daily` travels in book backups with remapped `novel_id`; v13 and older backups migrate with empty history rather than fabricated trends.

## Updates and signing

- `electron-updater` is configured for GitHub Releases at `duxiangli/duxiangli-yishu`.
- Startup update checks are off by default. The preference lives in `app.getPath("userData")/desktop-preferences.json`; a missing or corrupt file fails closed to off. Users can opt in under Settings → About → Offline & updates, and even then checks run only at startup and are skipped while offline.
- Help → Check for updates and the About page provide manual checks. Offline checks return quickly, and downloads require user confirmation.
- Zero silent outbound traffic is the default: cold start, writing, theme changes, and local panels do not contact the internet. Cloud models, manual update checks, external links, and user-configured remote MCP servers are explicit online actions.
- The repository has no published Release yet, so the update path is not end-to-end verified. Publishing and tagging require an explicit owner decision.
- No code-signing certificate is configured, so Windows packages are unsigned and may trigger SmartScreen. Configure signing and notarization before public distribution.

## Network-restricted environments

Electron and electron-builder download binaries from GitHub by default. For restricted networks, set:

- `ELECTRON_MIRROR=https://cdn.npmmirror.com/binaries/electron/`
- `ELECTRON_BUILDER_BINARIES_MIRROR=https://cdn.npmmirror.com/binaries/electron-builder-binaries/`

## Verification checklist

- `npm test`: build, manifest, i18n, backup smoke, full smoke, plus the meme library 4D taxonomy, v19 migration, and AI integration suites.
- `npm run smoke:standalone`: static shell, novel CRUD, demo provider, cross-site rejection.
- `npm run test:standalone`: standalone service, FTS triggers, scheduled backups, the M3 / M4.1 / M4.2 / M4.3 / M4.4 / M4.5 / M5.1 / M5.2 / M5.3 smokes, the meme library smoke, and the zero-external-request runtime gate.
- Standalone / Desktop builds scan shipped artifacts for external resources; Desktop smoke asserts that the update scheduler is not armed and the updater call count is zero by default.
- `npm run smoke:m3`: FTS, RAG indexing/search/agent injection, graph/timeline, parallel comparison, and error isolation.
- `npm run smoke:m4`: spark CRUD/validation, style asset persistence, and agent prompt injection.
- `npm run smoke:m42`: global chapter order, intensity derivation, foreshadow issues, board conflict checks, scene-pack visibility, graph timeline, and AI pack retries.
- `npm run smoke:m43`: universes/maps/assets on v14, cross-book/universe validation, map cycles, asset safety, asset backup/copy remapping, and v13 backup compatibility.
- `npm run smoke:m44`: rule/model audits, evidence validation, cancellation, provenance chains, trial-pack redaction, comment conflicts, v14 backup remapping, and v13 compatibility.
- `npm run test:p0`: locked sentences, asset-safe recovery, trial-comment relocation, and workspace mutation guards.
- `npm run smoke:m45`: sandbox temporary results/explicit saves, branch cycles and unique selection, writers' room, style arena, cancellation recovery, MCP protocol/allowlist/untrusted receipts, v14 backup remapping, and v13 compatibility.
- `npm run smoke:m51`: EPUB ZIP/mimetype/OPF/NAV/NCX, book/volume/chapter/range order, XHTML sanitization, metadata, determinism, and Markdown compatibility.
- `npm run smoke:m52`: v14 per-book manuscript deltas, save/import/version-restore/delete, trends/streaks/goals, CSV/JSON safety, backup remapping, and v13 compatibility.
- `npm run smoke:m53`: provider key masking, probe/models exfiltration guards, error redaction, the backup includeKeys matrix, and MCP argument redaction.
- `npm run test:desktop`: Electron runtime, OS encryption, staged backup, single-instance lock, portable migration.
- Wizard and probing: use a mock OpenAI service to verify streaming, tools, non-streaming fallback, and no-tools degradation; scheduled backups verify immediate runs and retention.
- For the packaged app, also use CDP to verify window rendering, second-instance exit, `.yanfield` handoff, and the import dialog.

## License

Copyright © 2026 duxiangli. All Rights Reserved.

Yishu is proprietary commercial software; its source code and installers are the proprietary property of duxiangli. Full terms are in the root [LICENSE](../LICENSE) file. Any novels, notes, or manuscripts you create, edit, or export with Yishu remain entirely the property of you, the author.
