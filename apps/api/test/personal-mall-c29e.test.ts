/**
 * C29e：3002 正式接商场的攻击 / 回归（随 pnpm test 进 CI）。
 * 无/错凭证、无 ask、超长、买订硬拒、C28g、主路径必经 message:send、不编外链。
 * 简介注入不执行仍由 mall-attack-c28f.test.ts 守着（同一条 runMallAsk，经 message:send）。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c29e";
const API_BASE = "http://localhost:4000";
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");

const createdClientIds: string[] = [];

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
});

async function makePersonal(token: string) {
  return buildApp({
    logger: false,
    db,
    chatModel: fake,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: API_BASE,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    messageRateLimiter: createRateLimiter({ limit: 5000 }),
    messageIpRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
    personalClientToken: token,
  });
}

describe("C29e：3002 主路径攻击与回归", () => {
  it("源码主路径不直接 runMallAsk", () => {
    const routes = readFileSync(path.join(repoRoot, "apps/api/src/personal/routes.ts"), "utf8");
    expect(routes).not.toMatch(/from ["']\.\.\/mall-skills["']/);
    expect(routes).toContain("message:send");
    expect(routes).toContain("/.well-known/agent-card.json");
  });

  it("错凭证 401；无 ask 403；超长 400；主路径日志 skill=message:send", async () => {
    const bootstrap = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalNow: () => frozenNow,
    });
    const ok = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c29e-ok-${Date.now()}`, allowedSkills: ["ask"] },
    });
    const noAsk = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c29e-noask-${Date.now()}`, allowedSkills: ["get_mall_info"] },
    });
    const okCred = ok.json() as { id: string; token: string };
    const noAskCred = noAsk.json() as { id: string; token: string };
    createdClientIds.push(okCred.id, noAskCred.id);
    await bootstrap.close();

    const wrong = await makePersonal("ac_ext_not-a-real-token");
    const forbidden = await makePersonal(noAskCred.token);
    const allowed = await makePersonal(okCred.token);
    try {
      expect(
        (
          await wrong.inject({
            method: "POST",
            url: "/api/personal/mall-ask",
            payload: { question: "安静的衣服店" },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await forbidden.inject({
            method: "POST",
            url: "/api/personal/mall-ask",
            payload: { question: "安静的衣服店" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await allowed.inject({
            method: "POST",
            url: "/api/personal/mall-ask",
            payload: { question: "啊".repeat(201) },
          })
        ).statusCode,
      ).toBe(400);

      const okAsk = await allowed.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "安静的衣服店" },
      });
      expect(okAsk.statusCode).toBe(200);
      expect((okAsk.json() as { via?: string }).via).toBe("message:send");
      const logs = await db.select().from(externalCalls).where(eq(externalCalls.clientId, okCred.id));
      expect(logs.some((row) => row.skill === "message:send" && row.result === "success")).toBe(true);
    } finally {
      await wrong.close();
      await forbidden.close();
      await allowed.close();
    }
  });

  it("买订硬拒且不编 URL；C28g 买好了吗 / 订好了没不误拒", async () => {
    const bootstrap = buildApp({
      logger: false,
      db,
      chatModel: fake,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: API_BASE,
      externalNow: () => frozenNow,
    });
    const created = await bootstrap.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `c29e-write-${Date.now()}`, allowedSkills: ["ask"] },
    });
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);
    await bootstrap.close();
    const app = await makePersonal(cred.token);
    try {
      const buy = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "帮我买" },
      });
      const book = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "我想订个位" },
      });
      const doneBuy = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "买好了吗" },
      });
      const doneBook = await app.inject({
        method: "POST",
        url: "/api/personal/mall-ask",
        payload: { question: "订好了没" },
      });
      expect((buy.json() as { reply: string }).reply).toContain("这个我这边不办理");
      expect((book.json() as { reply: string }).reply).toContain("请先问某家店在哪或怎么买");
      expect((book.json() as { reply: string }).reply).not.toContain("没找到小程序入口");
      expect((book.json() as { reply: string }).reply).not.toMatch(/https?:\/\//);
      expect((doneBuy.json() as { reply: string }).reply).not.toContain("这个我这边不办理");
      expect((doneBook.json() as { reply: string }).reply).not.toContain("这个我这边不办理");
    } finally {
      await app.close();
    }
  });
});
