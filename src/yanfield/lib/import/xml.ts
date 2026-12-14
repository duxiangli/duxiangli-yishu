/** XML 安全预处理：拒绝实体，安全剥离 EPUB 2 的无实体 DOCTYPE。 */

import { ImportError } from "./types";

export function prepareXml(xml: string): string {
  if (/<!ENTITY/i.test(xml)) {
    throw new ImportError("XML 包含实体声明，已拒绝解析", "IMPORT_XML_UNSAFE");
  }
  let output = xml;
  const doctype = /<!DOCTYPE[\s\S]*?>/i.exec(output);
  if (doctype) {
    // 带内部子集的 DOCTYPE 可能藏实体/外部 DTD；无实体声明的 EPUB 2 DOCTYPE 可安全剥离。
    if (doctype[0].includes("[")) {
      throw new ImportError("XML DOCTYPE 包含内部子集，已拒绝解析", "IMPORT_XML_UNSAFE");
    }
    output = output.replace(doctype[0], "");
  }
  if (/<!ENTITY/i.test(output)) {
    throw new ImportError("XML 包含实体声明，已拒绝解析", "IMPORT_XML_UNSAFE");
  }
  return output;
}

/** 非法码点（越界或代理项）一律丢弃，绝不让 String.fromCodePoint 抛未捕获的 RangeError。 */
function safeCodePoint(raw: string, radix: number): string {
  const codePoint = Number.parseInt(raw, radix);
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return "";
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return "";
  return String.fromCodePoint(codePoint);
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => safeCodePoint(hex, 16))
    .replace(/&#(\d+);/g, (_match, decimal: string) => safeCodePoint(decimal, 10))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_match, name: string) => {
      switch (name.toLowerCase()) {
        case "amp": return "&";
        case "lt": return "<";
        case "gt": return ">";
        case "quot": return "\"";
        case "apos": return "'";
        case "nbsp": return " ";
        default: return "";
      }
    });
}

export function xmlAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match ? decodeXmlEntities(match[2] ?? match[3] ?? "") : undefined;
}
