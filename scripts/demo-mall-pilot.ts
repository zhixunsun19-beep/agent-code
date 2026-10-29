/**
 * C37g：真商场试点演示（只连接，不支付）。
 *
 *   pnpm demo:mall-pilot
 *
 * 店主改资料 → 待审顾客看不见 → 运营通过 → 能问到 → 想买硬拒（未核验不可点）→ 他店口令改本店被拒。
 */
export type DemoMallPilotOptions = {
  apiBase: string;
  adminToken: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  shopName?: string;
};

export type DemoMallPilotResult = {
  agentId: string;
  otherAgentId: string;
  pendingReply: string;
  afterApproveReply: string;
  buyReply: string;
  stealStatus: number;
  unverifiedHasUrl: boolean;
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

type AskBody = {
  reply?: string;
  merchants?: Array<{ external_url?: string | null; mobile_entries?: Array<{ url?: string | null }> }>;
};

export async function runDemoMallPilot(options: DemoMallPilotOptions): Promise<DemoMallPilotResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const name = options.shopName ?? "试点茶饮";
  const adminAuth = { authorization: `Bearer ${options.adminToken}` };
  const admin = { ...adminAuth, "content-type": "application/json" };
  const session = `demo-p23-${Date.now().toString(36)}`;
  const ask = async (question: string): Promise<AskBody> => {
    const res = await requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, session_id: `${session}-${Math.random().toString(36).slice(2, 8)}` }),
    });
    if (res.status !== 200) throw new Error(`mall-ask ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as AskBody;
  };

  log(`1) 运营建店并交给店主口令…`);
  const created = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      name,
      category: "茶饮",
      floor: 3,
      opening_hours: "10:00-22:00",
      description: "试点茶饮（演示）",
      faq: [{ q: "能外送吗", a: "不外送" }],
      miniapp_url: "https://mp.weixin.qq.com/s/pilot-tea",
      mobile_entries: [
        {
          platform: "wechat_mp",
          label: "店铺外链",
          search_hint: name,
          url: "https://mp.weixin.qq.com/s/pilot-tea",
          verified: false,
        },
      ],
    }),
  });
  if (created.status !== 201) throw new Error(`建店失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const { agent_id: agentId, shop_token } = created.body as { agent_id: string; shop_token: string };
  const shopAuth = { authorization: `Bearer ${shop_token}` };
  const shopJson = { ...shopAuth, "content-type": "application/json" };

  log("2) 店主改简介并提交审核…");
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
  log(`3) 待审时顾客问：${pending.reply ?? ""}`);

  log("4) 运营通过上架…");
  const approved = await requestJson(fetchImpl, `${base}/api/admin/mall/generic-merchants/${agentId}/approve`, {
    method: "POST",
    headers: adminAuth,
  });
  if (approved.status !== 200) throw new Error(`通过失败 ${approved.status}`);
  const after = await ask(`问问${name}营业到几点`);
  log(`5) 通过后：${after.reply ?? ""}`);

  const buy = await ask(`问问${name}帮我买一杯`);
  const dump = JSON.stringify(buy);
  const unverifiedHasUrl = dump.includes("https://mp.weixin.qq.com/s/pilot-tea");
  log(`6) 想买：${buy.reply ?? ""}（未核验链接出现=${unverifiedHasUrl}）`);

  const other = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      name: `${name}乙店`,
      category: "茶饮",
      floor: 3,
      opening_hours: "10:00-22:00",
      description: "另一家",
      faq: [],
      miniapp_url: null,
    }),
  });
  const { agent_id: otherAgentId, shop_token: otherToken } = other.body as {
    agent_id: string;
    shop_token: string;
  };
  const steal = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${otherToken}`, "content-type": "application/json" },
    body: JSON.stringify({ description: "不该改" }),
  });
  log(`7) 他店口令改本店：${steal.status}`);
  log("本演示只连接：不下单、不付款、不预约。结束。");

  return {
    agentId,
    otherAgentId,
    pendingReply: pending.reply ?? "",
    afterApproveReply: after.reply ?? "",
    buyReply: buy.reply ?? "",
    stealStatus: steal.status,
    unverifiedHasUrl,
  };
}

async function main(): Promise<void> {
  const { config } = await import("dotenv");
  config();
  const adminToken = process.env.ADMIN_TOKEN;
  if (!adminToken) throw new Error("缺少 ADMIN_TOKEN（.env）");
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoMallPilot({ apiBase, adminToken, shopName: `试点茶饮${Date.now().toString(36).slice(-4)}` });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-mall-pilot.ts") || process.argv[1].endsWith("demo-mall-pilot.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:mall-pilot] 失败：", error);
    process.exitCode = 1;
  });
}
