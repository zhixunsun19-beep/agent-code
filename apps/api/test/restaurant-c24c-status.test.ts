/**
 * C24c：顾客订单状态页 —— 待店员确认 → 已接单 → 制作中 → 已上菜 / 已取消；只能看本桌；没接单不能往下推。
 */
import { orderItems, orders, sessions } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import {
  confirmDraftOrder,
  createDraftOrder,
  customerOrderStage,
  customerStageLabel,
  loadSessionOrderStatus,
  type OrderView,
} from "../src/order";
import { RANDOM_UUID, SEED, createTestKit } from "./c24-helpers";

const kit = createTestKit();
const { app, db, admin } = kit;

afterAll(async () => {
  await kit.cleanup();
});

async function confirmedOrder(sessionId: string, now: Date): Promise<string> {
  const [row] = await db
    .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session missing");
  const created = await createDraftOrder(
    db,
    { sessionId, restaurantId: row.restaurantId, tableId: row.tableId },
    { party_size: 1, items: [{ item_id: SEED.paiHuangGua, quantity: 1 }] },
    now,
  );
  if (created.kind !== "ok") throw new Error(`建草稿失败：${created.kind}`);
  const orderId = (created.data as OrderView).id;
  const confirmed = await confirmDraftOrder(db, sessionId, orderId, { restaurantOpen: true, now });
  if (confirmed.status !== "ok") throw new Error(`确认失败：${confirmed.status}`);
  return orderId;
}

function statusGet(sessionId: string, orderId: string) {
  return app.inject({ method: "GET", url: `/api/sessions/${sessionId}/orders/${orderId}` });
}

describe("customerOrderStage 纯函数", () => {
  it("覆盖所有状态组合", () => {
    const at = new Date();
    expect(customerOrderStage({ status: "draft" })).toBeNull();
    expect(customerOrderStage({ status: "confirmed" })).toBe("pending_staff");
    expect(customerOrderStage({ status: "confirmed", acceptedAt: at })).toBe("pending_staff");
    expect(customerOrderStage({ status: "submitted", acceptedAt: null })).toBe("pending_staff");
    expect(customerOrderStage({ status: "submitted", acceptedAt: at })).toBe("accepted");
    expect(customerOrderStage({ status: "preparing", acceptedAt: at })).toBe("preparing");
    expect(customerOrderStage({ status: "ready", acceptedAt: at })).toBe("served");
    expect(customerOrderStage({ status: "served", acceptedAt: at })).toBe("served");
    expect(customerOrderStage({ status: "cancelled" })).toBe("cancelled");
    expect(customerOrderStage({ status: "whatever" })).toBeNull();
    expect(customerStageLabel({ status: "cancelled", cancelledBy: "staff" })).toBe("店里取消了这单");
    expect(customerStageLabel({ status: "cancelled", cancelledBy: "customer" })).toBe("已取消");
    expect(customerStageLabel({ status: "ready" })).toBe("已上菜");
    expect(customerStageLabel({ status: "submitted" })).toBe("待店员确认");
  });
});

describe("C24c 状态流转", () => {
  it("确认 → pending_staff；+181 秒自动 submitted 仍 pending_staff；接单 → accepted；preparing → served", async () => {
    const sessionId = await kit.createSession();
    const t0 = new Date(Date.now() - 10 * 60 * 1000);
    const orderId = await confirmedOrder(sessionId, t0);

    const first = await loadSessionOrderStatus(db, sessionId, orderId, t0);
    expect(first?.status).toBe("confirmed");
    expect(first?.stage).toBe("pending_staff");
    expect(first?.stage_label).toBe("待店员确认");

    const later = await loadSessionOrderStatus(db, sessionId, orderId, new Date(t0.getTime() + 181_000));
    expect(later?.status).toBe("submitted");
    expect(later?.stage).toBe("pending_staff");
    expect(later?.accepted_at).toBeNull();

    // HTTP：只读接口
    const viaHttp = await statusGet(sessionId, orderId);
    expect(viaHttp.statusCode).toBe(200);
    expect(viaHttp.json().order.stage).toBe("pending_staff");

    // 草稿 / 已提交列表也带 stage
    const list = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` })).json();
    expect(list.submitted_orders[0]).toMatchObject({ id: orderId, stage: "pending_staff", stage_label: "待店员确认" });

    // 没接单就推 preparing → 409 not_accepted，状态不变
    const blocked = await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "preparing" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe("not_accepted");
    const [still] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
    expect(still?.status).toBe("submitted");

    // 没口令不能接单
    const noToken = await app.inject({ method: "POST", url: `/api/admin/orders/${orderId}/accept` });
    expect(noToken.statusCode).toBe(401);

    const accepted = await admin("POST", `/api/admin/orders/${orderId}/accept`);
    expect(accepted.statusCode).toBe(200);
    const again = await admin("POST", `/api/admin/orders/${orderId}/accept`);
    expect(again.statusCode).toBe(409);
    expect((await statusGet(sessionId, orderId)).json().order).toMatchObject({ stage: "accepted", stage_label: "已接单" });

    expect((await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "preparing" })).statusCode).toBe(200);
    expect((await statusGet(sessionId, orderId)).json().order.stage).toBe("preparing");
    expect((await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "ready" })).statusCode).toBe(200);
    expect((await statusGet(sessionId, orderId)).json().order).toMatchObject({ stage: "served", stage_label: "已上菜" });
    // 聊天卡片：整单已上菜时，每道都是「已出餐」，计数是「菜已上齐」，不再「2 道菜已上 0 道」+ 每道「待做」
    const card = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` })).json();
    const submitted = card.submitted_orders.find((o: { id: string }) => o.id === orderId);
    expect(submitted.stage_label).toBe("已上菜");
    expect(submitted.served_count).toBe(submitted.item_count);
    expect(submitted.progress_text).toBe("菜已上齐");
    expect(submitted.items.every((i: { kitchen_label: string }) => i.kitchen_label === "已出餐")).toBe(true);
    expect((await statusGet(sessionId, orderId)).json().order.items.every((i: { kitchen_label?: string }) => i.kitchen_label === "已出餐")).toBe(true);
    expect((await statusGet(sessionId, orderId)).json().order.progress_text).toBe("菜已上齐");
    expect((await admin("POST", `/api/admin/orders/${orderId}/progress`, { status: "served" })).statusCode).toBe(200);
    expect((await statusGet(sessionId, orderId)).json().order).toMatchObject({ stage: "served", stage_label: "已上菜" });
  });

  it("窗内 confirmed 被店员接单 → 立刻 submitted + 已接单（C24d 规则）", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedOrder(sessionId, new Date());
    const response = await admin("POST", `/api/admin/orders/${orderId}/accept`);
    expect(response.statusCode).toBe(200);
    const view = (await statusGet(sessionId, orderId)).json().order;
    expect(view).toMatchObject({ status: "submitted", stage: "accepted" });
  });
});

describe("C24c 后厨（C23c 行级）也要先接单", () => {
  it("没接单：看板上 accepted=false，推这一道 → 409 not_accepted；接单后可以推", async () => {
    const sessionId = await kit.createSession();
    const t0 = new Date(Date.now() - 10 * 60 * 1000);
    const orderId = await confirmedOrder(sessionId, t0);
    await loadSessionOrderStatus(db, sessionId, orderId, new Date(t0.getTime() + 181_000));
    const [line] = await db.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, orderId));

    const board = (await admin("GET", "/api/admin/kitchen")).json();
    const row = (board.items as Array<{ order_item_id: string; accepted: boolean }>).find(
      (entry) => entry.order_item_id === line!.id,
    );
    expect(row?.accepted).toBe(false);

    const blocked = await admin("POST", `/api/admin/kitchen/items/${line!.id}/status`, { status: "cooking" });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe("not_accepted");

    expect((await admin("POST", `/api/admin/orders/${orderId}/accept`)).statusCode).toBe(200);
    const ok = await admin("POST", `/api/admin/kitchen/items/${line!.id}/status`, { status: "cooking" });
    expect(ok.statusCode).toBe(200);
  });
});

describe("C24c 只能看本桌", () => {
  it("别桌 sessionId → 404；随机 orderId → 404；非 uuid → 404；不存在的会话 → 404", async () => {
    const mine = await kit.createSession();
    const other = await kit.createSession();
    const orderId = await confirmedOrder(mine, new Date());

    expect((await statusGet(mine, orderId)).statusCode).toBe(200);
    expect((await statusGet(other, orderId)).statusCode).toBe(404);
    expect((await statusGet(mine, RANDOM_UUID)).statusCode).toBe(404);
    expect((await statusGet(mine, "not-a-uuid")).statusCode).toBe(404);
    expect((await statusGet(RANDOM_UUID, orderId)).statusCode).toBe(404);
  });

  it("草稿不在状态页显示（404）", async () => {
    const sessionId = await kit.createSession();
    const [row] = await db
      .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const created = await createDraftOrder(
      db,
      { sessionId, restaurantId: row!.restaurantId, tableId: row!.tableId },
      { party_size: 1, items: [{ item_id: SEED.miFan, quantity: 1 }] },
    );
    expect(created.kind).toBe("ok");
    const orderId = (created as { data: OrderView }).data.id;
    expect((await statusGet(sessionId, orderId)).statusCode).toBe(404);
  });
});

describe("C24 复审：已上菜 / 已取消的单，旧卡片上的按钮服务器一律拒绝", () => {
  function post(sessionId: string, orderId: string, action: "confirm" | "submit" | "cancel") {
    return app.inject({ method: "POST", url: `/api/sessions/${sessionId}/orders/${orderId}/${action}`, payload: {} });
  }

  it("店员取消后：提交给厨房 / 确认 / 顾客取消都 409，draft-order 里带「店里取消了这单」+ 原因（刷新后卡片还在）", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedOrder(sessionId, new Date());
    expect((await admin("POST", `/api/admin/orders/${orderId}/cancel`, { reason: "食材用完" })).statusCode).toBe(200);

    for (const action of ["submit", "confirm", "cancel"] as const) {
      const response = await post(sessionId, orderId, action);
      expect(response.statusCode).toBe(409);
    }
    expect((await statusGet(sessionId, orderId)).json().order).toMatchObject({ status: "cancelled", stage_label: "店里取消了这单" });

    const payload = (await app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` })).json();
    expect(payload.draft_order).toBeNull();
    expect(payload.cancelled_orders).toEqual([
      expect.objectContaining({ id: orderId, stage: "cancelled", stage_label: "店里取消了这单", staff_cancel_reason: "食材用完" }),
    ]);
  });

  it("已上菜后：提交给厨房 / 确认 / 顾客取消都 409，单不变", async () => {
    const sessionId = await kit.createSession();
    const orderId = await confirmedOrder(sessionId, new Date());
    expect((await admin("POST", `/api/admin/orders/${orderId}/accept`)).statusCode).toBe(200);
    for (const status of ["preparing", "ready", "served"]) {
      expect((await admin("POST", `/api/admin/orders/${orderId}/progress`, { status })).statusCode).toBe(200);
    }
    for (const action of ["submit", "confirm", "cancel"] as const) {
      expect((await post(sessionId, orderId, action)).statusCode).toBe(409);
    }
    expect((await statusGet(sessionId, orderId)).json().order).toMatchObject({ status: "served", stage_label: "已上菜", progress_text: "菜已上齐" });
  });
});
