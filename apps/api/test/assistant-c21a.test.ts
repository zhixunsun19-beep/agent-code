/**
 * C21a：私人助理只走公开 HTTP；白名单本地拦；追踪编号入日志；token 文件不进 git。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { writeAssistantTokenFile } from "../src/assistant/token";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c21a";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];

function makeInjectFetch(target: ReturnType<typeof buildApp>): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const response = await target.inject({
      method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
      url: pathAndQuery,
      headers: Object.fromEntries(
        Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
      payload: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(response.body, {
      status: response.statusCode,
      headers: { "content-type": "application/json" },
    });
  };
}

/** 商家网关 app（接收私人助理发出的 HTTP） */
let gateway: ReturnType<typeof buildApp>;
/** 私人助理 app（对外发 HTTP 打到 gateway） */
let assistantApp: ReturnType<typeof buildApp>;
let clientToken: string;
let clientId: string;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21a-${Date.now()}`,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  clientToken = body.token;
  createdClientIds.push(clientId);

  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await assistantApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C21a 私人助理", () => {
  it("静态检查：纯 HTTP 层不 import 数据库包与商家内部模块", () => {
    const dir = path.join(process.cwd(), "src/assistant");
    const pureFiles = ["http-client.ts", "tools.ts", "whitelist.ts", "token.ts", "chat.ts"];
    for (const file of pureFiles) {
      const src = fs.readFileSync(path.join(dir, file), "utf8");
      expect(src).not.toMatch(/from\s+["']@agent-code\/db["']/);
      expect(src).not.toMatch(/from\s+["']\.\.\/reservations["']/);
      expect(src).not.toMatch(/from\s+["']\.\.\/cinema-tickets["']/);
      expect(src).not.toMatch(/from\s+["']\.\.\/mall-skills["']/);
      expect(src).not.toMatch(/from\s+["']\.\.\/external-skills-builtin["']/);
    }
  });

  it("名单外能力本地拦下且不发 HTTP；追踪编号写入商家调用日志", async () => {
    const before = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, clientId));

    fake.script([
      {
        toolCalls: [
          {
            name: "call_skill",
            arguments: {
              agent_id: RESTAURANT_AGENT_ID,
              skill: "confirm_reservation",
              arguments: {},
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            name: "call_skill",
            arguments: {
              agent_id: MALL_AGENT_ID,
              skill: "get_mall_info",
              arguments: {},
            },
          },
        ],
      },
      { content: "已查询商场信息（测试）" },
    ]);

    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "帮我看看商场",
        contact_name: "测试",
        contact_phone: "13800000000",
      },
    });
    expect(chat.statusCode).toBe(200);
    const chatBody = chat.json() as { reply: string; trace_id: string };
    expect(chatBody.trace_id).toBeTruthy();
    expect(chatBody.reply).toContain("商场");

    const after = await db
      .select()
      .from(externalCalls)
      .where(eq(externalCalls.clientId, clientId));
    const created = after.filter((row) => !before.some((b) => b.id === row.id));

    expect(created.some((c) => c.skill === "confirm_reservation")).toBe(false);
    const mallInfo = created.find((c) => c.skill === "get_mall_info");
    expect(mallInfo).toBeTruthy();
    expect(mallInfo!.traceId).toBe(chatBody.trace_id);
  });

  it(".local/assistant-token 被 git check-ignore；writeAssistantTokenFile 可写", () => {
    const ignoreOut = execFileSync("git", ["check-ignore", "-v", ".local/assistant-token"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(ignoreOut).toMatch(/\.local/);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-init-"));
    const written = writeAssistantTokenFile(tmp, "test-token-not-real");
    expect(fs.readFileSync(written, "utf8").trim()).toBe("test-token-not-real");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
