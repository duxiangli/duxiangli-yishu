import { Bookmark, MapPin, MapPinned, UserRound } from "lucide-react";
import { stripHtml } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import {
  CHARACTER_ROLE_LABEL,
  FORESHADOW_STATUS_LABEL,
  LOCATION_KIND_LABEL,
  WORLD_CATEGORY_LABEL,
  WORLD_IMPORTANCE_LABEL,
} from "@/lib/types";
import type { Fields } from "@/lib/ai/agent/types";

type PreviewKind = "character" | "world" | "location" | "foreshadow";
type LabelMap = Record<string, string>;
type Glyph = typeof UserRound;

type KindMeta = {
  Glyph: Glyph;
  /** 图标底的描边 / 底色 / 前景 三段类名。 */
  frame: string;
  /** 该类型用来显示分类徽标的枚举表。 */
  labels: LabelMap;
  /** 分类取自哪个字段。 */
  categoryField: string;
};

const KIND_META: Record<PreviewKind, KindMeta> = {
  foreshadow: {
    Glyph: Bookmark,
    frame: "border-gold/20 bg-gold/10 text-gold",
    labels: FORESHADOW_STATUS_LABEL as LabelMap,
    categoryField: "status",
  },
  location: {
    Glyph: MapPinned,
    frame: "border-accent/20 bg-accent/10 text-accent",
    labels: LOCATION_KIND_LABEL as LabelMap,
    categoryField: "kind",
  },
  world: {
    Glyph: MapPin,
    frame: "border-jade/15 bg-jade/10 text-jade",
    labels: WORLD_CATEGORY_LABEL as LabelMap,
    categoryField: "category",
  },
  character: {
    Glyph: UserRound,
    frame: "border-[#9a83a0]/15 bg-[#9a83a0]/10 text-[#88718f] dark:text-[#baa7c1]",
    labels: CHARACTER_ROLE_LABEL as LabelMap,
    categoryField: "role",
  },
};

/** 角色卡额外展示的 2 条速览事实。 */
const CHARACTER_FACTS: ReadonlyArray<{ field: string; caption: string }> = [
  { field: "personality", caption: "性格" },
  { field: "goals", caption: "目标" },
  { field: "currentState", caption: "近况" },
  { field: "speechStyle", caption: "口吻" },
];

const WHICH_KIND: Record<PreviewKind, (read: (key: string) => string) => string> = {
  character: (read) => read("identity"),
  location: (read) => read("summary") || read("sensory"),
  world: (read) => read("summary") || read("content"),
  foreshadow: (read) => read("description"),
};

/** Saved materials and agent candidates share this compact preview card. */
export function MaterialPreview({ kind, fields, showTitle = true }: { kind: PreviewKind; fields: Fields; showTitle?: boolean }) {
  const tr = useT();
  const meta = KIND_META[kind];
  const readText = (key: string): string => {
    const raw = fields[key];
    return typeof raw === "string" ? stripHtml(raw) : "";
  };

  const heading = readText("name") || readText("title");
  const blurb = WHICH_KIND[kind](readText);
  const category = meta.labels[readText(meta.categoryField)];
  const importanceValue = readText("importance");
  const importance =
    kind === "world" || kind === "location"
      ? WORLD_IMPORTANCE_LABEL[importanceValue as keyof typeof WORLD_IMPORTANCE_LABEL]
      : undefined;

  const chips: string[] = [];
  if (category) chips.push(tr(category));
  if (importance) chips.push(tr("重要·{level}", { level: tr(importance) }));
  if (kind === "character") {
    chips.push(readText("gender"), readText("age"));
  }
  if (Array.isArray(fields.tags)) {
    for (const tag of fields.tags) {
      if (typeof tag === "string") chips.push(tag);
    }
  }
  const shownChips = chips.filter((item) => item.length > 0).slice(0, 4);

  const facts =
    kind === "character"
      ? CHARACTER_FACTS.map(({ caption, field }) => ({ caption, value: readText(field) }))
          .filter((item) => item.value.length > 0)
          .slice(0, 2)
      : [];

  return (
    <span data-testid="material-preview" className="gap-3 flex min-w-0 items-start">
      <span className={`${meta.frame} mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border`}>
        <meta.Glyph className="size-[17px]" strokeWidth={1.6} />
      </span>

      <span className="block min-w-0 flex-1">
        {showTitle ? (
          <span className="mb-1 block truncate font-serif font-medium text-[14px] leading-snug text-ink">{heading}</span>
        ) : null}

        {blurb ? (
          <span className="line-clamp-2 text-[12.5px] leading-6 text-ink-2">{blurb}</span>
        ) : (
          <span className="text-[11.5px] text-ink-4">{tr("尚未填写资料")}</span>
        )}

        {shownChips.length > 0 ? (
          <span className="mt-2 flex flex-wrap gap-1">
            {shownChips.map((chip, index) => (
              <span
                key={`${chip}-${index}`}
                className="max-w-full truncate rounded-lg bg-surface-2 px-1.5 py-0.5 text-[10.5px] leading-4 text-ink-3"
              >
                {chip}
              </span>
            ))}
          </span>
        ) : null}

        {facts.length > 0 ? (
          <span className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] leading-5 text-ink-3">
            {facts.map(({ caption, value }) => (
              <span key={caption} className="max-w-full truncate">
                <span className="mr-1 text-ink-4">{caption}</span>
                {value}
              </span>
            ))}
          </span>
        ) : null}
      </span>
    </span>
  );
}
