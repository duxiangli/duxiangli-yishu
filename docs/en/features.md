# Feature overview

What Yishu ships today, organized by workflow (UI labels shown in English where they exist).

## Bookshelf

- Each book has a card showing cover color (eight presets), status (draft / serializing / finished), genre, volume and chapter counts, word count, and last update.
- Creating a book asks for title, genre, one-line pitch, cover color, synopsis, and an optional first volume.
- Search by title or synopsis, filter by genre, sort by recent update or word count.
- A built-in "Sample book" action generates a demo manuscript for quick exploration.
- The card "…" menu offers rename, status change, copy synopsis, and delete (with confirmation).

## Book overview

- Header with title, genre, status, and a writing shortcut.
- Stat cards: total words, volumes, chapters, words written today, archive coverage; "Continue writing" jumps to the most recently edited chapter.
- Volume progress, recent chapters, and goals (target length, daily quota, completion).
- **Writing statistics**: net change today / last 7 days / last 30 days, daily and weekly trends, streak days, per-chapter length distribution, progress toward daily and whole-book goals with a projected finish date, plus JSON / CSV export. Daily figures record net changes after saves using a UTC day boundary and never fabricate history for old data.
- Story archive summary: latest archive, items needing refresh, chapters awaiting extraction.

## Writing desk

Three columns: contents / outlines / notes / archives on the left, the prose editor in the middle, and the AI assistant on the right. On narrow screens the left column collapses into a drawer.

**Contents and reference material**

- Volume/chapter tree shows word counts and status and supports drag reordering.
- Outlines, notes, and archives can be opened in floating windows: drag the title bar to move, drag the bottom-right corner to resize, maximize, restore, or minimize; they stay visible while switching left-column tabs.
- Note cards reorder by dragging the handle on the right, or by focusing the handle and pressing Up / Down. Order is saved per book at the same group and parent level; child cards follow their parent. Clear the search box to reorder.

**Prose editor (Tiptap)**

- Toolbar: undo/redo, heading levels, bold, italic, underline, strikethrough, quote, lists, divider, format bar, and the "AI assistant" menu.
- Autosave with adjustable delay (1.2 seconds by default) plus manual save; save state appears at the top. If another window updates the same chapter first, the desk keeps your draft and pauses saving — copy what you need and choose "Use saved version" to merge.
- "More actions → Chapter version history" saves a snapshot, previews older drafts, and restores them. Restoring first snapshots the current text and replaces prose only; title, summary, and status stay untouched. Snapshots travel with book backups. Deleting a chapter removes its history, and chapters with snapshots block direct deletion or merging into a later chapter.
- Live word, paragraph, and reading-time counts; chapter status (draft, final, etc.).
- Focus mode (hide both side columns) and typewriter mode (keep the caret centered vertically).
- Typography controls: font family (serif / sans), size, weight, line height, letter spacing, paragraph spacing, page margins, and max line width, with a live preview.
- Find and replace: `Ctrl / ⌘ + F` opens a panel in the lower-right of the editor, highlights matches in place, jumps next/previous, and undo returns to the edited spot.
- The format bar sticks to the top of the editor while scrolling; `Alt + 1` toggles contents, `Alt + J` focuses the AI input.
- In desktop window mode, dragging empty space in the shelf header or desk top bar moves the window.
- Menus, dialogs, and narrow drawers have short transitions; motion can be disabled in editor settings and respects the system reduced-motion preference.
- Returning to a previously viewed chapter restores its caret and scroll position; switching chapters starts a fresh undo history.

## Story notes

- **Outlines**: novel outline, volume outlines, chapter briefs. Briefs capture goal, conflict, emotional arc, scene beats, plot points, hooks, target length, suspense and twist intensity. The list shows saved suspense/twist values and summaries; AI candidates appear as "pending review", and counts refresh after apply or revert.
- **Characters**: name, aliases, role, age, personality, goals, relationships, appearance, secrets, appearances, AI visibility.
- **Locations**: name, aliases, type, parent location, sensory details, layout; browse by hierarchy and set AI visibility and reveal chapter.
- **World**: name, category, importance, description, related characters, reveal chapter, AI visibility.
- **Foreshadowing**: content, planted chapter, payoff chapter, status, importance.
- **Story archive**: chapter summary, character states, setting changes, ledger, timeline, open conflicts. Prose edits mark it stale; re-extraction preserves manual corrections.
- **Visibility rules**: notes stay hidden from the AI until the reveal chapter; disabling AI visibility hides a card even from explicit `@` mentions.

## Import and export

- **Manuscript import**: TXT, Markdown, ZIP, GZ, EPUB, DOCX. Encoding detection covers UTF-8, UTF-16, and GB18030. Volumes and chapters split on headings, EPUB spine, or DOCX Heading styles. Preview and select items, then create a new book or append to an existing volume; up to 2000 chapters per import. EPUB and DOCX import as plain text and do not guarantee tables, footnotes, comments, images, or complex styling.
- **Export**: whole-book or single-chapter Markdown / TXT; from the overview, whole-book or selected-chapter EPUB 3 with explicit BCP 47 language, volume/chapter navigation, and NCX for older readers.
- **EPUB safety**: the server sanitizes prose into XHTML, removing scripts, event attributes, remote images, and unsafe links. Outlines, notes, comments, chats, AI logs, API keys, and local paths are excluded. Identical input and options produce deterministic bytes.
- **Backup export**: under Settings → Data, export one, several, or all books. Book backups include outlines, notes, note ordering, story archives, conversations, and pending changes; whole-database backups also include global settings, presets, provider configuration, and writing stats. A password can protect API keys stored by Yishu for migration.
- **Backup import**: preview first, then import books as copies. Whole-database files can replace the current shelf and settings; a database snapshot is saved in the data directory before replacement.

## AI assistant

**Panel and message stream**

- Top bar: conversation title (auto-named from the first question), history, and new conversation; up to three conversation tabs stay open at once.
- Asking for an opinion on the work can trigger lookups first; steps and cited material expand on demand.
- Progress notes persist once shown; streamed reply fragments appear immediately, while changes awaiting review show up after the reply finishes.
- Each assistant message has a single "Reasoning" entry: while generating it shows status when collapsed and the latest three lines when expanded; afterwards it shows the full trace.
- After applying changes in the prose review, chat cards update to show applied state; "Execution log" lists tool results and referenced material.
- When one round touches multiple chapters, review can step across chapters with previous/next; batch candidates preview individually but apply as a unit.
- Switching chapters within a book keeps the current conversation: new messages use the new chapter while in-flight tasks keep the chapter they started with.
- The assistant chooses lookups, reads, note edits, prose edits, or deletions from the request; prose can seed a new note card; one round may request several kinds of changes; "Continue editing" targets specific pending candidates.
- Chapter operations: split at a given paragraph, move a chapter, rename, merge adjacent chapters in the same volume, move paragraphs across chapters, and batch chapter cleanup (moves, renames, summaries, small prose edits, opening/closing transitions, half-split repair). All preview, save, and undo together. Deletion must be explicit and confirmed, and related references must be resolved first. The "Skills" menu can pin a chapter operation: once prefilled text is completed, the round exposes only that tool while lookups remain available.
- Toolbar shortcuts "Continue", "Expand", "Polish", and "De-AI" run generation with the matching enabled preset. Presets supply writing instructions; scope comes from the request.
- Retrying a task from history uses its original chapter; newer runs also restore selection, mentions, and context settings. Messages sent with a selection show chapter and line numbers, and expanding the quote reveals the original text (line numbers count paragraphs and manual breaks).
- Selecting prose and saying "smooth this out" polishes just the selection; "keep going" continues at the end of the current chapter; "update the brief from this chapter" reads the full chapter first and then drafts the brief.
- While the AI input is focused, referenced prose stays lightly highlighted; moving the caret in the prose clears the selection, and reselecting updates the reference.
- During generation you can scroll up through history; the "New progress · back to bottom" pill returns to the latest output.

**Capabilities**

- Continue, expand, polish, de-AI, chapter diagnosis, chapter briefs, character and world cards, story archive extraction.
- Rewrite prose (paragraph review), edit notes (field diff), create note cards, organize briefs, register foreshadowing.
- `@` mentions for chapters, characters, locations, settings, foreshadowing, and archives; context budget (unlimited by default; 96k / 128k / 256k / 512k presets) with section previews.
- Built-in default prompts for writing shortcuts and the editor panel, customizable in settings.
- Agent personas: name, duty, persona text, greeting, extra instructions, resettable.
- **Plot sandbox and writers' round table**: open from the narrative page or command palette to compare branches temporarily before saving; the round table asks one model for chief-editor, writer, and settings-editor opinions in parallel.
- **Dual-style arena**: drafts the same facts in two styles with one model; copy the result or send it to review, with no direct edits.
- **MCP reference tools**: only read-only stdio tools that are explicitly trusted and allowlisted; external descriptions and results are untrusted data, never auto-executed. stdio is not a sandbox — see [the desktop guide](desktop.md).

### Meme library (v19)

Off by default. **News and trending-topic fetching is permanently retired**: no platform hot lists are synced and no external topics enter the library. Legacy trending noise can be flagged by a one-click precheck and soft-deleted (undoable); hand-written entries are untouched. While disabled, the assistant injects nothing from the library, triggers no lookups, and leaves prompts unchanged.

- **This book's library** (default tab): only in-world slang, action imagery, and callbacks native to the current book, with pinned filters for needs calibration / needs payoff / has warnings / ready to plant.
- **Shared technique library**: cross-book T0 allusions and T1 narrative or rhetorical templates, including 16 static writing technique seeds (zero-emotion deadpan irony, delayed structural irony, heavy-light disproportion, dual-track probing, register mismatch, trade taboo homophones, cross-volume object anchors, reversal allusions, and more). Importable in one click; no news or trending content, and it never pollutes a book's library.
- **Four-axis coordinates**: origin type, vitality tier, carrier form, and spread threshold. Vitality and threshold stay "unrated" until set, so missing labels never trigger false out-of-character warnings.
- **Fermentation and faction boundaries**: progress from ready-to-plant through planted, calibrated, inverted, to paid off. "Advance" moves strictly one step; "Set stage manually" may skip or roll back with only a gentle hint. You can also record which factions may use a term and which must not know it.
- **Three non-blocking self-checks**: surface transparency, reskinned out-of-character risk, repetition wear, and new-term overload per chapter produce warnings only and never block writing.
- **Shell-stripping translation**: in the edit dialog, enter the target era and faction register to get a contrasting core, 2–3 native alternatives, and an action-first planting idea; each alternative can be written back into the entry. Requires an available model route and invents nothing without one.
- **Prose selection loop**: select prose to "Save as native term" (captures book, chapter, excerpt, and first usage) or "Log as callback" for an existing entry.
- **AI context injection**: when enabled, recalls a small set of dense summaries (term, compact four-axis tags, faction boundaries, last physical anchor, fermentation advice) according to the chapter's active factions and stage, bounded by the context budget rather than dumping the library.
- **Dictionaries (Settings → Meme dictionary)**: one local dictionary store, bundling the offline CHIME list of 1,458 entries (sensitive entries are tagged, not dropped; hide them via "Hide vulgar/offensive"). Manual on-demand pulls from meme dictionaries or custom JSON repositories include timeouts, SSRF allowlisting, and diagnostics; pulls write only to a local cache file, and entries enter SQLite only when you choose "Add to library". No scheduled or background fetching.
- **Read-only review diagnostics**: the logic-audit skill can run meme diagnostics for out-of-character word choices, encyclopedic glosses, modern-sounding slips, and mechanical repetition, and surfaces callback opportunities; diagnostics never edit prose.

**Review workflow**

1. Prose candidates show word deltas (for example `319 -> 338 words (+19)`). Note candidates show clickable names only; open one to inspect field diffs and source quotes, then apply or discard it. Linked fields such as parent location show the note name; checkboxes next to names select notes for batch apply. Tool and read details live under "Execution log".
2. "Review changes" opens in the editor and jumps to the first hunk; deletions are struck through in red and additions highlighted in green. A single hunk uses "Go to change"; several use previous/next.
3. "Keep all" writes the full revision; "Revert all" discards it.
4. Alternatively keep or revert paragraph by paragraph and confirm; undecided paragraphs remain unchanged. Closing the review leaves the change card in the chat to reopen.
5. After applying, use "Undo this round" or "View change history".

Selection rewrites replace only the selected text in the current chapter. You can also quote a uniquely locatable sentence for a local edit while the rest of the prose and formatting stay intact. Notes explicitly requested from the current draft start unchecked, and every supplemental field carries its source quote. If saved prose already contains a quote, the note can be applied alone; if the quote exists only in the candidate, keep the paragraph first or apply both together. Personality, speech style, and long-term goals can be revised through a separate note-edit request.

## Settings

- **Model services**: five-protocol gateway, default model per service group, model list refresh, balance query, unified timeouts and errors. LM Studio, vLLM, and llama.cpp connect through the OpenAI Chat compatible protocol — see [AI setup and cost](ai-and-cost.md).
- **Prompt presets**: opens on custom presets; inspect or copy built-in templates and manage your own prompts for shortcuts or the editor panel.
- **Agents**: persona and timeout parameters.
- **MCP**: manage local stdio reference tools, explicit trust, tool allowlists, connection tests, and single-tool calls; off by default and never stores resolved secrets.
- **AI & context**: context composition switches, context budget, max output per call, usage and cost (three unit prices, one-click official prices, today / cumulative stats), custom instructions.
- **Editor**: font, size, line height, letter spacing, paragraph spacing, margins, max width, and a live preview.
- **Appearance**: theme (Xuan paper / Night sailing / Follow system), autosave, typewriter mode, focus mode, autosave delay, daily word goal.
- **Data**: database path, open folder, copy path, export all books, import manuscript, danger zone (regenerate sample books, etc.).
- **About**: version, repository, docs, issue tracker, build time, license, tech stack, acknowledgements.

## Multi-device

- **Cloud Hub**: run the same service as a long-lived container (templates under `deploy/cloud-hub/`) so a phone can reconnect; non-loopback listening requires `YANFIELD_ACCESS_TOKEN` (16+ characters) or fails closed.
- **Desktop background sync**: the diff3 three-way merge in `lib/sync/`; same-paragraph conflicts show a merge preview and keep both sides, and delete-vs-edit conflicts never auto-delete.
- **Android**: a Capacitor shell sharing the same UI with offline drafts, reconnect support, and QR pairing — see the [mobile guide](../../mobile/README.md).
- **Memory engine**: each book derives its own `books/<novelId>/memory.db`; character, relationship, and event extraction is replayable and rebuildable cold.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Alt + 1` | Toggle the contents column |
| `Alt + J` | Focus the AI input |
| `Ctrl / ⌘ + K` | Quick jump (chapters, characters, settings, archives, tabs) |
| `Ctrl / ⌘ + F` | Find in page |
| `Enter` | Send AI message |
| `Shift + Enter` | Newline in the AI input |
| `Esc` | Close overlays / leave immersive mode |

## Known limitations

- You must supply your own model endpoint and credentials; offline demo mode only returns template text and cannot run multi-step revisions.
- A single AI run allows at most 12 decision rounds; complex multi-chapter work may need several runs.
- Costs are estimates and can differ from real bills (cache hits, unreported usage, price changes).
- Mobile builds block cleartext HTTP except loopback; self-hosted LAN hosts require an explicit entry in `mobile/cleartext-hosts.json` followed by `node mobile/scripts/patch-android.mjs`.
