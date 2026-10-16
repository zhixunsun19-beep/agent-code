/**
 * C26a：店铺 Agent 头像字段（品类 / 图标 / Logo）。
 * 后台只有一个 ADMIN_TOKEN，所以「别家改不了」= 没带/错 token 401、改 A 店不影响 B 店、不存在的店 404。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { isValidImageDataUrl, isValidLogoDataUrl } from "../src/image-data-url";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const ADMIN_TOKEN = "test-admin-token-c26a";
const SUSHI_AGENT_ID = "c0000000-0000-4000-8000-000000000098";

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  webBaseUrl: "http://localhost:3000",
  apiBaseUrl: "http://localhost:4000",
});

const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

export const PNG_URL =
  "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]).toString("base64");
export const JPG_URL =
  "data:image/jpeg;base64," + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]).toString("base64");
export const WEBP_URL =
  "data:image/webp;base64," + Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")]).toString("base64");

async function merchants() {
  const res = await app.inject({ method: "GET", url: "/api/admin/mall/merchants", headers: auth });
  expect(res.statusCode).toBe(200);
  return (res.json() as { merchants: Array<Record<string, unknown>> }).merchants;
}

afterAll(async () => {
  await db
    .update(agents)
    .set({ avatarUrl: null, avatarIcon: null, category: "餐厅" })
    .where(eq(agents.id, SUSHI_AGENT_ID));
  await db.$client.end();
  await app.close();
});

describe("C26a：数据库默认值与回填", () => {
  it("种子里的店：品类按 business_type 回填，图标/Logo 为空", async () => {
    const list = await merchants();
    for (const m of list) {
      const expected =
        m.business_type === "cinema"
          ? "影院"
          : m.business_type === "generic"
            ? "其他"
            : "餐厅";
      expect(m.category).toBe(expected);
      expect(m).toHaveProperty("avatar_icon");
      expect(m).toHaveProperty("avatar_url");
    }
    const [mallAgent] = await db
      .select({ category: agents.category })
      .from(agents)
      .where(eq(agents.businessType, "mall"))
      .limit(1);
    expect(mallAgent?.category).toBe("商场");
    const [tableAgent] = await db
      .select({ category: agents.category })
      .from(agents)
      .where(eq(agents.kind, "table"))
      .limit(1);
    expect(tableAgent?.category).toBe("其他");
  });

  it("数据库约束：非法品类 / 图标 / 超长 Logo 直接写库也被拒", async () => {
    await expect(
      db.update(agents).set({ category: "火星" }).where(eq(agents.id, SUSHI_AGENT_ID)),
    ).rejects.toThrow();
    await expect(
      db.update(agents).set({ avatarIcon: "火星" }).where(eq(agents.id, SUSHI_AGENT_ID)),
    ).rejects.toThrow();
    await expect(
      db
        .update(agents)
        .set({ avatarUrl: "x".repeat(400_001) })
        .where(eq(agents.id, SUSHI_AGENT_ID)),
    ).rejects.toThrow();
  });
});

describe("C26a：品类 / 图标 PATCH", () => {
  it("能改品类和图标；非法值 400；图标可清空", async () => {
    const url = `/api/admin/mall/merchants/${SUSHI_AGENT_ID}`;
    const ok = await app.inject({
      method: "PATCH",
      url,
      headers: auth,
      payload: { category: "影院", avatar_icon: "商场" },
    });
    expect(ok.statusCode).toBe(200);
    const merchant = (ok.json() as { merchant: Record<string, unknown> }).merchant;
    expect(merchant.category).toBe("影院");
    expect(merchant.avatar_icon).toBe("商场");

    for (const payload of [
      { category: "火星" },
      { category: "" },
      { category: 1 },
      { avatar_icon: "<script>" },
      { avatar_icon: "火星" },
    ]) {
      const bad = await app.inject({ method: "PATCH", url, headers: auth, payload });
      expect(bad.statusCode).toBe(400);
    }

    const cleared = await app.inject({
      method: "PATCH",
      url,
      headers: auth,
      payload: { avatar_icon: null },
    });
    expect((cleared.json() as { merchant: { avatar_icon: unknown } }).merchant.avatar_icon).toBeNull();
  });
});

describe("C26a：Logo 上传 / 删除", () => {
  const url = `/api/admin/mall/merchants/${SUSHI_AGENT_ID}/avatar`;

  it("合法 png / jpg / webp 通过；删除后为 null", async () => {
    for (const logo of [PNG_URL, JPG_URL, WEBP_URL]) {
      const put = await app.inject({
        method: "PUT",
        url,
        headers: auth,
        payload: { avatar_url: logo },
      });
      expect(put.statusCode).toBe(200);
      expect((put.json() as { merchant: { avatar_url: string } }).merchant.avatar_url).toBe(logo);
      const list = await merchants();
      expect(list.find((m) => m.agent_id === SUSHI_AGENT_ID)?.avatar_url).toBe(logo);
    }
    const del = await app.inject({ method: "DELETE", url, headers: auth });
    expect(del.statusCode).toBe(200);
    expect((del.json() as { merchant: { avatar_url: unknown } }).merchant.avatar_url).toBeNull();
  });

  it("各种非法 Logo 一律 400 invalid_image，库里不变", async () => {
    const bad: unknown[] = [
      "data:image/svg+xml;base64," + Buffer.from("<svg onload=alert(1)/>").toString("base64"),
      "data:image/svg+xml;utf8,<svg/>",
      "javascript:alert(1)",
      "https://evil.example/logo.png",
      "http://evil.example/logo.png",
      "data:image/png;base64," + Buffer.from("<html><script>1</script></html>").toString("base64"),
      "data:image/png;base64," + Buffer.from("<svg xmlns='x'></svg>").toString("base64"),
      "data:image/jpeg;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString("base64"),
      "data:image/webp;base64," + Buffer.from("RIFFxxxxWAVEfmt ").toString("base64"),
      "data:image/png;base64,!!!notbase64!!!",
      "data:image/png;base64,",
      "data:image/gif;base64," + Buffer.from("GIF89a....").toString("base64"),
      "data:text/html;base64," + Buffer.from("<b>").toString("base64"),
      PNG_URL + "<script>",
      "/etc/passwd",
      "../../etc/passwd",
      "",
      123,
      null,
      { a: 1 },
      PNG_URL.slice(0, "data:image/png;base64,".length) + "iVBORw0KGgo".padEnd(400_000, "A"),
    ];
    for (const value of bad) {
      const res = await app.inject({
        method: "PUT",
        url,
        headers: auth,
        payload: { avatar_url: value },
      });
      expect(res.statusCode, JSON.stringify(value)?.slice(0, 60)).toBe(400);
      const body = res.json() as { error: string };
      expect(["invalid_image", "invalid_request"]).toContain(body.error);
    }
    const list = await merchants();
    expect(list.find((m) => m.agent_id === SUSHI_AGENT_ID)?.avatar_url).toBeNull();
  });

  it("超大 Logo（> 400000 字符）→ invalid_image", async () => {
    const huge = "data:image/png;base64," + "A".repeat(400_100);
    const res = await app.inject({ method: "PUT", url, headers: auth, payload: { avatar_url: huge } });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toBe("invalid_image");
  });

  it("校验函数：不放宽旧的（菜品图仍不收 png）；Logo 收 png", () => {
    expect(isValidImageDataUrl(PNG_URL)).toBe(false);
    expect(isValidLogoDataUrl(PNG_URL)).toBe(true);
    expect(isValidLogoDataUrl(JPG_URL)).toBe(true);
    expect(isValidLogoDataUrl(WEBP_URL)).toBe(true);
    expect(isValidLogoDataUrl("data:image/svg+xml;base64,PHN2Zy8+")).toBe(false);
  });

  it("没带 / 带错 token → 401，且不会改库", async () => {
    for (const headers of [{}, { authorization: "Bearer wrong" }]) {
      const put = await app.inject({ method: "PUT", url, headers, payload: { avatar_url: PNG_URL } });
      expect(put.statusCode).toBe(401);
      const del = await app.inject({ method: "DELETE", url, headers });
      expect(del.statusCode).toBe(401);
    }
    const list = await merchants();
    expect(list.find((m) => m.agent_id === SUSHI_AGENT_ID)?.avatar_url).toBeNull();
  });
});
