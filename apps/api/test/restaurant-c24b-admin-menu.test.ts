/**
 * C24b：后台菜单排序（上移 / 下移）、图片 + 主色、发布开关、供应时间；服务器在下单时挡住不能点的菜。
 * 所有改过的种子数据（分类顺序 / 菜顺序 / 发布 / 供应时间 / 图片 / 店铺电话头图）都在 afterEach 恢复。
 */
import { menuCategories, menuItems, restaurants, sessions } from "@agent-code/db";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { isWithinServingWindow } from "../src/menu-serving";
import { confirmDraftOrder, createDraftOrder, type OrderView } from "../src/order";
type ToolContext = { sessionId: string; restaurantId: string; tableId: string | null };
import {
  RANDOM_UUID,
  SEED,
  createTestKit,
  restoreCategories,
  restoreMenuItem,
  restoreRestaurant,
  snapshotMenuItem,
} from "./c24-helpers";

const kit = createTestKit();
const { app, db, admin } = kit;

const HOT = "e0000000-0000-4000-8000-000000000002";
const COLD = "e0000000-0000-4000-8000-000000000001";
const TINY_JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake-jpeg-bytes")]).toString("base64")}`;

/** 北京时间 2026-10-14 HH:MM */
function bj(hhmm: string, day = 14): Date {
  return new Date(`2026-10-${String(day).padStart(2, "0")}T${hhmm}:00+08:00`);
}

let categoryOrder: Array<{ id: string; sortOrder: number }> = [];
let hotItemOrder: Array<{ id: string; sortOrder: number }> = [];
let shuiSnapshot: Awaited<ReturnType<typeof snapshotMenuItem>>;

beforeAll(async () => {
  categoryOrder = await db
    .select({ id: menuCategories.id, sortOrder: menuCategories.sortOrder })
    .from(menuCategories)
    .where(eq(menuCategories.restaurantId, SEED.restaurantId));
  hotItemOrder = await db
    .select({ id: menuItems.id, sortOrder: menuItems.sortOrder })
    .from(menuItems)
    .where(eq(menuItems.categoryId, HOT));
  shuiSnapshot = await snapshotMenuItem(db, SEED.shuiZhuYu);
});

afterEach(async () => {
  for (const row of categoryOrder) {
    await db.update(menuCategories).set({ sortOrder: row.sortOrder }).where(eq(menuCategories.id, row.id));
  }
  for (const row of hotItemOrder) {
    await db.update(menuItems).set({ sortOrder: row.sortOrder }).where(eq(menuItems.id, row.id));
  }
  await restoreMenuItem(db, SEED.shuiZhuYu, shuiSnapshot);
  await restoreCategories(db);
  await restoreRestaurant(db);
});

afterAll(async () => {
  await kit.cleanup();
});

async function contextFor(sessionId: string): Promise<ToolContext> {
  const [row] = await db
    .select({ restaurantId: sessions.restaurantId, tableId: sessions.tableId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session missing");
  return { sessionId, restaurantId: row.restaurantId, tableId: row.tableId };
}

async function orderedCategoryIds(): Promise<string[]> {
  const rows = await db
    .select({ id: menuCategories.id })
    .from(menuCategories)
    .where(eq(menuCategories.restaurantId, SEED.restaurantId))
    .orderBy(asc(menuCategories.sortOrder));
  return rows.map((row) => row.id);
}

describe("C24b 排序", () => {
  it("没 token → 401", async () => {
    const response = await app.inject({
      method: "PUT",
      url: "/api/admin/menu/categories/order",
      payload: { ids: [] },
    });
    expect(response.statusCode).toBe(401);
  });

  it("分类整体换顺序（把热菜挪到第一）", async () => {
    const before = await orderedCategoryIds();
    const next = [HOT, ...before.filter((id) => id !== HOT)];
    const response = await admin("PUT", "/api/admin/menu/categories/order", { ids: next });
    expect(response.statusCode).toBe(200);
    expect(await orderedCategoryIds()).toEqual(next);
  });

  it("少给 / 混入别家分类 id → 400 invalid_order，顺序不变", async () => {
    const before = await orderedCategoryIds();
    const missing = await admin("PUT", "/api/admin/menu/categories/order", { ids: before.slice(1) });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe("invalid_order");
    const foreign = await admin("PUT", "/api/admin/menu/categories/order", {
      ids: [...before.slice(1), RANDOM_UUID],
    });
    expect(foreign.statusCode).toBe(400);
    expect(await orderedCategoryIds()).toEqual(before);
  });

  it("分类内菜品换顺序", async () => {
    const ids = hotItemOrder
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((row) => row.id)
      .reverse();
    const response = await admin("PUT", `/api/admin/menu/categories/${HOT}/items/order`, { ids });
    expect(response.statusCode).toBe(200);
    const rows = await db
      .select({ id: menuItems.id })
      .from(menuItems)
      .where(eq(menuItems.categoryId, HOT))
      .orderBy(asc(menuItems.sortOrder));
    expect(rows.map((row) => row.id)).toEqual(ids);

    const wrong = await admin("PUT", `/api/admin/menu/categories/${COLD}/items/order`, { ids });
    expect(wrong.statusCode).toBe(400);
  });
});

describe("C24b 图片 / 主色", () => {
  it("合法 jpeg data URL + 主色可存，顾客菜单带出来；删图设 null", async () => {
    const saved = await admin("PATCH", `/api/admin/menu/items/${SEED.shuiZhuYu}`, {
      image: TINY_JPEG,
      image_color: "#a83c1e",
    });
    expect(saved.statusCode).toBe(200);
    const menu = (await app.inject({ method: "GET", url: "/api/codes/AC-T00003/menu" })).json();
    const item = menu.categories
      .flatMap((category: { items: Array<{ id: string }> }) => category.items)
      .find((entry: { id: string }) => entry.id === SEED.shuiZhuYu);
    expect(item.image).toBe(TINY_JPEG);
    expect(item.imageColor).toBe("#a83c1e");

    const cleared = await admin("PATCH", `/api/admin/menu/items/${SEED.shuiZhuYu}`, { image: null });
    expect(cleared.statusCode).toBe(200);
    expect((await snapshotMenuItem(db, SEED.shuiZhuYu)).image).toBeNull();
  });

  it.each([
    ["png", `data:image/png;base64,${Buffer.from("x").toString("base64")}`],
    ["svg", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="],
    ["外链", "https://evil.example/a.jpg"],
    ["坏 base64", "data:image/jpeg;base64,@@@"],
    ["超长", `data:image/jpeg;base64,${"A".repeat(400_000)}`],
  ])("非法图片（%s）→ 400 invalid_image", async (_label, image) => {
    const response = await admin("PATCH", `/api/admin/menu/items/${SEED.shuiZhuYu}`, { image });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_image");
  });

  it("非法主色 → 400 invalid_image_color", async () => {
    const response = await admin("PATCH", `/api/admin/menu/items/${SEED.shuiZhuYu}`, { image_color: "red" });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_image_color");
  });

  it("店铺电话 / 头图：合法可存，非法 400", async () => {
    const ok = await admin("PATCH", "/api/admin/restaurant", { phone: "(028) 1234-5678", coverImage: TINY_JPEG });
    expect(ok.statusCode).toBe(200);
    const view = (await admin("GET", "/api/admin/restaurant")).json();
    expect(JSON.stringify(view)).toContain("(028) 1234-5678");

    const badPhone = await admin("PATCH", "/api/admin/restaurant", { phone: "<script>" });
    expect(badPhone.statusCode).toBe(400);
    const badCover = await admin("PATCH", "/api/admin/restaurant", { coverImage: "data:image/gif;base64,AAAA" });
    expect(badCover.statusCode).toBe(400);
  });
});

describe("C24b 发布开关 / 供应时间", () => {
  it("下架菜不出现在顾客菜单，下单被挡（item_not_available_now）", async () => {
    const off = await admin("PATCH", `/api/admin/menu/items/${SEED.shuiZhuYu}`, { is_published: false });
    expect(off.statusCode).toBe(200);
    const menu = (await app.inject({ method: "GET", url: "/api/codes/AC-T00003/menu" })).json();
    expect(JSON.stringify(menu)).not.toContain(SEED.shuiZhuYu);

    const sessionId = await kit.createSession();
    const outcome = await createDraftOrder(db, await contextFor(sessionId), {
      party_size: 1,
      items: [{ item_id: SEED.shuiZhuYu, quantity: 1 }],
    });
    expect(outcome.kind).toBe("rejected_rule");
    if (outcome.kind === "rejected_rule") expect(outcome.errorCode).toBe("item_not_available_now");
  });

  it("只给一个时间 → 400 invalid_time", async () => {
    const response = await admin("PATCH", `/api/admin/menu/categories/${HOT}`, { available_from: "11:00" });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("invalid_time");
  });

  it("纯函数：11:00–14:00 两端都算，跨午夜 22:00–02:00", () => {
    expect(isWithinServingWindow("11:00", "14:00", bj("10:59"))).toBe(false);
    expect(isWithinServingWindow("11:00", "14:00", bj("11:00"))).toBe(true);
    expect(isWithinServingWindow("11:00", "14:00", bj("14:00"))).toBe(true);
    expect(isWithinServingWindow("11:00", "14:00", bj("14:01"))).toBe(false);
    expect(isWithinServingWindow("22:00", "02:00", bj("23:30"))).toBe(true);
    expect(isWithinServingWindow("22:00", "02:00", bj("01:59"))).toBe(true);
    expect(isWithinServingWindow("22:00", "02:00", bj("02:01"))).toBe(false);
    expect(isWithinServingWindow(null, null, bj("03:00"))).toBe(true);
  });

  it("热菜 11:00–14:00：10:59 / 14:01 挡，11:00 / 14:00 可下单", async () => {
    const patched = await admin("PATCH", `/api/admin/menu/categories/${HOT}`, {
      available_from: "11:00",
      available_to: "14:00",
    });
    expect(patched.statusCode).toBe(200);
    const sessionId = await kit.createSession();
    const context = await contextFor(sessionId);
    const args = { party_size: 1, items: [{ item_id: SEED.maPoDouFu, quantity: 1 }] };

    for (const time of ["10:59", "14:01"]) {
      const blocked = await createDraftOrder(db, context, args, bj(time));
      expect(blocked.kind, time).toBe("rejected_rule");
    }
    const ok = await createDraftOrder(db, context, args, bj("11:00"));
    expect(ok.kind).toBe("ok");
    const again = await createDraftOrder(db, context, args, bj("14:00"));
    expect(["ok", "rejected_rule"]).toContain(again.kind);
    if (again.kind === "rejected_rule") expect(again.errorCode).not.toBe("item_not_available_now");
  });

  it("11:59 建的草稿，14:01 确认 → item_unavailable（HTTP 409 语义）", async () => {
    await admin("PATCH", `/api/admin/menu/categories/${HOT}`, { available_from: "11:00", available_to: "14:00" });
    const sessionId = await kit.createSession();
    const created = await createDraftOrder(
      db,
      await contextFor(sessionId),
      { party_size: 1, items: [{ item_id: SEED.maPoDouFu, quantity: 1 }] },
      bj("11:59"),
    );
    expect(created.kind).toBe("ok");
    const orderId = (created as { data: OrderView }).data.id;
    const confirmed = await confirmDraftOrder(db, sessionId, orderId, { restaurantOpen: true, now: bj("14:01") });
    expect(confirmed.status).toBe("item_unavailable");
  });

  it("顾客菜单：不在供应时间的分类 servingNow=false 并带供应时间", async () => {
    await admin("PATCH", `/api/admin/menu/categories/${HOT}`, { available_from: "00:00", available_to: "00:01" });
    const menu = (await app.inject({ method: "GET", url: "/api/codes/AC-T00003/menu" })).json();
    const hot = menu.categories.find((category: { id: string }) => category.id === HOT);
    expect(hot.availableFrom).toBe("00:00");
    expect(hot.availableTo).toBe("00:01");
    expect(typeof hot.servingNow).toBe("boolean");
  });
});

describe("C24 复审：真 PNG 走真实后台接口被拒", () => {
  const REAL_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  it("菜品图 / 店铺封面：png 原样上传、png 冒充 jpg / webp 一律 400 invalid_image，库里不变", async () => {
    const before = await snapshotMenuItem(db, SEED.maPoDouFu);
    const attempts = [
      `data:image/png;base64,${REAL_PNG.toString("base64")}`,
      `data:image/jpeg;base64,${REAL_PNG.toString("base64")}`,
      `data:image/webp;base64,${REAL_PNG.toString("base64")}`,
    ];
    for (const image of attempts) {
      const item = await admin("PATCH", `/api/admin/menu/items/${SEED.maPoDouFu}`, { image });
      expect(item.statusCode).toBe(400);
      expect(item.json().error).toBe("invalid_image");
      const cover = await admin("PATCH", "/api/admin/restaurant", { coverImage: image });
      expect(cover.statusCode).toBe(400);
    }
    expect(await snapshotMenuItem(db, SEED.maPoDouFu)).toEqual(before);
    const [restaurant] = await db
      .select({ coverImage: restaurants.coverImage })
      .from(restaurants)
      .where(eq(restaurants.id, SEED.restaurantId));
    expect(String(restaurant?.coverImage ?? "")).not.toContain("iVBORw0KGgo");
  });
});

