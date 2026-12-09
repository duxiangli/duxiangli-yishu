/**
 * CHIME 开源中文热梗词典离线清洗与打包。
 *
 * 数据源：https://raw.githubusercontent.com/yuboxie/chime/main/data/chime_full.json
 * 归属：yuboxie/chime, MIT License（见 THIRD_PARTY_NOTICES.md）
 *
 * 处理：
 * - 全量保留全部条目（不再构建期过滤），敏感条目仅保留 profanity/offense 轻量标记；
 * - 字段收敛为 { phrase, meaning, origin, examples(最多 2 条), category }；
 * - 输出只读离线索引 src/yanfield/lib/memes/data/chime-clean.json，供 GET /api/memes/dict/chime 检索。
 *
 * 用法：node scripts/build-chime-dict.mjs [输入 JSON 路径]
 * 不带参数时会尝试从 GitHub raw 拉取（需要外网）；npm test 与构建均不依赖本脚本。
 */
import fs from "node:fs";
import path from "node:path";

const SOURCE_URL = "https://raw.githubusercontent.com/yuboxie/chime/main/data/chime_full.json";
const root = process.cwd();
const outFile = path.join(root, "src/yanfield/lib/memes/data/chime-clean.json");
const inputArg = process.argv[2];

async function loadSource() {
  if (inputArg) {
    return JSON.parse(fs.readFileSync(inputArg, "utf8"));
  }
  const res = await fetch(SOURCE_URL);
  if (!res.ok) throw new Error(`拉取 CHIME 失败：HTTP ${res.status}`);
  return res.json();
}

const raw = await loadSource();
if (!Array.isArray(raw)) throw new Error("CHIME 数据格式异常：顶层不是数组");

// 全量保留：不再在构建期丢弃敏感条目，由作者在设置里用 hideSensitive 自由开关
const filtered = raw;
const cleaned = filtered
  .map((item) => ({
    phrase: String(item?.meme ?? "").trim(),
    meaning: String(item?.meaning ?? "").trim(),
    origin: String(item?.origin ?? "").trim(),
    examples: (Array.isArray(item?.examples) ? item.examples : []).slice(0, 2).map((e) => String(e).trim()).filter(Boolean),
    category: String(item?.type_cn ?? "").trim() || "现象",
    // 轻量敏感标记：为 false 时省略以控体积
    ...(item?.profanity === true ? { profanity: true } : {}),
    ...(item?.offense === true ? { offense: true } : {}),
  }))
  .filter((item) => item.phrase && item.meaning);

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(
  outFile,
  JSON.stringify({
    _notice: "yuboxie/chime, MIT License — 全量离线索引（敏感条目保留标记，由 hideSensitive 控制）",
    source: SOURCE_URL,
    total: cleaned.length,
    categories: [...new Set(cleaned.map((item) => item.category))],
    items: cleaned,
  }),
  "utf8",
);

console.log(`[chime] 原始 ${raw.length} 条 → 过滤后 ${filtered.length} 条 → 入库 ${cleaned.length} 条`);
console.log(`[chime] 分类：${[...new Set(cleaned.map((i) => i.category))].join(" / ")}`);
console.log(`[chime] 已写入 ${path.relative(root, outFile)}`);
