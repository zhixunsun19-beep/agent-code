/**
 * 改编自 vercel/chatbot，已修改：用匿名 visitor cookie 代替登录。
 */
import { NextResponse, type NextRequest } from "next/server";

import { isVisitorIdShape, newVisitorId, VISITOR_COOKIE, VISITOR_COOKIE_MAX_AGE } from "./lib/visitor";

export function middleware(request: NextRequest): NextResponse {
  const existing = request.cookies.get(VISITOR_COOKIE)?.value;
  const response = NextResponse.next();
  if (!isVisitorIdShape(existing)) {
    response.cookies.set({
      name: VISITOR_COOKIE,
      value: newVisitorId(),
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: VISITOR_COOKIE_MAX_AGE,
    });
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
