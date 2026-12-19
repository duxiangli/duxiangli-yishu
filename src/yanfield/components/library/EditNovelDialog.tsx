"use client";

import * as React from "react";
import { Save } from "lucide-react";
import { CoverPicker } from "./CoverPicker";
import { useT } from "@/lib/i18n";
import { getYanfieldLocale } from "@/lib/i18n/core";
import { GENRES, type Novel } from "@/lib/types";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { Button, Dialog, Input, Select, Textarea } from "@/components/ui/kit";

export type EditNovelDialogProps = {
  /** 弹窗是否打开。 */
  readonly open: boolean;
  /** 要编辑的作品；为空时弹窗不加载任何值。 */
  readonly novel: Novel | undefined;
  /** 打开时把焦点落在哪个字段上。 */
  readonly focusField?: "title" | "wordGoal";
  /** 关闭弹窗（不保存）。 */
  readonly onClose: () => void;
  /** 保存成功，交给页面刷新本地缓存。 */
  readonly onSaved: (novel: Novel) => void;
};

/** 表单里的可编辑字段；字数目标以文本形式保存，提交时再解析。 */
type Field = "title" | "subtitle" | "genre" | "synopsis" | "coverKey" | "wordGoal";

/** 由原生控件的 change 事件驱动的字段；封面由选择器直接给值。 */
type EventField = Exclude<Field, "coverKey">;

/** 提交前需要单独校验、且要就地显示错误的两个字段。 */
type CheckedField = "title" | "wordGoal";

type Values = Record<Field, string>;

/** 弹窗状态机：当前值 + 已加载的作品 id + 提交标记 + 两类错误。 */
interface Machine {
  values: Values;
  loadedId: string | null;
  saving: boolean;
  problem: string | null;
  fieldProblems: Partial<Record<CheckedField, string>>;
}

type Action =
  | { kind: "load"; id: string | null; values: Values }
  | { kind: "unload" }
  | { kind: "edit"; field: Field; value: string }
  | { kind: "submit" }
  | { kind: "fieldFail"; field: CheckedField; reason: string }
  | { kind: "fail"; reason: string }
  | { kind: "settle" };

/** 没有作品可编辑时的占位值：类型取列表第一项，封面用默认墨色。 */
const PLACEHOLDER_VALUES: Values = {
  title: "",
  subtitle: "",
  genre: GENRES[0],
  synopsis: "",
  coverKey: "ink",
  wordGoal: "1000000",
};

const FRESH_MACHINE: Machine = {
  values: PLACEHOLDER_VALUES,
  loadedId: null,
  saving: false,
  problem: null,
  fieldProblems: {},
};

/** 把作品实体摊平成表单值；封面为空串时回退到默认墨色。 */
function valuesOf(novel: Novel | undefined): Values {
  if (!novel) return PLACEHOLDER_VALUES;
  return {
    wordGoal: String(novel.wordGoal),
    coverKey: novel.coverKey || "ink",
    synopsis: novel.synopsis,
    genre: novel.genre,
    subtitle: novel.subtitle,
    title: novel.title,
  };
}

function reduce(state: Machine, action: Action): Machine {
  switch (action.kind) {
    case "load":
      return { ...FRESH_MACHINE, values: action.values, loadedId: action.id };
    case "unload":
      return { ...state, loadedId: null };
    case "edit": {
      const nextFieldProblems = { ...state.fieldProblems };
      if (action.field === "title" || action.field === "wordGoal") {
        delete nextFieldProblems[action.field];
      }
      return {
        ...state,
        values: { ...state.values, [action.field]: action.value },
        problem: null,
        fieldProblems: nextFieldProblems,
      };
    }
    case "submit":
      return { ...state, saving: true, problem: null, fieldProblems: {} };
    case "fieldFail":
      return { ...state, saving: false, fieldProblems: { [action.field]: action.reason } };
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
      subtitle: bind("subtitle"),
      genre: bind("genre"),
      synopsis: bind("synopsis"),
      wordGoal: bind("wordGoal"),
    };
  }, [dispatch]);
}

/** 字段渲染规格：控件类型、分组与附加属性。 */
interface FieldSpec {
  field: EventField;
  group: "identity" | "presentation" | "goal";
  control: "input" | "select" | "textarea";
  label: string;
  placeholder?: string;
  hint?: string;
  maxLength?: number;
  rows?: number;
  /** 数字输入的原生约束。 */
  numeric?: { min: number; max: number; step: number };
  /** 打开弹窗时是否自动聚焦（由外部 focusField 决定）。 */
  focusable?: CheckedField;
}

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
        focusable: "title",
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
        field: "wordGoal",
        group: "goal",
        control: "input",
        label: tr("全书目标字数"),
        hint: tr("0 表示不设置"),
        numeric: { min: 0, max: MAX_NOVEL_WORD_GOAL, step: 1000 },
        focusable: "wordGoal",
      },
    ],
    [tr],
  );
}

/** 分组标题的统一样式。 */
const GROUP_LEGEND = "mb-2 text-[12px] font-medium tracking-wide text-ink-3";

/**
 * 作品信息编辑弹窗。
 *
 * 字段按「身份 / 呈现 / 目标」三组排布；只有书名与全书目标字数会就地报错，
 * 其余字段的失败原因统一显示在表单底部。
 */
export function EditNovelDialog({ open, novel, focusField = "title", onClose, onSaved }: EditNovelDialogProps) {
  const tr = useT();
  const [machine, dispatch] = React.useReducer(reduce, FRESH_MACHINE);
  const handlers = useFieldHandlers(dispatch);
  const specs = useFieldSpecs(tr);
  const { values } = machine;

  // 同一本书只在第一次打开时装载值，避免编辑中途被上游刷新冲掉
  React.useEffect(() => {
    if (!open) {
      dispatch({ kind: "unload" });
      return;
    }
    const id = novel?.id ?? null;
    if (machine.loadedId === id) return;
    dispatch({ kind: "load", id, values: valuesOf(novel) });
  }, [open, novel, machine.loadedId]);

  const submit = async () => {
    if (!novel) return;
    const title = values.title.trim();
    if (!title) {
      dispatch({ kind: "fieldFail", field: "title", reason: tr("书名不能为空。") });
      return;
    }
    const goalText = values.wordGoal.trim();
    const goal = Number(goalText);
    if (!/^\d+$/.test(goalText) || !isValidNovelWordGoal(goal)) {
      const locale = getYanfieldLocale() === "en" ? "en-US" : "zh-CN";
      dispatch({
        kind: "fieldFail",
        field: "wordGoal",
        reason: tr("目标字数需为 0 至 {max} 的整数；填 0 可不设置。", {
          max: MAX_NOVEL_WORD_GOAL.toLocaleString(locale),
        }),
      });
      return;
    }
    dispatch({ kind: "submit" });
    try {
      const updated = await apiPatch<Novel>(`/api/novels/${novel.id}`, {
        title,
        subtitle: values.subtitle.trim(),
        genre: values.genre,
        synopsis: values.synopsis.trim(),
        coverKey: values.coverKey,
        wordGoal: goal,
      });
      notifyDataChanged("novels");
      onSaved(updated);
    } catch (cause) {
      dispatch({
        kind: "fail",
        reason: cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"),
      });
    } finally {
      dispatch({ kind: "settle" });
    }
  };

  const genreOptions = GENRES.map((name) => ({ value: name, label: tr(name) }));

  const groups: ReadonlyArray<{ id: FieldSpec["group"]; legend: string }> = [
    { id: "identity", legend: tr("作品身份") },
    { id: "presentation", legend: tr("封面与简介") },
    { id: "goal", legend: tr("全书目标字数") },
  ];

  const renderField = (spec: FieldSpec) => {
    const shared = { label: spec.label, value: values[spec.field], onChange: handlers[spec.field] };
    const focus = spec.focusable !== undefined && spec.focusable === focusField;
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
        autoFocus={focus}
        placeholder={spec.placeholder}
        hint={spec.hint}
        error={spec.focusable ? machine.fieldProblems[spec.focusable] : undefined}
        {...(spec.numeric
          ? { type: "number", min: spec.numeric.min, max: spec.numeric.max, step: spec.numeric.step, inputMode: "numeric" }
          : {})}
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
        icon={<Save className="size-4" />}
      >
        {tr("保存修改")}
      </Button>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={560}
      description={tr("书名、类型、简介、封面底色与全书目标字数会展示在作品信息中。")}
      title={tr("编辑作品信息")}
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
                value={values.coverKey}
                onChange={(key) => dispatch({ kind: "edit", field: "coverKey", value: key })}
              />
            ) : null}
          </fieldset>
        ))}
        {machine.problem ? (
          <p role="alert" className="text-[12px] text-danger">
            {machine.problem}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
