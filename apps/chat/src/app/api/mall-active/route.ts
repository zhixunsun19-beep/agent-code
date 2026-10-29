/**
 * C37f：3003 读当前启用商场档案（公开接口，不带店主/运营口令）。
 */
import { NextResponse } from "next/server";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000").replace(/\/$/, "");

export async function GET() {
  try {
    const upstream = await fetch(`${API_BASE}/api/mall/active`);
    const body = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      return NextResponse.json(body, { status: upstream.status === 404 ? 404 : 502 });
    }
    return NextResponse.json(body);
  } catch {
    return NextResponse.json({ error: "mall_unavailable" }, { status: 502 });
  }
}
