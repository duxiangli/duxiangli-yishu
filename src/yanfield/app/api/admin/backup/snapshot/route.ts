import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { handle } from "@/lib/api-utils";
import { createTempHotBackup, removeSnapshot } from "@/lib/db/hot-backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 受鉴权保护的在线快照下载（/api/* 默认全部需要令牌或会话 Cookie）。
 *
 * 每次请求先在系统临时目录做一次 VACUUM INTO 快照，再以 application/octet-stream 流式返回；
 * 无论下载完成、出错还是客户端中途断开，都会在流的 close 回调里清理临时快照，
 * 绝不直接读取写入中的主 .db 裸文件。
 */
export const GET = handle(async () => {
  const snapshot = createTempHotBackup();
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    removeSnapshot(snapshot);
  };
  try {
    const nodeStream = createReadStream(snapshot.path);
    // close 覆盖正常读完、出错与客户端断开（取消会 destroy 底层流）
    nodeStream.on("close", cleanup);
    nodeStream.on("error", cleanup);
    const body = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${snapshot.fileName}"`,
        "Cache-Control": "no-store",
        "X-Yanfield-Schema-Version": String(snapshot.schemaVersion),
      },
    });
  } catch (error) {
    cleanup();
    throw error;
  }
});
