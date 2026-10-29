/**
 * C33 审后修 3：商场按品类筛选用的是 agents.tags（自助开通时写入 [品类]）+ 品类词表，不看 agents.category（那是头像类别）。
 * 新加的茶饮 / 美妆 / 数码要能按品类找到、按「XX店」点名直达。
 */
import { agents } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { detectCategory } from "../src/mall-memory";
import { makeC33Env } from "./c33-helpers";

const env = makeC33Env("c33cat");
afterAll(() => env.cleanup());

describe("C33：按品类筛选新店", () => {
  it("品类词表认识六类里的新三类", () => {
    expect(detectCategory("有没有茶饮店")).toBe("茶饮");
    expect(detectCategory("想买口红")).toBe("美妆");
    expect(detectCategory("哪里卖耳机")).toBe("数码");
  });

  it("新店 tags 写的是所选品类，头像类别仍是「其他」", async () => {
    const id = await env.createShop({ name: "极光小铺", category: "数码" });
    const [row] = await env.db.select().from(agents).where(eq(agents.id, id));
    expect(row?.tags).toEqual(["数码"]);
    expect(row?.category).toBe("其他");
  });

  it("「有没有数码店」能找到新开的数码店；改品类后按新品类找到", async () => {
    const id = await env.createShop({ name: "星河美妆店", category: "美妆" });
    const c = await env.createClient(["ask"]);
    const r = await env.ask(c.token, "有没有美妆店");
    expect((r.body.message.parts[1]?.data?.merchants ?? []).map((m) => m.id)).toContain(id);
    const patch = await env.app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${id}`,
      headers: env.admin,
      payload: { category: "数码" },
    });
    expect(patch.statusCode).toBe(200);
    const r2 = await env.ask(c.token, "有没有数码店");
    expect((r2.body.message.parts[1]?.data?.merchants ?? []).map((m) => m.id)).toContain(id);
  });

  it("店名里没有品类词时，按品类问也能找到这家", async () => {
    await env.createShop({ name: "霜色小铺", category: "首饰" });
    const c = await env.createClient(["ask"]);
    const r = await env.ask(c.token, "有没有首饰店");
    const names = (r.body.message.parts[1]?.data?.merchants ?? []).map((m) => m.name);
    expect(names).toContain("霜色小铺");
    expect(r.text).not.toContain("没找到这家店");
  });
});
