"use client";

/**
 * 角色关系编辑：对角色 + 关系类型 + 说明。
 * 旧数据可能引用已不在角色表里的对象，这里补一条只读选项，避免下拉显示为空。
 */
import { Button, IconButton, Input, Select } from "@/components/ui/kit";
import { Plus, Trash2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { Character, CharacterRelation } from "@/lib/types";
import type { ReactNode } from "react";

type Translate = ReturnType<typeof useT>;
type Choice = { value: string; label: string };

type RelationRowProps = {
  relation: CharacterRelation;
  choices: Choice[];
  onPatch: (patch: Partial<CharacterRelation>) => void;
  onRemove: () => void;
  tr: Translate;
};

/** 单条关系：目标角色下拉 + 关系名 + 备注 + 删除。 */
function RelationRow({ relation, choices, onPatch, onRemove, tr }: RelationRowProps) {
  return (
    <div className="rounded-xl border border-line bg-surface-2/60 p-2.5">
      <div className="gap-1.5 flex items-center">
        <div className="shrink-0 w-[42%]">
          <Select
            className="text-[12.5px] h-8"
            placeholder={tr("对角色")}
            options={choices}
            value={relation.targetId}
            onChange={(event) => onPatch({ targetId: event.target.value })}
          />
        </div>
        <Input
          className="flex-1 h-8 text-[12.5px]"
          placeholder={tr("关系类型：师徒 / 宿敌")}
          value={relation.relation}
          onChange={(event) => onPatch({ relation: event.target.value })}
        />
        <IconButton onClick={onRemove} size="sm" label={tr("删除关系")}>
          <Trash2 className="size-3.5" />
        </IconButton>
      </div>
      <Input
        className="mt-1.5 text-[12.5px] h-8"
        placeholder={tr("补充说明（可空）")}
        value={relation.note}
        onChange={(event) => onPatch({ note: event.target.value })}
      />
    </div>
  );
}

type RelationsEditorProps = {
  relations: CharacterRelation[];
  characters: Character[];
  selfId?: string;
  /** 传 null 时不再渲染标题行（调用方已有分组标题时用）。 */
  title?: ReactNode;
  onChange: (relations: CharacterRelation[]) => void;
};

export function RelationsEditor(props: RelationsEditorProps) {
  const { relations, characters, selfId, title = "人物关系", onChange } = props;
  const tr = useT();
  const targets = characters.filter((item) => item.id !== selfId);
  const baseChoices: Choice[] = targets.map((item) => ({ value: item.id, label: item.name }));

  const addRow = () => {
    onChange([...relations, { note: "", relation: "", targetId: targets[0]?.id ?? "" }]);
  };
  const addLabel = tr("添加关系");
  const emptyHint = tr("还没有关系。关系会影响 AI 写人物互动时的称呼与态度。");
  const caption = typeof title === "string" ? tr(title) : title;
  const heading = title === null ? null : (
    <span className="text-[13px] font-medium text-ink-2">{caption}</span>
  );

  const applyPatch = (index: number, patch: Partial<CharacterRelation>) => {
    const next = relations.slice();
    next[index] = { ...next[index], ...patch };
    onChange(next);
  };

  const renderRow = (relation: CharacterRelation, index: number) => {
    const choices = baseChoices.slice();
    if (relation.targetId && !baseChoices.some((item) => item.value === relation.targetId)) {
      const orphan = tr("{id}（未建卡）", { id: relation.targetId });
      choices.unshift({ label: orphan, value: relation.targetId });
    }
    return (
      <RelationRow
        key={`${relation.targetId}-${index}`}
        relation={relation}
        choices={choices}
        tr={tr}
        onRemove={() => onChange(relations.filter((_, i) => i !== index))}
        onPatch={(patch) => applyPatch(index, patch)}
      />
    );
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-1.5">
        {heading}
        <Button
          disabled={targets.length === 0}
          onClick={addRow}
          size="sm"
          variant="subtle"
          icon={<Plus className="size-3.5" />}
        >
          {addLabel}
        </Button>
      </div>

      {relations.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line px-3.5 py-3 text-[12.5px] leading-6 text-ink-3">
          {emptyHint}
        </p>
      ) : (
        <div className="space-y-1.5">{relations.map(renderRow)}</div>
      )}
    </div>
  );
}
