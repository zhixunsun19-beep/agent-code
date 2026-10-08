/**
 * C21e：demo:date 假模型跑到两个确认链接，再模拟真人确认 → 安排好了。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";
import { runDemoDate } from "../../../scripts/demo-date";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c21e-demo";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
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

const app = buildApp({
  logger: false,
  db,
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  webBaseUrl: "http://localhost:3000",
  chatModel: createFakeChatModel(),
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

afterAll(async () => {
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(reservations).where(eq(reservations.sourceClientId, id));
    await db.delete(ticketOrders).where(eq(ticketOrders.sourceClientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await app.close();
  await db.$client.end();
});

describe("C21e demo:date", () => {
  it("打印两个确认链接后模拟真人确认 → 安排好了", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: { name: `demo-date-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
    });
    expect(create.statusCode).toBe(201);
    const { id, token } = create.json() as { id: string; token: string };
    createdClientIds.push(id);

    const fetchImpl = makeInjectFetch(app);
    const logs: string[] = [];

    const result = await runDemoDate({
      apiBase: "http://localhost:4000",
      webBase: "http://localhost:3000",
      clientToken: token,
      message: "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
      now: frozenNow,
      fetchImpl,
      waitForConfirm: true,
      pollIntervalMs: 10,
      log: (line) => logs.push(line),
      confirmBoth: async ({ reservationConfirmUrl, ticketConfirmUrl }) => {
        const rToken = reservationConfirmUrl.split("/r/")[1]!;
        const tToken = ticketConfirmUrl.split("/t/")[1]!;
        const r = await app.inject({
          method: "POST",
          url: `/api/reservations/confirm/${rToken}`,
          payload: { action: "confirm" },
        });
        expect(r.statusCode).toBe(200);
        const t = await app.inject({
          method: "POST",
          url: `/api/tickets/confirm/${tToken}`,
          payload: { action: "confirm" },
        });
        expect(t.statusCode).toBe(200);
      },
    });

    expect(result.reservationConfirmUrl).toContain("/r/");
    expect(result.ticketConfirmUrl).toContain("/t/");
    expect(logs.some((l) => l.includes("订位确认链接"))).toBe(true);
    expect(result.arranged).toBe(true);
    expect(result.finalReservationStatus).toBe("confirmed");
    expect(result.finalTicketStatus).toBe("issued");
    expect(logs.some((l) => l.includes("约会安排好了"))).toBe(true);
  });
});
