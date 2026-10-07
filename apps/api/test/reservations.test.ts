import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  externalCalls,
  externalClients,
  reservations,
  restaurants,
  tables,
} from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { beijingYmd } from "../src/beijing-time";
import { createRateLimiter } from "../src/external-rate-limit";
import {
  beijingWallTimeToUtc,
  buildSlotsForDay,
  RESERVATION_PENDING_TTL_MS,
} from "../src/reservations";
import { DEFAULT_SEED_RESTAURANT_ID } from "../src/admin-menu";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c17d";
const VENUE_AGENT_ID = "c0000000-0000-4000-8000-000000000099";

const db = createDb(databaseUrl);
let frozenNow = new Date("2026-10-07T02:00:00.000Z"); // 北京 10:00
const fake = createFakeChatModel();
const app = buildApp({
  logger: false,
  db,
  chatModel: fake,
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => frozenNow,
});

const createdClientIds: string[] = [];
const createdReservationIds: string[] = [];

async function createClient(allowedSkills?: string[]) {
  const response = await app.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: {
      name: `c17d-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      allowedSkills,
    },
  });
  expect(response.statusCode).toBe(201);
  const body = response.json() as { id: string; token: string };
  createdClientIds.push(body.id);
  return body;
}

async function skill(token: string, name: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/agents/${VENUE_AGENT_ID}/skills/${name}`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
}

function pickFutureSlotIso(index = 0): string {
  const ymd = beijingYmd(frozenNow);
  const slots = buildSlotsForDay(ymd, { "mon-sun": "11:00-22:00" }, frozenNow);
  expect(slots.length).toBeGreaterThan(index);
  return slots[index]!.toISOString();
}

afterAll(async () => {
  if (createdReservationIds.length > 0) {
    for (const id of createdReservationIds) {
      await db.delete(reservations).where(eq(reservations.id, id));
    }
  }
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db
    .update(restaurants)
    .set({ isOpen: true })
    .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));
  await db.$client.end();
  await app.close();
});

describe("C17d：订位", () => {
  it("过去 / 休息中不可订", async () => {
    const client = await createClient();
    const past = beijingWallTimeToUtc(beijingYmd(frozenNow), "09:00")!;
    const pastRes = await skill(client.token, "create_reservation_request", {
      party_size: 2,
      reserved_for: past.toISOString(),
      contact_name: "测试",
      contact_phone: "13800001111",
    });
    expect(pastRes.statusCode).toBe(400);

    await db
      .update(restaurants)
      .set({ isOpen: false })
      .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));

    const closed = await skill(client.token, "check_availability", {
      date: beijingYmd(frozenNow),
      party_size: 2,
    });
    expect(closed.statusCode).toBe(200);
    expect((closed.json() as { slots: string[] }).slots).toEqual([]);

    await db
      .update(restaurants)
      .set({ isOpen: true })
      .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));
  });

  it("建出来是 pending_confirm；外部不能确认；确认页可确认", async () => {
    const client = await createClient();
    const slot = pickFutureSlotIso();
    const created = await skill(client.token, "create_reservation_request", {
      party_size: 2,
      reserved_for: slot,
      contact_name: "王先生",
      contact_phone: "13812345678",
      note: "靠窗",
      status: "confirmed",
    });
    // status 额外字段 → schema 400；再发合法请求
    expect(created.statusCode).toBe(400);

    const ok = await skill(client.token, "create_reservation_request", {
      party_size: 2,
      reserved_for: slot,
      contact_name: "王先生",
      contact_phone: "13812345678",
      note: "靠窗",
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json() as {
      reservation_id: string;
      status: string;
      confirm_url: string;
    };
    createdReservationIds.push(body.reservation_id);
    expect(body.status).toBe("pending_confirm");
    expect(body.confirm_url).toMatch(/^http:\/\/localhost:3000\/r\//);

    const fakeConfirmSkill = await skill(client.token, "confirm_reservation", {
      reservation_id: body.reservation_id,
    });
    expect(fakeConfirmSkill.statusCode).toBe(404);

    const token = body.confirm_url.split("/r/")[1]!;
    const forged = await app.inject({
      method: "POST",
      url: "/api/reservations/confirm/not-a-real-token-value-xxx",
      payload: { action: "confirm" },
    });
    expect(forged.statusCode).toBe(404);

    const confirm = await app.inject({
      method: "POST",
      url: `/api/reservations/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(confirm.statusCode).toBe(200);
    expect(confirm.json()).toMatchObject({ status: "confirmed" });

    // 幂等
    const again = await app.inject({
      method: "POST",
      url: `/api/reservations/confirm/${token}`,
      payload: { action: "confirm" },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ status: "confirmed" });
  });

  it("15 分钟后懒过期且时段重新可订", async () => {
    const client = await createClient();
    const slot = pickFutureSlotIso();
    const created = await skill(client.token, "create_reservation_request", {
      party_size: 2,
      reserved_for: slot,
      contact_name: "过期测试",
      contact_phone: "13900000000",
    });
    expect(created.statusCode).toBe(201);
    const body = created.json() as { reservation_id: string };
    createdReservationIds.push(body.reservation_id);

    frozenNow = new Date(frozenNow.getTime() + RESERVATION_PENDING_TTL_MS + 1000);

    const status = await skill(client.token, "get_reservation_status", {
      reservation_id: body.reservation_id,
    });
    expect(status.statusCode).toBe(200);
    expect((status.json() as { status: string }).status).toBe("expired");

    const avail = await skill(client.token, "check_availability", {
      date: beijingYmd(frozenNow),
      party_size: 2,
    });
    expect((avail.json() as { slots: string[] }).slots).toContain(slot);

    // 复位时钟，避免影响后续用例
    frozenNow = new Date("2026-10-07T02:00:00.000Z");
  });

  it("查别人订位 → 404", async () => {
    const a = await createClient();
    const b = await createClient();
    const slot = pickFutureSlotIso();
    const created = await skill(a.token, "create_reservation_request", {
      party_size: 2,
      reserved_for: slot,
      contact_name: "A",
      contact_phone: "13700000001",
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { reservation_id: string }).reservation_id;
    createdReservationIds.push(id);

    const peek = await skill(b.token, "get_reservation_status", { reservation_id: id });
    expect(peek.statusCode).toBe(404);
  });

  it("并发抢最后一个位置只成一单", async () => {
    const client = await createClient();
    // 用靠后的独立时段，避免被前面用例占位
    const slot = pickFutureSlotIso(8);

    const tableCount = (
      await db.select().from(tables).where(eq(tables.restaurantId, DEFAULT_SEED_RESTAURANT_ID))
    ).length;

    const fillers: string[] = [];
    for (let i = 0; i < tableCount - 1; i += 1) {
      const [row] = await db
        .insert(reservations)
        .values({
          restaurantId: DEFAULT_SEED_RESTAURANT_ID,
          partySize: 2,
          reservedFor: new Date(slot),
          contactName: `占位${i}`,
          contactPhone: "13000000000",
          status: "confirmed",
          confirmTokenHash: `filler-${Date.now()}-${i}-${Math.random().toString(16).slice(2)}`,
          confirmedAt: frozenNow,
          createdAt: frozenNow,
          updatedAt: frozenNow,
        })
        .returning();
      fillers.push(row!.id);
      createdReservationIds.push(row!.id);
    }

    const [first, second] = await Promise.all([
      skill(client.token, "create_reservation_request", {
        party_size: 2,
        reserved_for: slot,
        contact_name: "抢位甲",
        contact_phone: "13600000001",
      }),
      skill(client.token, "create_reservation_request", {
        party_size: 2,
        reserved_for: slot,
        contact_name: "抢位乙",
        contact_phone: "13600000002",
      }),
    ]);

    const codes = [first.statusCode, second.statusCode].sort();
    expect(codes).toEqual([201, 409]);
    for (const response of [first, second]) {
      if (response.statusCode === 201) {
        createdReservationIds.push((response.json() as { reservation_id: string }).reservation_id);
      }
    }

    for (const id of fillers) {
      await db.delete(reservations).where(eq(reservations.id, id));
    }
  });

  it("人数超范围 → 400；后台无 token → 401", async () => {
    const client = await createClient();
    const slot = pickFutureSlotIso();
    const bad = await skill(client.token, "create_reservation_request", {
      party_size: 21,
      reserved_for: slot,
      contact_name: "太多",
      contact_phone: "13500000000",
    });
    expect(bad.statusCode).toBe(400);

    const admin = await app.inject({ method: "GET", url: "/api/admin/reservations" });
    expect(admin.statusCode).toBe(401);
  });
});
