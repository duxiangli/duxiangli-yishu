/**
 * 着陆页与外壳共用的外链、版本号与页内锚点。
 *
 * 仓库地址只在这里维护一份：外壳侧栏的仓库入口、关于页的三条外链
 * 都从这里取，换仓库或换分支时不必翻组件。
 */
import { version } from "@/package.json";

/** 外链统一用字符串，避免调用处再各自拼地址。 */
type ExternalLink = string;

/** 仓库归属与仓库名：拆成两段，换仓库时只改这两个常量。 */
const REPO_OWNER = "duxiangli";
const REPO_NAME = "duxiangli-yishu";

/** 仓库主页，全部外链都由它派生。 */
const REPOSITORY: ExternalLink = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;

/** 仓库主页。 */
export const GITHUB_URL: ExternalLink = REPOSITORY;

/** 展示用版本号，取自根 package.json，保证与实际发布版本一致。 */
export const VERSION: string = `v${version}`;

/** 仓库自带的说明文档。 */
export const DOCS_URL: ExternalLink = `${REPOSITORY}#readme`;

/** 问题反馈入口。 */
export const ISSUES_URL: ExternalLink = `${REPOSITORY}/issues`;

/** 页内导航锚点：区块 id 与中文标题的对照表。 */
const ANCHOR_TABLE: ReadonlyArray<readonly [string, string]> = [
  ["features", "核心能力"],
  ["how", "运作方式"],
  ["roadmap", "后续规划"],
  ["faq", "答疑"],
];

/** 顶部导航的单项：页内锚点 + 中文标题。 */
interface NavAnchor {
  href: string;
  label: string;
}

/** 着陆页顶部导航，每一项都指向同页的一个区块；数组顺序即从上到下的展示顺序。 */
export const NAV_LINKS: ReadonlyArray<NavAnchor> = ANCHOR_TABLE.map(
  ([section, label]) => ({ href: `#${section}`, label }),
);
