import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { isVisitorIdShape, newVisitorId, VISITOR_COOKIE } from "../src/lib/visitor";
import { middleware } from "../src/middleware";

const root = path.resolve(__dirname, "..");

describe("C34g chatbot 底子", () => {
  it("仓库里有 Apache-2.0 LICENSE 和署名 NOTICE", () => {
    const license = readFileSync(path.join(root, "LICENSE"), "utf8");
    expect(license).toContain("Apache License");
    expect(license).toContain("Vercel");
    const notice = readFileSync(path.join(root, "NOTICE"), "utf8");
    expect(notice).toContain("vercel/chatbot");
  });

  it("匿名编号形状正确，middleware 写入 httpOnly cookie", () => {
    const id = newVisitorId();
    expect(isVisitorIdShape(id)).toBe(true);
    expect(isVisitorIdShape("")).toBe(false);
    expect(isVisitorIdShape("short")).toBe(false);

    const request = new NextRequest("http://localhost:3003/chat");
    const response = middleware(request);
    const cookie = response.cookies.get(VISITOR_COOKIE);
    expect(cookie?.value).toBeTruthy();
    expect(isVisitorIdShape(cookie?.value)).toBe(true);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/HttpOnly/i);
  });

  it("聊天页不要求登录", () => {
    const page = readFileSync(path.join(root, "src/app/chat/page.tsx"), "utf8");
    expect(page).toContain("ChatClient");
    const client = readFileSync(path.join(root, "src/components/ChatClient.tsx"), "utf8");
    expect(client).not.toMatch(/signIn|login|Clerk|NextAuth/);
    expect(client).not.toContain("localStorage");
  });
});
