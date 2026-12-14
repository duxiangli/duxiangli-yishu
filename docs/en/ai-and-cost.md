# AI and cost

## 1. Where the model comes from

Yishu ships a **multi-platform protocol gateway**; you configure the services and credentials yourself under Settings → Model services. The gateway speaks five protocols:

| Protocol | Notes |
| --- | --- |
| `openai_chat` | OpenAI Chat Completions and every compatible endpoint |
| `openai_responses` | OpenAI Responses API |
| `anthropic` | Anthropic Messages and compatible endpoints |
| `gemini` | Google Gemini |
| `ollama` | Local Ollama (no key; loopback is allowed) |

The settings page offers a set of built-in preset templates (DeepSeek, Qwen, Zhipu GLM, Volcengine Ark, Moonshot Kimi, MiniMax, SiliconFlow, OpenAI Chat, OpenAI Responses, Anthropic Claude, Google Gemini, OpenRouter, local Ollama, and a custom compatible endpoint). Most presets also expose several endpoints (standard pay-as-you-go / coding plans / regional variants). Pick a preset, paste an API key, and you are done; you can also set `baseUrl`, model ID, and context window entirely by hand.

- Credentials live in an **independent encrypted vault** (`secrets.enc.json`, OS keychain or a local AES-256-GCM master key). They never enter the manuscript database and never reach the browser bundle.
- Timeouts and the error contract are unified: 15 s for non-streaming model lists; AI runs get a total deadline plus connect/first-frame and stream-idle watchdogs; timeouts are wrapped as `AI_RUN_DEADLINE_EXCEEDED` (504, retryable).
- Addresses go through SSRF guards: private, loopback, link-local, and cloud-metadata addresses are rejected by default. Only the `ollama` protocol or an explicit `allowLocalhost` allows loopback.

Model profiles are assigned per task role (writing / extraction / rewrite / utility / audit). With no usable profile, Yishu falls back to the offline demo (template text only).

## 2. Model catalog

Built-in presets carry recommended model lists (for example DeepSeek's `deepseek-chat` / `deepseek-reasoner`). Opening the model services page fetches the model list from that service once and caches it; if the service does not implement a list endpoint, type the model ID manually.

- A service can hold several selectable models sharing one base URL and key, with one-click switching of the active model.
- Reasoning levels: default / off / low / medium / high; thinking text is never written into the manuscript.

## 3. Balance

Balance lookup is available **only for the official DeepSeek base URL** (`https://api.deepseek.com`): it calls the official `/user/balance` endpoint with that service's API key.

- readable: shows an amount such as `Balance ¥68.87` (with granted / topped-up breakdown);
- no key, or a non-official base URL: reports that this service has no official balance lookup;
- service error: asks you to retry — it never pretends the balance is zero.

Credentials stay on the server; the browser bundle never sees them.

## 4. Prices and peak hours

Built-in DeepSeek price table (CNY per million tokens), used only for local cost estimation:

| Model | Period | Cached input | Uncached input | Output |
| --- | --- | --- | --- | --- |
| `deepseek-flash` | peak | 0.04 | 2 | 8 |
| `deepseek-flash` | off-peak | 0.02 | 1 | 4 |
| `deepseek-v4-pro` | peak | 0.30 | 9 | 27 |
| `deepseek-v4-pro` | off-peak | 0.15 | 4.5 | 13.5 |

- **Peak**: Beijing time, Monday–Friday 09:00–12:00 and 14:00–18:00, excluding Chinese public holidays.
- **Off-peak**: everything else (weekends and holidays all day); half the peak price.
- Legacy names `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` are billed as Flash.
- When DeepSeek changes prices, updating the app updates the table; you can also override the three unit prices in Settings.
- The built-in table only covers official DeepSeek models. For other services, enter that service's three unit prices under Settings → AI & context, otherwise cost shows as "cost unknown".

## 5. How cost is estimated

- Per call: `(input − cached) × input price + cached × cache price + output × output price`.
- The footer's "today N tok · est. ¥X" is **today's cumulative** figure; open it for per-message details.
- If the API reports real billing, that value is shown; otherwise "estimated"; with neither, "cost unknown".
- Balance and cost are independent: balance is the real account balance, cost is a local estimate.

## 6. Context budget (unlimited by default)

Unlimited by default: Yishu carries as much outline, material and previous prose as fits, bounded by the context window declared on the selected model profile. To cap cost, pick 96k / 128k / 256k / 512k or choose Custom and enter up to 2,000,000 tokens under Settings → AI & context.

`0 = unlimited` still has a guard: each request reserves roughly 10% of the model window plus the output allowance (`max output`, 8k when set to auto) and trims the oldest observations first. If a request still exceeds the window it fails with an explicit context-overflow message (required vs. available tokens) instead of being silently truncated.

## 7. Built-in thrift

| Behavior | Why |
| --- | --- |
| Decision rounds skip thinking | Tool selection and argument writing are structured output |
| Short tasks drop a tier | Selections, ≤800 words, or instructions like "only this paragraph / polish / one sentence" use low reasoning |
| Note extraction is on request | Runs when the author asks for both prose and notes derived from the new draft |
| Tool result size | Long chapters and world cards are read in pages to reduce the amount of text sent again in later rounds |

When checking world details or continuity, open **Activity log** below the assistant’s reply to see search results, the portions of each source that were read, chapters without archives, and tool errors. The assistant can search titles for a specific card or search summaries for cards that share a topic.
| Batched steps | The prompt asks the model to merge parallel reads and edits into one round |
| Cache-friendly ordering | Stable notes first, current prose and task last; cache hit rate is usually above 80% |

Reference magnitudes (peak price, real calls): one-paragraph polish ≈ ¥0.03; a chapter blueprint ≈ ¥0.03–0.17 depending on existing notes; pure chat ≈ ¥0.004.

## 8. FAQ

**Why does a task show hundreds of thousands of tokens?**
That is the conversation's cumulative input (context is re-sent each round), not one request. Most of it hits the cache, billed at 1/50 of the input price.

**Why do tasks differ so much in price?**
Number of rounds, how much was read, and how much was written. Blueprint work reads a lot of context and tends to cost more.

**Can it be cheaper?**
- Write during off-peak hours (half price);
- Use explicit scoped instructions ("only the first paragraph") instead of letting the model choose;
- Split long tasks into a few smaller ones to keep each context shorter.
