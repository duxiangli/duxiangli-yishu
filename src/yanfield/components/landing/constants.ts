/** 落地页共享链接与版本常量：外链集中在此维护。 */
import { version } from "@/package.json";

const REPO = "https://github.com/duxiangli/duxiangli-yishu";
export const GITHUB_URL = REPO;
export const DOCS_URL = `${REPO}#readme`;
export const ISSUES_URL = `${REPO}/issues`;
export const VERSION = `v${version}`;

export const NAV_LINKS = [
  { href: "#features", label: "功能" },
  { href: "#how", label: "工作原理" },
  { href: "#roadmap", label: "路线图" },
  { href: "#faq", label: "常见问题" },
] as const;
