/**
 * 把 httpOnly cookie 里的匿名编号同步给前端写 localStorage。
 * 不接受请求体里传来的编号。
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
