/**
 * C34g 占位：C34h 会改成转发 Fastify 商场对话。
 */
import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json(
    { error: "not_wired", reply: "聊天服务还没接上，请稍后再试。" },
    { status: 501 },
  );
}
