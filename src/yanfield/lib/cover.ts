import * as types from "@/lib/types";

/** 封面配色描述：展示名、文字墨色、结束色与起始色。 */
export type CoverStyle = {
  label: string;
  ink: string;
  to: string;
  from: string;
};

type CustomColors = { from: string; to: string };

const CUSTOM_PREFIX = "custom:";
const LIGHT_TEXT = "#f6f1e8";
const DARK_TEXT = "#1c1915";
const CUSTOM_TITLE = "自定义";
const DEFAULT_KEY = "ink";
const FALLBACK_COVER: CoverStyle = {
  label: "墨夜",
  ink: "#e8e3d8",
  to: "#15181b",
  from: "#2e3338",
};

function looksLikeHex(candidate: string): boolean {
  if (candidate.length !== 7 || candidate.charAt(0) !== "#") return false;
  for (let position = 1; position < 7; position += 1) {
    const digit = candidate.charAt(position).toLowerCase();
    const inDigitRange = digit >= "0" && digit <= "9";
    const inLetterRange = digit >= "a" && digit <= "f";
    if (!inDigitRange && !inLetterRange) return false;
  }
  return true;
}

function brightnessOf(color: string): number {
  const packed = Number.parseInt(color.slice(-6), 16);
  const r = (packed >> 16) & 0xff;
  const g = (packed >> 8) & 0xff;
  const b = packed & 0xff;
  return (r * 0.299 + g * 0.587 + b * 0.114) / 255;
}

/** 底色偏亮时用墨色字，偏暗时用宣纸色字。 */
export function coverInk(start: string, end: string): string {
  const average = (brightnessOf(start) + brightnessOf(end)) / 2;
  return average > 0.62 ? DARK_TEXT : LIGHT_TEXT;
}

export function customCoverKey(start: string, end: string): string {
  const [first, second] = [start, end].map((entry) => entry.toLowerCase());
  return `${CUSTOM_PREFIX}${first}:${second}`;
}

export function parseCustomCover(coverKey: string): CustomColors | null {
  const trimmed = coverKey.trim();
  if (!trimmed.startsWith(CUSTOM_PREFIX)) return null;
  const rest = trimmed.slice(CUSTOM_PREFIX.length);
  const chunks = rest.split(":");
  if (chunks.length !== 2) return null;
  const [start, end] = chunks as [string, string];
  if (!looksLikeHex(start) || !looksLikeHex(end)) return null;
  return { to: end.toLowerCase(), from: start.toLowerCase() };
}

function fallbackStyle(): CoverStyle {
  const preset = types.COVER_STYLES[DEFAULT_KEY];
  return preset ?? FALLBACK_COVER;
}

export function resolveCoverStyle(requestedKey: string | null | undefined): CoverStyle {
  const canonical = (requestedKey ?? "").trim();
  const known = types.COVER_STYLES[canonical];
  if (known !== undefined) return known;

  const parsed = parseCustomCover(canonical);
  if (parsed === null) return fallbackStyle();
  const ink = coverInk(parsed.from, parsed.to);
  return {
    label: CUSTOM_TITLE,
    ink,
    to: parsed.to,
    from: parsed.from,
  };
}
