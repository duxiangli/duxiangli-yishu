import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * 梗库已去热点化：热搜/新闻源管理永久下线。
 * 保留路由仅为兼容旧前端调用，一律返回明确中文提示，不再允许新增、启用或同步任何抓取源。
 */
const MESSAGE = "梗库已去热点化：热搜与新闻抓取源管理已下线，无法新增、启用或同步任何抓取源。"

function gone() {
  return NextResponse.json({ error: { code: "LIVE_SYNC_DISABLED", message: MESSAGE } }, { status: 410 })
}

export async function GET() {
  return gone()
}

export async function POST() {
  return gone()
}

export async function PATCH() {
  return gone()
}

export async function DELETE() {
  return gone()
}
