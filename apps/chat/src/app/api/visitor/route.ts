/**
 * 只读 httpOnly cookie 里的匿名编号，确认形状。不写 localStorage。
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { isVisitorIdShape, VISITOR_COOKIE } from "../../../lib/visitor";

export async function GET() {
  const jar = await cookies();
  const visitorId = jar.get(VISITOR_COOKIE)?.value;
  if (!isVisitorIdShape(visitorId)) {
    return NextResponse.json({ error: "visitor_missing" }, { status: 400 });
  }
  return NextResponse.json({ ok: true, visitor_id: visitorId });
}
