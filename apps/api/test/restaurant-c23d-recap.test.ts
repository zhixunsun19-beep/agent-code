import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import {
  createDb,
  menuItemDailyStock,
  messages,
  orderItems,
  orders,
  sessions,
  toolCalls,
} from "@agent-code/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  applyCancelPendingFallback,
  applyReconfirmFallback,
  CANCEL_PENDING_REPLY,
  claimsCancelled,
} from "../src/conversation";
import { setDailyStock, stockBusinessDate } from "../src/menu-stock";
import {
  createDraftOrder,
  renderOrderRecap,
  recapVersion,
  type OrderView,
} from "../src/order";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake });

const ADMIN_TOKEN = "c23d-admin-token";
const adminApp = buildApp({ logger: false, db, adminToken: ADMIN_TOKEN });

/** 种子菜 / 规格 / 加料 */
const ID = {
  shuiZhuYu: "f0000000-0000-4000-8000-000000000005", // 水煮鱼 8800
  maPoDouFu: "f0000000-0000-4000-8000-000000000006", // 麻婆豆腐 2800
  paiHuangGua: "f0000000-0000-4000-8000-000000000003", // 拍黄瓜 1600
  miFan: "f0000000-0000-4000-8000-000000000018", // 米饭 300
  shuiZhuYuBiaoZhun: "f5000000-0000-4000-8000-000000000001", // 标准份 8800
  miFanDaWan: "f5000000-0000-4000-8000-000000000004", // 大碗 500
  jiaDouFu: "f6000000-0000-4000-8000-000000000001", // 加豆腐 500
} as const;

const RESTAURANT_ID = "a0000000-0000-4000-8000-000000000002"; // 川味小馆

const createdSessionIds: string[] = [];

async function deleteSessions(sessionIds: string[]): Promise<void> {
  for (const id of sessionIds) {
    const orderRows = await db.select({ id: orders.id }).from(orders).where(eq(orders.sessionId, id));
    const orderIds = orderRows.map((row) => row.id);

    if (orderIds.length > 0) {
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
    }

    await db.delete(orders).where(eq(orders.sessionId, id));
    await db.delete(toolCalls).where(eq(toolCalls.sessionId, id));
    await db.delete(messages).where(eq(messages.sessionId, id));
    await db.delete(sessions).where(eq(sessions.id, id));
  }
}

afterAll(async () => {
  await deleteSessions(createdSessionIds);
  await app.close();
  await adminApp.close();
  await db.$client.end();
});

async function createSession(codeId = "AC-T00003"): Promise<string> {
  const response = await app.inject({ method: "POST", url: "/api/sessions", payload: { codeId } });

  if (response.statusCode !== 201) {
    throw new Error(`建会话失败：${response.statusCode} ${response.payload}`);
  }

  const sessionId: string = response.json().sessionId;
  createdSessionIds.push(sessionId);
  return sessionId;
}

function sendMessage(sessionId: string, content: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/messages`,
    payload: { content },
  });
}

function getDraft(sessionId: string) {
  return app.inject({ method: "GET", url: `/api/sessions/${sessionId}/draft-order` });
}

function confirmOrder(
  sessionId: string,
  orderId: string,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/confirm`,
    headers,
    payload: {},
  });
}

function cancelOrder(
  sessionId: string,
  orderId: string,
  payload: unknown = {},
) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/cancel`,
    payload: payload as Record<string, unknown>,
  });
}

function submitOrderHttp(sessionId: string, orderId: string) {
  return app.inject({
    method: "POST",
    url: `/api/sessions/${sessionId}/orders/${orderId}/submit`,
    payload: {},
  });
}

function kitchenBoard() {
  return adminApp.inject({
    method: "GET",
    url: "/api/admin/kitchen",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

function adminOrders() {
  return adminApp.inject({
    method: "GET",
    url: "/api/admin/orders",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

function toolLog(sessionId: string) {
  return db
    .select({
      toolName: toolCalls.toolName,
      status: toolCalls.status,
      errorCode: toolCalls.errorCode,
      output: toolCalls.output,
    })
    .from(toolCalls)
    .where(eq(toolCalls.sessionId, sessionId))
    .orderBy(asc(toolCalls.createdAt), asc(toolCalls.id));
}

async function countByStatus(
  sessionId: string,
  status: "draft" | "confirmed" | "cancelled" | "submitted",
): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.sessionId, sessionId), eq(orders.status, status)));

  return row?.value ?? 0;
}

async function orderRow(orderId: string) {
  const [row] = await db
    .select({
      status: orders.status,
      totalCents: orders.totalCents,
      confirmedAt: orders.confirmedAt,
      stockDate: orders.stockDate,
    })
    .from(orders)
    .where(eq(orders.id, orderId));
  return row;
}

async function setConfirmedAt(orderId: string, at: Date): Promise<void> {
  await db.update(orders).set({ confirmedAt: at }).where(eq(orders.id, orderId));
}

/** 直接用服务器函数建草稿（不走模型），返回订单视图 */
async function makeDraft(
  sessionId: string,
  items: Array<{ item_id: string; quantity: number; variant_id?: string; spice_level?: number; addon_ids?: string[]; note?: string }>,
  partySize = 2,
): Promise<OrderView> {
  const [session] = await db
    .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));

  const outcome = await createDraftOrder(
    db,
    { sessionId, restaurantId: session!.restaurantId, tableId: session!.tableId },
    { party_size: partySize, items },
  );

  if (outcome.kind !== "ok") {
    throw new Error(`建草稿失败：${outcome.kind} ${JSON.stringify(outcome)}`);
  }

  return outcome.data as OrderView;
}

async function stockOf(itemId: string) {
  const [row] = await db
    .select({ quota: menuItemDailyStock.quota, sold: menuItemDailyStock.sold })
    .from(menuItemDailyStock)
    .where(
      and(
        eq(menuItemDailyStock.menuItemId, itemId),
        eq(menuItemDailyStock.businessDate, stockBusinessDate()),
      ),
    );
  return row;
}

async function setStock(itemId: string, input: { soldOut?: boolean; remainingToday?: number }) {
  await setDailyStock(db, itemId, RESTAURANT_ID, stockBusinessDate(), input);
}

async function clearStock(itemId: string): Promise<void> {
  await db
    .delete(menuItemDailyStock)
    .where(
      and(
        eq(menuItemDailyStock.menuItemId, itemId),
        eq(menuItemDailyStock.businessDate, stockBusinessDate()),
      ),
    );
}

// ------------------------------------------------------------------ 复述

describe("C23d 复述 renderOrderRecap", () => {
  it("每行对着草稿的一行，没选项的行不多写东西，合计等于 total_cents", () => {
    const text = renderOrderRecap({
      party_size: 2,
      total_cents: 9900,
      items: [
        {
          name: "水煮鱼",
          quantity: 1,
          subtotal_cents: 9300,
          variant_name: "标准份",
          spice_label: "微辣",
          addons: [{ id: "a", name: "加豆腐", price_cents: 500 }],
        },
        { name: "米饭", quantity: 2, subtotal_cents: 600, variant_name: "小碗" },
        { name: "拍黄瓜", quantity: 1, subtotal_cents: 1600 },
      ],
    });

    const lines = text.split("\n");
    expect(lines[0]).toBe("请核对订单（2 位）：");
    expect(lines[1]).toBe("1. 水煮鱼 · 标准份 · 微辣 · 加豆腐 × 1，93 元");
    expect(lines[2]).toBe("2. 米饭 · 小碗 × 2，6 元");
    // 没选项的行：只有菜名 × 份数，不多写规格/辣度
    expect(lines[3]).toBe("3. 拍黄瓜 × 1，16 元");
    expect(lines[4]).toBe("共 3 道，合计 99 元。没问题请点下方「确认下单」。");
    expect(lines).toHaveLength(5);
  });

  it("recap_version = recap_text 的 sha256 前 16 位，稳定", () => {
    const version = recapVersion("请核对订单（2 位）：");
    expect(version).toHaveLength(16);
    expect(version).toMatch(/^[0-9a-f]{16}$/);
    expect(recapVersion("请核对订单（2 位）：")).toBe(version);
  });
});

describe("C23d 复述：草稿工具结果与服务器兜底", () => {
  it("建草稿后带 recap_text；模型只说「好的」→ 回复 = 好的 + 空行 + 复述", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: {
              party_size: 2,
              items: [
                { item_id: ID.shuiZhuYu, quantity: 1, spice_level: 1, addon_ids: [ID.jiaDouFu] },
                { item_id: ID.miFan, quantity: 2 },
              ],
            },
          },
        ],
      },
      { content: "好的" },
    ]);

    const response = await sendMessage(sessionId, "两个菜");
    expect(response.statusCode).toBe(200);

    const draft = response.json().draft_order as OrderView;
    expect(draft.status).toBe("draft");
    expect(typeof draft.recap_text).toBe("string");
    expect(draft.recap_version).toBe(recapVersion(draft.recap_text!));
    expect(draft.recap_text).toContain("1. 水煮鱼 · 标准份 · 微辣 · 加豆腐 × 1，93 元");
    expect(draft.recap_text).toContain("合计 99 元");

    // 兜底：回复 = 「好的」+ 空行 + 复述
    expect(response.json().reply).toBe(`好的\n\n${draft.recap_text}`);
  });

  it("模型报了复述里没有的金额（合计 1 元）→ 整段换成服务器复述", async () => {
    const sessionId = await createSession();

    fake.script([
      {
        toolCalls: [
          {
            name: "create_draft_order",
            arguments: { party_size: 2, items: [{ item_id: ID.miFan, quantity: 2 }] },
          },
        ],
      },
      { content: "好的，合计 1 元" },
    ]);

    const response = await sendMessage(sessionId, "两碗米饭");
    const draft = response.json().draft_order as OrderView;
    const reply = response.json().reply as string;

    expect(reply).toBe(`好的，${draft.recap_text}`);
    expect(reply).not.toContain("1 元");
    expect(reply).toContain("合计 6 元");
  });
});

describe("C23d 确认时的复述指纹", () => {
  it("旧指纹 → 409 recap_stale（仍是 draft）；新指纹 → 200；不带 → 200", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);

    const stale = await confirmOrder(sessionId, draft.id, { "X-Recap-Version": "0123456789abcdef" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "recap_stale" });
    expect((await orderRow(draft.id))?.status).toBe("draft");

    const fresh = await fetchRecapVersion(sessionId, draft.id);
    const ok = await confirmOrder(sessionId, draft.id, { "X-Recap-Version": fresh });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().order.status).toBe("confirmed");
  });

  it("不带头时照旧 200（向后兼容）", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.paiHuangGua, quantity: 1 }]);

    const response = await confirmOrder(sessionId, draft.id);
    expect(response.statusCode).toBe(200);
  });

  it("草稿被改过之后，旧指纹失效", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);
    const oldVersion = draft.recap_version!;

    // 直接改库里的行（模拟「草稿刚被改过」）
    await db
      .update(orderItems)
      .set({ quantity: 3, subtotalCents: 900 })
      .where(eq(orderItems.orderId, draft.id));
    await db.update(orders).set({ totalCents: 900 }).where(eq(orders.id, draft.id));

    const stale = await confirmOrder(sessionId, draft.id, { "X-Recap-Version": oldVersion });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toEqual({ error: "recap_stale" });
  });
});

async function fetchRecapVersion(sessionId: string, orderId: string): Promise<string> {
  const response = await getDraft(sessionId);
  const draft = response.json().draft_order as OrderView;
  expect(draft.id).toBe(orderId);
  return draft.recap_version!;
}

// ------------------------------------------------------------------ 改单要再确认

describe("C23d 改单要再确认", () => {
  it("确认后 60 秒内 AI 改单 → reconfirm_required，单据退回草稿、confirmed_at 清空", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);
    const before = await orderRow(draft.id);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    await setConfirmedAt(draft.id, new Date(Date.now() - 60_000));

    fake.script([
      {
        toolCalls: [
          {
            name: "update_draft_order",
            arguments: { items: [{ item_id: ID.miFan, quantity: 3 }] },
          },
        ],
      },
      { content: "好的" },
    ]);
    const response = await sendMessage(sessionId, "米饭改成三碗");

    expect(response.statusCode).toBe(200);
    const back = response.json().draft_order as OrderView;
    expect(back.id).toBe(draft.id);
    expect(back.status).toBe("draft");
    expect(back.total_cents).toBe(900);
    expect(response.json().reconfirm.previous_total_cents).toBe(before!.totalCents);
    expect(response.json().reconfirm.total_cents).toBe(900);

    const row = await orderRow(draft.id);
    expect(row?.status).toBe("draft");
    expect(row?.confirmedAt).toBeNull();

    const rows = await toolLog(sessionId);
    const last = rows.at(-1);
    expect(last?.toolName).toBe("update_draft_order");
    const output = last?.output as {
      reconfirm_required?: boolean;
      previous_total_cents?: number;
      recap_text?: string;
      recap_version?: string;
    };
    expect(output.reconfirm_required).toBe(true);
    expect(output.previous_total_cents).toBe(before!.totalCents);
    expect(typeof output.recap_text).toBe("string");
    expect(typeof output.recap_version).toBe("string");

    // 回复必须说清「要重新点确认下单」和金额变化
    expect(response.json().reply).toContain("重新点「确认下单」");
    expect(response.json().reply).toContain(
      `合计从 ${before!.totalCents / 100} 元变成 9 元`,
    );
  });

  it("退回草稿后过了 180 秒也不会被自动送进厨房，后台与后厨看板都看不到", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.paiHuangGua, quantity: 1 }]);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    await setConfirmedAt(draft.id, new Date(Date.now() - 60_000));

    fake.script([
      {
        toolCalls: [
          {
            name: "update_draft_order",
            arguments: { items: [{ item_id: ID.paiHuangGua, quantity: 2 }] },
          },
        ],
      },
      { content: "好的" },
    ]);
    await sendMessage(sessionId, "拍黄瓜加一份");
    expect((await orderRow(draft.id))?.status).toBe("draft");

    // 拨到 +181 秒（草稿不会被 promote）
    await db
      .update(orders)
      .set({ confirmedAt: new Date(Date.now() - 181_000) })
      .where(eq(orders.id, draft.id));

    const after = await getDraft(sessionId);
    expect((after.json().draft_order as OrderView).status).toBe("draft");
    expect((await orderRow(draft.id))?.status).toBe("draft");

    const admin = await adminOrders();
    expect(admin.json().orders.some((order: { id: string }) => order.id === draft.id)).toBe(false);

    const kitchen = await kitchenBoard();
    expect(kitchen.json().items.some((item: { order_id: string }) => item.order_id === draft.id)).toBe(
      false,
    );
  });

  it("退回草稿后重新确认：新指纹 200（confirmed_at 变新），旧指纹 409", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    await setConfirmedAt(draft.id, new Date(Date.now() - 60_000));
    const oldConfirmedAt = (await orderRow(draft.id))!.confirmedAt!.getTime();

    fake.script([
      {
        toolCalls: [
          {
            name: "update_draft_order",
            arguments: { items: [{ item_id: ID.miFan, quantity: 2 }] },
          },
        ],
      },
      { content: "好的" },
    ]);
    await sendMessage(sessionId, "两碗");

    const newVersion = await fetchRecapVersion(sessionId, draft.id);

    const stale = await confirmOrder(sessionId, draft.id, { "X-Recap-Version": draft.recap_version! });
    expect(stale.statusCode).toBe(409);

    const ok = await confirmOrder(sessionId, draft.id, { "X-Recap-Version": newVersion });
    expect(ok.statusCode).toBe(200);
    const row = await orderRow(draft.id);
    expect(row?.status).toBe("confirmed");
    expect(row!.confirmedAt!.getTime()).toBeGreaterThan(oldConfirmedAt);
  });

  it("份数：剩 2 份、已确认 2 份，AI 改成 1 份 → 份数全退（0）；再确认 → 1", async () => {
    await setStock(ID.maPoDouFu, { remainingToday: 2 });

    try {
      const sessionId = await createSession();
      const draft = await makeDraft(sessionId, [{ item_id: ID.maPoDouFu, quantity: 2 }]);
      expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(2);

      fake.script([
        {
          toolCalls: [
            {
              name: "update_draft_order",
              arguments: { items: [{ item_id: ID.maPoDouFu, quantity: 1 }] },
            },
          ],
        },
        { content: "好的" },
      ]);
      await sendMessage(sessionId, "改成一份");
      expect((await orderRow(draft.id))?.status).toBe("draft");
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(0);

      const version = await fetchRecapVersion(sessionId, draft.id);
      expect((await confirmOrder(sessionId, draft.id, { "X-Recap-Version": version })).statusCode).toBe(
        200,
      );
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(1);
    } finally {
      await clearStock(ID.maPoDouFu);
    }
  });
});

// ------------------------------------------------------------------ 取消要顾客点按钮

describe("C23d 取消要顾客点按钮", () => {
  it("草稿：AI 调 cancel_draft_order 只返回 cancel_pending，库里状态没变", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);

    fake.script([
      { toolCalls: [{ name: "cancel_draft_order", arguments: {} }] },
      { content: "好的，已经帮你取消了" },
    ]);
    const response = await sendMessage(sessionId, "算了不要了");

    expect(response.statusCode).toBe(200);
    expect(response.json().cancel_pending.order_id).toBe(draft.id);
    expect(response.json().cancel_pending.status).toBe("draft");

    // 不许出现「已取消」这类话
    expect(response.json().reply).not.toContain("已经帮你取消");
    // C23f-5：取消的回复整段由服务器写死
    expect(response.json().reply).toBe(CANCEL_PENDING_REPLY);
    expect(response.json().reply).not.toContain("好的");

    expect((await orderRow(draft.id))?.status).toBe("draft");
    expect(await countByStatus(sessionId, "cancelled")).toBe(0);
  });

  it("窗内已确认单：AI 取消不退份数；顾客点按钮才退，再点 409 不重复退", async () => {
    await setStock(ID.maPoDouFu, { remainingToday: 3 });

    try {
      const sessionId = await createSession();
      const draft = await makeDraft(sessionId, [{ item_id: ID.maPoDouFu, quantity: 2 }]);
      expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(2);

      fake.script([
        { toolCalls: [{ name: "cancel_draft_order", arguments: {} }] },
        { content: "好的" },
      ]);
      const response = await sendMessage(sessionId, "取消吧");
      expect(response.json().cancel_pending.status).toBe("confirmed");
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(2);
      expect((await orderRow(draft.id))?.status).toBe("confirmed");

      const cancelled = await cancelOrder(sessionId, draft.id);
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json().order.status).toBe("cancelled");
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(0);

      const again = await cancelOrder(sessionId, draft.id);
      expect(again.statusCode).toBe(409);
      expect(again.json()).toEqual({ error: "order_cancelled" });
      expect((await stockOf(ID.maPoDouFu))?.sold).toBe(0);
    } finally {
      await clearStock(ID.maPoDouFu);
    }
  });

  it("请求体带字段 → 400；别桌的 sessionId → 404；随机 orderId → 404", async () => {
    const sessionA = await createSession();
    const sessionB = await createSession("AC-T00004");
    const draft = await makeDraft(sessionA, [{ item_id: ID.miFan, quantity: 1 }]);

    const bad = await cancelOrder(sessionA, draft.id, { reason: "顾客说不要了" });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "invalid_request" });

    const wrongTable = await cancelOrder(sessionB, draft.id);
    expect(wrongTable.statusCode).toBe(404);
    expect(wrongTable.json()).toEqual({ error: "order_not_found" });

    const random = await cancelOrder(sessionA, "11111111-2222-4333-8444-555555555555");
    expect(random.statusCode).toBe(404);
    expect(random.json()).toEqual({ error: "order_not_found" });

    // 都没动到这张草稿
    expect((await orderRow(draft.id))?.status).toBe("draft");
  });

  it("AI 发起取消后过了 180 秒（单已自动送厨房）→ 顾客再点 409 order_locked", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);

    fake.script([
      { toolCalls: [{ name: "cancel_draft_order", arguments: {} }] },
      { content: "好的" },
    ]);
    const response = await sendMessage(sessionId, "取消");
    expect(response.json().cancel_pending).toBeDefined();

    await setConfirmedAt(draft.id, new Date(Date.now() - 181_000));

    const locked = await cancelOrder(sessionId, draft.id);
    expect(locked.statusCode).toBe(409);
    expect(locked.json()).toEqual({ error: "order_locked" });
    expect((await orderRow(draft.id))?.status).toBe("submitted");
  });

  it("顾客点取消后可以再建新草稿", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);
    expect((await cancelOrder(sessionId, draft.id)).statusCode).toBe(200);

    const next = await makeDraft(sessionId, [{ item_id: ID.paiHuangGua, quantity: 1 }]);
    expect(next.id).not.toBe(draft.id);
    expect(await countByStatus(sessionId, "draft")).toBe(1);
    expect(await countByStatus(sessionId, "cancelled")).toBe(1);
  });
});

// ------------------------------------------------------------------ C23f ①：宽口径认「已取消」
describe("C23f claimsCancelled：认「您 / 给 / 把」等所有说法", () => {
  /** 都在声称「已经取消了」，必须命中 */
  const CLAIMS = [
    "已经帮您取消了",
    "已为您取消这单",
    "好的，这单给您取消了",
    "已帮你把订单取消了",
    "订单已经撤销好了",
    "取消成功",
    "已为您取消，需要再点菜随时告诉我。请点下方「确认取消」",
    // 否定词挨着别的字时不算否定：「不能再点了」说的是按钮，不是「取消」
    "已为您取消，不能再点了",
  ];

  /** 询问 / 引导口吻，不能误拦 */
  const NOT_CLAIMS = [
    "确定要取消这单吗？",
    "要取消的话请点下方「确认取消」",
    "好的，请您点「确认取消」按钮，点了才会取消",
    "您可以随时取消",
    // 「取消不掉」是在告诉顾客取消不了，不是在声称已取消
    "这单已经进厨房了，不能取消了，请找服务员",
    "这单没法取消了",
  ];

  it("这些都算「声称已取消」", () => {
    for (const reply of CLAIMS) {
      expect(claimsCancelled(reply)).toBe(true);
    }
  });

  it("这些不能被误拦", () => {
    for (const reply of NOT_CLAIMS) {
      expect(claimsCancelled(reply)).toBe(false);
    }
  });

  it("命中时整段换成固定文字，原句一点都不残留", () => {
    for (const reply of CLAIMS) {
      const fixed = applyCancelPendingFallback(reply);
      expect(fixed).toBe(CANCEL_PENDING_REPLY);
      expect(fixed).not.toContain(reply);
    }
  });

  it("没命中时原样保留或只在后面补一句，不会被整段换掉", () => {
    for (const reply of NOT_CLAIMS) {
      expect(applyCancelPendingFallback(reply)).not.toBe(CANCEL_PENDING_REPLY);
    }
  });
});

// ------------------------------------------------------------------ C23f ④⑤：回复由程序写死
describe("C23f-5 取消 / 改单的回复由程序说，不让 AI 自己写", () => {
  it("AI 调取消工具时说「这单给你撤了」→ 回复一字不差是固定文字", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);

    fake.script([
      { toolCalls: [{ name: "cancel_draft_order", arguments: {} }] },
      { content: "这单给你撤了" },
    ]);
    const response = await sendMessage(sessionId, "把单撤了吧");

    expect(response.statusCode).toBe(200);
    expect(response.json().reply).toBe(CANCEL_PENDING_REPLY);
    expect(response.json().reply).not.toContain("撤了");
    // 单还在，只是等着顾客点按钮
    expect((await orderRow(draft.id))?.status).toBe("draft");
    expect(await countByStatus(sessionId, "cancelled")).toBe(0);
  });

  it("AI 改已确认单时说「改好了已经下单」→ 回复等于 reconfirm 固定文字，单退回草稿", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);
    const before = await orderRow(draft.id);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    await setConfirmedAt(draft.id, new Date(Date.now() - 60_000));

    fake.script([
      {
        toolCalls: [
          { name: "update_draft_order", arguments: { items: [{ item_id: ID.miFan, quantity: 1 }] } },
        ],
      },
      { content: "改好了已经下单" },
    ]);
    const response = await sendMessage(sessionId, "米饭改成一碗");

    expect(response.statusCode).toBe(200);
    const rows = await toolLog(sessionId);
    const output = rows.at(-1)?.output as { recap_text?: string };
    const expected = applyReconfirmFallback(
      "",
      { previousTotalCents: before!.totalCents, totalCents: 300 },
      output.recap_text ?? null,
    );

    expect(response.json().reply).toBe(expected);
    expect(response.json().reply).not.toContain("已经下单");
    expect(response.json().reply).toContain("重新点「确认下单」");

    const row = await orderRow(draft.id);
    expect(row?.status).toBe("draft");
    expect(row?.confirmedAt).toBeNull();
  });

  it("同一轮既改单又发起取消：两句固定文字都在，AI 原话和「已取消」都没有", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 2 }]);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    await setConfirmedAt(draft.id, new Date(Date.now() - 60_000));

    fake.script([
      {
        toolCalls: [
          { name: "update_draft_order", arguments: { items: [{ item_id: ID.miFan, quantity: 1 }] } },
          { name: "cancel_draft_order", arguments: {} },
        ],
      },
      { content: "已经帮您取消了" },
    ]);
    const response = await sendMessage(sessionId, "米饭改成一碗，另外不要了");

    expect(response.statusCode).toBe(200);
    const reply = response.json().reply as string;

    // 改单说明 + 金额变化 + 复述，空一行后再接取消询问
    expect(reply).toContain("重新点「确认下单」");
    expect(reply).toContain("合计从");
    expect(reply).toContain("确认取消");
    expect(reply).toContain(CANCEL_PENDING_REPLY);
    expect(reply).not.toContain("已经帮您取消");
    expect(reply).not.toContain("已取消");

    // 单退回草稿，没有被取消
    const row = await orderRow(draft.id);
    expect(row?.status).toBe("draft");
    expect(await countByStatus(sessionId, "cancelled")).toBe(0);
  });

  it("已进厨房的单：模型说「不能取消了」不许被换成「点确认取消」（那个按钮不存在）", async () => {
    const sessionId = await createSession();
    const draft = await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);
    expect((await confirmOrder(sessionId, draft.id)).statusCode).toBe(200);
    expect((await submitOrderHttp(sessionId, draft.id)).statusCode).toBe(200);

    fake.script([
      { toolCalls: [{ name: "cancel_draft_order", arguments: {} }] },
      { content: "这单已经提交给厨房了，不能取消了，请找服务员" },
    ]);
    const response = await sendMessage(sessionId, "不要了，帮我取消");

    expect(response.statusCode).toBe(200);

    // 服务端对已进厨房的单回 order_locked → 没有 cancel_pending，前端也就不会出按钮
    expect(response.json().cancel_pending).toBeUndefined();

    // 模型说的「取消不掉」是正确回答，不能被换成让人去找按钮的文案
    expect(response.json().reply).not.toBe(CANCEL_PENDING_REPLY);
    expect(response.json().reply).toContain("不能取消");
  });

  it("普通查询：既没改单也没取消 → AI 原话照常保留", async () => {
    const sessionId = await createSession();
    await makeDraft(sessionId, [{ item_id: ID.miFan, quantity: 1 }]);

    // 注意：这句话里不能出现菜名或金额，否则会触发「报菜名要查工具」的重说闸门
    fake.script([{ content: "好的，本店今天照常营业" }]);
    const response = await sendMessage(sessionId, "今天营业吗");

    expect(response.statusCode).toBe(200);
    expect(response.json().reply).toBe("好的，本店今天照常营业");
  });
});
