"use client";
import * as React from "react";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

type Pane = "content" | "links" | "settings";
const PaneContext = React.createContext<Pane>("content");

const PANE_TABS: ReadonlyArray<readonly [Pane, string]> = [
  ["content", "资料"],
  ["links", "关联与标签"],
  ["settings", "选项"],
];

function paneOfSection(title: string): Pane {
  if (/可见|揭示/.test(title)) return "settings";
  if (/^(关系|标签|章节)$/.test(title)) return "links";
  return "content";
}

export function CardEditorDocument({ children }: { children: React.ReactNode }) {
  const tr = useT();
  const [pane, setPane] = React.useState<Pane>("content");
  const blocks = React.Children.toArray(children);
  const isHero = (node: React.ReactNode) => React.isValidElement(node) && node.type === CardEditorHero;
  const heroNodes = blocks.filter(isHero);
  const sectionNodes = blocks.filter((node) => !isHero(node));
  const tabs = new Set<Pane>(["content"]);
  for (const node of sectionNodes) {
    if (React.isValidElement<{ title?: string }>(node) && node.type === CardEditorSection) {
      tabs.add(paneOfSection(node.props.title || ""));
    }
  }
  const visibleTabs = PANE_TABS.filter(([key]) => tabs.has(key));
  return (
    <PaneContext.Provider value={pane}>
      <div className="card-document">
        {heroNodes}
        <div role="tablist" aria-label={tr("资料编辑分类")} className="sticky top-0 z-10 flex gap-6 border-b border-line bg-surface px-7">
          {visibleTabs.map(([key, label]) => (
            <button
              type="button" key={key} role="tab" aria-selected={pane === key} onClick={() => setPane(key)}
              className={cn("-mb-px border-b-2 py-3 text-[12px] transition-colors", pane === key ? "border-accent font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink")}
            >
              {tr(label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="@container px-7 pb-6 pt-1">{sectionNodes}</div>
      </div>
    </PaneContext.Provider>
  );
}

export function CardEditorHero({ kind, value, onChange, subtitle, actions }: {
  kind: string; value: string; onChange: (value: string) => void; subtitle: string; actions: React.ReactNode;
}) {
  const tr = useT();
  const nameLabel = kind === "角色" ? tr("姓名") : kind === "地点" ? tr("地点名称") : tr("标题");
  return (
    <header className="px-7 pb-5 pt-6">
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="-ml-3 flex items-center text-ink-3">{actions}</div>
        <span className="text-[10px] tracking-[0.12em] text-ink-4">{tr("{kind} / 资料档案", { kind: tr(kind) })}</span>
      </div>
      <input
        aria-label={nameLabel} value={value} onChange={(event) => onChange(event.target.value)}
        placeholder={tr("未命名{kind}", { kind: tr(kind) })}
        className="card-document-title w-full bg-transparent font-serif text-[28px] leading-[1.4] tracking-wide text-ink outline-none placeholder:text-ink-4"
      />
      <p className="mt-2 text-[12px] leading-relaxed text-ink-3">{subtitle}</p>
    </header>
  );
}

export function CardEditorSection({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const tr = useT();
  const pane = React.useContext(PaneContext);
  if (paneOfSection(title) !== pane) return null;
  const fields = React.Children.toArray(children);
  const onlyField = fields.length === 1 && React.isValidElement<{ label?: string }>(fields[0]) && fields[0].props.label === title;
  return (
    <section className="card-document-section border-b border-line/70 py-5 last:border-0">
      {onlyField ? null : <h3 className="mb-4 text-[12px] font-semibold tracking-wide text-ink" title={hint}>{tr(title)}</h3>}
      <div className="space-y-4">{children}</div>
    </section>
  );
}
