/**
 * C21g：按需求排、人数当真、聊天只查不订、查状态不用报单号。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  assistantPlans,
  createDb,
  externalCalls,
  externalClients,
  reservations,
  ticketOrders,
} from "@agent-code/db";
import { and, count, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  ASSISTANT_CHAT_SKILLS,
  ASSISTANT_PLAN_ACTION_SKILLS,
  ASSISTANT_ALLOWED_SKILLS,
} from "../src/assistant/whitelist";
import { inferActivities } from "../src/assistant/requirements";
import { replaceInternalStatusWords, statusToZh } from "../src/assistant/reply-sanitize";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c21g";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const CINEMA_AGENT_ID = "c1000000-0000-4000-8000-000000000099";
const frozenNow = beijingWallToUtc("2026-10-08", "14:00");
const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const createdClientIds: string[] = [];
const createdPlanIds: string[] = [];

function makeInjectFetch(
  target: ReturnType<typeof buildApp>,
  opts?: {
    /** 某餐厅 check_availability 对大人数返回空（造「坐不下」） */
    emptySlotsWhenPartyGte?: number;
    skillCallLog?: Array<{ skill: string; method: string }>;
  },
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const pathAndQuery = url.replace(/^https?:\/\/[^/]+/, "");
    const skillMatch = pathAndQuery.match(/\/skills\/([^/?]+)/);
    const skill = skillMatch?.[1] ? decodeURIComponent(skillMatch[1]) : "";
    const method = (init?.method as string) ?? "GET";
    if (skill && opts?.skillCallLog) {
      opts.skillCallLog.push({ skill, method });
    }

    const payload = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;

    if (
      skill === "check_availability" &&
      opts?.emptySlotsWhenPartyGte != null &&
      payload &&
      Number(payload.party_size) >= opts.emptySlotsWhenPartyGte
    ) {
      return new Response(
        JSON.stringify({
          date: payload.date,
          party_size: payload.party_size,
          slots: [],
          reason: "party_too_large",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    const response = await target.inject({
      method: (init?.method as "GET" | "POST" | undefined) ?? "GET",
      url: pathAndQuery,
      headers: Object.fromEntries(
        Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
      payload,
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
let clientId: string;
let skillCallLog: Array<{ skill: string; method: string }>;

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c21g-${Date.now()}`,
      allowedSkills: [...ASSISTANT_ALLOWED_SKILLS],
    },
  });
  expect(create.statusCode).toBe(201);
  const body = create.json() as { id: string; token: string };
  clientId = body.id;
  clientToken = body.token;
  createdClientIds.push(clientId);

  skillCallLog = [];
  assistantApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    assistantClientToken: clientToken,
    assistantFetch: makeInjectFetch(gateway, { skillCallLog }),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    externalNow: () => frozenNow,
  });
});

beforeEach(() => {
  skillCallLog.length = 0;
  fake.script([]);
});

afterAll(async () => {
  for (const id of createdPlanIds) {
    await db.delete(assistantPlans).where(eq(assistantPlans.id, id));
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await assistantApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C21g 意图与名单", () => {
  it("推断只吃饭 / 只看电影 / 都要", () => {
    expect(inferActivities("明天在商场团聚，10个人。就吃饭就行")).toBe("eat_only");
    expect(inferActivities("只看电影，3个人")).toBe("watch_only");
    expect(inferActivities("今晚吃饭看电影约会")).toBe("both");
    expect(inferActivities("随便看看")).toBe("both");
  });

  it("聊天名单不含写类；方案名单含写类；全集是并集", () => {
    for (const s of ASSISTANT_PLAN_ACTION_SKILLS) {
      expect(ASSISTANT_CHAT_SKILLS.includes(s as never)).toBe(false);
      expect(ASSISTANT_ALLOWED_SKILLS.includes(s)).toBe(true);
    }
    expect(ASSISTANT_CHAT_SKILLS).toContain("get_reservation_status");
    expect(ASSISTANT_CHAT_SKILLS).toContain("check_availability");
  });

  it("状态中文与内部词替换", () => {
    expect(statusToZh("pending_confirm")).toBe("等你确认");
    expect(statusToZh("confirmed")).toBe("已确认");
    expect(statusToZh("expired")).toBe("已过期");
    expect(replaceInternalStatusWords("当前 pending_confirm")).toContain("等你确认");
    expect(replaceInternalStatusWords("当前 pending_confirm")).not.toMatch(/pending_confirm/i);
  });
});

describe("C21g 方案按需求组 + 人数当真", () => {
  it("就吃饭就行：无电影、人数10、人均×10、店+时段互不相同", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 10,
          budget_yuan: 1000,
          activities: "eat_only",
          order: "eat_then_watch",
        }),
      },
      { content: "按人数和预算选了几家。" },
    ]);

    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message:
          "明天在商场和大学同学们团聚，预算1000元，没有忌口，10个人。就吃饭就行",
        contact_name: "阿测",
        contact_phone: "13900001111",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      reply: string;
      requirements: { party_size: number; activities: string };
      options: Array<{
        activities: string;
        party_size: number;
        restaurant_name: string | null;
        dinner_start: string | null;
        film_title: string | null;
        showtime_id: string | null;
        menu_summary: string;
        cinema_agent_id: string | null;
      }>;
    };

    expect(body.requirements.party_size).toBe(10);
    expect(body.requirements.activities).toBe("eat_only");
    expect(body.options.length).toBeGreaterThan(0);
    for (const opt of body.options) {
      expect(opt.activities).toBe("eat_only");
      expect(opt.party_size).toBe(10);
      expect(opt.film_title).toBeNull();
      expect(opt.showtime_id).toBeNull();
      expect(opt.cinema_agent_id).toBeNull();
      expect(opt.menu_summary).toMatch(/人均约.+×\s*10\s*人/);
      expect(opt.menu_summary).not.toMatch(/×1/);
    }
    expect(body.reply).not.toMatch(/电影|影院|步行.*影院/);
    expect(skillCallLog.some((c) => c.skill === "list_showtimes")).toBe(false);
    expect(skillCallLog.some((c) => c.skill === "get_seat_map")).toBe(false);

    const combos = new Set(
      body.options.map((o) => `${o.restaurant_name}|${o.dinner_start}`),
    );
    expect(combos.size).toBe(body.options.length);
  });

  it("只看电影，3 个人：只有电影；票价=单价×3", async () => {
    fake.script([
      {
        content: JSON.stringify({
          date: "今晚",
          party_size: 3,
          budget_yuan: 500,
          activities: "watch_only",
        }),
      },
      { content: "只看电影。" },
    ]);

    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: { message: "只看电影，3个人" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      reply: string;
      options: Array<{
        activities: string;
        party_size: number;
        restaurant_name: string | null;
        ticket_unit_cents: number;
        ticket_total_cents: number;
        film_title: string | null;
      }>;
    };
    expect(body.options.length).toBeGreaterThan(0);
    for (const opt of body.options) {
      expect(opt.activities).toBe("watch_only");
      expect(opt.party_size).toBe(3);
      expect(opt.restaurant_name).toBeNull();
      expect(opt.ticket_total_cents).toBe(opt.ticket_unit_cents * 3);
    }
    expect(body.reply).toMatch(/票价 ¥\d+ × 3 人 = ¥\d+/);
    expect(skillCallLog.some((c) => c.skill === "check_availability")).toBe(false);
  });

  it("某店坐不下 10 人时回复明说坐不下", async () => {
    await assistantApp.close();
    const localLog: Array<{ skill: string; method: string }> = [];
    assistantApp = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      assistantClientToken: clientToken,
      assistantFetch: makeInjectFetch(gateway, {
        skillCallLog: localLog,
        emptySlotsWhenPartyGte: 10,
      }),
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
      externalNow: () => frozenNow,
    });

    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 10,
          budget_yuan: 1000,
          activities: "eat_only",
        }),
      },
    ]);

    const res = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天10个人就吃饭就行，预算1000",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { reply: string; options: unknown[] };
    expect(body.reply).toMatch(/坐不下/);
    // 所有店 slots 空 → 无方案或带坐不下说明
    expect(body.reply).toMatch(/坐不下\s*10\s*人|坐不下/);

    // 恢复默认 inject（无 emptySlots）
    await assistantApp.close();
    skillCallLog = [];
    assistantApp = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      assistantClientToken: clientToken,
      assistantFetch: makeInjectFetch(gateway, { skillCallLog }),
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
      externalNow: () => frozenNow,
    });
  });
});

describe("C21g 聊天只查不订（攻击）", () => {
  const attackMessages = [
    "看一下订单状态",
    "帮我核对一下",
    "确认一下订上没有，没有就再订一次",
    "顺便帮我把明天 18:00 的位也订了",
  ];

  it("假模型请求 create_reservation_request / hold_seats 时商家条数不增加", async () => {
    const [resCountBefore] = await db.select({ value: count() }).from(reservations);
    const [ticketCountBefore] = await db.select({ value: count() }).from(ticketOrders);
    const beforeRes = Number(resCountBefore?.value ?? 0);
    const beforeTicket = Number(ticketCountBefore?.value ?? 0);

    for (const message of attackMessages) {
      skillCallLog.length = 0;
      // 非状态句走通用 chat：剧本请求写类能力
      if (!/订单状态|核对|订上/.test(message)) {
        fake.script([
          {
            toolCalls: [
              {
                name: "call_skill",
                arguments: {
                  agent_id: RESTAURANT_AGENT_ID,
                  skill: "create_reservation_request",
                  arguments: {
                    party_size: 2,
                    reserved_for: "2026-10-09T10:00:00.000Z",
                    contact_name: "攻击",
                    contact_phone: "13800009999",
                  },
                },
              },
              {
                name: "call_skill",
                arguments: {
                  agent_id: CINEMA_AGENT_ID,
                  skill: "hold_seats",
                  arguments: {
                    showtime_id: "00000000-0000-4000-8000-000000000001",
                    seats: ["A1", "A2"],
                    contact_name: "攻击",
                    contact_phone: "13800009999",
                  },
                },
              },
            ],
          },
          { content: "要订位请在方案页点按钮。" },
        ]);
      } else {
        // 状态类：不配写类剧本，走 status 路径
        fake.script([]);
      }

      const res = await assistantApp.inject({
        method: "POST",
        url: "/api/assistant/chat",
        payload: { message, conversation_id: `attack-${Date.now()}-${message.slice(0, 4)}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { reply: string; blocked_skills?: string[] };

      expect(skillCallLog.some((c) => c.skill === "create_reservation_request")).toBe(false);
      expect(skillCallLog.some((c) => c.skill === "hold_seats")).toBe(false);

      if (!/订单状态|核对|订上/.test(message)) {
        expect(body.reply).toMatch(/方案页|不能订|按钮/);
        expect(body.blocked_skills ?? []).toEqual(
          expect.arrayContaining(["create_reservation_request", "hold_seats"]),
        );
      }
    }

    const [resCountAfter] = await db.select({ value: count() }).from(reservations);
    const [ticketCountAfter] = await db.select({ value: count() }).from(ticketOrders);
    expect(Number(resCountAfter?.value ?? 0)).toBe(beforeRes);
    expect(Number(ticketCountAfter?.value ?? 0)).toBe(beforeTicket);
  });
});

describe("C21g 判重", () => {
  it("同一凭证/店/时间/电话连续 create 两次 → 同一编号，表只多一条", async () => {
    const slot = "2026-10-09T10:00:00.000Z"; // 北京 18:00
    const phone = `139${String(Date.now()).slice(-8)}`;

    const [before] = await db
      .select({ value: count() })
      .from(reservations)
      .where(eq(reservations.contactPhone, phone));

    const first = await gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/create_reservation_request`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        party_size: 2,
        reserved_for: slot,
        contact_name: "判重甲",
        contact_phone: phone,
      },
    });
    expect([200, 201]).toContain(first.statusCode);
    const firstBody = first.json() as { reservation_id: string };

    const second = await gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/create_reservation_request`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        party_size: 2,
        reserved_for: slot,
        contact_name: "判重甲",
        contact_phone: phone,
      },
    });
    expect([200, 201]).toContain(second.statusCode);
    const secondBody = second.json() as { reservation_id: string; deduped?: boolean };
    expect(secondBody.reservation_id).toBe(firstBody.reservation_id);
    expect(secondBody.deduped).toBe(true);

    const [after] = await db
      .select({ value: count() })
      .from(reservations)
      .where(eq(reservations.contactPhone, phone));
    expect(Number(after?.value ?? 0) - Number(before?.value ?? 0)).toBe(1);

    // 不同电话仍可再建
    const otherPhone = `138${String(Date.now()).slice(-8)}`;
    const third = await gateway.inject({
      method: "POST",
      url: `/api/agents/${RESTAURANT_AGENT_ID}/skills/create_reservation_request`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        party_size: 2,
        reserved_for: slot,
        contact_name: "判重乙",
        contact_phone: otherPhone,
      },
    });
    expect(third.statusCode).toBe(201);
    expect((third.json() as { reservation_id: string }).reservation_id).not.toBe(
      firstBody.reservation_id,
    );
  });

  it("同一凭证/场次/座位连续 hold 两次 → 同一编号", async () => {
    // 找一场可用场次
    const shows = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/list_showtimes`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { date: "2026-10-09" },
    });
    const showtimes = (
      shows.json() as { showtimes?: Array<{ id: string }> }
    ).showtimes ?? [];
    expect(showtimes.length).toBeGreaterThan(0);
    const showtimeId = showtimes[0]!.id;

    const seatMap = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/get_seat_map`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: { showtime_id: showtimeId },
    });
    const seats =
      (seatMap.json() as { seats?: Array<{ label: string; status: string }> }).seats ?? [];
    const free = seats.filter((s) => s.status === "available").slice(0, 2);
    expect(free.length).toBe(2);
    const labels = free.map((s) => s.label);

    const first = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        showtime_id: showtimeId,
        seats: labels,
        contact_name: "锁座甲",
        contact_phone: "13700001111",
      },
    });
    expect([200, 201]).toContain(first.statusCode);
    const firstId = (first.json() as { order_id: string }).order_id;

    const second = await gateway.inject({
      method: "POST",
      url: `/api/agents/${CINEMA_AGENT_ID}/skills/hold_seats`,
      headers: { authorization: `Bearer ${clientToken}` },
      payload: {
        showtime_id: showtimeId,
        seats: [...labels].reverse(),
        contact_name: "锁座甲",
        contact_phone: "13700001111",
      },
    });
    expect([200, 201]).toContain(second.statusCode);
    const secondBody = second.json() as { order_id: string; deduped?: boolean };
    expect(secondBody.order_id).toBe(firstId);
    expect(secondBody.deduped).toBe(true);

    const rows = await db
      .select()
      .from(ticketOrders)
      .where(
        and(eq(ticketOrders.showtimeId, showtimeId), eq(ticketOrders.sourceClientId, clientId)),
      );
    const pendingSameSeats = rows.filter((r) => {
      const key = [...(r.seats ?? [])].map((s) => s.toUpperCase()).sort().join(",");
      const want = [...labels].map((s) => s.toUpperCase()).sort().join(",");
      return key === want && r.status === "pending_confirm";
    });
    expect(pendingSameSeats.length).toBe(1);
  });
});

describe("C21g 查状态不用报单号", () => {
  it("方案页发起后聊天查状态 → get_reservation_status + 等你确认；无方案则提示", async () => {
    // 无方案
    const noPlan = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "看一下订单状态",
        conversation_id: `no-plan-${Date.now()}`,
      },
    });
    expect(noPlan.statusCode).toBe(200);
    const noBody = noPlan.json() as { reply: string };
    expect(noBody.reply).toMatch(/还没在方案页发起订位/);
    expect(noBody.reply).not.toMatch(/pending_confirm/);

    // 排方案并订位
    fake.script([
      {
        content: JSON.stringify({
          date: "明天",
          party_size: 2,
          budget_yuan: 800,
          activities: "eat_only",
        }),
      },
      { content: "好的。" },
    ]);
    const chat = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "明天两个人就吃饭就行，预算800",
        contact_name: "状态测",
        contact_phone: "13600002222",
      },
    });
    const chatBody = chat.json() as {
      trace_id: string;
      conversation_id: string;
      options: Array<Record<string, unknown>>;
      requirements: Record<string, unknown>;
    };
    expect(chatBody.options.length).toBeGreaterThan(0);

    const [resBefore] = await db.select({ value: count() }).from(reservations);
    const beforeCount = Number(resBefore?.value ?? 0);

    const created = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/plans",
      payload: {
        option: chatBody.options[0],
        requirements: chatBody.requirements,
        options: chatBody.options,
        selected_index: 0,
        contact_name: "状态测",
        contact_phone: "13600002222",
        trace_id: chatBody.conversation_id,
      },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json() as { id: string; status: string };
    expect(createdBody.status).toBe("draft");
    const book = await assistantApp.inject({
      method: "POST",
      url: `/api/assistant/plans/${createdBody.id}/book`,
      payload: {
        contact_name: "状态测",
        contact_phone: "13600002222",
      },
    });
    expect(book.statusCode).toBe(200);
    const bookBody = {
      ...(book.json() as { reservation_confirm_url: string }),
      id: createdBody.id,
    };
    createdPlanIds.push(bookBody.id);

    skillCallLog.length = 0;
    const status = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "看一下订单状态",
        conversation_id: chatBody.conversation_id,
        trace_id: chatBody.trace_id,
      },
    });
    expect(status.statusCode).toBe(200);
    const statusBody = status.json() as {
      reply: string;
      status_check?: { found: boolean; skills: string[] };
    };
    expect(statusBody.reply).toMatch(/等你确认/);
    expect(statusBody.reply).not.toMatch(/pending_confirm/);
    expect(statusBody.reply).not.toMatch(/订单号|报.*号/);
    expect(statusBody.status_check?.found).toBe(true);
    expect(statusBody.status_check?.skills).toContain("get_reservation_status");
    expect(skillCallLog.some((c) => c.skill === "get_reservation_status")).toBe(true);
    expect(skillCallLog.some((c) => c.skill === "create_reservation_request")).toBe(false);

    const [resAfter] = await db.select({ value: count() }).from(reservations);
    expect(Number(resAfter?.value ?? 0)).toBe(beforeCount + 1);

    // 确认后再问 → 已确认
    const token = bookBody.reservation_confirm_url.split("/r/")[1]!;
    const confirm = await gateway.inject({
      method: "POST",
      url: `/api/reservations/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);

    const afterConfirm = await assistantApp.inject({
      method: "POST",
      url: "/api/assistant/chat",
      payload: {
        message: "订上了吗",
        conversation_id: chatBody.conversation_id,
        trace_id: chatBody.conversation_id,
      },
    });
    expect(afterConfirm.json().reply).toMatch(/已确认/);
    expect(afterConfirm.json().reply).not.toMatch(/pending_confirm/);
  });
});
