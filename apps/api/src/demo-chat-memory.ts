/**
 * C34k：chatbot 逛店记忆演示（第一次来 / 隔天同一 cookie 有回顾）。
 */
import { randomBytes } from "node:crypto";

import { VISITOR_COOKIE } from "./visitor-id";

export type DemoChatMemoryOptions = {
  apiBase: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  visitorCookie?: string;
  newVisitorCookie?: string;
};

export type DemoChatMemoryResult = {
  firstReply: string;
  returningRecap: string | null;
  freshRecap: string | null;
};

function newCookie(): string {
  return randomBytes(32).toString("base64url");
}

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

async function loadRecap(
  fetchImpl: typeof fetch,
  base: string,
  cookie: string,
  waitMs = 0,
): Promise<string | null> {
  const deadline = Date.now() + waitMs;
  do {
    const res = await requestJson(fetchImpl, `${base}/api/mall/visitor-recap`, {
      headers: { cookie: `${VISITOR_COOKIE}=${cookie}` },
    });
    const recap = (res.body as { recap?: string | null } | null)?.recap ?? null;
    if (typeof recap === "string" && recap) return recap;
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  } while (Date.now() <= deadline);
  return null;
}

export async function runDemoChatMemory(options: DemoChatMemoryOptions): Promise<DemoChatMemoryResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const cookie = options.visitorCookie ?? newCookie();
  const fresh = options.newVisitorCookie ?? newCookie();

  log("第一天：匿名顾客来问服装店（只查店，不办理）。");
  const first = await requestJson(fetchImpl, `${base}/api/mall/visitor-chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${VISITOR_COOKIE}=${cookie}`,
    },
    body: JSON.stringify({ message: "服装店在几楼" }),
  });
  if (first.status !== 200) {
    throw new Error(`visitor-chat ${first.status}: ${JSON.stringify(first.body)}`);
  }
  const firstReply = String((first.body as { reply?: string }).reply ?? "");
  log(`助手：${firstReply}`);

  log("第二天：同一个 cookie 回来，开场回顾。");
  const returningRecap = await loadRecap(fetchImpl, base, cookie, 3000);
  log(returningRecap ? `回顾：${returningRecap}` : "回顾：没有");

  log("换一个新 cookie，开场不应有回顾。");
  const freshRecap = await loadRecap(fetchImpl, base, fresh, 0);
  log(freshRecap ? `新编号回顾：${freshRecap}` : "新编号：没有回顾");

  return { firstReply, returningRecap, freshRecap };
}
