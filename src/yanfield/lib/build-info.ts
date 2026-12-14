/**
 * 客户端构建信息。
 * `scripts/build.mjs` 用 esbuild 的 define 注入 `__YANFIELD_BUILD__`（ISO 时间戳），
 * 用来在「设置 → 关于」里确认当前加载的是哪一次构建；没有注入时退化为 "dev"。
 */
declare const __YANFIELD_BUILD__: string | undefined;

const FALLBACK_STAMP = "dev";

function resolveBuildStamp(): string {
  // 未被 define 注入时该标识符根本不存在，只能用 typeof 探测（直接取值会抛 ReferenceError）。
  return typeof __YANFIELD_BUILD__ === "string" ? __YANFIELD_BUILD__ : FALLBACK_STAMP;
}

export const BUILD_STAMP: string = resolveBuildStamp();
