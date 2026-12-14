/**
 * 作品内的「返回」只走上一层：
 * 概览 → 书架；大纲 / 设定 / 档案 / 写作 → 概览。
 *
 * 判定只看「当前是否停在作品概览本身」，其余任何子路由都回概览，
 * 因此不必枚举大纲/设定/档案等子路由，新增页面也无需改这里。
 */

const LIBRARY_TARGET = { href: "/library", label: "返回书架" } as const;
const OVERVIEW_LABEL = "返回概览";

/** 去掉唯一的尾斜杠（根路径 `/` 保留，避免被裁成空串）。 */
function withoutTrailingSlash(pathname: string): string {
  const isTrailing = pathname.length > 1 && pathname.endsWith("/");
  return isTrailing ? pathname.slice(0, -1) : pathname;
}

export function novelBackTarget(pathname: string, novelId: string): { href: string; label: string } {
  const overview = `/novel/${novelId}`;
  const atOverview = withoutTrailingSlash(pathname) === overview;
  return atOverview ? { ...LIBRARY_TARGET } : { href: overview, label: OVERVIEW_LABEL };
}
