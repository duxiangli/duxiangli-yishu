import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗库已去热点化：历史热搜归档拉取永久下线，不再向 memes 表灌入任何热搜数据。
 */
const MESSAGE = "梗库已去热点化：历史热搜归档拉取已下线，不再导入任何平台热榜。"

export async function POST() {
  return NextResponse.json({ error: { code: "LIVE_SYNC_DISABLED", message: MESSAGE } }, { status: 410 })
}
