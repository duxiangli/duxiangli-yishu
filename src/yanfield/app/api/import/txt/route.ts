import { bad, handle, ok } from "@/lib/api-utils";
import { buildImportPreview } from "@/lib/import/preview";
import { rethrowImportError } from "../_lib/errors";
import { readManuscriptUpload } from "../_lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function legacyPreview(preview: ReturnType<typeof buildImportPreview>) {
  const chapters = preview.chapters.map((chapter) => ({ title: chapter.title, content: chapter.content }));
  return { chapters, total: preview.total };
}

/** 兼容旧调用：只接受 txt/md，响应保持 { chapters, total }。 */
export const POST = handle(async (request) => {
  try {
    const upload = await readManuscriptUpload(request);
    const preview = buildImportPreview(upload);
    const supported = preview.format === "txt" || preview.format === "md";
    if (!supported) return bad("旧版 TXT 导入只支持 .txt / .md，请改用 /api/import/preview");
    return ok(legacyPreview(preview));
  } catch (error) {
    rethrowImportError(error);
  }
});
