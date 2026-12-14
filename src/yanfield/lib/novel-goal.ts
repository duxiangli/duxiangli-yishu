/**
 * 全书目标字数的合法区间：0 表示未设定，上限一亿字。
 * 只接受安全整数——前端输入框、导入文件、API body 三条入口共用这一判定。
 */

export const MAX_NOVEL_WORD_GOAL = 100_000_000;

const MIN_NOVEL_WORD_GOAL = 0;

export function isValidNovelWordGoal(value: number): boolean {
  if (!Number.isSafeInteger(value)) return false;
  return value >= MIN_NOVEL_WORD_GOAL && value <= MAX_NOVEL_WORD_GOAL;
}
