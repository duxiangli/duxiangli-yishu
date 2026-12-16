import { Bookmark, MapPin, MapPinned, UserRound } from "lucide-react";
import { CHARACTER_ROLE_LABEL, FORESHADOW_STATUS_LABEL, LOCATION_KIND_LABEL, WORLD_CATEGORY_LABEL, WORLD_IMPORTANCE_LABEL } from "@/lib/types";
import { stripHtml } from "@/lib/ui/cn";
import type { Fields } from "@/lib/ai/agent/types";
import { useT } from "@/lib/i18n";

type PreviewKind = "character" | "world" | "location" | "foreshadow";
type LabelMap = Record<string, string>;

const KIND_ICON: Record<PreviewKind, typeof UserRound> = { character: UserRound, location: MapPinned, world: MapPin, foreshadow: Bookmark };
const KIND_ICON_TONE: Record<PreviewKind, string> = {
  character: "border-[#9a83a0]/15 bg-[#9a83a0]/10 text-[#88718f] dark:text-[#baa7c1]",
  location: "border-accent/20 bg-accent/10 text-accent",
  world: "border-jade/15 bg-jade/10 text-jade",
  foreshadow: "border-gold/20 bg-gold/10 text-gold",
};
const KIND_LABEL_MAP: Record<PreviewKind, LabelMap> = {
  character: CHARACTER_ROLE_LABEL as LabelMap,
  location: LOCATION_KIND_LABEL as LabelMap,
  world: WORLD_CATEGORY_LABEL as LabelMap,
  foreshadow: FORESHADOW_STATUS_LABEL as LabelMap,
};
const KIND_TAG_LIKE = "max-w-full truncate rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] leading-4 text-ink-3";

/** Shared preview for saved materials and agent candidates. */
export function MaterialPreview({ kind, fields, showTitle = true }: { kind: PreviewKind; fields: Fields; showTitle?: boolean }) {
  const tr = useT();
  const read = (key: string): string => (typeof fields[key] === "string" ? stripHtml(String(fields[key])) : "");
  const Icon = KIND_ICON[kind];
  const title = read("name") || read("title");
  const description = kind === "character" ? read("identity")
    : kind === "location" ? read("summary") || read("sensory")
    : kind === "world" ? read("summary") || read("content")
    : read("description");
  const categoryKey = read(kind === "character" ? "role" : kind === "location" ? "kind" : kind === "world" ? "category" : "status");
  const categoryLabel = KIND_LABEL_MAP[kind][categoryKey];
  const importanceLabel = kind === "world" || kind === "location"
    ? WORLD_IMPORTANCE_LABEL[read("importance") as keyof typeof WORLD_IMPORTANCE_LABEL]
    : undefined;
  const chips: string[] = [];
  if (categoryLabel) chips.push(tr(categoryLabel));
  if (importanceLabel) chips.push(tr("重要·{level}", { level: tr(importanceLabel) }));
  if (kind === "character") chips.push(read("gender"), read("age"));
  if (Array.isArray(fields.tags)) {
    for (const tag of fields.tags) if (typeof tag === "string") chips.push(tag);
  }
  const visibleChips = chips.filter(Boolean).slice(0, 4);
  const facts: Array<[string, string]> = kind === "character"
    ? [["性格", read("personality")], ["目标", read("goals")], ["近况", read("currentState")], ["口吻", read("speechStyle")]].filter(([, value]) => value).slice(0, 2) as Array<[string, string]>
    : [];

  return (
    <span className="flex min-w-0 items-start gap-3" data-testid="material-preview">
      <span className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border ${KIND_ICON_TONE[kind]}`}>
        <Icon className="size-4" strokeWidth={1.5} />
      </span>
      <span className="block min-w-0 flex-1">
        {showTitle ? <span className="mb-1 block truncate font-serif text-[14px] font-semibold leading-6 text-ink">{title}</span> : null}
        {description ? <span className="line-clamp-2 text-[12px] leading-[1.8] text-ink-2">{description}</span> : <span className="text-[11px] text-ink-4">{tr("尚未填写资料")}</span>}
        {visibleChips.length > 0 ? (
          <span className="mt-2 flex flex-wrap gap-1">
            {visibleChips.map((chip, index) => <span key={`${chip}-${index}`} className={KIND_TAG_LIKE}>{chip}</span>)}
          </span>
        ) : null}
        {facts.length > 0 ? (
          <span className="mt-2 block space-y-1 text-[11px] leading-[1.7] text-ink-3">
            {facts.map(([label, value]) => (
              <span key={label} className="line-clamp-2"><span className="mr-1.5 text-ink-4">{tr(label)}</span>{value}</span>
            ))}
          </span>
        ) : null}
      </span>
    </span>
  );
}
