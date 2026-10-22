/**
 * 开场回顾：只转发 cookie，不接受编号参数。
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { isVisitorIdShape, VISITOR_COOKIE } from "../../../lib/visitor";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");

export async function GET() {
  const jar = await cookies();
  const visitorId = jar.get(VISITOR_COOKIE)?.value;
  if (!isVisitorIdShape(visitorId)) {
    return NextResponse.json({ recap: null });
  }
  try {
    const upstream = await fetch(`${API_BASE}/api/mall/visitor-recap`, {
      headers: { cookie: `${VISITOR_COOKIE}=${visitorId}` },
    });
    const body = (await upstream.json().catch(() => ({}))) as { recap?: string | null };
    return NextResponse.json({ recap: typeof body.recap === "string" ? body.recap : null });
  } catch {
    return NextResponse.json({ recap: null });
  }
}
