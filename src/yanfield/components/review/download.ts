"use client";

import { parseResponse } from "@/lib/client/api";
import { hubFetch } from "@/lib/mobile/hub-connection";
import { yanfieldPortal } from "@/lib/ui/portal";

function responseFileName(response: Response, fallback: string): string {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      /* Fall through to the ASCII filename or the local fallback. */
    }
  }
  return /filename="([^"]+)"/i.exec(disposition)?.[1] ?? fallback;
}

/** Download a generated file through the plugin prefix without exposing server paths. */
export async function downloadFile(url: string, fallbackName: string): Promise<void> {
  const response = await hubFetch(url, { cache: "no-store" });
  if (!response.ok) await parseResponse<never>(response);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = responseFileName(response, fallbackName);
  yanfieldPortal().appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export const downloadReviewJson = downloadFile;
