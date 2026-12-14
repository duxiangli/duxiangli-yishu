<p align="center"><img src="assets/brand/icon-512.png" width="88" alt="易书 Yishu"></p>

# Yishu 易书

**A local-first long-form fiction writing desk** — Windows desktop (Electron), standalone local web / Docker Cloud Hub, and Android mobile (Capacitor).

Your manuscript stays on your machine, models run through endpoints you configure yourself, and every AI edit is reviewed paragraph by paragraph.

[Quick start](#quick-start) · [Capabilities](#capabilities) · [Multi-device](#multi-device) · [Data and backups](#data-and-backups) · [Development](#development) · [License](#license) · [中文](README.md)

> [!NOTE]
> Yishu is still being polished; UI and behavior will keep changing. Bugs and ideas are welcome in [Issues](https://github.com/duxiangli/duxiangli-yishu/issues/new/choose) — the Bug report / Feature request forms (with environment and steps) get fixed faster. Pull requests are welcome too.

## Quick start

Requires Node.js ≥ 22.19.

```bash
npm ci
npm run build:standalone
npm run start:standalone
```

The terminal prints a **tokenized link** (shaped like `http://127.0.0.1:4780/?token=…`). **Open that link** — visiting the bare address `http://127.0.0.1:4780` is rejected because it carries no one-time session token. A fresh token is generated on every start.

The default port is `4780`; set `YANFIELD_PORT` to use another one.

Desktop:

```bash
npm run build:desktop
npm run start:desktop
```

The desktop shell embeds the same local server and attaches the token to its window automatically, so there is no link to paste.

Common development checks:

```bash
npm run check          # manifest / i18n / architecture boundaries / typecheck
npm test               # unit tests + build + self-check + standalone smoke
npm run test:audit     # security audit regressions
npm run test:standalone
npm run test:desktop
```

## Capabilities

### Writing desk

- **Work / volume / chapter hierarchy** in a three-column layout (contents · prose · AI assistant); the chapter tree shows word counts and status and supports drag-and-drop reordering.
- **Autosave** (adjustable delay) plus manual save; live word, paragraph, and reading-time counts; writing goals and daily word targets.
- **Chapter version history**: snapshot, preview older drafts, and keep the current version automatically before restoring.
- **Paper / Night themes**; adjustable typography (serif / sans, size, weight, line height, letter spacing, paragraph spacing, margins, max line width); focus mode and typewriter mode.
- **Reference at hand**: three-level outline (book / volume / chapter), character cards, worldbuilding, foreshadowing, and story archives all live in the left column and open in popovers without leaving the prose.
- **Import / export**: six manuscript formats (TXT, Markdown, DOCX, EPUB, ZIP, GZ) with encoding detection, volume/chapter splitting, and a preview you confirm before creating or appending; whole-book or per-chapter **EPUB 3 export**.

### AI gateway and credentials

- **Five-protocol AI gateway**: OpenAI Chat, OpenAI Responses, Anthropic, Gemini, and Ollama, plus compatible endpoints — one router with one timeout and error contract.
- **Independent encrypted credential vault**: API keys live in `secrets.enc.json`, encrypted by the OS keychain (Windows DPAPI / macOS Keychain) or a local AES-256-GCM master key, and **never enter the manuscript database or ordinary backups**.
- **Agent V2 and Chief Editor multi-stage orchestration**: read material → multi-step tool loop → reviewable candidates. Chief Editor mode shares a 300k token budget across stages; over-budget stages are skipped and recorded honestly.
- **Deterministic memory engine**: each work derives its own `books/<novelId>/memory.db`; character, relationship, and event extraction is replayable and cold-rebuildable.
- **Spoiler guard and AI visibility boundary**: settings stay hidden from the AI until their reveal chapter; turning off "AI visibility" makes them unreadable even when `@`-referenced.
- **Paragraph-level diff review**: prose changes are compared paragraph by paragraph (green additions, red deletions); you choose what to keep and nothing is written until you confirm. Reference changes are compared field by field.
- **Read-only MCP reference tools**: attach explicitly trusted local stdio tools; all external content is wrapped as untrusted data (stdio is not a security sandbox).

### Creation toolbox

- **Plot sandbox / writers' room / style arena**: compare several plot branches or two writing styles temporarily; nothing continues until you explicitly save or send it to review.
- **Meme library (off by default)**: per-book and general technique dictionaries, four-dimensional coordinates, fermentation tracking, and guardrail self-checks. News and trending scraping is permanently retired; existing noise can be pre-checked and soft-deleted.
- **Writing statistics**: per-work and per-day trends, streaks, and goal progress, with CSV / JSON export (CSV is hardened against formula injection).

## Multi-device

- **Cloud Hub**: run the same Yishu service as a long-lived container so the phone can reconnect at any time. Deployment templates: [deploy/cloud-hub/README.md](deploy/cloud-hub/README.md).
- **Desktop background two-way sync**: a diff3 three-way merge engine never overwrites silently — same-paragraph conflicts produce a merge preview and keep both ends.
- **Android mobile**: a Capacitor shell reusing the same frontend, with offline drafts, resume-after-disconnect, and **QR-code pairing**. Build and pairing notes: [mobile/README.md](mobile/README.md).

## Data and backups

- **SQLite (`node:sqlite`, WAL + SAVEPOINT)** stores works, reference, conversations, AI runs, and settings.
- **Two data directories**:
  - The manuscript database and the key vault live under `Yanfield/` in the user data directory (`Settings → Data` shows the real path and can open the folder);
  - Desktop preferences and DPAPI keys live in `%APPDATA%\dsh-yanfield`. The desktop shell pins this directory — renaming or moving it breaks the local manuscript database and keys, so **do not relocate it manually**.
- **`.yanfield` whole-workspace backup**: export selected works or the whole database. Whole-database exports omit model API keys unless you tick "Encrypt backup and include model API keys".
- **Three-phase atomic rollback**: whole-database restore runs through the Recovery Journal and a workspace mutation lock, saves a `yanfield-before-restore-*.db` snapshot first, and rolls back entirely on failure — never leaving half-written data.
- Set `YANFIELD_DB_PATH` to choose the database file.
- Uninstalling never deletes your manuscript.

## Development

```bash
npm ci
npm run check
npm test
```

| Path | What it holds |
| --- | --- |
| `src/yanfield/` | The writing desk: `app/` (pages and API routes), `components/` (UI), `lib/` (domain logic) |
| `src/yanfield/lib/ai/` | Agent loop, prompts, five-protocol providers, gateway timeouts and security |
| `src/yanfield/lib/memory/` | Deterministic memory engine (`books/<novelId>/memory.db`) |
| `src/yanfield/lib/sync/` | diff3 three-way merge sync engine |
| `standalone/` | Standalone local server (loopback + one-time session token) and web entry |
| `desktop/` | Electron shell (tray, single instance, `.yanfield` file association, keychain encryption, update channel) |
| `mobile/` | Capacitor Android shell and build scripts |
| `deploy/cloud-hub/` | Container and reverse-proxy templates for the Cloud Hub |
| `scripts/` | Build, self-check, and every test / smoke script |
| `docs/` | Chinese docs; `docs/en/` English docs; `docs/adr/` architecture decision records |

Test script map:

| Command | Coverage |
| --- | --- |
| `npm test` | Unit tests + build + `check.mjs` + standalone smoke |
| `npm run test:p0` | Locks, recovery journal / transaction, trial pack, vault, import |
| `npm run test:audit` | Three batches of security audit regressions |
| `npm run test:memory` | Memory engine, arc compaction, context eval, cold rebuild |
| `npm run test:sync` | Sync merge and desktop sync |
| `npm run test:extended` | Agent V2, multi-provider, ZIP AI, meme library, mobile stages, PBT |
| `npm run test:e2e:ui` | Real-browser E2E for settings and meme library |
| `npm run test:standalone` | Full standalone regression (M3–M5.3, import, recovery, offline) |
| `npm run test:desktop` | Desktop build + Electron smoke |

Docs index: [Architecture](docs/en/architecture.md) · [Features](docs/en/features.md) · [AI and cost](docs/en/ai-and-cost.md) · [Desktop](docs/en/desktop.md) · [Development](docs/en/development.md) · [FAQ](docs/en/faq.md) · [Architecture decision records](docs/adr/README.md)

中文文档：[README.md](README.md) · [docs/](docs/features.md)

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free for personal use, study, modification, and sharing — **not for commercial use**. Novels written with it belong to their authors.

This project is a multi-runtime fork of [Yanfield](https://github.com/ZzimaR/Yanfield), and the license file keeps the upstream required notice intact:

> Required Notice: Copyright ZzimaR (https://github.com/ZzimaR/Yanfield)

Thanks to upstream [ZzimaR/Yanfield](https://github.com/ZzimaR/Yanfield) for the interface and domain logic it is built on.
