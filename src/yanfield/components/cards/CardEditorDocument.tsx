"use client";

/**
 * 资料卡编辑底座：顶部 Hero + 自动分栏标签 + 按标签过滤的分节表单。
 *
 * 标签不是写死的：分节标题命中「可见 / 揭示」归「选项」，命中「关系 / 标签 / 章节」归
 * 「关联与标签」，其余归「资料」；没有分节的标签整枚隐藏。
 */
import { Children, createContext, isValidElement, useContext, useState, type ReactElement, type ReactNode } from "react";
import { useT } from "@/lib/i18n";

type PaneKey = "content" | "links" | "settings";
type Translate = ReturnType<typeof useT>;

/* ------------------------------------------------------------------ *
 * 标签推导
 * ------------------------------------------------------------------ */

/** 标签栏顺序与文案。 */
const PANES: ReadonlyArray<{ key: PaneKey; label: string }> = [
  { key: "content", label: "资料" },
  { key: "links", label: "关联与标签" },
  { key: "settings", label: "选项" },
];

/** 分节标题 → 所属标签的判定规则。 */
const PANE_RULES: ReadonlyArray<{ pane: PaneKey; pattern: RegExp }> = [
  { pane: "settings", pattern: /可见|揭示/ },
  { pane: "links", pattern: /^(关系|标签|章节)$/ },
];

/** Hero 里名称输入框的无障碍名称：按资料类型给更具体的提示。 */
const NAME_LABELS: Readonly<Record<string, string>> = {
  角色: "姓名",
  地点: "地点名称",
};

const PaneContext = createContext<PaneKey>("content");

function paneFor(title: string): PaneKey {
  const hit = PANE_RULES.find((rule) => rule.pattern.test(title));
  return hit ? hit.pane : "content";
}

function isSection(node: ReactNode): node is ReactElement<{ title?: string }> {
  return isValidElement(node) && node.type === CardEditorSection;
}

function isHero(node: ReactNode): boolean {
  return isValidElement(node) && node.type === CardEditorHero;
}

/* ------------------------------------------------------------------ *
 * 属性类型
 * ------------------------------------------------------------------ */

type DocumentProps = { children: ReactNode };

type HeroProps = {
  actions: ReactNode;
  subtitle: string;
  onChange: (next: string) => void;
  value: string;
  kind: string;
};

type SectionProps = {
  hint?: string;
  title: string;
  children: ReactNode;
};

/* ------------------------------------------------------------------ *
 * 内部组件
 * ------------------------------------------------------------------ */

/** 顶层标签条：只在出现对应分节时才渲染对应标签。 */
function PaneTabs({ panes, active, onPick, tr, label }: {
  panes: ReadonlyArray<{ key: PaneKey; label: string }>;
  active: PaneKey;
  onPick: (key: PaneKey) => void;
  tr: Translate;
  label: string;
}) {
  return (
    <div
      className="sticky top-0 z-20 mx-5 flex w-fit gap-1 rounded-xl border border-line bg-surface-2/85 p-1 backdrop-blur"
      aria-label={label}
      role="tablist"
    >
      {panes.map(({ key, label }) => {
        const on = active === key;
        return (
          <button
            className={["rounded-lg px-3 py-1.5 text-[12px] leading-none transition-colors", on ? "bg-surface font-medium text-ink shadow-xs" : "text-ink-3 hover:text-ink-2"].join(" ")}
            aria-selected={on}
            onClick={() => onPick(key)}
            role="tab"
            type="button"
            key={key}
          >
            {tr(label)}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 公开组件
 * ------------------------------------------------------------------ */

export function CardEditorDocument(props: DocumentProps) {
  const tr = useT();
  const [pane, setPane] = useState<PaneKey>("content");
  const blocks = Children.toArray(props.children);
  const heroes = blocks.filter(isHero);
  const sections = blocks.filter((node) => !isHero(node));

  const available = new Set<PaneKey>(["content"]);
  for (const node of sections) {
    if (isSection(node)) available.add(paneFor(node.props.title ?? ""));
  }
  const visible = PANES.filter((item) => available.has(item.key));
  const tablistLabel = tr("资料编辑分类");

  return (
    <PaneContext.Provider value={pane}>
      <article className="card-document">
        {heroes}
        <PaneTabs active={pane} panes={visible} onPick={setPane} tr={tr} label={tablistLabel} />
        <div role="tabpanel" className="@container px-5 pb-6 pt-4">
          {sections}
        </div>
      </article>
    </PaneContext.Provider>
  );
}

export function CardEditorHero(props: HeroProps) {
  const { kind, value, onChange, subtitle, actions } = props;
  const tr = useT();
  const kindName = tr(kind);

  return (
    <header className="px-6 pb-4 pt-5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[10.5px] tracking-[0.16em] text-ink-3">
          {tr("{kind} / 资料档案", { kind: kindName })}
        </span>
        <div className="-mr-1 flex items-center gap-1 text-ink-3">{actions}</div>
      </div>

      <input
        className="card-document-title mt-3 w-full bg-transparent font-serif text-[30px] leading-snug tracking-wide text-ink outline-none placeholder:text-ink-4"
        aria-label={tr(NAME_LABELS[kind] ?? "标题")}
        placeholder={tr("未命名{kind}", { kind: kindName })}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">{subtitle}</p>
    </header>
  );
}

export function CardEditorSection(props: SectionProps) {
  const { title, hint, children } = props;
  const tr = useT();
  const pane = useContext(PaneContext);
  if (paneFor(title) !== pane) return null;

  const items = Children.toArray(children);
  // 分节里只有一个同名字段时，标题会与字段标签重复，省掉这行小标题
  const titled = items.length === 1 && isValidElement<{ label?: string }>(items[0]) && (items[0].props.label === title || items[0].props.label === tr(title));

  return (
    <section className="card-document-section border-y-0 border-b border-line/50 py-4 first:pt-2 last:border-b-0">
      {titled ? null : (
        <h3 className="mb-3 text-[11.5px] font-semibold tracking-wide text-ink-2" title={hint}>
          <span>{tr(title)}</span>
        </h3>
      )}
      <div className="space-y-3.5">{children}</div>
    </section>
  );
}
