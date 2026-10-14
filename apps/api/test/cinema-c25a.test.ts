/**
 * C25a：顾客逛影院（只读接口）。
 *
 * 覆盖：日期参数非法 → 400；sale_state 三种情况（注入 now）；
 * seats_left = 总座 − 不可售 − 已售 − 锁着；起价等于计价函数结果；不存在的影院 → 404。
 *
 * 测试自己建临时场次（未来时间），不改动种子里已有的场次；
 * afterAll 删掉自己建的片、厅、场次，避免在共享测试库里留残留。
 */
import fs from "node:fs";
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { cinemas, createDb, externalClients, films, halls, showtimes } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { computeTicketUnitPriceCents, parsePricingConfig } from "../src/cinema-pricing";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c25a";
const db = createDb(databaseUrl);
const fake = createFakeChatModel();

/** 自建影院；用固定 uuid 便于清理 */
const TEST_CINEMA_ID = "c25a0000-0000-4000-8000-000000000001";
const TEST_HALL_ID = "c25a0000-0000-4000-8000-0000000000a1";
const TEST_FILM_ID = "c25a0000-0000-4000-8000-0000000000b1";

/** 3 排 × 6 座 = 18 座，其中 A3 不可售 ⇒ 可售 17 */
const ROW_COUNT = 3;
const SEATS_PER_ROW = 6;
const BLOCKED = ["A3"];

/**
 * 北京时间今天 00:00 对应的 UTC 时刻，用来算「今天/明天」的场次。
 *
 * 注意：返回值是**北京 00:00** 那一刻，不是 UTC 午夜。
 * 所以「北京 H 点」= midnight + H 小时（H 是北京时间小时数，不是 UTC 小时数）。
 */
function beijingTodayUtcMidnight(now: Date): Date {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
      8 * 60 * 60 * 1000,
  );
}

function ymdOf(date: Date): string {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(
    shifted.getUTCDate(),
  ).padStart(2, "0")}`;
}

const createdClientIds: string[] = [];
let gateway: ReturnType<typeof buildApp>;
let personalApp: ReturnType<typeof buildApp>;

/** 三个场次：可买 / 已开场 / 已过停售 */
const showtimesOnSaleId = "c25a0000-0000-4000-8000-0000000000c1";
const showtimesStartedId = "c25a0000-0000-4000-8000-0000000000c2";
const showtimesStoppedId = "c25a0000-0000-4000-8000-0000000000c3";
/** 后台停售（is_on_sale=false） */
const showtimesDelistedId = "c25a0000-0000-4000-8000-0000000000c4";

/** 注入的「现在」：今天 10:00 北京时间 */
let now = new Date();

beforeAll(async () => {
  gateway = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  const create = await gateway.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c25a-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = create.json() as { id: string; token: string };
  createdClientIds.push(body.id);

  // 先把「现在」定在今天 10:00 北京，再建 app（externalNow 每次调用取最新值）
  // midnight 是「北京 00:00」那个时刻，所以北京 10:00 = midnight + 10h（不是 +2h）
  const midnight = beijingTodayUtcMidnight(new Date());
  now = new Date(midnight.getTime() + 10 * 60 * 60 * 1000);

  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    personalClientToken: body.token,
    externalNow: () => now,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  // 借种子的影城所在组织（cinemas.organization_id 是外键，必须有 org）
  const [seedCinema] = await db
    .select({ id: cinemas.id })
    .from(cinemas)
    .where(eq(cinemas.name, "示例影城（演示用）"))
    .limit(1);
  if (!seedCinema) throw new Error("种子里没有示例影城，先跑 pnpm db:seed");
  const [owner] = await db
    .select({ organizationId: cinemas.organizationId })
    .from(cinemas)
    .where(eq(cinemas.id, seedCinema.id))
    .limit(1);
  const organizationId = owner?.organizationId;
  if (!organizationId) throw new Error("示例影城没有 organization_id");

  await db.insert(cinemas).values({
    id: TEST_CINEMA_ID,
    organizationId,
    name: "C25a 测试影城",
    address: "测试路 1 号",
    description: "C25a 测试用",
    // 开场前 15 分钟停售（与 schema 默认一致）
    stopSaleMinutesBefore: 15,
  });

  await db.insert(halls).values({
    id: TEST_HALL_ID,
    cinemaId: TEST_CINEMA_ID,
    name: "C25a 测试厅",
    rowCount: ROW_COUNT,
    seatsPerRow: SEATS_PER_ROW,
    blockedSeats: BLOCKED,
    couplePairs: [],
    accessibleSeats: [],
  });

  await db.insert(films).values({
    id: TEST_FILM_ID,
    title: "C25a 测试影片",
    durationMinutes: 100,
    ratingNote: "测试分级",
    isShowing: true,
  });

  // 北京时间 14:00 开场 → 距「今天 10:00」还有 4h，可买
  const at14 = new Date(midnight.getTime() + 14 * 60 * 60 * 1000);
  // 北京时间 09:00 开场 → 已开场
  const at09 = new Date(midnight.getTime() + 9 * 60 * 60 * 1000);
  // 北京时间 10:05 开场 → 距 10:00 只剩 5 分钟 < 15，已过停售
  const at1005 = new Date(midnight.getTime() + 10 * 60 * 60 * 1000 + 5 * 60 * 1000);
  // 北京时间 20:00 开场，但 is_on_sale=false（后台停售）
  const at20 = new Date(midnight.getTime() + 20 * 60 * 60 * 1000);

  await db.insert(showtimes).values([
    { id: showtimesOnSaleId, filmId: TEST_FILM_ID, hallId: TEST_HALL_ID, startsAt: at14, priceCents: 5000, isOnSale: true },
    { id: showtimesStartedId, filmId: TEST_FILM_ID, hallId: TEST_HALL_ID, startsAt: at09, priceCents: 5000, isOnSale: true },
    { id: showtimesStoppedId, filmId: TEST_FILM_ID, hallId: TEST_HALL_ID, startsAt: at1005, priceCents: 5000, isOnSale: true },
    { id: showtimesDelistedId, filmId: TEST_FILM_ID, hallId: TEST_HALL_ID, startsAt: at20, priceCents: 5000, isOnSale: false },
  ]);
});

afterAll(async () => {
  await db.delete(showtimes).where(eq(showtimes.filmId, TEST_FILM_ID));
  await db.delete(films).where(eq(films.id, TEST_FILM_ID));
  await db.delete(halls).where(eq(halls.id, TEST_HALL_ID));
  await db.delete(cinemas).where(eq(cinemas.id, TEST_CINEMA_ID));
  for (const id of createdClientIds) {
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await personalApp.close();
  await gateway.close();
  await db.$client.end();
});

describe("C25a 顾客逛影院", () => {
  it("影院名片：名字、地址、头图字段都在", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body.name).toBe("C25a 测试影城");
    expect(body.address).toBe("测试路 1 号");
    // 种子不给图 → null，页面用片名首字色块垫底
    expect(body.cover_image).toBeNull();
  });

  it("不存在的影院 → 404", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: "/api/personal/cinema/c25a0000-0000-4000-8000-00000000dead",
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: string }).error).toBe("cinema_not_found");
  });

  it("日期参数非法 → 400（不查库直接拒）", async () => {
    for (const bad of ["2026-13-01", "2026-02-30", "not-a-date", "20260101"]) {
      const res = await personalApp.inject({
        method: "GET",
        url: `/api/personal/cinema/${TEST_CINEMA_ID}/films?date=${encodeURIComponent(bad)}`,
      });
      expect(res.statusCode, `date=${bad}`).toBe(400);
      expect((res.json() as { error: string }).error).toBe("invalid_date");
    }
  });

  it("影院不存在 → 404", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: "/api/personal/cinema/c25a0000-0000-4000-8000-00000000dead/films?date=2026-10-14",
    });
    expect(res.statusCode).toBe(404);
  });

  it("sale_state 三种情况都由服务器判定，且原因给中文", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}/films?date=${ymdOf(now)}`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { films: Array<{ showtimes: Array<Record<string, unknown>> }> };
    const film = body.films.find((f) => f.showtimes.length > 0);
    expect(film, "今天应有场次").toBeTruthy();

    const byId = new Map(film!.showtimes.map((s) => [s.id as string, s]));
    const states = new Map([...byId].map(([id, s]) => [id, s.sale_state]));

    expect(states.get(showtimesOnSaleId)).toBe("on_sale");
    expect(states.get(showtimesStartedId)).toBe("started");
    expect(states.get(showtimesStoppedId)).toBe("stopped");
    // 后台停售（is_on_sale=false）也算 stopped
    expect(states.get(showtimesDelistedId)).toBe("stopped");

    // 灰掉的场次要带中文原因
    expect(byId.get(showtimesStartedId)!.sale_reason).toBe("本场已开场");
    expect(byId.get(showtimesStoppedId)!.sale_reason).toBe("开场前 15 分钟已停售");
    expect(byId.get(showtimesDelistedId)!.sale_reason).toBe("这场已停售");
    // 能买的场次没有原因
    expect(byId.get(showtimesOnSaleId)!.sale_reason).toBeNull();
  });

  it("seats_left = 总座 − 不可售（本例 18 − 1 = 17，无人占用）", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}/films?date=${ymdOf(now)}`,
    });
    const body = res.json() as {
      films: Array<{ showtimes: Array<Record<string, unknown>> }>;
    };
    const show = body.films[0]!.showtimes.find((s) => s.id === showtimesOnSaleId)!;
    expect(show.seats_left).toBe(ROW_COUNT * SEATS_PER_ROW - BLOCKED.length);
    // 不可买的场次不返回 seats_left（前端不给选）
    const started = body.films[0]!.showtimes.find((s) => s.id === showtimesStartedId)!;
    expect(started.seats_left).toBeNull();
  });

  it("起价 = 计价函数算出的最低票种价（服务器算，前端只显示）", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}/films?date=${ymdOf(now)}`,
    });
    const body = res.json() as { films: Array<{ showtimes: Array<Record<string, unknown>> }> };
    const show = body.films[0]!.showtimes.find((s) => s.id === showtimesOnSaleId)!;

    // 影城用默认定价（种子没给本测试影院配 pricing_config）
    const config2 = parsePricingConfig({});
    // 14:00 开场 → 非早场（<12 点）、非黄金场（18–22）→ normal
    const expectedAdult = computeTicketUnitPriceCents(5000, "adult", new Date(show.starts_at as string), config2);
    const expectedStudent = computeTicketUnitPriceCents(5000, "student", new Date(show.starts_at as string), config2);
    const expectedChild = computeTicketUnitPriceCents(5000, "child", new Date(show.starts_at as string), config2);

    expect(show.from_price_cents).toBe(Math.min(expectedAdult, expectedStudent, expectedChild));
    const prices = show.prices_by_ticket_type as Record<string, number>;
    expect(prices.adult).toBe(expectedAdult);
    // 金额仍是整数分
    expect(Number.isInteger(show.from_price_cents)).toBe(true);
  });

  it("未带凭证 → 401（接口要按顾客身份）", async () => {
    const anon = buildApp({
      logger: false,
      db,
      adminToken: ADMIN_TOKEN,
      apiBaseUrl: "http://localhost:4000",
      webBaseUrl: "http://localhost:3000",
      chatModel: fake,
      personalClientToken: null,
      externalRateLimiter: createRateLimiter({ limit: 5000 }),
    });
    const res = await anon.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}`,
    });
    await anon.close();
    expect([401, 503]).toContain(res.statusCode);
  });

  it("多余查询参数（含 total_cents）被拒 —— 只读接口不接受价格字段", async () => {
    const res = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${TEST_CINEMA_ID}/films?date=${ymdOf(now)}&total_cents=1`,
    });
    // querystring additionalProperties:false → 多余参数 400
    expect(res.statusCode).toBe(400);
  });
});
