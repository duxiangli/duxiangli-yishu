import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Domains that must never appear in shipped HTML/CSS/JS, even dynamically. */
export const BANNED_OFFLINE_DOMAINS = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "use.typekit.net",
  "cdn.tailwindcss.com",
  "cdnjs.cloudflare.com",
  "unpkg.com",
  "cdn.jsdelivr.net",
  "esm.sh",
  "ga.jspm.io",
  "google-analytics.com",
  "googletagmanager.com",
  "sentry.io",
  "mixpanel.com",
  "posthog.com",
  "umami.is",
];

/**
 * Reviewed business constants. These are documentation/guard rails, not an
 * exemption for HTML/CSS auto-loading positions: L1 still blocks them there.
 */
export const BUSINESS_URL_ALLOWLIST = [
  { url: "https://api.deepseek.com", purpose: "Default DeepSeek API endpoint" },
  { url: "https://api-docs.deepseek.com", purpose: "Official pricing documentation endpoint" },
  { url: "https://github.com/duxiangli/duxiangli-yishu", purpose: "Repository, documentation, issue links, and release feed" },
  { url: "http://www.w3.org/2000/svg", purpose: "SVG XML namespace" },
  { url: "http://www.w3.org/1999/xhtml", purpose: "XHTML XML namespace" },
  { url: "http://www.w3.org/1999/xlink", purpose: "XLink XML namespace" },
  { url: "http://127.0.0.1", purpose: "Loopback standalone server and local model development" },
  { url: "http://localhost", purpose: "Loopback standalone server and local model development" },
  { url: "http://[::1]", purpose: "IPv6 loopback standalone server and local model development" },
];

const TEXT_EXTENSIONS = new Set([".html", ".htm", ".css", ".js", ".mjs", ".cjs", ".json", ".webmanifest", ".svg"]);
const EXTERNAL_URL = /^(?:https?:)?\/\//i;
const HTML_RESOURCE_TAG = /<(script|link|img|iframe|audio|video|source)\b[^>]*>/gi;
const HTML_URL_ATTR = /\s(?:src|href)\s*=\s*(["'])(.*?)\1/gi;
const CSS_IMPORT = /@import\s+(?:url\(\s*)?(["']?)([^"')\s]+)\1/gi;
const CSS_URL = /url\(\s*(["']?)([^"')]+)\1\s*\)/gi;

function snippet(content, index) {
  return content.slice(Math.max(0, index - 70), index + 160).replace(/\s+/g, " ").trim();
}

function violation(file, rule, url, context, suggestion) {
  return { file, rule, url: url.slice(0, 240), context: context.slice(0, 240), suggestion };
}

function scanHtml(content, file) {
  const violations = [];
  for (const match of content.matchAll(HTML_RESOURCE_TAG)) {
    const tag = match[0];
    for (const attr of tag.matchAll(HTML_URL_ATTR)) {
      const url = attr[2].trim();
      if (!EXTERNAL_URL.test(url)) continue;
      violations.push(violation(
        file,
        "OFFLINE_HTML_EXTERNAL_RESOURCE",
        url,
        snippet(content, match.index),
        "Bundle the resource locally or remove the auto-loading tag.",
      ));
    }
  }
  return violations;
}

function scanCss(content, file) {
  const violations = [];
  for (const match of content.matchAll(CSS_IMPORT)) {
    const url = match[2].trim();
    if (!EXTERNAL_URL.test(url)) continue;
    violations.push(violation(
      file,
      "OFFLINE_CSS_EXTERNAL_URL",
      url,
      snippet(content, match.index),
      "Inline or bundle the stylesheet locally.",
    ));
  }
  for (const match of content.matchAll(CSS_URL)) {
    const url = match[2].trim();
    if (!EXTERNAL_URL.test(url)) continue;
    violations.push(violation(
      file,
      "OFFLINE_CSS_EXTERNAL_URL",
      url,
      snippet(content, match.index),
      "Use a relative, root-relative, or data: URL.",
    ));
  }
  return violations;
}

function scanBannedDomains(content, file) {
  const lower = content.toLowerCase();
  return BANNED_OFFLINE_DOMAINS.flatMap((domain) => {
    const index = lower.indexOf(domain);
    if (index < 0) return [];
    return [violation(
      file,
      "OFFLINE_BANNED_CDN_DOMAIN",
      domain,
      snippet(content, index),
      "Remove the CDN/font/telemetry dependency or replace it with a local implementation.",
    )];
  });
}

/** Pure text scanner used by unit tests and the build gates. */
export function scanOfflineText(file, content) {
  const extension = path.extname(file).toLowerCase();
  const violations = [];
  if (extension === ".html" || extension === ".htm") violations.push(...scanHtml(content, file));
  if (extension === ".css") violations.push(...scanCss(content, file));
  if (extension === ".html" || extension === ".htm") {
    for (const match of content.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      violations.push(...scanCss(match[1], file));
    }
  }
  violations.push(...scanBannedDomains(content, file));
  return violations;
}

async function walk(directory, prefix = "") {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return []; }
  const files = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(target, relative));
    else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(relative);
  }
  return files;
}

export async function scanOfflineDirectory(directory, root = directory) {
  const files = await walk(directory);
  const violations = [];
  for (const relative of files.sort()) {
    const target = path.join(directory, relative);
    const content = await readFile(target, "utf8");
    violations.push(...scanOfflineText(path.relative(root, target).replaceAll("\\", "/"), content));
  }
  return violations;
}

export function formatOfflineViolations(violations) {
  return violations.map((item) => [
    `${item.file}: ${item.rule}`,
    `  URL: ${item.url}`,
    `  Context: ${item.context}`,
    `  Fix: ${item.suggestion}`,
  ].join("\n")).join("\n\n");
}

export async function assertOfflineArtifacts(directory, root = directory) {
  const violations = await scanOfflineDirectory(directory, root);
  if (violations.length) {
    throw new Error(`offline resource gate failed (${violations.length})\n\n${formatOfflineViolations(violations)}`);
  }
  return { scanned: true, violations: 0 };
}
