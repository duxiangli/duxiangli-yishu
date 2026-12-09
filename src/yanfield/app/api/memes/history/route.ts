import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗库已去热点化：历史热搜归档浏览与拉取永久下线。
 * 保留路由仅为兼容旧前端调用，一律返回明确中文提示。
 */
const MESSAGE = "梗库已去热点化：历史热搜归档已下线，不再提供任何平台热榜的浏览与拉取。"

function gone() {
  return NextResponse.json({ error: { code: "LIVE_SYNC_DISABLED", message: MESSAGE } }, { status: 410 })
}

export async function GET() {
  return gone()
}

export async function POST() {
  return gone()
}
