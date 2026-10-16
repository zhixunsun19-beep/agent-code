/**
 * C26d：店铺 Agent 头像攻击测试（先真打，再断言被拦、数据没变）。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, orders } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAgentActivityTracker } from "../src/agent-activity";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c26d";
const A = "c0000000-0000-4000-8000-000000000098"; // 示例日料
const B = "c0000000-0000-4000-8000-000000000099"; // 示例川菜
const MALL_AGENT = "c2000000-0000-4000-8000-000000000099";
const NOPE = "00000000-0000-4000-8000-0000000000ee";

const PNG =
  "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]).toString("base64");

const db = createDb(databaseUrl);
let rlClock = 0;
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
  agentActivity: createAgentActivityTracker(),
  agentStatusRateLimiter: createRateLimiter({ limit: 3, windowMs: 60_000, now: () => rlClock }),
});
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };
const avatarUrl = (id: string) => `/api/admin/mall/merchants/${id}/avatar`;

async function snapshot(id: string) {
  const [row] = await db
    .select({
      avatarUrl: agents.avatarUrl,
      avatarIcon: agents.avatarIcon,
      category: agents.category,
      mallId: agents.mallId,
    })
    .from(agents)
    .where(eq(agents.id, id));
  return row;
}

beforeEach(async () => {
  await db.update(agents).set({ avatarUrl: null, avatarIcon: null }).where(eq(agents.id, A));
  await db.update(agents).set({ avatarUrl: null, avatarIcon: null }).where(eq(agents.id, B));
});

afterAll(async () => {
  await db.update(agents).set({ avatarUrl: null, avatarIcon: null, category: "餐厅" }).where(eq(agents.id, A));
  await db.update(agents).set({ avatarUrl: null, avatarIcon: null, category: "餐厅" }).where(eq(agents.id, B));
  await db.$client.end();
  await app.close();
});

describe("C26d-1 后台权限", () => {
  it("没带 / 错 token：PATCH / PUT / DELETE 一律 401，库不变", async () => {
    const before = await snapshot(A);
    for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: "Basic abc" }]) {
      const patch = await app.inject({
        method: "PATCH",
        url: `/api/admin/mall/merchants/${A}`,
        headers,
        payload: { category: "影院" },
      });
      const put = await app.inject({ method: "PUT", url: avatarUrl(A), headers, payload: { avatar_url: PNG } });
      const del = await app.inject({ method: "DELETE", url: avatarUrl(A), headers });
      expect([patch.statusCode, put.statusCode, del.statusCode]).toEqual([401, 401, 401]);
    }
    expect(await snapshot(A)).toEqual(before);
  });

  it("改 A 店头像只影响 A 店，B 店不变", async () => {
    const bBefore = await snapshot(B);
    const put = await app.inject({ method: "PUT", url: avatarUrl(A), headers: auth, payload: { avatar_url: PNG } });
    expect(put.statusCode).toBe(200);
    await app.inject({
      method: "PATCH",
      url: `/api/admin/mall/merchants/${A}`,
      headers: auth,
      payload: { avatar_icon: "影院", category: "影院" },
    });
    expect((await snapshot(A))?.avatarUrl).toBe(PNG);
    expect(await snapshot(B)).toEqual(bBefore);
    await app.inject({ method: "DELETE", url: avatarUrl(A), headers: auth });
    expect(await snapshot(B)).toEqual(bBefore);
  });

  it("不存在 / 商场 Agent / 桌位 Agent → 404，且桌位不能设头像", async () => {
    const [table] = await db.select({ id: agents.id }).from(agents).where(eq(agents.kind, "table")).limit(1);
    const tableBefore = await snapshot(table!.id);
    for (const id of [NOPE, MALL_AGENT, table!.id]) {
      const put = await app.inject({ method: "PUT", url: avatarUrl(id), headers: auth, payload: { avatar_url: PNG } });
      expect(put.statusCode).toBe(404);
      const del = await app.inject({ method: "DELETE", url: avatarUrl(id), headers: auth });
      expect(del.statusCode).toBe(404);
      const patch = await app.inject({
        method: "PATCH",
        url: `/api/admin/mall/merchants/${id}`,
        headers: auth,
        payload: { avatar_icon: "商场" },
      });
      expect(patch.statusCode).toBe(404);
    }
    expect(await snapshot(table!.id)).toEqual(tableBefore);
  });
});

describe("C26d-2 Logo 校验", () => {
  const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
  const bad: Array<[string, string]> = [
    ["svg base64", `data:image/svg+xml;base64,${b64("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>")}`],
    ["svg 明文", "data:image/svg+xml;utf8,<svg onload=alert(1)>"],
    ["javascript:", "javascript:alert(1)"],
    ["外链 https", "https://evil.example/a.png"],
    ["外链 http", "http://evil.example/a.png"],
    ["协议相对外链", "//evil.example/a.png"],
    ["声明 png 内容是 html", `data:image/png;base64,${b64("<html><script>alert(1)</script></html>")}`],
    ["声明 png 内容是 svg", `data:image/png;base64,${b64("<svg xmlns='x'></svg>")}`],
    ["声明 jpeg 内容是文本", `data:image/jpeg;base64,${b64("hello world, not an image")}`],
    ["声明 webp 内容是 png", `data:image/webp;base64,${b64(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))}`],
    ["base64 非法", "data:image/png;base64,@@@@"],
    ["gif", `data:image/gif;base64,${b64("GIF89a....")}`],
    ["超大", `data:image/png;base64,${"A".repeat(400_001)}`],
  ];
  for (const [name, value] of bad) {
    it(`拒绝：${name}`, async () => {
      const res = await app.inject({ method: "PUT", url: avatarUrl(A), headers: auth, payload: { avatar_url: value } });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: string }).error).toBe("invalid_image");
      expect((await snapshot(A))?.avatarUrl).toBeNull();
    });
  }

  it("合法 png / jpg / webp 通过", async () => {
    const ok = [
      PNG,
      `data:image/jpeg;base64,${b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]))}`,
      `data:image/webp;base64,${b64(Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 0, 0, 0]), Buffer.from("WEBPVP8 ")]))}`,
    ];
    for (const value of ok) {
      const res = await app.inject({ method: "PUT", url: avatarUrl(A), headers: auth, payload: { avatar_url: value } });
      expect(res.statusCode).toBe(200);
    }
  });
});

describe("C26d-3 路径安全", () => {
  it("Logo 只存数据库文本列：响应和库里都没有文件名 / 路径；多带 filename 字段被拒", async () => {
    const res = await app.inject({ method: "PUT", url: avatarUrl(A), headers: auth, payload: { avatar_url: PNG } });
    expect(res.statusCode).toBe(200);
    const merchant = (res.json() as { merchant: Record<string, unknown> }).merchant;
    const text = JSON.stringify(merchant).replace(PNG, "");
    expect(text).not.toMatch(/filename|file_name|path|\.png|\.\.\//i);
    expect((await snapshot(A))?.avatarUrl).toBe(PNG);

    const extra = await app.inject({
      method: "PUT",
      url: avatarUrl(A),
      headers: auth,
      payload: { avatar_url: PNG, filename: "../../etc/passwd" },
    });
    expect(extra.statusCode).toBe(400);
  });

  it("agentId 里塞 ../ 或奇怪字符无效（400/404），不改任何店", async () => {
    const before = [await snapshot(A), await snapshot(B)];
    for (const id of ["..%2F..%2Fetc%2Fpasswd", "%2e%2e", "a'%3Bdrop", `${A}%00`]) {
      const res = await app.inject({ method: "PUT", url: `/api/admin/mall/merchants/${id}/avatar`, headers: auth, payload: { avatar_url: PNG } });
      expect([400, 404]).toContain(res.statusCode);
    }
    expect([await snapshot(A), await snapshot(B)]).toEqual(before);
  });
});

describe("C26d-4 状态接口", () => {
  const get = (q: string) => app.inject({ method: "GET", url: `/api/agents/status${q}` });

  it("不带凭证可访问；只有 agent_id / state；没有订单 / 顾客 / 电话 / 凭证 / 参数", async () => {
    rlClock += 120_000;
    const ordersBefore = (await db.select({ id: orders.id }).from(orders)).length;
    const res = await get(`?ids=${A},${B}`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { statuses: Array<Record<string, unknown>> };
    expect(Object.keys(body)).toEqual(["statuses"]);
    for (const s of body.statuses) expect(Object.keys(s).sort()).toEqual(["agent_id", "state"]);
    expect(res.body).not.toMatch(/order|customer|phone|token|credential|client|arg|price|name/i);
    expect((await db.select({ id: orders.id }).from(orders)).length).toBe(ordersBefore);
  });

  it("批量超限被拒；限速生效，窗口过后恢复", async () => {
    rlClock += 120_000;
    const ids = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`).join(",");
    expect((await get(`?ids=${ids}`)).statusCode).toBe(400);
    rlClock += 120_000;
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await get(`?ids=${A}`)).statusCode);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    rlClock += 60_001;
    expect((await get(`?ids=${A}`)).statusCode).toBe(200);
  });

  it("非法 / 不存在 / 不在商场里的 id：返回体完全一样，不泄露存在与否", async () => {
    rlClock += 120_000;
    const nope = await get(`?ids=${NOPE}`);
    rlClock += 120_000;
    const garbage = await get(`?ids=not-a-uuid`);
    rlClock += 120_000;
    const mallAgent = await get(`?ids=${MALL_AGENT}`);
    // 把 A 店暂时移出商场：它对外应和「不存在」完全一样
    const original = await snapshot(A);
    await db.update(agents).set({ mallId: null }).where(eq(agents.id, A));
    rlClock += 120_000;
    const outOfMall = await get(`?ids=${A}`);
    await db.update(agents).set({ mallId: original!.mallId }).where(eq(agents.id, A));
    for (const r of [nope, garbage, mallAgent, outOfMall]) {
      expect(r.statusCode).toBe(200);
      expect(r.body).toBe(nope.body);
    }
    expect(nope.json()).toEqual({ statuses: [] });
  });
});
