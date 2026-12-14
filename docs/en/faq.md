# FAQ

## Install and start-up

**The page is rejected right after start-up.**
Open the **tokenized link** printed in the terminal (`http://127.0.0.1:4780/?token=…`). The bare address carries no one-time session token and is rejected. A fresh token is generated on every start.

**Port 4780 is already in use.**
Another Yishu instance is probably running. Set `YANFIELD_PORT` and start again.

**The desktop window is blank or will not open.**
Confirm `npm run build:desktop` produced `dist/desktop/main.cjs`. The desktop shell embeds the same local server and attaches the token to its window automatically — there is no link to paste.

**UI opens but the model does not work.**
See "Models and balance" below.

**How do I uninstall?**
Delete the install directory (portable mode) or use the system uninstaller. **Your manuscript is not deleted** — the database stays in the user data directory.

## Models and balance

**"No usable model profile" or `no API key`.**
No model profile is configured for that task role. Under `Settings → Model services`, make sure at least one service has an API key saved (or local Ollama enabled), and assign it to the matching role under task profiles (writing / extraction / rewrite / utility / audit).

**My model is missing from the picker.**
Opening `Settings → Model services` fetches the model list from that service. If the service does not implement a list endpoint, type the model ID manually.

**Balance shows a dash or "this service has no official balance lookup".**
Balance lookup works **only for the official DeepSeek base URL** (`https://api.deepseek.com`), using that service's API key against the official `/user/balance` endpoint. Other services do not expose a balance.

**Balance differs from the DeepSeek website.**
The official site is authoritative; Yishu reads whatever the balance endpoint returns (credit notes and vouchers can differ).

## Cost

**Cost always says unknown.**
Either the request returned no usage (interrupted, failed), or the model is not in the built-in price table and no unit price is configured. The built-in table only covers official DeepSeek models; for other services, fill the three prices in `Settings → AI & context → Usage and cost`.

**The numbers look huge.**
The footer is **today's cumulative** tokens and cost, not one task. Open it for per-message details; a single task is usually a few cents.

**Estimate differs from the bill.**
Estimates combine local unit prices with reported usage; cache hits, provider price changes and missing usage reports all cause differences. Your provider's bill wins.

**Q: What is the default context budget? Can a long novel overflow it?**
Unlimited by default, bounded by the context window declared on the selected model profile — enough for the outline, notes and plenty of previous prose. To cap cost, choose 96k / 128k / 256k / 512k under Settings → AI & context. During a task, if context approaches the window, the oldest observations are dropped first; if it still overflows, you get an explicit context-overflow message with the required and available token counts instead of silent truncation.

**Q: Is there automatic compaction near the limit?**
Not semantic/summary-based compaction today. Over budget we keep the most recent chat turns up to a character cap, drop the rest and tell the model "earlier conversation omitted"; task observations are trimmed oldest-first. Hitting the window raises an explicit error instead of losing content quietly. Summary compaction could be added (it costs one extra model call per compaction), but it is off by default.

## Writing and notes

**The AI cannot see a note.**
Notes stay hidden before their reveal chapter, and each card has an "AI visibility" switch; when off, even an explicit `@` reference cannot read it.

**The AI edited the prose but nothing changed.**
Changes are candidates: keep paragraphs, then press **Confirm review**. Undecided paragraphs keep the original text.

**How do I undo an applied change?**
Use **Undo this round** on the task card, or open **Change history** for earlier snapshots.

**Can I delete the sample novel?**
Yes, from the card menu. `Settings → Data` can regenerate sample content (overwrites sample novels with the same titles).

**Chapters look wrong after import.**
Import supports TXT, Markdown, ZIP, GZ, EPUB, and DOCX. TXT and Markdown split on "Chapter 12" / "Volume Two" headings or `#` / `##`; EPUB follows spine order, and DOCX follows Heading styles. A preview lets you select chapters before writing. Normalize the headings, or fix the chapter tree after import.

## Data

**Where is my manuscript?**
`Yanfield/yanfield.db` under the user data directory (plus `-wal` and `-shm`). `Settings → Data` shows the real path and opens the folder. `YANFIELD_DB_PATH` can point elsewhere.

**What is `%APPDATA%\dsh-yanfield`, and can I delete it?**
That directory holds desktop preferences and DPAPI keys, and `desktop/main.ts` pins it. **Do not rename, move, or delete it** — it is also where the local manuscript database and encrypted keys land, so touching it breaks your data and credentials.

**Backup / moving machines.**
Export a `.yanfield` file under `Settings → Data → Export backup` and import it on the target machine; a whole-database backup can also restore the entire workspace. Alternatively quit the service and copy the whole database directory, keeping the same path on the new machine or pointing `YANFIELD_DB_PATH` at the copy.

**Is anything uploaded?**
No. Context is sent only when you send an AI request, to the model service you selected; Yishu collects no telemetry.

## UI

**Dialogs are off-center, or the overlay covers the sidebar.**
Fixed in the current version. If it still happens, check that you are running the latest build (Settings → About → Build).

**How do I switch the theme?**
Choose rice paper / night sail / follow system manually in `Settings → Appearance`.

**Text feels too small or too faint.**
`Settings → Editor` controls prose size, line height and margins. If it still feels faint, send a screenshot.

## Multi-device

**The phone cannot reach the Cloud Hub.**
Make sure the hub has `YANFIELD_ACCESS_TOKEN` set (≥ 16 chars) and is exposed through the reverse proxy; a non-loopback bind without a token fails closed and never starts. Pair with the QR code — see the [mobile notes](../../mobile/README.md).

**The phone gets "cleartext HTTP not permitted" against a LAN service.**
Cleartext HTTP is disabled on mobile except for loopback. List the LAN / Tailscale host explicitly in `mobile/cleartext-hosts.json`, then re-run `node mobile/scripts/patch-android.mjs` to regenerate `network_security_config.xml`.
