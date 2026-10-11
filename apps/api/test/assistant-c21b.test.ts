/**
 * C21b：时间线计算、连座过滤、超预算标注、排不出说明、代码价优先、先看后吃。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import {
  buildEatThenWatchTimeline,
  buildWatchThenEatTimeline,
  pickContiguousSeats,
} from "../src/assistant/schedule";
import {
  heuristicExtractRequirements,
  parseDateRequirements,
} from "../src/assistant/requirements";
import { formatPlansForReply, type PlanFlowResult } from "../src/assistant/plan-flow";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c21b";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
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

let gateway: ReturnType<typeof buildApp>;
let assistantApp: ReturnType<typeof buildApp>;
let clientToken: string;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21b-${Date.now()}`,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  clientToken = body.token;

  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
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

describe("C21b 排时间 / 算钱纯函数", () => {
  it("时间线含步行与 10 分钟余量", () => {
    const dinnerStart = "2026-10-08T10:00:00.000Z"; // 北京 18:00
    const showStart = "2026-10-08T11:30:00.000Z"; // 北京 19:30
    const showEnd = "2026-10-08T13:30:00.000Z";
    const ok = buildEatThenWatchTimeline({
      dinnerStartIso: dinnerStart,
      dinnerMinutes: 75,
      walkMinutes: 5,
      showStartIso: showStart,
      showEndIso: showEnd,
    });
    // 18:00 + 75 = 19:15 离开；+5 步行 = 19:20；+10 余量 = 19:30 刚好开场
    expect(ok.ok).toBe(true);
    expect(ok.walkMinutes).toBe(5);

    const tight = buildEatThenWatchTimeline({
      dinnerStartIso: dinnerStart,
      dinnerMinutes: 75,
      walkMinutes: 6,
      showStartIso: showStart,
      showEndIso: showEnd,
    });
    expect(tight.ok).toBe(false);
  });

  it("先看后吃顺序：散场后步行+余量再订位", () => {
    const showEnd = "2026-10-08T12:00:00.000Z"; // 北京 20:00
    const dinner = "2026-10-08T12:20:00.000Z"; // 北京 20:20
    const ok = buildWatchThenEatTimeline({
      showStartIso: "2026-10-08T10:00:00.000Z",
      showEndIso: showEnd,
      walkMinutes: 5,
      dinnerStartIso: dinner,
      dinnerMinutes: 75,
    });
    // 20:00 +5 +10 = 20:15，订位 20:20 OK
    expect(ok.ok).toBe(true);

    const fail = buildWatchThenEatTimeline({
      showStartIso: "2026-10-08T10:00:00.000Z",
      showEndIso: showEnd,
      walkMinutes: 5,
      dinnerStartIso: "2026-10-08T12:10:00.000Z", // 20:10 < 20:15
      dinnerMinutes: 75,
    });
    expect(fail.ok).toBe(false);
  });

  it("连座不够时 pickContiguousSeats 返回 null", () => {
    const seats = [
      { label: "A1", status: "available" },
      { label: "A2", status: "sold" },
      { label: "A3", status: "available" },
      { label: "B1", status: "available" },
    ];
    expect(pickContiguousSeats(seats, 2)).toBeNull();
    expect(pickContiguousSeats(
      [
        { label: "A1", status: "available" },
        { label: "A2", status: "available" },
      ],
      2,
    )).toEqual(["A1", "A2"]);
  });

  it("超预算标注与排不出说明", () => {
    const over: PlanFlowResult = {
      requirements: parseDateRequirements(
        { date: "2026-10-08", party_size: 2, budget_yuan: 100 },
        frozenNow,
      ).ok
        ? (
            parseDateRequirements(
              { date: "2026-10-08", party_size: 2, budget_yuan: 100 },
              frozenNow,
            ) as { ok: true; requirements: never }
          ).requirements
        : (null as never),
      options: [
        {
          id: "x",
          activities: "both",
          party_size: 2,
          restaurant_agent_id: "a",
          restaurant_merchant_id: "m",
          restaurant_name: "店",
          restaurant_address: null,
          restaurant_floor: 1,
          dinner_start: "2026-10-08T10:00:00.000Z",
          dinner_end: "2026-10-08T11:15:00.000Z",
          menu_per_capita_cents: 10000,
          menu_estimate_cents: 20000,
          menu_summary: "菜",
          cinema_agent_id: "c",
          cinema_merchant_id: "cm",
          cinema_name: "影",
          cinema_address: null,
          cinema_floor: 2,
          walk_minutes: 3,
          showtime_id: "s",
          film_title: "片",
          show_format: "2D",
          show_start: "2026-10-08T12:00:00.000Z",
          show_end: "2026-10-08T14:00:00.000Z",
          ticket_unit_cents: 4500,
          ticket_total_cents: 9000,
          seat_labels: ["A1", "A2"],
          total_cents: 29000,
          budget_cents: 10000,
          within_budget: false,
          over_budget_cents: 19000,
          timeline: buildEatThenWatchTimeline({
            dinnerStartIso: "2026-10-08T10:00:00.000Z",
            dinnerMinutes: 75,
            walkMinutes: 3,
            showStartIso: "2026-10-08T12:00:00.000Z",
            showEndIso: "2026-10-08T14:00:00.000Z",
          }),
          summary_lines: ["超出"],
        },
      ],
      failure_reason: null,
      suggestions: [],
    };
    const text = formatPlansForReply(over);
    expect(text).toContain("超出");

    const empty = formatPlansForReply({
      requirements: over.requirements,
      options: [],
      failure_reason: "没有符合开场时间/人数的场次",
      suggestions: ["8 点后有一场"],
    });
    expect(empty).toContain("没有符合开场时间");
    expect(empty).toContain("8 点后有一场");
  });

  it("假模型故意给错时间/价格时界面以代码为准", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 2,
          budget_yuan: 400,
          no_spicy: true,
          latest_show_start: "20:00",
          order: "eat_then_watch",
        }),
      },
      {
        content:
          "我建议你们 17:00 吃饭，电影 22:00 开场，一共只要 9 块 9。（这些数字应被界面忽略）",
      },
    ]);

    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场",
        contact_name: "测试",
        contact_phone: "13800000001",
      },
    });
    expect(chat.statusCode).toBe(200);
    const body = chat.json() as {
      reply: string;
      options: Array<{
        show_start: string;
        total_cents: number;
        within_budget: boolean;
        summary_lines: string[];
      }>;
    };
    expect(body.options.length).toBeGreaterThanOrEqual(1);
    expect(body.options.length).toBeLessThanOrEqual(3);
    // 代码算出的开场不应是模型瞎说的 22:00
    for (const opt of body.options) {
      const hm = new Date(Date.parse(opt.show_start) + 8 * 3600_000);
      expect(hm.getUTCHours()).toBeLessThanOrEqual(20);
      expect(opt.summary_lines.join("\n")).not.toMatch(/9\s*块\s*9/);
      expect(opt.total_cents).toBeGreaterThan(99);
    }
    // 回复里可以有模型解释，但方案块来自代码
    expect(body.reply).toContain("方案");
  });

  it("缺人数时反问；启发式能识别不吃辣与最晚开场", () => {
    const ask = parseDateRequirements({ date: "今晚", budget_yuan: 400 }, frozenNow);
    expect(ask.ok).toBe(false);
    if (!ask.ok) expect(ask.ask).toMatch(/几位/);

    const raw = heuristicExtractRequirements(
      "今晚和女朋友吃饭看电影，预算400，不吃辣，想8点前开场",
      frozenNow,
    );
    expect(raw.party_size).toBe(2);
    expect(raw.no_spicy).toBe(true);
    expect(raw.latest_show_start).toBe("20:00");
  });
});
