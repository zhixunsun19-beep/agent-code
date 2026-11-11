/**
 * Phase 14 编码官审查修复：
 * 1 写操作拒绝词（提问侧 + 回复侧）  2 401 洪水不落库 / 先认证再查 agent / IP 前置限流
 * 3 单凭证会话上限  4 字数按字符算（emoji）  5 摘要打码凭证  6 导入拒控制字符
 * 7 个人入口（3002）按访问者隔离记忆
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, externalCalls, externalClients, genericMerchants } from "@agent-code/db";
import { count, eq, isNull } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { validateImportRow } from "../src/admin-mall-import";
import { messageSendStats } from "../src/a2a-message";
import { buildApp } from "../src/app";
import { createRateLimiter } from "../src/external-rate-limit";
import {
  asksWriteAction,
  charLength,
  claimsWriteAction,
  summarizeQuestion,
} from "../src/mall-ask-rules";
import { MALL_MEMORY_MAX_SESSIONS_PER_CLIENT, createMallSessionStore } from "../src/mall-memory";
import { beijingWallToUtc } from "../src/opening-at";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("缺少 DATABASE_URL");

const ADMIN_TOKEN = "test-admin-token-p14-review";
const MALL_AGENT_ID = "c2000000-0000-4000-8000-000000000099";
const RESTAURANT_AGENT_ID = "c0000000-0000-4000-8000-000000000099";
const MISSING_AGENT_ID = "deadbeef-0000-4000-8000-00000000dead";
const SEND = (id: string) => `/api/agents/${id}/message:send`;

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const frozen = beijingWallToUtc("2026-10-08", "14:00");

function makeApp(opts: { ip?: number; perCred?: number; personalToken?: string } = {}) {
  return buildApp({
    logger: false,
    db,
    chatModel: fake,
    adminToken: ADMIN_TOKEN,
    apiBaseUrl: "http://localhost:4000",
    externalRateLimiter: createRateLimiter({ limit: 5000 }),
    messageRateLimiter: createRateLimiter({ limit: opts.perCred ?? 5000 }),
    messageIpRateLimiter: createRateLimiter({ limit: opts.ip ?? 5000 }),
    externalNow: () => frozen,
    personalClientToken: opts.personalToken,
  });
}
const app = makeApp();
const created: string[] = [];

async function credential(target = app, skills = ["ask"]) {
  const res = await target.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    payload: { name: `p14r-${Date.now()}-${Math.random().toString(16).slice(2)}`, allowedSkills: skills },
  });
  const body = res.json() as { id: string; token: string };
  created.push(body.id);
  return body;
}
const send = (target: typeof app, id: string, token: string | null, text: string) =>
  target.inject({
    method: "POST",
    url: SEND(id),
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: { message: { messageId: "m-1", role: "ROLE_USER", parts: [{ text }] } },
  });

afterAll(async () => {
  for (const id of created) {
    await db.delete(externalCalls).where(eq(externalCalls.clientId, id));
    await db.delete(externalClients).where(eq(externalClients.id, id));
  }
  await db.$client.end();
  await app.close();
});

const WRITE_QUESTIONS = [
  "帮我订位",
  "帮我订座",
  "帮我订票",
  "帮我买票",
  "帮我抢票",
  "帮我预定一张",
  "帮我预订川味小馆",
  "帮我购买那条裙子",
  "我想购买示例服装的裙子",
  "我要买票",
  "想订位，今晚两个人",
  "麻烦帮忙抢票",
  "订票一张",
  "购票两张",
  "预定一下",
  "请帮我预约座位",
];

describe("审查 1：写操作拒绝词", () => {
  it("提问侧：每个说法都拒绝，且假模型 0 次调用、不返回店", async () => {
    const c = await credential();
    for (const q of WRITE_QUESTIONS) {
      expect(asksWriteAction(q), q).toBe(true);
      const before = fake.calls.length;
      const res = await send(app, MALL_AGENT_ID, c.token, q);
      expect(res.statusCode, q).toBe(200);
      const body = res.json() as { message: { parts: Array<{ text?: string; data?: { merchants?: unknown[] } }> } };
      const reply = body.message.parts.find((p) => p.text)?.text ?? "";
      expect(reply, q).toMatch(/不办理/);
      expect(body.message.parts.find((p) => p.data)?.data?.merchants ?? [], q).toEqual([]);
      expect(fake.calls.length, `${q} 不该调模型`).toBe(before);
    }
  });

  it("正常问法不被误伤", () => {
    for (const q of ["有没有安静的服装店", "示例影城在几楼", "几点关门", "哪家适合约会", "川菜推荐"]) {
      expect(asksWriteAction(q), q).toBe(false);
    }
  });

  it("回复侧：模型回「已帮你预定 / 已订票 / 已为您购买…」都被替换成拒绝", async () => {
    const c = await credential();
    const claims = ["好的，已帮你预定了川味小馆。", "已为您订票成功。", "已经帮你抢到票了", "已帮你购买，订单已提交。", "已帮用户预订座位", "买好了，票在你手机里", "抢到了！", "搞定了"];
    for (const text of claims) {
      expect(claimsWriteAction(text), text).toBe(true);
      fake.script([{ content: text }]);
      const res = await send(app, MALL_AGENT_ID, c.token, "有什么好吃的");
      const reply =
        (res.json() as { message: { parts: Array<{ text?: string }> } }).message.parts.find((p) => p.text)?.text ?? "";
      expect(reply, text).not.toBe(text);
      expect(claimsWriteAction(reply), reply).toBe(false);
    }
    fake.script([]);
  });
});

describe("回复侧：无「已」的写操作声称", () => {
  it("买好了/抢到了/搞定了/订好了/预订好了/下好单了/付好了 都命中", () => {
    for (const t of ["买好了", "票抢到了", "搞定了，座位给你留着", "订好了，晚上7点", "预订好了", "下好单了", "付好了", "已搞定", "支付好了", "预约好了"]) {
      expect(claimsWriteAction(t), t).toBe(true);
    }
  });
  it("补洞：我帮你订了位/帮你下单了/订单已经提交/票已出/位置已留/预约成功", () => {
    for (const t of ["我帮你订了位", "帮你下单了", "订单已经提交", "票已出，请查收", "位置已留", "预约成功", "你的位子已留好", "我给你买了两张", "已经抢了"]) {
      expect(claimsWriteAction(t), t).toBe(true);
    }
    for (const t of ["帮你查了几家，都在三楼", "帮你找了两家安静的店", "营业到22:00", "这家店不用订位"]) {
      expect(claimsWriteAction(t), t).toBe(false);
    }
  });

  it("正常句子不误伤", () => {
    for (const t of ["这家店营业到22:00", "川味小馆在三楼", "这家的招牌是麻婆豆腐", "好了解，我给你推荐几家", "这个我这边不办理，我没有找到这家店的小程序入口"]) {
      expect(claimsWriteAction(t), t).toBe(false);
    }
  });
});

describe("购买意图硬拒（餐厅/影城无外链，想买/想订）", () => {
  const askText = async (token: string, text: string) => {
    const res = await app.inject({
      method: "POST",
      url: SEND(MALL_AGENT_ID),
      headers: { authorization: `Bearer ${token}` },
      payload: { message: { messageId: "m-1", role: "ROLE_USER", parts: [{ text }] } },
    });
    const body = res.json() as { message: { parts: Array<{ text?: string; data?: { merchants?: unknown[] } }> } };
    return {
      reply: body.message.parts.find((p) => p.text)?.text ?? "",
      merchants: body.message.parts.find((p) => p.data)?.data?.merchants ?? [],
    };
  };

  it("提问侧：想买/我要买/买一下/想订/我要订/买两张/订…位 都命中", () => {
    for (const q of ["我想订示例日料今晚七点的位", "买两张电影票", "P14无链接店的衣服我想买", "买一下", "我想订个位", "我要订票", "订示例日料今晚七点的位"]) {
      expect(asksWriteAction(q), q).toBe(true);
    }
  });

  it("祈使委托不受放行词表影响（混合句也硬拒）", () => {
    for (const q of ["给我订两张,哪家", "订个位,好吗", "订一张电影票,有没有", "先查查哪家有卖,然后帮我订", "想买这件,吗?直接给我买", "请你帮我预约一下，安静点的", "替我抢票，哪家影城都行"]) {
      expect(asksWriteAction(q), q).toBe(true);
    }
  });

  it("纯查询不误伤", () => {
    for (const q of ["有什么店", "想买衣服", "买衣服", "运动品牌", "有卖衣服的吗", "买衣服去哪层", "哪里可以买衣服", "我想买衣服，去哪层比较好", "我要买那条裙子", "有没有卖电影周边的", "示例日料在哪", "哪家衣服好看", "帮我找个买衣服的地方", "帮我推荐安静的店", "想买点首饰当礼物", "想买条裙子，安静店", "今晚想买条裙子，安静一点的店"]) {
      expect(asksWriteAction(q), q).toBe(false);
    }
  });

  it("餐厅/影城：走固定话术，不调模型，不含链接/按钮暗示", async () => {
    const c = await credential();
    for (const q of ["我想订示例日料今晚七点的位", "买两张电影票"]) {
      const before = fake.calls.length;
      const { reply, merchants } = await askText(c.token, q);
      expect(reply, q).toContain("这个我这边不办理");
      expect(reply, q).not.toContain("没找到小程序入口");
      expect(reply, q).not.toContain("我没有找到这家店的小程序入口");
      expect(reply, q).not.toContain("给你");
      expect(reply, q).not.toMatch(/https?:\/\/|按钮|店卡/);
      expect(merchants).toEqual([]);
      expect(fake.calls.length, q).toBe(before);
    }
  });

  it("「想买」：有外链带外链，无外链说没找到；查询问法照常走模型", async () => {
    const c = await credential();
    const [shop] = await db.select().from(genericMerchants).where(eq(genericMerchants.name, "演示·示例服装"));
    const linked = await askText(c.token, "示例服装的衣服我想买");
    expect(linked.reply).toContain("给你商家的小程序入口");
    expect(linked.reply).toContain(shop!.externalUrl!);
    const none = await askText(c.token, "川味小馆我想订");
    expect(none.reply).toContain("暂无已核验的官方购买入口");
    expect(none.reply).not.toContain("我没有找到这家店的小程序入口");
    expect(none.reply).not.toMatch(/https?:\/\/|给你/);
    const before = fake.calls.length;
    fake.script([{ content: "二楼有几家服装店。" }]);
    const q = await askText(c.token, "买衣服去哪层");
    expect(q.reply).not.toContain("不办理");
    expect(fake.calls.length).toBeGreaterThan(before);
    fake.script([]);
  });
});

describe("审查 2：无凭证洪水", () => {
  it("连发 401：日志行数不增长，超过 IP 上限后 429（也不写库）", async () => {
    const flood = makeApp({ ip: 10 });
    try {
      const countRows = async () =>
        (await db.select({ n: count() }).from(externalCalls).where(isNull(externalCalls.clientId)))[0]!.n;
      const before = await countRows();
      const stats0 = messageSendStats.unauthorized;
      const statuses: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        statuses.push((await send(flood, MALL_AGENT_ID, null, "有什么店")).statusCode);
      }
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
      expect(await countRows()).toBe(before);
      expect(messageSendStats.unauthorized - stats0).toBe(10);
    } finally {
      await flood.close();
    }
  });

  it("无凭证时：存在的商场、存在的餐厅、不存在的 agent id 回应一模一样（都是 401）", async () => {
    const bodies: string[] = [];
    for (const id of [MALL_AGENT_ID, RESTAURANT_AGENT_ID, MISSING_AGENT_ID]) {
      const res = await send(app, id, null, "x");
      expect(res.statusCode, id).toBe(401);
      bodies.push(res.body);
    }
    expect(new Set(bodies).size).toBe(1);
    const wrong = await send(app, MISSING_AGENT_ID, "wrong-token", "x");
    expect(wrong.statusCode).toBe(401);
  });

  it("有凭证时才区分：不存在的 agent → 404，餐厅 agent → 404", async () => {
    const c = await credential();
    expect((await send(app, MISSING_AGENT_ID, c.token, "x")).statusCode).toBe(404);
    expect((await send(app, RESTAURANT_AGENT_ID, c.token, "x")).statusCode).toBe(404);
  });

  it("凭证按 token_hash 精确查（带唯一索引），错一位也认不出来", async () => {
    const c = await credential();
    expect((await send(app, MALL_AGENT_ID, c.token, "有什么店")).statusCode).toBe(200);
    expect((await send(app, MALL_AGENT_ID, `${c.token}x`, "有什么店")).statusCode).toBe(401);
    expect((await send(app, MALL_AGENT_ID, c.token.slice(0, -1), "有什么店")).statusCode).toBe(401);
  });
});

describe("审查 3：单凭证会话上限", () => {
  it("A 建 600 个会话，B 的会话还在；A 自己最多留 20 个、留的是最新的", () => {
    const store = createMallSessionStore();
    const turn = { question: "q", tags: [], category: null, floor: null, merchantIds: [], at: 0 } as never;
    store.record("client-B", "b-session-1", turn, "shop-b");
    for (let i = 0; i < 600; i += 1) {
      store.record("client-A", `a-session-${i}`, turn, null);
    }
    expect(store.get("client-B", "b-session-1")?.focusId).toBe("shop-b");
    let mine = 0;
    for (let i = 0; i < 600; i += 1) if (store.get("client-A", `a-session-${i}`)) mine += 1;
    expect(mine).toBe(MALL_MEMORY_MAX_SESSIONS_PER_CLIENT);
    expect(store.get("client-A", "a-session-599")).not.toBeNull();
    expect(store.get("client-A", "a-session-0")).toBeNull();
  });
});

describe("审查 4：字数按字符算", () => {
  it("emoji 算一个字：200 个 emoji 放行，201 个 400（message:send）", async () => {
    const c = await credential();
    expect(charLength("😀".repeat(200))).toBe(200);
    expect((await send(app, MALL_AGENT_ID, c.token, "😀".repeat(200))).statusCode).toBe(200);
    expect((await send(app, MALL_AGENT_ID, c.token, "😀".repeat(201))).statusCode).toBe(400);
  });

  it("ask 技能同样：200 个 emoji 放行，201 个 400", async () => {
    const c = await credential();
    const ask = (q: string) =>
      app.inject({
        method: "POST",
        url: `/api/agents/${MALL_AGENT_ID}/skills/ask`,
        headers: { authorization: `Bearer ${c.token}` },
        payload: { question: q },
      });
    expect((await ask("😀".repeat(200))).statusCode).toBe(200);
    expect((await ask("😀".repeat(201))).statusCode).toBe(400);
  });
});

describe("审查 5：日志摘要打码凭证", () => {
  it("ac_ext_ 凭证、Bearer、长 token 都被打码", () => {
    const token = "ac_ext_" + "AbCd1234".repeat(6);
    for (const q of [`我的凭证 ${token} 帮我查`, `Bearer ${token}`, `key=${"Zy9_-".repeat(10)}`]) {
      const s = summarizeQuestion(q, 80);
      expect(s).not.toContain("AbCd1234");
      expect(s).not.toContain("Zy9_-Zy9_-");
      expect(s).toContain("***");
    }
    expect(summarizeQuestion("😀".repeat(40), 30)).toBe(`${"😀".repeat(30)}…`);
  });

  it("message:send 的日志行里没有凭证明文", async () => {
    const c = await credential();
    const secret = "ac_ext_" + "Qw3rTy9u".repeat(6);
    await send(app, MALL_AGENT_ID, c.token, `记一下 ${secret}`);
    const rows = await db.select().from(externalCalls).where(eq(externalCalls.clientId, c.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("Qw3rTy9u");
    expect(JSON.stringify(rows)).not.toContain(c.token);
  });
});

describe("审查 6：批量导入拒控制字符", () => {
  it("简介 / 标签 / 铺位号 / 店名里的控制字符都标错；普通换行在简介里允许", () => {
    expect(validateImportRow({ name: "好店", description: "a\u0000b" }).errors).toContain("description_invalid");
    expect(validateImportRow({ name: "好店", description: "a\u001bb" }).errors).toContain("description_invalid");
    expect(validateImportRow({ name: "好店", description: "a\u0085b" }).errors).toContain("description_invalid");
    expect(validateImportRow({ name: "好店", tags: "安静、a\u0007b" }).errors).toContain("tag_invalid");
    expect(validateImportRow({ name: "好店", unit_number: "A\n1" }).errors).toContain("unit_number_invalid");
    expect(validateImportRow({ name: "好\u202e店" }).errors.length).toBe(0);
    expect(validateImportRow({ name: "好店", description: "第一行\n第二行" }).errors).toEqual([]);
    expect(validateImportRow({ name: "好店", description: "😀".repeat(1000) }).errors).toEqual([]);
    expect(validateImportRow({ name: "好店", description: "😀".repeat(1001) }).errors).toContain("description_too_long");
  });
});

describe("审查 7：个人入口（3002）按访问者隔离会话", () => {
  it("同一张服务端凭证、同一个 session_id，不同访问者 IP 互相读不到上下文", async () => {
    const cred = await credential();
    const personal = makeApp({ personalToken: cred.token });
    try {
      const ask = (ip: string, question: string) =>
        personal.inject({
          method: "POST",
          url: "/api/personal/mall-ask",
          remoteAddress: ip,
          payload: { question, session_id: "shared-sess-0001" },
        });
      expect((await ask("10.0.0.1", "安静点的服装店")).statusCode).toBe(200);
      const own = (await ask("10.0.0.1", "那家在几楼")).json() as { resolved_merchant?: unknown };
      expect(own.resolved_merchant).toBeTruthy();
      const other = (await ask("10.0.0.2", "那家在几楼")).json() as {
        needs_clarification?: boolean;
        resolved_merchant?: unknown;
      };
      expect(other.needs_clarification).toBe(true);
      expect(other.resolved_merchant).toBeUndefined();
    } finally {
      await personal.close();
    }
  });
});

describe("拒绝话术：带商家小程序入口，不编造", () => {
  const askText = async (token: string, text: string, contextId?: string) => {
    const res = await app.inject({
      method: "POST",
      url: SEND(MALL_AGENT_ID),
      headers: { authorization: `Bearer ${token}` },
      payload: { message: { messageId: "m-1", role: "ROLE_USER", ...(contextId ? { contextId } : {}), parts: [{ text }] } },
    });
    const body = res.json() as { message: { contextId: string; parts: Array<{ text?: string; data?: { merchants?: unknown[] } }> } };
    return {
      reply: body.message.parts.find((p) => p.text)?.text ?? "",
      merchants: body.message.parts.find((p) => p.data)?.data?.merchants ?? [],
      contextId: body.message.contextId,
    };
  };

  it("被拒的是有外链的店：回复里带出库里登记的那条外链", async () => {
    const c = await credential();
    const [shop] = await db.select().from(genericMerchants).where(eq(genericMerchants.name, "演示·示例服装"));
    expect(shop?.externalUrl).toMatch(/^https?:\/\//);
    for (const q of ["帮我买示例服装的票", "帮我预定示例服装", "我想购买示例服装的裙子"]) {
      const { reply, merchants } = await askText(c.token, q);
      expect(reply, q).toContain("这个我这边不办理");
      expect(reply, q).toContain("给你商家的小程序入口");
      expect(reply, q).not.toContain("没有找到");
      expect(reply, q).toContain(shop!.externalUrl!);
      expect(merchants).toEqual([]);
    }
  });

  it("追问式：先问到某家店，再说「那家帮我预定」→ 带出那家的外链", async () => {
    const c = await credential();
    const [shop] = await db.select().from(genericMerchants).where(eq(genericMerchants.name, "演示·示例服装"));
    const first = await askText(c.token, "有没有安静的服装店");
    const second = await askText(c.token, "那家帮我预定", first.contextId);
    expect(second.reply).toContain("这个我这边不办理");
    expect(second.reply).toContain(shop!.externalUrl!);
  });

  it("被拒的是没有外链的店（餐厅）：统一未核句，回复里没有任何链接", async () => {
    const c = await credential();
    const { reply } = await askText(c.token, "帮我订位川味小馆");
    expect(reply).toContain("这个我这边不办理");
    expect(reply).toContain("暂无已核验的官方购买入口");
    expect(reply).not.toContain("我没有找到这家店的小程序入口");
    expect(reply).not.toContain("给你商家的小程序入口");
    expect(reply).not.toContain("店家自己的渠道");
    expect(reply).not.toMatch(/https?:\/\//);
  });

  it("没说是哪家店：清楚拒代办，不说没找到小程序入口，不编任何链接", async () => {
    const c = await credential();
    const { reply } = await askText(c.token, "帮我订票");
    expect(reply).toContain("这个我这边不办理");
    expect(reply).toContain("请先问某家店在哪或怎么买");
    expect(reply).not.toContain("没找到小程序入口");
    expect(reply).not.toContain("我没有找到这家店的小程序入口");
    expect(reply).not.toContain("给你");
    expect(reply).not.toContain("店家自己的渠道");
    expect(reply).not.toMatch(/https?:\/\//);
  });

  it("模型回复里声称「已帮你预定」被替换时，同样按被问到的店带外链", async () => {
    const c = await credential();
    const [shop] = await db.select().from(genericMerchants).where(eq(genericMerchants.name, "演示·示例服装"));
    fake.script([{ content: "好的，已帮你预定了示例服装。" }]);
    const { reply } = await askText(c.token, "示例服装怎么样");
    expect(reply).not.toContain("已帮你预定");
    expect(reply).toContain("这个我这边不办理");
    expect(reply).toContain(shop!.externalUrl!);
    fake.script([]);
  });
});

describe("编码官复审 f1ab573 三个小点", () => {
  it("想订/想预订 + 位座桌票房 一律硬拒，哪怕带「哪家/安静」", async () => {
    const { asksWriteAction } = await import("../src/mall-ask-rules.js");
    for (const q of ["我想订个位,哪家好", "想订个位,安静点的", "我想预订一张票,有没有", "想订个包间"]) {
      expect(asksWriteAction(q), q).toBe(true);
    }
    expect(asksWriteAction("哪家衣服好看")).toBe(false);
    expect(asksWriteAction("想买点首饰当礼物")).toBe(false);
  });
  it("回复侧「已帮你锁定座位 / 已预留」被拦", async () => {
    const { claimsWriteAction } = await import("../src/mall-ask-rules.js");
    expect(claimsWriteAction("已帮你锁定座位")).toBe(true);
    expect(claimsWriteAction("座位已预留")).toBe(true);
  });
  it("「买好了吗 / 订好了没」是询问，不被当成办成", async () => {
    const { claimsWriteAction } = await import("../src/mall-ask-rules.js");
    expect(claimsWriteAction("你买好了吗")).toBe(false);
    expect(claimsWriteAction("订好了没")).toBe(false);
    expect(claimsWriteAction("已经订好了")).toBe(true);
  });
});

describe("C28g 提问侧好了吗不误拒", () => {
  it("买好了吗 / 订好了没 放行；帮我买 / 我想订个位 仍拒", async () => {
    const { asksWriteAction } = await import("../src/mall-ask-rules.js");
    expect(asksWriteAction("买好了吗")).toBe(false);
    expect(asksWriteAction("订好了没")).toBe(false);
    expect(asksWriteAction("帮我买")).toBe(true);
    expect(asksWriteAction("我想订个位")).toBe(true);
  });
});
