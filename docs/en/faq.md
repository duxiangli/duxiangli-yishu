# Frequently asked questions

## Startup and installation

**The page refuses to open / complains about a token.**
Open the **tokenized URL** printed by the terminal (`http://127.0.0.1:4780/?token=…`). The bare address lacks the one-time session token and is rejected; the token changes on every start.

**Port 4780 is already taken.**
Another Yishu instance may be running. Set `YANFIELD_PORT` to a free port and start again.

**The desktop app will not open, or the window is blank.**
Check that `npm run build:desktop` produced `dist/desktop/main.cjs`. The shell embeds the same local server and injects the token automatically. If launched from a terminal that exports `ELECTRON_RUN_AS_NODE=1`, Electron degrades into plain Node; unset that variable first.

**The UI loads but models do not work.**
See "Providers and balance" below.

**How do I uninstall?**
Delete the install folder (portable mode) or use the system uninstaller. **Manuscripts are not removed** — the database stays in the user data directory.

## Providers and balance

**"No usable model route" or `no API key`.**
No route is configured for the current task role. Open Settings → Model services, confirm at least one service has a saved API key (or local Ollama enabled), and assign it to the writing / extraction / rewrite / general / audit role.

**My model is missing from the picker.**
Visiting Settings → Model services once fetches the provider's model list. If the provider has no list endpoint, add the model ID manually.

**Balance shows a dash or says the official balance query is unsupported.**
Only the **official DeepSeek endpoint** (`https://api.deepseek.com`) exposes a balance API (`/user/balance`). Other providers do not report balance.

**The balance differs from the DeepSeek website.**
The website is authoritative. Yishu displays whatever the balance endpoint returned, which may lag or differ in composition (granted credit, vouchers).

## Cost and context

**Why does it always say "cost unknown"?**
Either the response carried no usage (interrupted or failed calls), or the model is not in the built-in price table and has no custom prices. The built-in table covers DeepSeek official models only; enter three prices under Settings → AI & context → Usage and cost for anything else.

**The footer number looks huge.**
It is **today's cumulative** tokens and cost, not a single task. Click it for per-message details; one task usually costs a few cents.

**Estimates differ a lot from the bill.**
Estimates come from local unit prices and reported usage; cache hits, price changes, and missing usage all cause drift. Always trust the provider's invoice.

**What is the default context budget? Will a long novel overflow it?**
The default is unlimited, bounded by the context window declared by the selected model route, which is enough for outlines, notes, and plenty of prior prose. To cap spending, pick 96k / 128k / 256k / 512k under Settings → AI & context. When a run approaches the window, the oldest observations are dropped first; if it still overflows, you get an explicit "estimated X tokens needed, window is Y" message rather than silent truncation.

**Does it compress history semantically near the limit?**
There is no summary-based compaction today. Over budget, chat history keeps the most recent N turns up to a character cap, older turns are dropped with a system-prompt notice that earlier conversation was omitted, and run observations are trimmed oldest-first. Hitting the actual window limit raises an error instead of quietly losing text.

## Writing and notes

**The assistant cannot see a note.**
Notes are hidden from the AI before their reveal chapter; in addition, each card has an AI visibility switch, and disabling it blocks access even through an explicit `@` mention.

**The AI finished but the prose did not change.**
Changes are candidates. Open the prose review and keep paragraphs one by one, then confirm; undecided paragraphs stay as they were. "Revert all" discards the whole proposal.

**How do I undo an applied change?**
Use "Undo this round" on the run card, or open "View change history" to restore an earlier snapshot.

**Can I delete the sample books?**
Yes — from the "…" menu on the shelf card. Settings → Data can regenerate samples (overwriting same-named sample books).

**Imported chapters are split incorrectly.**
Import accepts TXT / Markdown / ZIP / GZ / EPUB / DOCX. TXT and Markdown split on "Chapter N" / "Volume N" markers or `#` / `##` headings; EPUB follows the spine; DOCX uses Heading styles. A preview lets you pick chapters before importing. If heading formats vary, tidy the text first or reorder chapters in the contents tree afterwards.

## Data and backups

**Where is my manuscript stored?**
`Yanfield/yanfield.db` (plus `-wal` and `-shm`) under the user data directory. Settings → Data shows the exact path and offers to open the folder; `YANFIELD_DB_PATH` overrides the location.

**What is the desktop userData directory, and may I delete it?**
It holds desktop preferences and the OS-encrypted (DPAPI) keys, pinned by `desktop/main.ts`. **Never rename, move, or delete it** — it anchors both the local manuscript database and encrypted credentials; touching it breaks data and keys.

**How do I back up or move to another machine?**
Use Settings → Data → Export backup to produce a `.yanfield` file and import it on the target. Whole-database backups can restore everything. Alternatively stop the server, copy the entire database directory, and keep the same path on the new machine or point `YANFIELD_DB_PATH` at the copied file.

**Is anything uploaded?**
No. Context is sent only to the model provider you selected when you initiate an AI request. Yishu itself collects no telemetry.

## Interface

**Dialogs are misplaced or the backdrop covers the sidebar.**
That bug affected older builds and is fixed in current versions. If you still see it, verify you are running the newest build (Settings → About → build time).

**How do I switch themes?**
Settings → Appearance lets you pick Light (Xuan paper), Dark (Night sailing), or Follow system.

**Text is too small or too faint.**
Settings → Editor adjusts body font size, line height, and page margins. If contrast still feels low, a screenshot in an issue is welcome.

## Multi-device use

**The phone cannot reach Cloud Hub.**
Confirm the hub sets `YANFIELD_ACCESS_TOKEN` (16+ characters) and is exposed through a reverse proxy; a non-loopback listener without a token fails closed at startup. Pairing uses a QR code — see the [mobile guide](../../mobile/README.md).

**The phone rejects plain HTTP for a self-hosted LAN server.**
Mobile builds enforce HTTPS and only allow loopback in cleartext. For a LAN or Tailscale host over HTTP, list it explicitly in `mobile/cleartext-hosts.json` and rerun `node mobile/scripts/patch-android.mjs` to regenerate `network_security_config.xml`.
