"use client";

import * as React from "react";
import { t } from "@/lib/i18n";
import * as billing from "@/lib/ai/cost";
import { formatTokens } from "./utils";

type SpendCache = { cachedInputTokens?: number; cacheReportedInputTokens?: number };

export function describeAiSpend(inTokens: number, outTokens: number, rate: billing.TokenPrice, hint: SpendCache = {}): string {
  const inputText = formatTokens(inTokens);
  const outputText = formatTokens(outTokens);
  const counts = t("输入 {input} · 输出 {output}", { input: inputText, output: outputText });
  const fee = billing.estimateAiCost(inTokens, outTokens, rate, hint);
  if (fee == null) return counts;
  const feeText = billing.formatCny(fee);
  return t("{tokens} · 约 {cost}", { tokens: counts, cost: feeText });
}

interface SpendLineProps extends SpendCache {
  promptTokens: number; completionTokens: number; calls?: number; price: billing.TokenPrice; prefix: string;
}

export function AiSpendLine(props: SpendLineProps) {
  const { promptTokens, completionTokens, price, prefix } = props;
  const line = describeAiSpend(promptTokens, completionTokens, price, {
    cachedInputTokens: props.cachedInputTokens,
    cacheReportedInputTokens: props.cacheReportedInputTokens,
  });
  const times = props.calls == null ? null : { count: props.calls, calls: props.calls };
  return (
    <p className='text-ink-2 text-[12.5px] tabular-nums'>
      <span className='text-ink-3'>{prefix}</span>
      {line}
      {times ? t(" · {calls} 次", times) : null}
    </p>
  );
}
