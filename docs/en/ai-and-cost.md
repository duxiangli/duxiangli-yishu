# AI setup and cost

## Connecting a provider

The browser never talks to model services directly. All requests pass through the server-side **multi-protocol gateway**, configured under Settings → Model services. Five protocol families are supported:

- `openai_chat` — OpenAI Chat Completions and compatible servers;
- `openai_responses` — the OpenAI Responses API;
- `anthropic` — Anthropic Messages and compatible endpoints;
- `gemini` — Google Gemini;
- `ollama` — a local Ollama daemon (no key needed, loopback allowed).

The settings page ships templates for DeepSeek, Qwen (Tongyi), Zhipu GLM, Volcengine Ark, Moonshot Kimi, MiniMax, SiliconFlow, OpenAI Chat, OpenAI Responses, Anthropic Claude, Google Gemini, OpenRouter, local Ollama, and a custom OpenAI-compatible endpoint. Many templates include several endpoint variants (pay-as-you-go, coding plans, regional hosts). Pick a template and paste a key, or fill in `baseUrl`, model ID, and context window yourself.

Reliability and safety rules:

- API keys are stored only in the encrypted vault `secrets.enc.json` (OS keychain or a local AES-256-GCM master key). They never enter the manuscript database and never reach browser code.
- Timeouts are normalized by the gateway: 15 seconds for non-streaming model-list calls; AI runs have a total deadline plus connect/first-token and streaming-idle watchdogs; timeouts surface as `AI_RUN_DEADLINE_EXCEEDED` (504, retryable).
- SSRF protection rejects private, loopback, link-local, and cloud-metadata addresses unless the protocol is `ollama` or `allowLocalhost` is explicitly enabled.
- Models are assigned per task role (writing, extraction, rewrite, general, audit). If no usable route exists, Yishu falls back to offline demo mode, which only produces template text.

## Models and thinking levels

Templates bundle recommended model IDs (for example `deepseek-chat` and `deepseek-reasoner`). Opening the model services page triggers one fetch of the provider's model list and caches it; if the endpoint lacks a list API, type the model ID manually.

- A service can expose several selectable models sharing the same URL and key, so switching costs no extra setup.
- Thinking levels are Default / Off / Light / Deep (`off`, `low`, `medium`, `high`). Reasoning text is never written into the manuscript.

## Account balance

Balance lookup works only for the **official DeepSeek endpoint** (`https://api.deepseek.com`), using that service's key against `/user/balance`.

- On success it shows an amount like `Balance ¥68.87`, split into granted and paid balance.
- With no key or a non-official URL, it reports that this service does not support the official balance endpoint.
- On upstream failure it asks you to try later rather than showing zero.

Credentials stay on the server; the browser bundle never sees them.

## Built-in price table

Local cost estimates use official DeepSeek prices (CNY per million tokens):

| Model | Period | Cached input | Uncached input | Output |
| --- | --- | --- | --- | --- |
| `deepseek-flash` | Peak | 0.04 | 2 | 8 |
| `deepseek-flash` | Off-peak | 0.02 | 1 | 4 |
| `deepseek-v4-pro` | Peak | 0.30 | 9 | 27 |
| `deepseek-v4-pro` | Off-peak | 0.15 | 4.5 | 13.5 |

Period rules:

- **Peak**: Monday–Friday 09:00–12:00 and 14:00–18:00 Beijing time, excluding statutory holidays.
- **Off-peak**: every other hour (all weekend and holiday hours), at half the peak price.
- Legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` still bill at the Flash rate.

When official prices change, upgrade Yishu or override the three unit prices in settings. The built-in table covers DeepSeek official models only; for any other provider, enter your own input, cached-input, and output prices under Settings → AI & context, otherwise cost reads "cost unknown".

## How estimates are computed

- Per call: `(input − cachedInput) × inputPrice + cachedInput × cachedPrice + output × outputPrice`.
- The footer line "Today N tok · est. ¥X" is a **daily cumulative** figure; click it for per-message breakdowns.
- When the API returns billed usage fields, those values are shown; otherwise the number is labeled as an estimate; with neither, it shows "cost unknown".
- Balance and cost are independent: balance is the provider's figure, cost is a local estimate.

## Context budget

By default there is **no cap**: the window is whatever the selected model route declares, so outlines, notes, and prior prose are included as far as possible. To constrain spending, choose 96k / 128k / 256k / 512k under Settings → AI & context, or a custom value up to 2,000,000 tokens.

`0 = unlimited` does not mean flooding the model: each request reserves roughly 10% of the window plus the output allowance (`Max output per call`, 8k when automatic) and trims the oldest observations. If the request still exceeds the window, Yishu reports "estimated X tokens needed, window is Y" instead of truncating silently.

## Saving tokens by default

| Behavior | Detail |
| --- | --- |
| No deep thinking on decision rounds | Tool selection and argument filling are structured output; no deep reasoning is spent |
| Downgrade for small tasks | Selection rewrites, texts under 800 characters, or instructions like "fix only this paragraph / polish / rewrite one sentence" use light thinking |
| Extract notes on demand | Notes are extracted from the new draft only when the round asks for both prose and note updates |
| Paged tool responses | Long prose and notes are paged to avoid resending the same content on later rounds |
| Parallel batching | The model is prompted to issue independent reads and edits in the same round |
| Prefix-cache friendly | Stable reference material comes first, prose and temporary task last, keeping repeated prefixes small and cache hit rates usually above 80% |

To inspect what happened, expand "Execution log" under an assistant reply: it lists lookup results, paged read ranges, chapters not yet archived, and tool errors. The assistant can find cards by title or search a group of cards whose summaries mention the same topic.

Typical magnitudes at peak prices from real calls: a single paragraph polish costs around ¥0.03; a chapter outline around ¥0.03–0.17 depending on existing notes; plain chat about ¥0.004.

## Common questions

**Why does one task report hundreds of thousands of tokens?**
That is cumulative session input — every round resends the context. Most of it hits the cache in actual billing, where cached input costs roughly 1/50 of the normal rate.

**Why do different tasks cost so differently?**
Round count, how many notes are read, and output length all matter. Outline work that repeatedly reads context tends to be more expensive.

**How can I spend less?**
- Write during off-peak hours (half price);
- Give narrow instructions such as "change only paragraph N" so the model does not widen the scope;
- Split long jobs into a few smaller tasks to shorten each context.
