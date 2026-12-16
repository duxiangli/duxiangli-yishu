"use client";

import { useEffect, useReducer, type ChangeEvent, type FormEvent } from "react";
import { Button, Dialog, Input } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";

interface TextPromptProps {
  readonly open: boolean;
  readonly title: string;
  readonly description?: string;
  readonly label?: string;
  readonly placeholder?: string;
  readonly initialValue?: string;
  readonly confirmText?: string;
  readonly onClose: () => void;
  readonly onSubmit: (value: string) => Promise<boolean | void>;
}

interface PromptState {
  text: string;
  busy: boolean;
}

type PromptEvent =
  | { type: "type"; text: string }
  | { type: "send" }
  | { type: "settle" }
  | { type: "reset"; initial: string };

function promptReducer(state: PromptState, event: PromptEvent): PromptState {
  switch (event.type) {
    case "type":
      return { ...state, text: event.text };
    case "send":
      return { ...state, busy: true };
    case "settle":
      return { ...state, busy: false };
    case "reset":
      return { text: event.initial, busy: false };
    default:
      return state;
  }
}

/** 单行文本输入弹窗：新建/重命名卷或章复用。 */
export function PromptDialog(props: TextPromptProps) {
  const {
    open,
    title,
    description,
    label,
    placeholder,
    initialValue = "",
    confirmText,
    onClose,
    onSubmit,
  } = props;
  const tr = useT();
  const [state, dispatch] = useReducer(promptReducer, { text: initialValue, busy: false });

  useEffect(() => {
    if (open) {
      dispatch({ type: "reset", initial: initialValue });
    }
  }, [open, initialValue]);

  const trimmed = state.text.trim();
  const ready = trimmed.length > 0 && !state.busy;

  async function submitValue(): Promise<void> {
    if (!ready) return;
    dispatch({ type: "send" });
    try {
      const decision = await onSubmit(trimmed);
      if (decision !== false) {
        onClose();
      }
    } finally {
      dispatch({ type: "settle" });
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitValue();
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>): void {
    dispatch({ type: "type", text: event.target.value });
  }

  const dialogProps = {
    open,
    onClose,
    title,
    description,
    width: 440,
  };
  const inputProps = {
    autoFocus: true,
    value: state.text,
    placeholder,
    onChange: handleInputChange,
  };
  const actions = (
    <>
      <Button variant="ghost" disabled={state.busy} onClick={onClose}>
        {tr("取消")}
      </Button>
      <Button variant="primary" loading={state.busy} disabled={!ready} onClick={() => void submitValue()}>
        {confirmText ?? tr("确定")}
      </Button>
    </>
  );
  const body = (
    <form onSubmit={handleFormSubmit}>
      {label ? (
        <label className="mb-1.5 block text-[12px] font-medium text-ink-2">{label}</label>
      ) : null}
      <Input {...inputProps} />
    </form>
  );

  return (
    <Dialog {...dialogProps} footer={actions}>
      {body}
    </Dialog>
  );
}
