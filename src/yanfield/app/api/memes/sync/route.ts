import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗库已去热点化：新闻/热搜实时抓取永久下线。
 * 保留路由仅为兼容旧前端调用，一律返回明确中文提示，绝不再向 memes 表灌入任何热搜数据。
 */
const MESSAGE = "梗库已去热点化：新闻与热搜实时抓取已下线，不再同步任何平台热榜。请使用「本书梗库」与「通用技法库」维护写作梗。"

function gone() {
  return NextResponse.json({ error: { code: "LIVE_SYNC_DISABLED", message: MESSAGE } }, { status: 410 })
}

export async function POST() {
  return gone()
}

export async function GET() {
  return gone()
}
