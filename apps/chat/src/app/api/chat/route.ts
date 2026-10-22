/**
 * 改编自 vercel/chatbot /api/chat，已修改：只转发到 Fastify 商场对话，不在前端调模型。
 */
import { cookies, headers } from "next/headers";
import { NextResponse } from "next/server";

import { isVisitorIdShape, VISITOR_COOKIE } from "../../../lib/visitor";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");

export async function POST(request: Request) {
  const jar = await cookies();
  const visitorId = jar.get(VISITOR_COOKIE)?.value;
  if (!isVisitorIdShape(visitorId)) {
    return NextResponse.json(
      { error: "visitor_missing", reply: "请刷新页面后再试。" },
      { status: 400 },
    );
  }

  let payload: { message?: string; session_id?: string; agent_id?: string };
  try {
    payload = (await request.json()) as { message?: string; session_id?: string };
  } catch {
    return NextResponse.json({ error: "invalid_request", reply: "请求格式不对。" }, { status: 400 });
  }

  const incoming = await headers();
  const forwarded =
    incoming.get("x-forwarded-for") ?? incoming.get("x-real-ip") ?? "127.0.0.1";

  try {
    const upstream = await fetch(`${API_BASE}/api/mall/visitor-chat`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${VISITOR_COOKIE}=${visitorId}`,
        "x-forwarded-for": forwarded,
      },
      body: JSON.stringify({
        message: payload.message,
        ...(payload.session_id ? { session_id: payload.session_id } : {}),
        ...(payload.agent_id ? { agent_id: payload.agent_id } : {}),
      }),
    });
    const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      const status = upstream.status === 429 ? 429 : 502;
      return NextResponse.json(
        {
          error: body.error ?? "upstream_error",
          reply: typeof body.reply === "string" ? body.reply : "商场暂时答不上来，请稍后再试。",
        },
        { status },
      );
    }
    return NextResponse.json(body);
  } catch {
    return NextResponse.json(
      { error: "upstream_error", reply: "商场暂时答不上来，请稍后再试。" },
      { status: 502 },
    );
  }
}
