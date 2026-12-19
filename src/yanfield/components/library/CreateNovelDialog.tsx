"use client";

import * as React from "react";
import { BookPlus } from "lucide-react";
import { CoverPicker } from "./CoverPicker";
import { useT } from "@/lib/i18n";
import { GENRES, type Novel } from "@/lib/types";
import { useMediaQuery } from "@/lib/ui/hooks";
import { apiPost, notifyDataChanged } from "@/lib/client/api";
import { Button, Dialog, Input, Select, Textarea } from "@/components/ui/kit";

export type CreateNovelDialogProps = {
  /** 弹窗是否打开。 */
  readonly open: boolean;
  /** 关闭弹窗（不创建）。 */
  readonly onClose: () => void;
  /** 创建成功，交给页面决定后续跳转。 */
  readonly onCreated: (novel: Novel) => void;
};

/** 表单里的可编辑字段。 */
type Field = "title" | "genre" | "subtitle" | "synopsis" | "volumeTitle" | "coverKey";

/** 由原生控件的 change 事件驱动的字段；封面由选择器直接给值，不走事件。 */
type EventField = Exclude<Field, "coverKey">;

/** 表单分三组：身份决定叫什么，呈现决定封面与简介，结构决定要不要先建一卷。 */
type Group = "identity" | "presentation" | "structure";

type Draft = Record<Field, string>;

/** 弹窗状态机：草稿 + 提交中标记 + 最近一次失败原因。 */
interface Machine {
  draft: Draft;
  saving: boolean;
  problem: string | null;
}

type Action =
  | { kind: "edit"; field: Field; value: string }
  | { kind: "reset" }
  | { kind: "submit" }
  | { kind: "fail"; reason: string }
  | { kind: "settle" };

/** 新建作品的初始草稿：类型取列表第一项，封面用默认墨色。 */
const FRESH_DRAFT: Draft = {
  title: "",
  genre: GENRES[0],
  subtitle: "",
  synopsis: "",
  volumeTitle: "",
  coverKey: "ink",
};

const FRESH_MACHINE: Machine = { draft: FRESH_DRAFT, saving: false, problem: null };

function reduce(state: Machine, action: Action): Machine {
  switch (action.kind) {
    case "edit":
      return { ...state, draft: { ...state.draft, [action.field]: action.value }, problem: null };
    case "reset":
      return FRESH_MACHINE;
    case "submit":
      return { ...state, saving: true, problem: null };
    case "fail":
      return { ...state, saving: false, problem: action.reason };
    case "settle":
      return { ...state, saving: false };
  }
}

/** 输入类控件的 change 事件；一个宽类型覆盖 input / textarea / select 三种宿主。 */
type FieldEvent = React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>;

/** 为每个字段预先绑好派发器，控件上只挂一个稳定的回调。 */
function useFieldHandlers(dispatch: React.Dispatch<Action>): Record<EventField, (event: FieldEvent) => void> {
  return React.useMemo(() => {
    const bind = (field: EventField) => (event: FieldEvent) =>
      dispatch({ kind: "edit", field, value: event.target.value });
    return {
      title: bind("title"),
      genre: bind("genre"),
      subtitle: bind("subtitle"),
      synopsis: bind("synopsis"),
      volumeTitle: bind("volumeTitle"),
    };
  }, [dispatch]);
}

/** 单个字段的渲染规格：控件类型、所属分组与各种附加属性。 */
interface FieldSpec {
  field: EventField;
  group: Group;
  control: "input" | "select" | "textarea";
  label: string;
  placeholder?: string;
  hint?: string;
  maxLength?: number;
  rows?: number;
  autoFocus?: boolean;
  /** 只有书名会把整体失败原因显示在字段下方。 */
  showError?: boolean;
}

/** 字段规格表：新增字段只改这张表，渲染与分组都跟着走。 */
function useFieldSpecs(tr: (key: string) => string): ReadonlyArray<FieldSpec> {
  return React.useMemo(
    () => [
      {
        field: "title",
        group: "identity",
        control: "input",
        label: tr("书名"),
        placeholder: tr("例如：更漏亭"),
        maxLength: 80,
        autoFocus: true,
        showError: true,
      },
      { field: "genre", group: "identity", control: "select", label: tr("类型") },
      {
        field: "subtitle",
        group: "presentation",
        control: "input",
        label: tr("一句话简介"),
        placeholder: tr("出现在封面与书架上"),
        maxLength: 120,
      },
      {
        field: "synopsis",
        group: "presentation",
        control: "textarea",
        label: tr("作品简介"),
        placeholder: tr("这本书讲什么？主角是谁？想写出什么感觉？"),
        rows: 4,
      },
      {
        field: "volumeTitle",
        group: "structure",
        control: "input",
        label: tr("初始卷（可选）"),
        placeholder: tr("例如：第一卷 · 退潮"),
        hint: tr("留空则稍后在大纲里创建"),
        maxLength: 60,
      },
    ],
    [tr],
  );
}

/** 分组标题的统一样式。 */
const GROUP_LEGEND = "mb-2 text-[12px] font-medium tracking-wide text-ink-3";

/**
 * 新建作品弹窗。
 *
 * 表单按「身份 / 呈现 / 结构」三组分块：身份决定书架上叫什么，呈现决定封面与简介，
 * 结构决定要不要顺手建第一卷。每组都可以留空后续再补，只有书名必填。
 */
export function CreateNovelDialog({ open, onClose, onCreated }: CreateNovelDialogProps) {
  const tr = useT();
  const compact = useMediaQuery("(max-width: 767px)");
  const [machine, dispatch] = React.useReducer(reduce, FRESH_MACHINE);
  const handlers = useFieldHandlers(dispatch);
  const specs = useFieldSpecs(tr);
  const { draft } = machine;

  // 每次重新打开都从空白草稿开始，不带上一轮残留
  React.useEffect(() => {
    if (open) dispatch({ kind: "reset" });
  }, [open]);

  const submit = async () => {
    const title = draft.title.trim();
    if (!title) {
      dispatch({ kind: "fail", reason: tr("先给作品起个名字吧。") });
      return;
    }
    dispatch({ kind: "submit" });
    try {
      const created = await apiPost<Novel>("/api/novels", {
        title,
        genre: draft.genre,
        subtitle: draft.subtitle.trim(),
        synopsis: draft.synopsis.trim(),
        coverKey: draft.coverKey,
      });
      const firstVolume = draft.volumeTitle.trim();
      if (firstVolume) await apiPost("/api/volumes", { novelId: created.id, title: firstVolume });
      notifyDataChanged("novels");
      onCreated(created);
    } catch (cause) {
      dispatch({
        kind: "fail",
        reason: cause instanceof Error ? cause.message : tr("创建失败，请稍后再试。"),
      });
    } finally {
      dispatch({ kind: "settle" });
    }
  };

  const genreOptions = GENRES.map((name) => ({ value: name, label: tr(name) }));

  const groups: ReadonlyArray<{ id: Group; legend: string }> = [
    { id: "identity", legend: tr("作品身份") },
    { id: "presentation", legend: tr("封面与简介") },
    { id: "structure", legend: tr("初始卷（可选）") },
  ];

  const renderField = (spec: FieldSpec) => {
    const shared = { label: spec.label, value: draft[spec.field], onChange: handlers[spec.field] };
    if (spec.control === "select") {
      return <Select key={spec.field} {...shared} options={genreOptions} />;
    }
    if (spec.control === "textarea") {
      return <Textarea key={spec.field} {...shared} rows={spec.rows} placeholder={spec.placeholder} />;
    }
    return (
      <Input
        key={spec.field}
        {...shared}
        maxLength={spec.maxLength}
        autoFocus={spec.autoFocus}
        placeholder={spec.placeholder}
        hint={spec.hint}
        error={spec.showError ? machine.problem : undefined}
      />
    );
  };

  const actions = (
    <>
      <Button variant="ghost" onClick={onClose} disabled={machine.saving}>
        {tr("取消")}
      </Button>
      <Button
        variant="primary"
        onClick={submit}
        loading={machine.saving}
        icon={<BookPlus className="size-4" />}
      >
        {tr("创建作品")}
      </Button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={560}
      title={tr("新建作品")}
      description={compact ? undefined : tr("先建一个容器，之后可以随时补大纲、设定与角色。")}
      footer={actions}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {groups.map((group) => (
          <fieldset key={group.id} className="min-w-0 space-y-3">
            <legend className={GROUP_LEGEND}>{group.legend}</legend>
            {specs.filter((spec) => spec.group === group.id).map(renderField)}
            {group.id === "presentation" ? (
              <CoverPicker
                value={draft.coverKey}
                onChange={(key) => dispatch({ kind: "edit", field: "coverKey", value: key })}
              />
            ) : null}
          </fieldset>
        ))}
      </form>
    </Dialog>
  );
}
