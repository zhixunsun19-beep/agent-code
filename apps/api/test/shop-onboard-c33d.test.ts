/**
 * C33d：保存即自动建 Agent；上架才可被商场发现；下架 / 未上架一律当不存在。
 */
import { agents } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { CLOTHING_AGENT_ID, MALL_AGENT_ID, makeC33Env } from "./c33-helpers";

const env = makeC33Env("c33d");
afterAll(() => env.cleanup());

const NAME = "青柠茶饮店";

async function search(token: string, payload: Record<string, unknown>) {
  const res = await env.app.inject({
    method: "POST",
    url: `/api/agents/${MALL_AGENT_ID}/skills/search_merchants`,
    headers: { authorization: `Bearer ${token}` },
    payload,
  });
  expect(res.statusCode).toBe(200);
  return (res.json() as { merchants: Array<{ id: string; name: string }> }).merchants;
}

describe("C33d：自动生成 Agent + 上架下架", () => {
  it("保存时自动建 venue/generic Agent，挂商场、带楼层，默认未上架", async () => {
    const id = await env.createShop({ name: NAME }, false);
    const [row] = await env.db.select().from(agents).where(eq(agents.id, id));
    expect(row?.kind).toBe("venue");
    expect(row?.businessType).toBe("generic");
    expect(row?.mallId).toBe("a2000000-0000-4000-8000-000000000001");
    expect(row?.floor).toBe(3);
    expect(row?.tags).toContain("茶饮");
  });

  it("未上架：搜不到、点名问不到、Card 404、直接调 skill 404、对比不含它", async () => {
    const id = await env.createShop({ name: "白桃茶饮店" }, false);
    const c = await env.createClient(["search_merchants", "ask", "get_profile", "list_links"]);
    expect((await search(c.token, { keyword: "白桃" })).some((m) => m.id === id)).toBe(false);
    const named = await env.ask(c.token, "问问白桃茶饮店营业到几点");
    expect(named.text).toContain("没找到这家店");
    expect(JSON.stringify(named.body)).not.toContain(id);
    const card = await env.app.inject({ method: "GET", url: `/api/agents/${id}/card` });
    expect(card.statusCode).toBe(404);
    const direct = await env.app.inject({
      method: "POST",
      url: `/api/agents/${id}/skills/get_profile`,
      headers: { authorization: `Bearer ${c.token}` },
      payload: {},
    });
    expect(direct.statusCode).toBe(404);
    const directMsg = await env.app.inject({
      method: "POST",
      url: `/api/agents/${id}/message:send`,
      headers: { authorization: `Bearer ${c.token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "营业到几点" }], contextId: "c33d-direct-01" } },
    });
    expect(directMsg.statusCode).toBe(404);
    const cmp = await env.ask(c.token, "对比一下白桃茶饮店和示例服装");
    expect(JSON.stringify(cmp.body)).not.toContain(id);
    const wk = await env.app.inject({ method: "GET", url: "/.well-known/agent.json" });
    expect(JSON.stringify(wk.json())).not.toContain(id);
    const mallCard = await env.app.inject({ method: "GET", url: `/api/agents/${MALL_AGENT_ID}/card` });
    expect(JSON.stringify(mallCard.json())).not.toContain(id);
  });

  it("上架 → 马上能搜到、能点名问营业时间、能对比；下架 → 马上又问不到", async () => {
    const id = await env.createShop({ name: NAME, opening_hours: "09:30-21:30" }, false);
    const c = await env.createClient(["search_merchants", "ask"]);
    const pub = await env.setPublished(id, true);
    expect(pub.shop.status_label).toBe("已上架");

    expect((await search(c.token, { keyword: "青柠" })).some((m) => m.id === id)).toBe(true);
    const card = await env.app.inject({ method: "GET", url: `/api/agents/${id}/card` });
    expect(card.statusCode).toBe(200);

    const named = await env.ask(c.token, `问问${NAME}营业到几点`);
    expect(named.status).toBe(200);
    expect(named.text).toContain(NAME);
    expect(named.text).toContain("21:30");
    expect(named.body.message.parts[1]?.data?.asked_shops?.map((s) => s.id)).toEqual([id]);

    const cmp = await env.ask(c.token, `对比一下${NAME}和示例服装`);
    const ids = (cmp.body.message.parts[1]?.data?.compare_blocks ?? []).map((b) => b.id);
    expect(ids).toContain(id);
    expect(ids).toContain(CLOTHING_AGENT_ID);

    const unpub = await env.setPublished(id, false);
    expect(unpub.shop.status_label).toBe("已保存，未上架");
    const after = await env.ask(c.token, `问问${NAME}营业到几点`);
    expect(after.text).toContain("没找到这家店");
    expect((await search(c.token, { keyword: "青柠" })).some((m) => m.id === id)).toBe(false);
    const cmp2 = await env.ask(c.token, `对比一下${NAME}和示例服装`);
    expect(JSON.stringify(cmp2.body)).not.toContain(id);
  });

  it("已上架的店改资料马上生效（不用重新上架）", async () => {
    const id = await env.createShop({ name: "橙光茶饮店" }, true);
    const c = await env.createClient(["ask"]);
    const patch = await env.app.inject({
      method: "PATCH",
      url: `/api/admin/mall/shop-onboard/${id}`,
      headers: env.admin,
      payload: { opening_hours: "11:00-23:00" },
    });
    expect(patch.statusCode).toBe(200);
    expect((patch.json() as { shop: { is_published: boolean } }).shop.is_published).toBe(true);
    const r = await env.ask(c.token, "问问橙光茶饮店营业到几点");
    expect(r.text).toContain("23:00");
  });

  it("上架 / 下架要口令；不存在的店 404", async () => {
    const res = await env.app.inject({
      method: "POST",
      url: `/api/admin/mall/generic-merchants/${CLOTHING_AGENT_ID}/unpublish`,
    });
    expect(res.statusCode).toBe(401);
    const missing = await env.app.inject({
      method: "POST",
      url: "/api/admin/mall/generic-merchants/00000000-0000-4000-8000-000000000000/publish",
      headers: env.admin,
    });
    expect(missing.statusCode).toBe(404);
  });

  it("点名问不存在的店也是没找到这家店；点名已有的首饰店不受影响", async () => {
    const c = await env.createClient(["ask"]);
    expect((await env.ask(c.token, "问问不存在奶茶店几点关门")).text).toContain("没找到这家店");
    expect((await env.ask(c.token, "问问首饰店几点关门")).text).not.toContain("没找到这家店");
  });
});
