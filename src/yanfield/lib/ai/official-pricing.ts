import type { ProviderConfig } from "@/lib/types";
import { DEEPSEEK_PRICE_SOURCE_URL, deepseekPricingRates } from "@/lib/ai/deepseek-pricing";

export const DEEPSEEK_PRICE_URL = DEEPSEEK_PRICE_SOURCE_URL;

export interface OfficialPricing {
  providerId: string;
  model: string;
  source: string;
  fetchedAt: string;
  rates: { period: string; inputPerMillion: number; outputPerMillion: number; cachedInputPerMillion: number }[];
}

const MAX_PAGE_CHARS = 2_000_000;
const OFFICIAL_HOST = "api.deepseek.com";
const REQUEST_TIMEOUT_MS = 15_000;
const CELL_SPAN_LIMIT = 30;

const ALIASED_MODELS = new Map<string, string>([
  ["deepseek-v4-flash", "deepseek-flash"],
  ["deepseek-v4-flash-vision-exp", "deepseek-flash"],
]);

const PRICE_ROW_LABELS = {
  input: /输入.*缓存未命中/,
  cachedInput: /输入.*（缓存命中）/,
  output: /百万tokens输出/,
} as const;

const RATE_PERIODS = ["空闲时段", "高峰时段"] as const;

function cellText(html: string): string {
  return html
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#(\d+);/g, (_entity, code: string) => String.fromCodePoint(Number(code)))
    .trim();
}

function readSpan(attrs: string, name: "rowspan" | "colspan"): number {
  const found = new RegExp(`${name}=["']?(\\d+)`, "i").exec(attrs);
  return found ? Number(found[1]) : 1;
}

/** Expand merged table cells so model columns and rate labels cannot shift silently. */
function expandPricingTable(table: string): string[][] {
  const grid: string[][] = [];
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  rows.forEach((rowMatch, rowIndex) => {
    const row = (grid[rowIndex] ??= []);
    let column = 0;
    for (const cell of rowMatch[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
      while (row[column] !== undefined) column += 1;
      const rowsSpanned = readSpan(cell[1], "rowspan");
      const columnsSpanned = readSpan(cell[1], "colspan");
      if (rowsSpanned > CELL_SPAN_LIMIT || columnsSpanned > CELL_SPAN_LIMIT) {
        throw new Error("官方价格表结构异常");
      }
      const value = cellText(cell[2]);
      for (let offsetRow = 0; offsetRow < rowsSpanned; offsetRow += 1) {
        const target = (grid[rowIndex + offsetRow] ??= []);
        for (let offsetColumn = 0; offsetColumn < columnsSpanned; offsetColumn += 1) {
          target[column + offsetColumn] = value;
        }
      }
      column += columnsSpanned;
    }
  });
  return grid;
}

export function parseDeepseekPricing(html: string, model: string): OfficialPricing["rates"] {
  const canonical = ALIASED_MODELS.get(model) ?? model;
  const table = /<table\b[^>]*>[\s\S]*?<\/table>/i.exec(html)?.[0];
  if (!table) throw new Error("官方价格页面未找到价格表，未修改已有单价");
  const grid = expandPricingTable(table);
  const headerRow = grid.find((row) => row.includes(canonical));
  const column = headerRow ? headerRow.indexOf(canonical) : -1;
  if (column < 0) throw new Error("官方价格表未列出此模型，未猜测单价");
  const readPrice = (label: RegExp, period: string): number => {
    const row = grid.find((cells) => {
      const prefix = cells.slice(0, column);
      return label.test(prefix.join(" ")) && prefix.includes(period);
    });
    const raw = row?.[column];
    if (!raw || !/^\d+(?:\.\d+)?元$/.test(raw)) {
      throw new Error("官方价格表格式已变化，无法可靠解析人民币单价，请查看官方页面");
    }
    return Number(raw.replace("元", ""));
  };
  return RATE_PERIODS.map((period) => ({
    period,
    inputPerMillion: readPrice(PRICE_ROW_LABELS.input, period),
    cachedInputPerMillion: readPrice(PRICE_ROW_LABELS.cachedInput, period),
    outputPerMillion: readPrice(PRICE_ROW_LABELS.output, period),
  }));
}

export async function fetchOfficialPricing(provider: ProviderConfig, model: string): Promise<OfficialPricing> {
  // 首选内置价目表：离线可用、不依赖官网页面结构，官方调价时改 lib/ai/deepseek-pricing.ts。
  const builtin = deepseekPricingRates(model);
  if (builtin) {
    return {
      providerId: provider.id,
      model,
      source: DEEPSEEK_PRICE_SOURCE_URL,
      fetchedAt: new Date().toISOString(),
      rates: builtin.map(({ period, rate }) => ({
        period,
        inputPerMillion: rate.inputPerMillion,
        cachedInputPerMillion: rate.cachedInputPerMillion,
        outputPerMillion: rate.outputPerMillion,
      })),
    };
  }
  // 价目表里没有的模型（官方新增模型）再退回抓官方页面解析。
  let host = "";
  try {
    host = new URL(provider.baseUrl || "https://api.deepseek.com").hostname;
  } catch {
    // 非法地址按非官方处理
  }
  if (host !== OFFICIAL_HOST) {
    throw new Error("当前仅支持 DeepSeek 官方服务自动获取人民币单价；中转服务请使用其自己的报价，已有单价保持不变");
  }
  const response = await fetch(DEEPSEEK_PRICE_URL, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`官方价格页面暂不可用（HTTP ${response.status}），已有单价保持不变`);
  const html = await response.text();
  if (html.length > MAX_PAGE_CHARS) throw new Error("官方价格页面异常，未修改单价");
  return {
    providerId: provider.id,
    model,
    source: DEEPSEEK_PRICE_URL,
    fetchedAt: new Date().toISOString(),
    rates: parseDeepseekPricing(html, model),
  };
}
