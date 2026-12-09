/**
 * 总纲「人物弧光」结构化解析与安全合并（纯函数）。
 *
 * AI 补充绝不能清空或覆盖作者手写条目：
 * - 已有角色名且弧光非空 → 保留原值（不覆盖）；
 * - 已有角色名但弧光为空 → 用生成内容补全；
 * - 新角色名 → 追加到末尾。
 */
export interface CharacterArcItem {
  character: string;
  arc: string;
}

const SEPARATORS = ["→", "->", "=>", "：", ":", "—", "——", "-", "｜", "|"];

/** 把模型输出解析成「角色 + 变化弧光」条目；支持每行一条、也支持带编号与项目符号。 */
export function parseCharacterArcs(raw: string): CharacterArcItem[] {
  const lines = (raw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const out: CharacterArcItem[] = [];
  for (const line of lines) {
    const cleaned = line.replace(/^\s*(?:[\d]+[.)、]|[-*•·])\s*/, "").trim();
    if (!cleaned) continue;
    let character = "";
    let arc = "";
    for (const sep of SEPARATORS) {
      const index = cleaned.indexOf(sep);
      if (index > 0) {
        character = cleaned.slice(0, index).trim();
        arc = cleaned.slice(index + sep.length).trim();
        break;
      }
    }
    if (!character || !arc) continue;
    out.push({ character, arc });
  }
  return out;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "");
}

/**
 * 按角色名去重合并：返回新数组，绝不修改入参，也绝不覆盖作者已写的非空弧光。
 * `added` / `filled` / `skipped` 供 UI 提示与测试断言。
 */
export function mergeCharacterArcs(
  existing: readonly CharacterArcItem[],
  incoming: readonly CharacterArcItem[],
): { arcs: CharacterArcItem[]; added: number; filled: number; skipped: number } {
  const arcs: CharacterArcItem[] = existing.map((item) => ({ character: item.character, arc: item.arc }));
  const indexByName = new Map<string, number>();
  arcs.forEach((item, index) => {
    const key = normalizeName(item.character);
    if (key && !indexByName.has(key)) indexByName.set(key, index);
  });

  let added = 0;
  let filled = 0;
  let skipped = 0;
  for (const candidate of incoming) {
    const name = candidate.character.trim();
    const arc = candidate.arc.trim();
    if (!name || !arc) continue;
    const key = normalizeName(name);
    const index = indexByName.get(key);
    if (index === undefined) {
      indexByName.set(key, arcs.length);
      arcs.push({ character: name, arc });
      added += 1;
      continue;
    }
    if (arcs[index].arc.trim()) {
      skipped += 1; // 作者已写定，绝不覆盖
      continue;
    }
    arcs[index] = { ...arcs[index], arc };
    filled += 1;
  }
  return { arcs, added, filled, skipped };
}
