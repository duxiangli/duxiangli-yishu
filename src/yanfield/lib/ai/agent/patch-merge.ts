/**
 * propose_text_patch 段落级安全合入纯函数（供 run.ts 与 chief-editor.ts 共用）：
 * 解决局部 anchorQuote 命中段内子串（特别是段落前半句）时被误判为整段覆盖、导致后半段被截断丢失的问题。
 */

function stripEdgeNewlines(text: string): string {
  return text.replace(/^[\r\n]+|[\r\n]+$/g, "");
}

function stripParagraphTag(text: string): string {
  return text.replace(/^\[P\d+\]\s*/i, "");
}

const PUNCT_SPACE_RE = /[\s\u3000“”"‘’'`·—–\-…,.，。！？!?：:；;、（）()【】\[\]]+/g;

function normalizeNoPunct(text: string): string {
  return stripParagraphTag(text).replace(PUNCT_SPACE_RE, "");
}

/**
 * 若精确 indexOf 未命中（如标点全半角或空格轻微差异），在归一化字符序列中寻找子串并映射回原始起止偏移 [start, end)。
 */
function findNormalizedSpan(target: string, needle: string): [number, number] | null {
  const normNeedle = normalizeNoPunct(needle);
  if (normNeedle.length < 4) return null;

  const chars: string[] = [];
  const rawIndexMap: number[] = [];
  for (let i = 0; i < target.length; i += 1) {
    const ch = target[i];
    if (PUNCT_SPACE_RE.test(ch)) {
      PUNCT_SPACE_RE.lastIndex = 0;
      continue;
    }
    PUNCT_SPACE_RE.lastIndex = 0;
    chars.push(ch);
    rawIndexMap.push(i);
  }
  const normTarget = chars.join("");
  const pos = normTarget.indexOf(normNeedle);
  if (pos < 0) return null;
  const rawStart = rawIndexMap[pos];
  const rawEnd = rawIndexMap[pos + normNeedle.length - 1] + 1;
  return [rawStart, rawEnd];
}

function mergeWithPreservedContext(
  target: string,
  spanStart: number,
  spanEnd: number,
  repl: string,
): string {
  const prefix = target.slice(0, spanStart);
  const suffix = target.slice(spanEnd);
  const hasPrefix = prefix.trim().length > 0;
  const hasSuffix = suffix.trim().length > 0;
  if (!hasPrefix && !hasSuffix) return repl;

  const normRepl = normalizeNoPunct(repl);
  const normPrefix = normalizeNoPunct(prefix);
  const normSuffix = normalizeNoPunct(suffix);

  const prefixCovered =
    !hasPrefix ||
    repl.startsWith(prefix) ||
    (normPrefix.length >= 4 && normRepl.startsWith(normPrefix));
  const suffixCovered =
    !hasSuffix ||
    repl.endsWith(suffix) ||
    (normSuffix.length >= 4 && normRepl.endsWith(normSuffix));

  // 模型传入了局部锚点定位，但在 replacementText 中已完整写出含未改前后文的整段 -> 直接采用 repl
  if (prefixCovered && suffixCovered) {
    return repl;
  }
  // 局部替换：严格保留原段中未被 anchorQuote 覆盖的前后文，严禁截断后半段
  if (hasPrefix && prefixCovered && !suffixCovered) {
    return repl + suffix;
  }
  if (hasSuffix && suffixCovered && !prefixCovered) {
    return prefix + repl;
  }
  return prefix + repl + suffix;
}

/**
 * 将单条 propose_text_patch 安全合入目标段落：
 * - 若 anchorQuote 仅命中段落局部子串（无论位于前半句、中段还是后半句），自动保留原段未命中的前后文；
 * - 只有当 anchorQuote 覆盖整段，或 replacementText 已完整包含未改前后文时，才执行整段替换；
 * - anchorQuote 在目标段完全找不到（精确与归一化均未命中）时返回 null，绝不静默整段覆写。
 */
export function tryMergePatchIntoParagraph(
  paragraphText: string,
  anchorQuote: string,
  replacementText: string,
): string | null {
  const target = stripEdgeNewlines(paragraphText);
  const orig = stripParagraphTag(stripEdgeNewlines(anchorQuote)).trim();
  const repl = stripParagraphTag(stripEdgeNewlines(replacementText)).trim();

  if (!repl) return target;
  // 空锚点 / 锚点即整段：合法的整段替换（既有单测契约）
  if (!orig || orig === target) return repl;

  const exactIdx = target.indexOf(orig);
  if (exactIdx >= 0) {
    return mergeWithPreservedContext(target, exactIdx, exactIdx + orig.length, repl);
  }

  const normSpan = findNormalizedSpan(target, orig);
  if (normSpan) {
    return mergeWithPreservedContext(target, normSpan[0], normSpan[1], repl);
  }

  // 锚点未命中：返回 null，调用方必须按「未能定位」处理，绝不能用 repl 整段吃掉原段其余正文
  return null;
}

/**
 * 兼容旧调用方的整段兜底：锚点未命中时保留原段（不截断、不覆写）。
 * 新代码请使用 tryMergePatchIntoParagraph 并显式处理 null。
 */
export function mergePatchIntoParagraph(
  paragraphText: string,
  anchorQuote: string,
  replacementText: string,
): string {
  const merged = tryMergePatchIntoParagraph(paragraphText, anchorQuote, replacementText);
  return merged ?? stripEdgeNewlines(paragraphText);
}
