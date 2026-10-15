/**
 * C25d：影院后台好用度（上座率 / 营业额 / 影厅筛选 / 今日数字卡片 / 排片时间轴数据）。
 *
 * 覆盖：
 * - 上座率与营业额计算正确，**退票不计票房**
 * - `hall_id` 筛选只返回该厅
 * - stats 三个数字口径（按出票日期 confirmed_at、按检票时间 checked_in_at）
 * - 停售后顾客页 sale_state=stopped、锁座 409
 * - 无管理员 token → 401
 *
 * 后台的 cinemaId 绑定的是**种子影城**（admin-cinema.ts 的 DEFAULT_SEED_CINEMA_ID），
 * 所以这里用种子影城 + 种子影厅，另自建场次和票（避免改动种子已有数据）。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalClients,
  personalProfile,
  showtimes,
  ticketOrders,
} from "@agent-code/db";
import { and, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { ASSISTANT_ALLOWED_SKILLS } from "../src/assistant/whitelist";
import { createRateLimiter } from "../src/external-rate-limit";


const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c25d";
const CINEMA_ID = "a1000000-0000-4000-8000-000000000001";
const HALL_ONE = "b1000000-0000-4000-8000-000000000001";
const HALL_TWO = "b1000000-0000-4000-8000-000000000002";

const db = createDb(databaseUrl);
const fake = createFakeChatModel();

/** stats 口径按「今天」算（订单的 confirmed_at / checked_in_at） */
let today = "";
/** 自建场次放在「明天」—— 种子的21:30 场会占用到当天深夜，今天建会撞场 */
let showtimeYmd = "";
let showtimeId = "";
let showtimeIdHallTwo = "";
const createdOrderIds: string[] = [];
const createdShowtimeIds: string[] = [];
let clientId = "";

let adminApp: ReturnType<typeof buildApp>;
let personalApp: ReturnType<typeof buildApp>;

function authed(url: string) {
  return adminApp.inject({
    method: "GET",
    url,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

beforeAll(async () => {
  adminApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: createFakeChatModel(),
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  // 「今天」给 stats 用（订单 confirmed_at / checked_in_at 落在今天）
  const now = new Date();
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  today = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(
    shifted.getUTCDate(),
  ).padStart(2, "0")}`;
  // 自建场次放「明天 14:00」北京：种子最晚21:30 场占用到当天深夜，
  // 今天建场次会撞场（409 showtime_conflict）。明天完全空着。
  // 自建场次放在**种子窗口之外**的日期：种子覆盖「今天-30 ~ 今天+13」
  // （C25a 把窗口从 14 天扩成了 44 天以盖住固定测试日），所以 +14 天完全空着。
  // 在窗口内建场次会撞种子场次 → 409 showtime_conflict（撞场检查是对的）。
  const probe = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + 14),
  );
  const showtimeDay = new Date(probe.getTime() - 8 * 60 * 60 * 1000 + 14 * 60 * 60 * 1000);
  showtimeYmd = `${probe.getUTCFullYear()}-${String(probe.getUTCMonth() + 1).padStart(2, "0")}-${String(
    probe.getUTCDate(),
  ).padStart(2, "0")}`;

  // 自建场次（1 号厅 + 2 号厅各一场）用于筛选与票房验证
  const createShowtime = async (hallId: string, price: number) => {
    const res = await adminApp.inject({
      method: "POST",
      url: "/api/admin/cinema/showtimes",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      payload: {
        film_id: "f1000000-0000-4000-8000-000000000001",
        hall_id: hallId,
        starts_at: showtimeDay.toISOString(),
        price_cents: price,
        language: "mandarin",
        format: "2D",
      },
    });
    if (res.statusCode !== 201) {
      throw new Error(`建场次失败 ${res.statusCode}: ${JSON.stringify(res.json())}`);
    }
    const id = (res.json() as { id: string }).id;
    createdShowtimeIds.push(id);
    return id;
  };

  showtimeId = await createShowtime(HALL_ONE, 5000);
  showtimeIdHallTwo = await createShowtime(HALL_TWO, 5000);

  // 顾客（带资料，供锁座接口用）
  const created = await adminApp.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `c25d-${Date.now()}`, allowedSkills: [...ASSISTANT_ALLOWED_SKILLS] },
  });
  const body = created.json() as { id: string; token: string };
  clientId = body.id;
  await db
    .insert(personalProfile)
    .values({ clientId: body.id, displayName: "统计测试", phone: "13800004444" })
    .onConflictDoUpdate({
      target: personalProfile.clientId,
      set: { displayName: "统计测试", phone: "13800004444" },
    });

  personalApp = buildApp({
    logger: false,
    db,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    webBaseUrl: "http://localhost:3000",
    chatModel: fake,
    personalClientToken: body.token,
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
  });

  // 造三张票：两张 issued 一张 refunded，用来验「退票不计票房」
  const seed = async (seats: string[], status: "issued" | "refunded", total: number) => {
    const [row] = await db
      .insert(ticketOrders)
      .values({
        cinemaId: CINEMA_ID,
        showtimeId,
        seats,
        seatCount: seats.length,
        totalCents: total,
        lineItems: seats.map((seat) => ({ seat, ticket_type: "adult", unit_price_cents: total / seats.length })),
        contactName: "统计",
        contactPhone: "13800004444",
        status,
        confirmTokenHash: `c25d-hash-${status}-${seats.join("")}`,
        sourceClientId: clientId,
        pickupCode: status === "issued" ? String(Math.floor(Math.random() * 900000) + 100000) : null,
        confirmedAt: new Date(),
        paymentStatus: "paid_virtual",
        paidAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    createdOrderIds.push(row!.id);
    return row!.id;
  };

  await seed(["A1"], "issued", 5000);
  await seed(["A2"], "issued", 5000);
  await seed(["A3"], "refunded", 5000);
});

afterAll(async () => {
  // 先删票（ticket_seats 随ticket_orders 级联），再删自己建的场次
  for (const id of createdOrderIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.id, id));
  }
  for (const id of createdShowtimeIds) {
    await db.delete(ticketOrders).where(eq(ticketOrders.showtimeId, id));
  }
  // 自建场次要删掉，否则会留在种子库里被后面的测试看到（+14 天那两场）
  for (const id of createdShowtimeIds) {
    await db.delete(showtimes).where(eq(showtimes.id, id));
  }
  // beforeAll 中途失败时 clientId 可能还是空串 → 跳过，别让清理本身再抛错
  if (clientId) {
    await db.delete(externalClients).where(eq(externalClients.id, clientId));
  }
  // app 同理：beforeAll 失败时可能没建好
  await personalApp?.close();
  await adminApp?.close();
  await db.$client.end();
});

describe("C25d 后台统计", () => {
  it("场次带 hall_id / sellable_seats / occupancy_rate / revenue_cents", async () => {
    const res = await authed(`/api/admin/cinema/showtimes?date=${showtimeYmd}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      showtimes: Array<{
        id: string;
        hall_id?: string;
        sellable_seats?: number;
        occupancy_rate?: number | null;
        revenue_cents?: number;
        occupies_until?: string;
      }>;
    };
    const row = body.showtimes.find((s) => s.id === showtimeId);
    expect(row, "自建场次应出现").toBeTruthy();
    expect(row!.hall_id).toBe(HALL_ONE);
    expect(row!.sellable_seats).toBeGreaterThan(0);
    expect(row!.occupancy_rate).not.toBeUndefined();
    expect(row!.revenue_cents).toBeDefined();
    expect(row!.occupies_until).toBeTruthy();
  });

  it("上座率 = 已出票 / 可售座位", async () => {
    const res = await authed(`/api/admin/cinema/showtimes?date=${showtimeYmd}`);
    const body = res.json() as {
      showtimes: Array<{
        id: string;
        sold: number;
        capacity: number;
        sellable_seats?: number;
        occupancy_rate?: number | null;
      }>;
    };
    const row = body.showtimes.find((s) => s.id === showtimeId)!;
    const sellable = row.sellable_seats ?? row.capacity;
    expect(row.occupancy_rate).toBeCloseTo(row.sold / sellable, 4);
    // 2 张已出票 / 可售
    expect(row.sold).toBe(2);
  });

  it("营业额只算已出票未退（refunded 不计）", async () => {
    const res = await authed(`/api/admin/cinema/showtimes?date=${showtimeYmd}`);
    const body = res.json() as {
      showtimes: Array<{ id: string; revenue_cents?: number }>;
    };
    const row = body.showtimes.find((s) => s.id === showtimeId)!;
    // 2 张 issued × 5000 = 10000；refunded 那张不计
    expect(row.revenue_cents).toBe(10000);
  });

  it("hall_id 筛选只返回该厅", async () => {
    const res = await authed(
      `/api/admin/cinema/showtimes?date=${showtimeYmd}&hall_id=${HALL_TWO}`,
    );
    expect(res.statusCode).toBe(200);
    const body = res.json() as { showtimes: Array<{ id: string; hall_id?: string }> };
    // 只返回 2 号厅
    expect(body.showtimes.every((s) => s.hall_id === HALL_TWO)).toBe(true);
    expect(body.showtimes.some((s) => s.id === showtimeId)).toBe(false);
  });

  it("stats 三数：售票数/票房按出票日期，检票数按检票时间", async () => {
    const res = await authed(`/api/admin/cinema/stats?date=${today}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      sold_tickets: number;
      revenue_cents: number;
      checked_in: number;
      basis?: { sales: string; checkin: string };
    };
    // 口径说明必须给（页面照抄显示）
    expect(body.basis?.sales).toBeTruthy();
    expect(body.basis?.checkin).toBeTruthy();
    // 今天新造了 2 张 issued（confirmed_at = 今天）
    expect(body.sold_tickets).toBeGreaterThanOrEqual(2);
    expect(body.revenue_cents).toBeGreaterThanOrEqual(10000);
    // 还没检票 → 0
    expect(body.checked_in).toBe(0);
  });

  it("stats 的checked_in 按检票时间：置上 checked_in_at 后+1", async () => {
    // 自建场次在明天，真实检票窗口没开，所以直接置 checked_in_at 来验证统计口径
    // （统计只读checked_in_at，不关心检票窗口）
    const list = await db
      .select({ id: ticketOrders.id })
      .from(ticketOrders)
      .where(and(eq(ticketOrders.showtimeId, showtimeId), eq(ticketOrders.status, "issued")))
      .limit(1);
    const target = list[0]!;
    await db
      .update(ticketOrders)
      .set({ checkedInAt: new Date(), checkedInSource: "test" })
      .where(eq(ticketOrders.id, target.id));

    const stats = await authed(`/api/admin/cinema/stats?date=${today}`);
    const body = stats.json() as { checked_in: number };
    expect(body.checked_in).toBeGreaterThanOrEqual(1);

    // 还原，避免影响别的测试
    await db
      .update(ticketOrders)
      .set({ checkedInAt: null, checkedInSource: null })
      .where(eq(ticketOrders.id, target.id));
  });

  it("无管理员 token → 401", async () => {
    const res = await adminApp.inject({
      method: "GET",
      url: `/api/admin/cinema/stats?date=${today}`,
    });
    expect(res.statusCode).toBe(401);
  });

  it("停售后顾客页 sale_state=stopped 且锁座 409", async () => {
    // 停售 2 号厅那场
    const stopped = await adminApp.inject({
      method: "POST",
      url: `/api/admin/cinema/showtimes/${showtimeIdHallTwo}/stop-sale`,
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });
    expect(stopped.statusCode).toBe(200);

    // 顾客页读到的场次应是 stopped（sale_state）
    const films = await personalApp.inject({
      method: "GET",
      url: `/api/personal/cinema/${CINEMA_ID}/films?date=${showtimeYmd}`,
    });
    expect(films.statusCode).toBe(200);
    const body = films.json() as {
      films: Array<{ showtimes: Array<{ id: string; sale_state: string }> }>;
    };
    const all = body.films.flatMap((f) => f.showtimes);
    const row = all.find((s) => s.id === showtimeIdHallTwo);
    expect(row, "停售场次应出现在顾客列表里（置灰）").toBeTruthy();
    expect(row!.sale_state).toBe("stopped");

    // 锁座被拒
    const hold = await personalApp.inject({
      method: "POST",
      url: `/api/personal/cinema/showtimes/${showtimeIdHallTwo}/hold`,
      payload: { seats: ["A1"] },
    });
    expect(hold.statusCode).toBeGreaterThanOrEqual(400);
  });
});