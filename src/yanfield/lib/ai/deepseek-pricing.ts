import type { AiPricing } from "@/lib/types";

/**
 * DeepSeek 官方价目表（元 / 百万 tokens）。
 * 数据来源：https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 * 价目表只在代码里维护一份，调价时改动此处即可，不依赖联网抓取。
 */
export const DEEPSEEK_PRICE_SOURCE_URL = "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/";
export type PricePeriod = "peak" | "offpeak";

export interface DeepSeekRate { inputPerMillion: number; cachedInputPerMillion: number; outputPerMillion: number; }

const mkRate = (inputPerMillion: number, cachedInputPerMillion: number, outputPerMillion: number): DeepSeekRate => ({
  inputPerMillion,
  cachedInputPerMillion,
  outputPerMillion,
});

/** 高峰时段：北京时间工作日 9:00-12:00、14:00-18:00（左闭右开，分钟计）。 */
const PEAK_BANDS: ReadonlyArray<readonly [number, number]> = [
  [9 * 60, 12 * 60],
  [14 * 60, 18 * 60],
];

/** 2026 年法定节假日（放假当天；调休上班日仍按周末算空闲，与官方口径一致）。 */
const HOLIDAYS_2026 = new Set(
  (
    "2026-01-01 2026-01-02 2026-01-03 2026-02-15 2026-02-16 2026-02-17 2026-02-18 2026-02-19 " +
    "2026-02-20 2026-02-21 2026-02-22 2026-02-23 2026-04-04 2026-04-05 2026-04-06 " +
    "2026-05-01 2026-05-02 2026-05-03 2026-05-04 2026-05-05 2026-06-19 2026-06-20 2026-06-21 " +
    "2026-09-25 2026-09-26 2026-09-27 2026-10-01 2026-10-02 2026-10-03 2026-10-04 " +
    "2026-10-05 2026-10-06 2026-10-07"
  ).split(" "),
);

export const DEEPSEEK_PRICE_TABLE: Record<string, Record<PricePeriod, DeepSeekRate>> = {
  "deepseek-flash": { peak: mkRate(2, 0.04, 8), offpeak: mkRate(1, 0.02, 4) },
  "deepseek-v4-pro": { peak: mkRate(9, 0.3, 27), offpeak: mkRate(4.5, 0.15, 13.5) },
};

const LEGACY_MODEL_ALIASES = new Map<string, string>([
  ["deepseek-v4-flash", "deepseek-flash"],
  ["deepseek-v4-flash-vision-exp", "deepseek-flash"],
]);

export function canonicalPricingModel(model: string): string | null {
  const key = model.trim();
  if (!key) return null;
  const canonical = LEGACY_MODEL_ALIASES.get(key) ?? key;
  return Object.hasOwn(DEEPSEEK_PRICE_TABLE, canonical) ? canonical : null;
}

const BEIJING_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

interface BeijingMoment { isoDate: string; minutes: number; weekend: boolean; }

function beijingMoment(now: Date): BeijingMoment {
  const parts = BEIJING_FORMAT.formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  const year = Number(pick("year"));
  const month = Number(pick("month"));
  const day = Number(pick("day"));
  const minutes = (Number(pick("hour")) % 24) * 60 + Number(pick("minute"));
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return {
    isoDate: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    minutes,
    weekend: weekday === 0 || weekday === 6,
  };
}

export function isDeepSeekPeakTime(now: Date = new Date()): boolean {
  const moment = beijingMoment(now);
  if (moment.weekend || HOLIDAYS_2026.has(moment.isoDate)) return false;
  return PEAK_BANDS.some(([from, to]) => moment.minutes >= from && moment.minutes < to);
}

export function currentPricePeriod(now: Date = new Date()): PricePeriod {
  const period: PricePeriod = isDeepSeekPeakTime(now) ? "peak" : "offpeak";
  return period;
}

const PERIOD_LABELS: Record<PricePeriod, string> = { peak: "高峰时段", offpeak: "空闲时段" };
const PERIOD_SEQUENCE: readonly PricePeriod[] = ["peak", "offpeak"];

export function pricePeriodLabel(period: PricePeriod): string {
  return PERIOD_LABELS[period];
}

interface PeriodRateEntry { period: string; periodKey: PricePeriod; rate: DeepSeekRate; }

function entriesFor(entry: Record<PricePeriod, DeepSeekRate>): PeriodRateEntry[] {
  return PERIOD_SEQUENCE.map((periodKey) => ({
    period: PERIOD_LABELS[periodKey],
    periodKey,
    rate: entry[periodKey],
  }));
}

/** 整个价目表的两种时段，供设置页展示/一键采用。 */
export function deepseekPricingRates(model: string): PeriodRateEntry[] | null {
  const canonical = canonicalPricingModel(model);
  if (canonical === null) return null;
  return entriesFor(DEEPSEEK_PRICE_TABLE[canonical]);
}

/** 当前时段的单价，转成设置里的 AiPricing 形状（元 / 百万 tokens）。 */
export function builtinAiPricing(model: string, now: Date = new Date()): AiPricing | null {
  const canonical = canonicalPricingModel(model);
  if (canonical === null) return null;
  const rate = DEEPSEEK_PRICE_TABLE[canonical][currentPricePeriod(now)];
  return { inputPerMillion: rate.inputPerMillion, cachedInputPerMillion: rate.cachedInputPerMillion, outputPerMillion: rate.outputPerMillion };
}
