import { redirect } from "next/navigation";

type ParamValue = string | string[] | undefined;

/** 旧设定页 tab 参数 → 写作台「设定」左栏内的聚焦分类 */
const LEGACY_TAB_FOCUS: Record<string, string> = {
  character: "characters", characters: "characters",
  world: "world", worlds: "world",
  foreshadow: "foreshadows", foreshadows: "foreshadows",
};

function pickParam(value: ParamValue): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.trim();
  return trimmed ? trimmed : null;
}

/**
 * 旧设定页：写作台已内置左栏「设定」，这里只做跳转，保持旧链接可用。
 * 旧链接的 chapter（定位章节）与 tab=foreshadows（蓝图页入口）都要保留。
 */
export default async function BiblePage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<Record<string, ParamValue>>;
}) {
  const { novelId } = await params;
  const query = await searchParams;
  const next = new URLSearchParams({ tab: "codex" });
  const chapterId = pickParam(query.chapter) ?? pickParam(query.chapterId);
  if (chapterId) next.set("chapterId", chapterId);
  const legacyTab = pickParam(query.tab) ?? "";
  const focus = LEGACY_TAB_FOCUS[legacyTab] ?? pickParam(query.focus);
  if (focus) next.set("focus", focus);
  redirect(`/editor/${novelId}?${next.toString()}`);
}
