import { COVER_STYLES } from "@/lib/types";

/**
 * 封面取色：预设色板来自领域常量，自定义封面用 `custom:#rrggbb:#rrggbb` 表达。
 * 这里是纯函数区，不碰 DOM，服务端与客户端共用同一份判定。
 */

export interface CoverStyle {
  from: string;
  to: string;
  ink: string;
  label: string;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CUSTOM_COVER = /^custom:(#[0-9a-fA-F]{6}):(#[0-9a-fA-F]{6})$/;

/** 纸张/墨色的分界：平均亮度高于此值用深色字，否则用宣纸色字。 */
const INK_FLIP_LUMINANCE = 0.62;
const INK_ON_LIGHT = "#1c1915";
const INK_ON_DARK = "#f6f1e8";
const CUSTOM_LABEL = "自定义";

const FALLBACK_STYLE: CoverStyle = { from: "#2e3338", to: "#15181b", ink: "#e8e3d8", label: "墨夜" };

/** ITU-R BT.601 亮度权重，归一化到 0–1。 */
const CHANNEL_WEIGHTS = { red: 0.299, green: 0.587, blue: 0.114 } as const;

function relativeLuminance(hex: string): number {
  const packed = Number.parseInt(hex.slice(1), 16);
  const red = (packed >> 16) & 0xff;
  const green = (packed >> 8) & 0xff;
  const blue = packed & 0xff;
  const weighted = CHANNEL_WEIGHTS.red * red + CHANNEL_WEIGHTS.green * green + CHANNEL_WEIGHTS.blue * blue;
  return weighted / 255;
}

/** 底色偏亮时用墨色字，偏暗时用宣纸色字。 */
export function coverInk(from: string, to: string): string {
  const average = (relativeLuminance(from) + relativeLuminance(to)) / 2;
  return average > INK_FLIP_LUMINANCE ? INK_ON_LIGHT : INK_ON_DARK;
}

export function customCoverKey(from: string, to: string): string {
  return `custom:${from.toLowerCase()}:${to.toLowerCase()}`;
}

export function parseCustomCover(coverKey: string): { from: string; to: string } | null {
  const matched = CUSTOM_COVER.exec(coverKey.trim());
  if (!matched) return null;
  return { from: matched[1].toLowerCase(), to: matched[2].toLowerCase() };
}

export function resolveCoverStyle(coverKey: string | null | undefined): CoverStyle {
  const key = (coverKey ?? "").trim();
  const preset = COVER_STYLES[key];
  if (preset) return preset;

  const custom = parseCustomCover(key);
  if (custom && HEX_COLOR.test(custom.from) && HEX_COLOR.test(custom.to)) {
    return { from: custom.from, to: custom.to, ink: coverInk(custom.from, custom.to), label: CUSTOM_LABEL };
  }
  return COVER_STYLES.ink ?? FALLBACK_STYLE;
}
