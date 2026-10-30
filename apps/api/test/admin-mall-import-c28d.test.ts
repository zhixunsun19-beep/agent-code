/**
 * C28d：后台批量导入薄店家。
 * 预览逐行标错 → 确认只写正确行；一次最多 100 行；只建 generic；重复导入不重复；
 * javascript: 等外链拒绝；导出 CSV 可再导入；导入后商场问答能搜到。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { agents, createDb, externalCalls, externalClients, genericMerchants } from "@agent-code/db";
import { and, eq, inArray, like } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buildExportCsv,
  classifyRows,
  csvCell,
  normalizeShopName,
  parseImportText,
  validateImportRow,
} from "../src/admin-mall-import";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-c28d";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const PREFIX = "导入测试";
const auth = { authorization: `Bearer ${ADMIN_TOKEN}` };

const db = createDb(databaseUrl);
const app = buildApp({
  logger: false,
  db,
  chatModel: createFakeChatModel(),
  adminToken: ADMIN_TOKEN,
  apiBaseUrl: "http://localhost:4000",
  externalRateLimiter: createRateLimiter({ limit: 5000 }),
  messageRateLimiter: createRateLimiter({ limit: 5000 }),
  externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
});

async function cleanup() {
  const rows = await db
    .select({ id: genericMerchants.id })
    .from(genericMerchants)
    .where(like(genericMerchants.name, `${PREFIX}%`));
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) {
    await db.delete(agents).where(inArray(agents.genericMerchantId, ids));
    await db.delete(genericMerchants).where(inArray(genericMerchants.id, ids));
  }
}

const createdClientIds: string[] = [];

beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  for (const id of createdClientIds) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

function post(url: string, payload: unknown, headers: Record<string, string> = auth) {
  return app.inject({ method: "POST", url: `/api/admin/mall/generic-merchants/import/${url}`, headers, payload: payload as object });
}

/** 10 行：2 行有错（javascript: 外链、店名为空），其余 8 行正确 */
function tenRows(): string {
  const lines = ["店名\t楼层\t标签\t简介\t外链"];
  for (let i = 1; i <= 8; i += 1) {
    lines.push(`${PREFIX}${i}号\t${(i % 3) + 1}\t安静、导入测试\t第 ${i} 家（测试）\thttps://mp.weixin.qq.com/shop-${i}`);
  }
  lines.push(`${PREFIX}坏链接\t2\t服装\t外链有毒\tjavascript:alert(1)`);
  lines.push(`\t2\t服装\t没有店名\thttps://mp.weixin.qq.com/x`);
  return lines.join("\n");
}

describe("C28d：纯函数", () => {
  it("解析：TSV / CSV（带引号、逗号、换行）/ 无表头按固定顺序 / BOM", () => {
    const tsv = parseImportText("店名\t楼层\n甲\t1\n乙\t2");
    expect(tsv).toEqual({ ok: true, rows: [{ name: "甲", floor: "1" }, { name: "乙", floor: "2" }] });
    const csv = parseImportText('\uFEFF店名,楼层,标签,简介,外链\r\n"甲,店",3,"a、b","第一行\n第二行",https://v.douyin.com/x/\r\n');
    expect(csv.ok && csv.rows[0]).toMatchObject({ name: "甲,店", floor: "3", tags: "a、b", description: "第一行\n第二行" });
    const bare = parseImportText("丙店,2,安静,简介,https://m.tb.cn/a");
    expect(bare.ok && bare.rows[0]).toMatchObject({ name: "丙店", external_url: "https://m.tb.cn/a" });
    // 一家店的简介 / 标签恰好叫「简介」「标签」，不会被误当表头
    const tricky = parseImportText("某店\t2\t标签\t简介\thttps://m.tb.cn/a");
    expect(tricky.ok && tricky.rows[0]).toMatchObject({ name: "某店", tags: "标签", description: "简介" });
    expect(parseImportText("")).toEqual({ ok: true, rows: [] });
  });

  it("校验：字段超长 / 楼层不是整数 / 非 http(s) 外链都标错", () => {
    expect(validateImportRow({ name: "a".repeat(101) }).errors).toContain("name_too_long");
    expect(validateImportRow({ name: "好店", floor: "二楼" }).errors).toContain("floor_invalid");
    expect(validateImportRow({ name: "好店", floor: "3.5" }).errors).toContain("floor_invalid");
    expect(validateImportRow({ name: "好店", description: "x".repeat(1001) }).errors).toContain("description_too_long");
    expect(validateImportRow({ name: "好店", tags: Array.from({ length: 21 }, (_, i) => `t${i}`).join("、") }).errors).toContain("tags_too_many");
    expect(validateImportRow({ name: "好\n店" }).errors).toContain("name_invalid");
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>1</script>",
      "ftp://x.test/a",
      "file:///etc/passwd",
      "//evil.test/x",
      "/relative/path",
      "https://user:pw@evil.test/",
      "vbscript:msgbox(1)",
    ]) {
      expect(validateImportRow({ name: "好店", external_url: bad }).errors, bad).toContain("external_url_invalid");
    }
    expect(validateImportRow({ name: "好店", external_url: "https://i.meituan.com/a?b=1" }).errors).toEqual([]);
    expect(validateImportRow({ name: "好店" }).data?.external_url).toBeNull();
  });

  it("去重：批内重名（全角 / 大小写 / 空白都算同名）；已有 generic → exists；已有餐厅 → 错", () => {
    const existing = {
      byName: new Map<string, "generic" | "restaurant" | "cinema">([
        [normalizeShopName("示例服装"), "generic"],
        [normalizeShopName("川味小馆"), "restaurant"],
      ]),
      genericByName: new Map([
        [normalizeShopName("示例服装"), { genericId: "g1", agentId: "a1" }],
      ]),
    };
    const results = classifyRows(
      [{ name: "Cafe A" }, { name: "ｃａｆｅ  ａ" }, { name: "示例服装" }, { name: "川味小馆" }],
      existing,
    );
    expect(results.map((r) => r.status)).toEqual(["new", "error", "exists", "error"]);
    expect(results[1]?.errors).toContain("duplicate_in_batch");
    expect(results[3]?.errors).toContain("name_taken_by_non_generic");
  });

  it("CSV 导出：公式开头补 '，导入时去掉，往返一致", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    const csv = buildExportCsv([
      { name: "=cmd|calc", floor: 2, tags: ["a", "b"], description: "含,逗号", external_url: "https://v.douyin.com/x" },
    ]);
    const back = parseImportText(csv);
    expect(back.ok && back.rows[0]).toMatchObject({ name: "=cmd|calc", floor: "2", tags: "a、b", description: "含,逗号" });
  });
});

describe("C28d：预览 → 确认", () => {
  it("需要管理员口令", async () => {
    const response = await post("preview", { text: "甲店" }, {});
    expect(response.statusCode).toBe(401);
    const confirm = await post("confirm", { text: "甲店" }, { authorization: "Bearer wrong" });
    expect(confirm.statusCode).toBe(401);
  });

  it("粘 10 行（含 2 行错误）→ 预览标出错行；确认后只写入正确的 8 行；预览本身不写库", async () => {
    const text = tenRows();
    const preview = await post("preview", { text });
    expect(preview.statusCode).toBe(200);
    const body = preview.json() as {
      summary: { total: number; new: number; exists: number; error: number };
      rows: Array<{ row: number; status: string; errors: string[]; error_messages: string[] }>;
    };
    expect(body.summary).toMatchObject({ total: 10, new: 8, exists: 0, error: 2 });
    expect(body.rows[8]?.errors).toEqual(["external_url_invalid"]);
    expect(body.rows[8]?.error_messages[0]).toContain("http");
    expect(body.rows[9]?.errors).toEqual(["name_required"]);
    const before = await db.select().from(genericMerchants).where(like(genericMerchants.name, `${PREFIX}%`));
    expect(before.length).toBe(0);

    const confirm = await post("confirm", { text });
    expect(confirm.statusCode).toBe(201);
    const done = confirm.json() as { summary: { created: number; error: number }; created: Array<{ agent_id: string }> };
    expect(done.summary.created).toBe(8);
    expect(done.summary.error).toBe(2);

    const after = await db.select().from(genericMerchants).where(like(genericMerchants.name, `${PREFIX}%`));
    expect(after.length).toBe(8);
    expect(after.some((r) => r.name.includes("坏链接"))).toBe(false);
    expect(after.every((r) => r.externalUrl?.startsWith("https://"))).toBe(true);
    const agentRows = await db
      .select()
      .from(agents)
      .where(inArray(agents.id, done.created.map((c) => c.agent_id)));
    expect(agentRows.every((a) => a.businessType === "generic" && a.kind === "venue" && a.discoverableInMall)).toBe(true);
    expect(agentRows.every((a) => a.mallId === "a2000000-0000-4000-8000-000000000001")).toBe(true);
  });

  it("重复导入同一批 → 不产生重复店（幂等）；并发确认也不会重复", async () => {
    const text = tenRows();
    const again = await post("confirm", { text });
    const body = again.json() as { summary: { created: number; exists: number } };
    expect(body.summary.created).toBe(0);
    expect(body.summary.exists).toBe(8);

    const fresh = `${PREFIX}并发\t2\t标签\t简介\thttps://mp.weixin.qq.com/c`;
    const results = await Promise.all([post("confirm", { text: fresh }), post("confirm", { text: fresh }), post("confirm", { text: fresh })]);
    const createdTotal = results.reduce((n, r) => n + (r.json() as { summary: { created: number } }).summary.created, 0);
    expect(createdTotal).toBe(1);
    const rows = await db.select().from(genericMerchants).where(eq(genericMerchants.name, `${PREFIX}并发`));
    expect(rows.length).toBe(1);
  });

  it("不能借导入改已有店：同名餐厅 / 影院被拒；已有 generic 不被覆盖", async () => {
    const [clothing] = await db.select().from(genericMerchants).where(eq(genericMerchants.name, "演示·示例服装"));
    const text = [
      "店名\t楼层\t标签\t简介\t外链",
      "川味小馆\t9\t改了\t被篡改的简介\thttps://mp.weixin.qq.com/evil",
      "示例影城（演示用）\t9\t改了\t被篡改的简介\thttps://mp.weixin.qq.com/evil",
      "演示·示例服装\t9\t改了\t被篡改的简介\thttps://mp.weixin.qq.com/evil",
    ].join("\n");
    const response = await post("confirm", { text });
    const body = response.json() as { summary: { created: number; exists: number; error: number } };
    expect(body.summary).toMatchObject({ created: 0, exists: 1, error: 2 });
    const [after] = await db.select().from(genericMerchants).where(eq(genericMerchants.id, clothing!.id));
    expect(after?.description).toBe(clothing?.description);
    expect(after?.externalUrl).toBe(clothing?.externalUrl);
    const restaurantAgent = await db
      .select()
      .from(agents)
      .where(and(eq(agents.id, "c0000000-0000-4000-8000-000000000099")));
    expect(restaurantAgent[0]?.floor).toBe(3);
    expect(restaurantAgent[0]?.tags).toEqual(["川菜", "辣", "适合约会"]);
  });

  it("一次最多 100 行：101 行 → 400；100 行可预览", async () => {
    const make = (n: number) =>
      ["店名", ...Array.from({ length: n }, (_, i) => `${PREFIX}批量${i}`)].join("\n");
    const over = await post("preview", { text: make(101) });
    expect(over.statusCode).toBe(400);
    expect((over.json() as { error: string }).error).toBe("too_many_rows");
    const exact = await post("preview", { text: make(100) });
    expect(exact.statusCode).toBe(200);
    expect((exact.json() as { summary: { new: number } }).summary.new).toBe(100);
    const overRows = await post("confirm", { rows: Array.from({ length: 101 }, (_, i) => ({ name: `${PREFIX}r${i}` })) });
    expect(overRows.statusCode).toBe(400);
    const none = await db.select().from(genericMerchants).where(like(genericMerchants.name, `${PREFIX}批量%`));
    expect(none.length).toBe(0);
    expect((await post("preview", { text: "" })).statusCode).toBe(400);
    expect((await post("preview", {})).statusCode).toBe(400);
  });

  it("确认接口不信任预览：恶意外链就算直接发 confirm 也写不进去", async () => {
    const response = await post("confirm", {
      rows: [
        { name: `${PREFIX}恶意1`, external_url: "javascript:alert(document.cookie)" },
        { name: `${PREFIX}恶意2`, external_url: "data:text/html;base64,PHNjcmlwdD4=" },
        { name: `${PREFIX}恶意3`, external_url: "  JAVASCRIPT:void(0)" },
      ],
    });
    expect(response.statusCode).toBe(201);
    expect((response.json() as { summary: { created: number } }).summary.created).toBe(0);
    const rows = await db.select().from(genericMerchants).where(like(genericMerchants.name, `${PREFIX}恶意%`));
    expect(rows.length).toBe(0);
  });

  it("导入后商场问答搜得到新店", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/admin/external-clients",
      headers: auth,
      payload: { name: `c28d-${Date.now()}`, allowedSkills: ["ask"] },
    });
    const cred = created.json() as { id: string; token: string };
    createdClientIds.push(cred.id);
    const response = await app.inject({
      method: "POST",
      url: `/api/agents/${MALL_AGENT_ID}/message:send`,
      headers: { authorization: `Bearer ${cred.token}` },
      payload: { message: { role: "ROLE_USER", parts: [{ text: "有没有导入测试1号" }] } },
    });
    expect(response.statusCode).toBe(200);
    const data = (response.json() as { message: { parts: Array<{ data?: { merchants: Array<{ name: string }> } }> } })
      .message.parts[1]?.data;
    expect(data?.merchants.some((m) => m.name.startsWith(PREFIX))).toBe(true);
  });
});

describe("C28d：导出 CSV", () => {
  it("导出当前 generic 店；含新导入的；需要口令", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/api/admin/mall/generic-merchants/export.csv" });
    expect(noAuth.statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url: "/api/admin/mall/generic-merchants/export.csv",
      headers: auth,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    const csv = response.body;
    expect(csv.startsWith("\uFEFF店名,楼层,标签,简介,外链")).toBe(true);
    expect(csv).toContain("示例服装");
    expect(csv).toContain(`${PREFIX}1号`);
    // 导出的表可以直接再导入：全部是「已存在」，一条都不会新增
    const parsed = parseImportText(csv);
    expect(parsed.ok).toBe(true);
    const preview = await post("preview", { text: csv });
    const summary = (preview.json() as { summary: { new: number; error: number; exists: number } }).summary;
    expect(summary.new).toBe(0);
    expect(summary.error).toBe(0);
    expect(summary.exists).toBeGreaterThanOrEqual(10);
  });
});

describe("C28d：出错行也显示用户填的店名", () => {
  it("外链是 javascript: 的行，预览里 input_name 是用户填的店名；店名为空才是空", async () => {
    const text = [
      "店名\t楼层\t标签\t简介\t外链",
      `${PREFIX}坏链接店\t2\t服装\t外链有毒\tjavascript:alert(1)`,
      "\t2\t服装\t没有店名\thttps://mp.weixin.qq.com/x",
    ].join("\n");
    const preview = await post("preview", { text });
    const rows = (preview.json() as { rows: Array<{ status: string; input_name: string; data: unknown }> }).rows;
    expect(rows[0]).toMatchObject({ status: "error", input_name: `${PREFIX}坏链接店`, data: null });
    expect(rows[1]).toMatchObject({ status: "error", input_name: "" });
  });
});
