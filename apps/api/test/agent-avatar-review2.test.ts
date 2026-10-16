/**
 * 审查修复 2/6：loadMerchant 只查目标一行；头合法正文乱码的 Logo 不崩。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb } from "@agent-code/db";
import { eq, inArray } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";

config({ path: path.join(path.resolve(process.cwd(), "../.."), ".env") });
const db = createDb(process.env.DATABASE_URL!);
const T = "test-admin-token-review2";
const app = buildApp({ logger: false, db, chatModel: createFakeChatModel(), adminToken: T });
const auth = { authorization: `Bearer ${T}` };
const IDS = [
  "c0000000-0000-4000-8000-000000000098",
  "c0000000-0000-4000-8000-000000000099",
  "c1000000-0000-4000-8000-000000000099",
];

const png = (tail: number) =>
  "data:image/png;base64," +
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, tail)]).toString("base64");

afterAll(async () => {
  await db.update(agents).set({ avatarUrl: null }).where(inArray(agents.id, IDS));
  await db.$client.end();
  await app.close();
});

const logoOf = async (id: string) => (await db.select({ u: agents.avatarUrl }).from(agents).where(eq(agents.id, id)))[0]?.u;

describe("按 id 只改一行", () => {
  it("3 家都带 Logo：传 / 删其中一家，只改目标店，其他店 Logo 不变", async () => {
    for (const [i, id] of IDS.entries()) {
      const res = await app.inject({ method: "PUT", url: `/api/admin/mall/merchants/${id}/avatar`, headers: auth, payload: { avatar_url: png(i + 1) } });
      expect(res.statusCode).toBe(200);
    }
    const target = IDS[1]!;
    const put = await app.inject({ method: "PUT", url: `/api/admin/mall/merchants/${target}/avatar`, headers: auth, payload: { avatar_url: png(77) } });
    const merchant = (put.json() as { merchant: { agent_id: string; avatar_url: string } }).merchant;
    expect(merchant.agent_id).toBe(target);
    expect(merchant.avatar_url).toBe(png(77));
    expect(await logoOf(IDS[0]!)).toBe(png(1));
    expect(await logoOf(IDS[2]!)).toBe(png(3));

    const del = await app.inject({ method: "DELETE", url: `/api/admin/mall/merchants/${target}/avatar`, headers: auth });
    expect((del.json() as { merchant: { agent_id: string; avatar_url: unknown } }).merchant).toMatchObject({ agent_id: target, avatar_url: null });
    expect(await logoOf(IDS[0]!)).toBe(png(1));
    expect(await logoOf(IDS[2]!)).toBe(png(3));
    const list = (await app.inject({ method: "GET", url: "/api/admin/mall/merchants", headers: auth })).json() as { merchants: Array<{ agent_id: string; avatar_url: string | null }> };
    expect(list.merchants.find((m) => m.agent_id === IDS[0])?.avatar_url).toBe(png(1));
    expect(list.merchants.find((m) => m.agent_id === target)?.avatar_url).toBeNull();
  });
});

describe("头合法、正文乱码", () => {
  it("后端只验开头：能存、列表 / 删除都不崩", async () => {
    const garbage =
      "data:image/png;base64," +
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("这不是 PNG 的正文 \u0000\u0001\u0002 <script>")]).toString("base64");
    const id = IDS[0]!;
    const put = await app.inject({ method: "PUT", url: `/api/admin/mall/merchants/${id}/avatar`, headers: auth, payload: { avatar_url: garbage } });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/admin/mall/merchants", headers: auth })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/api/admin/mall/merchants/${id}/avatar`, headers: auth })).statusCode).toBe(200);
  });
});
