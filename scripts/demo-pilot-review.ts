/**
 * C38f：审店烟雾（店主改资料 → 待审不可见 → 驳回可见原因 → 再提 → 通过 → 想买走手机入口）。
 *
 *   pnpm demo:pilot-review
 */
import { createDb } from "@agent-code/db";

import { buildApp } from "../apps/api/src/app";
import { createRateLimiter } from "../apps/api/src/external-rate-limit";
import { beijingWallToUtc } from "../apps/api/src/opening-at";
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";
export type DemoPilotReviewOptions = {
  apiBase: string;
  adminToken: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  shopName?: string;
};

export type DemoPilotReviewResult = {
  agentId: string;
  pendingReply: string;
  rejectReasonSeen: string;
  stillHiddenAfterReject: string;
  afterApproveReply: string;
  buyHasDemoUrl: boolean;
};

async function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

type AskBody = { reply?: string; merchants?: Array<{ mobile_entries?: Array<{ url?: string | null }> }> };
type ShopBody = { shop?: { rejection_reason?: string | null; status_label?: string; review_status?: string } };

export async function runDemoPilotReview(options: DemoPilotReviewOptions): Promise<DemoPilotReviewResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const name = options.shopName ?? "审店烟雾茶饮";
  const adminAuth = { authorization: `Bearer ${options.adminToken}` };
  const admin = { ...adminAuth, "content-type": "application/json" };
  const session = `demo-p24-${Date.now().toString(36)}`;
  const ask = async (question: string): Promise<AskBody> => {
    const res = await requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, session_id: `${session}-${Math.random().toString(36).slice(2, 8)}` }),
    });
    if (res.status !== 200) throw new Error(`mall-ask ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as AskBody;
  };

  log("1) 运营建店，店主改资料并提交待审…");
  const created = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      name,
      category: "茶饮",
      floor: 3,
      opening_hours: "10:00-22:00",
      description: "审店烟雾（演示）",
      faq: [{ q: "能外送吗", a: "不外送" }],
      miniapp_url: "https://example.com/demo/pilot-review",
      mobile_entries: [
        {
          platform: "app",
          label: "演示链接，非真实下单",
          search_hint: name,
          url: "https://example.com/demo/pilot-review",
          verified: true,
        },
      ],
    }),
  });
  if (created.status !== 201) throw new Error(`建店失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const { agent_id: agentId, shop_token } = created.body as { agent_id: string; shop_token: string };
  const shopAuth = { authorization: `Bearer ${shop_token}` };
  const shopJson = { ...shopAuth, "content-type": "application/json" };

  const patched = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: shopJson,
    body: JSON.stringify({ description: "店主改过的简介" }),
  });
  if (patched.status !== 200) throw new Error(`店主改资料失败 ${patched.status}`);
  const submitted = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}/submit`, {
    method: "POST",
    headers: shopAuth,
  });
  if (submitted.status !== 200) throw new Error(`提交审核失败 ${submitted.status}`);
  const pending = await ask(`问问${name}营业到几点`);
  log(`2) 待审顾客问：${pending.reply ?? ""}`);
  if (!/没找到这家店/.test(pending.reply ?? "")) {
    throw new Error(`待审店不应被顾客问到，实际：${pending.reply ?? ""}`);
  }
  const queue = await requestJson(fetchImpl, `${base}/api/admin/mall/reviews/pending`, { headers: adminAuth });
  const queued = (queue.body as { shops?: Array<{ name: string }> }).shops ?? [];
  if (!queued.some((shop) => shop.name === name)) throw new Error("待审列表没有这家店");
  log(`   待审列表含 ${name}`);

  log("3) 运营驳回并写原因…");
  const reason = "简介太短，请补一句营业说明";
  const rejected = await requestJson(fetchImpl, `${base}/api/admin/mall/generic-merchants/${agentId}/reject`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ reason }),
  });
  if (rejected.status !== 200) throw new Error(`驳回失败 ${rejected.status}`);
  const shopView = await requestJson(fetchImpl, `${base}/api/admin/mall/shop/me`, { headers: shopAuth });
  const seen = (shopView.body as ShopBody).shop;
  log(`4) 店主看见：${seen?.status_label ?? ""} / ${seen?.rejection_reason ?? ""}`);
  if (!seen?.rejection_reason || !seen.rejection_reason.includes("简介太短")) {
    throw new Error(`驳回原因店主不可见：${JSON.stringify(seen)}`);
  }
  const stillHidden = await ask(`问问${name}营业到几点`);
  if (!/没找到这家店/.test(stillHidden.reply ?? "")) {
    throw new Error(`驳回后仍不该被顾客问到，实际：${stillHidden.reply ?? ""}`);
  }

  log("5) 店主改完再提，运营通过…");
  const fixed = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: shopJson,
    body: JSON.stringify({ description: "店主改过的简介，每天十点到十点，不外送。" }),
  });
  if (fixed.status !== 200) throw new Error(`再改失败 ${fixed.status}`);
  const resubmit = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}/submit`, {
    method: "POST",
    headers: shopAuth,
  });
  if (resubmit.status !== 200) throw new Error(`再提交失败 ${resubmit.status}`);
  const approved = await requestJson(fetchImpl, `${base}/api/admin/mall/generic-merchants/${agentId}/approve`, {
    method: "POST",
    headers: adminAuth,
  });
  if (approved.status !== 200) throw new Error(`通过失败 ${approved.status}`);
  const after = await ask(`问问${name}营业到几点`);
  log(`6) 通过后：${after.reply ?? ""}`);
  if (!(after.reply ?? "").includes("22:00")) {
    throw new Error(`通过后应能问到营业时间，实际：${after.reply ?? ""}`);
  }

  const buy = await ask(`问问${name}帮我买一杯`);
  const dump = JSON.stringify(buy);
  const buyHasDemoUrl = dump.includes("https://example.com/demo/pilot-review");
  log(`7) 想买：${buy.reply ?? ""}（演示链出现=${buyHasDemoUrl}）`);
  if (!buyHasDemoUrl) {
    throw new Error("通过后想买应出现 example.com 演示链，且不可点未核验外链");
  }
  if (!/不办理/.test(buy.reply ?? "")) {
    throw new Error(`想买应硬拒代下单，实际：${buy.reply ?? ""}`);
  }
  log("本演示只连接：不下单、不付款、不预约。结束。");

  return {
    agentId,
    pendingReply: pending.reply ?? "",
    rejectReasonSeen: seen?.rejection_reason ?? "",
    stillHiddenAfterReject: stillHidden.reply ?? "",
    afterApproveReply: after.reply ?? "",
    buyHasDemoUrl,
  };
}

function injectFetch(app: { inject: (opts: Record<string, unknown>) => Promise<{ body: string; statusCode: number }> }): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const injected = await app.inject({
      method: (init?.method as "GET" | "POST" | "PATCH" | undefined) ?? "GET",
      url: url.replace(/^https?:\/\/[^/]+/, ""),
      headers: init?.headers as Record<string, string> | undefined,
      payload: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(injected.body, {
      status: injected.statusCode,
      headers: { "content-type": "application/json" },
    });
  };
}

/** C40d：无活服务时用测试库 + 假模型进程内跑，供 CI / `pnpm demo:pilot-review` 复制即绿。 */
export async function runDemoPilotReviewLocal(options?: {
  log?: (line: string) => void;
  shopName?: string;
}): Promise<DemoPilotReviewResult> {
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const adminToken = process.env.ADMIN_TOKEN?.trim() || "ci-demo-pilot-review-admin";
  const db = createDb(testUrl);
  const limiter = () => createRateLimiter({ limit: 2000 });
  const bootstrap = buildApp({
    logger: false,
    db,
    adminToken,
    apiBaseUrl: "http://localhost:4000",
    externalRateLimiter: limiter(),
    messageRateLimiter: limiter(),
    messageIpRateLimiter: limiter(),
    externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
  });
  const created = await bootstrap.inject({
    method: "POST",
    url: "/api/admin/external-clients",
    headers: { authorization: `Bearer ${adminToken}` },
    payload: { name: `demo-pilot-review-${Date.now().toString(36)}`, allowedSkills: ["ask"] },
  });
  if (created.statusCode !== 201) {
    await bootstrap.close();
    await db.$client.end();
    throw new Error(`建凭证失败 ${created.statusCode}: ${created.body}`);
  }
  const cred = created.json() as { token: string };
  await bootstrap.close();

  const app = buildApp({
    logger: false,
    db,
    adminToken,
    apiBaseUrl: "http://localhost:4000",
    externalRateLimiter: limiter(),
    messageRateLimiter: limiter(),
    messageIpRateLimiter: limiter(),
    externalNow: () => beijingWallToUtc("2026-10-08", "14:00"),
    personalClientToken: cred.token,
  });
  try {
    return await runDemoPilotReview({
      apiBase: "http://localhost:4000",
      adminToken,
      shopName: options?.shopName ?? `审店烟雾${Date.now().toString(36).slice(-4)}`,
      log: options?.log ?? console.log,
      fetchImpl: injectFetch(app),
    });
  } finally {
    await app.close();
    await db.$client.end();
  }
}

async function main(): Promise<void> {
  const { config } = await import("dotenv");
  config();
  const liveBase = process.env.AGENTCODE_API_BASE?.trim();
  if (liveBase) {
    const adminToken = process.env.ADMIN_TOKEN;
    if (!adminToken) throw new Error("缺少 ADMIN_TOKEN（.env）");
    await runDemoPilotReview({
      apiBase: liveBase,
      adminToken,
      shopName: `审店烟雾${Date.now().toString(36).slice(-4)}`,
    });
    return;
  }
  await runDemoPilotReviewLocal();
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-pilot-review.ts") || process.argv[1].endsWith("demo-pilot-review.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:pilot-review] 失败：", error);
    process.exitCode = 1;
  });
}
