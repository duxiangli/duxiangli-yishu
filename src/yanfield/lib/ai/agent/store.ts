/**
 * Agent 运行记录与改动候选存储门面。
 *
 * 公开 API 保持与旧实现完全一致，实现按职责拆分到：
 *  - `store-entities.ts`：运行持久化、链接标题回填、实体读写/可见性、候选与删除提议、链接校验
 *  - `store-apply.ts`：改动应用的原子事务（含锁金句/存证守卫与章节操作衔接）与撤回
 */
export {
  DELETABLE_KINDS,
  getRun,
  listRuns,
  pendingBlueprintChapterIds,
  propose,
  proposeDelete,
  readEntity,
  saveRun,
  supersedeRun,
  validateLinks,
  visibleEntity,
  withAgentLinkTitles,
} from "./store-entities";

export { applyChanges, undoChanges } from "./store-apply";
