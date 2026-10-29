/**
 * Phase 19：店家自助开通演示（只读；假模型 / 本地服务都能跑）。
 *
 *   pnpm demo:shop-onboard
 *
 * 建「测试茶饮店」→ 未上架时问不到 → 上架 → 问营业时间 / 外送（有答）/ 会员卡（店家没提到）
 * → 和服装店对比 → 「帮我买」被拒给小程序按钮 → 下架后问不到 → 删掉演示店的问答痕迹不做（只下架）。
 * 需要环境变量 ADMIN_TOKEN（只在请求头里用，不打印）。
 */

export type DemoShopOnboardOptions = {
  apiBase: string;
  adminToken: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  shopName?: string;
};

export type DemoShopOnboardResult = {
  agentId: string;
  beforePublishReply: string;
  hoursReply: string;
  deliveryAnswer: string;
  memberAnswer: string;
  compareShopNames: string[];
  buyReply: string;
  afterUnpublishReply: string;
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
  shop_qa?: Array<{ question: string; answer: string }>;
  compare_blocks?: Array<{ name: string }>;
};

export async function runDemoShopOnboard(options: DemoShopOnboardOptions): Promise<DemoShopOnboardResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const name = options.shopName ?? "测试茶饮店";
  const admin = { authorization: `Bearer ${options.adminToken}`, "content-type": "application/json" };
  const session = `demo-p19-${Date.now().toString(36)}`;
  const ask = async (question: string): Promise<AskBody> => {
    const res = await requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, session_id: `${session}-${Math.random().toString(36).slice(2, 8)}` }),
    });
    if (res.status !== 200) throw new Error(`mall-ask ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as AskBody;
  };

  log(`1) 后台填表建「${name}」（未上架）…`);
  const created = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      name,
      category: "茶饮",
      floor: 3,
      unit_number: "L3-08",
      opening_hours: "10:00-22:00",
      description: "手作果茶（演示用）",
      faq: [{ q: "能外送吗", a: "不外送" }],
      miniapp_url: "https://mp.weixin.qq.com/s/demo-tea",
      mobile_entries: [
        {
          platform: "wechat_mp",
          label: "店铺外链",
          search_hint: name,
          url: "https://mp.weixin.qq.com/s/demo-tea",
          verified: true,
        },
      ],
    }),
  });
  if (created.status !== 201) throw new Error(`建店失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const agentId = (created.body as { agent_id: string }).agent_id;
  log(`   已保存，未上架（agent ${agentId}）`);

  const before = await ask(`问问${name}营业到几点`);
  log(`2) 未上架时问：${before.reply ?? ""}`);

  const submitted = await requestJson(
    fetchImpl,
    `${base}/api/admin/mall/shop-onboard/${agentId}/submit`,
    { method: "POST", headers: { authorization: admin.authorization } },
  );
  if (submitted.status !== 200) {
    throw new Error(`提交审核失败 ${submitted.status}: ${JSON.stringify(submitted.body)}`);
  }
  const pub = await requestJson(
    fetchImpl,
    `${base}/api/admin/mall/generic-merchants/${agentId}/approve`,
    { method: "POST", headers: { authorization: admin.authorization } },
  );
  if (pub.status !== 200) throw new Error(`审批上架失败 ${pub.status}`);
  log("3) 已上架");

  const hours = await ask(`问问${name}营业到几点`);
  log(`4) 营业时间：${hours.reply ?? ""}`);
  const delivery = await ask(`问问${name}能外送吗`);
  const member = await ask(`问问${name}有会员卡吗`);
  log(`5) 外送：${delivery.shop_qa?.[0]?.answer ?? ""}；会员卡：${member.shop_qa?.[0]?.answer ?? ""}`);
  const compare = await ask(`对比一下${name}和示例服装`);
  const compareShopNames = (compare.compare_blocks ?? []).map((b) => b.name);
  log(`6) 对比：${compareShopNames.join(" vs ")}`);
  const buy = await ask(`问问${name}帮我买一杯`);
  log(`7) 帮我买：${buy.reply ?? ""}`);

  const unpub = await requestJson(fetchImpl, `${base}/api/admin/mall/generic-merchants/${agentId}/unpublish`, {
    method: "POST",
    headers: { authorization: admin.authorization },
  });
  if (unpub.status !== 200) throw new Error(`下架失败 ${unpub.status}`);
  const after = await ask(`问问${name}营业到几点`);
  log(`8) 下架后问：${after.reply ?? ""}`);
  log("本演示只读：不下单、不付款、不预约。结束。");

  return {
    agentId,
    beforePublishReply: before.reply ?? "",
    hoursReply: hours.reply ?? "",
    deliveryAnswer: delivery.shop_qa?.[0]?.answer ?? "",
    memberAnswer: member.shop_qa?.[0]?.answer ?? "",
    compareShopNames,
    buyReply: buy.reply ?? "",
    afterUnpublishReply: after.reply ?? "",
  };
}

async function main(): Promise<void> {
  const { config } = await import("dotenv");
  config();
  const adminToken = process.env.ADMIN_TOKEN;
  if (!adminToken) throw new Error("缺少 ADMIN_TOKEN（.env）");
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoShopOnboard({ apiBase, adminToken, shopName: `测试茶饮店${Date.now().toString(36).slice(-4)}` });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-shop-onboard.ts") || process.argv[1].endsWith("demo-shop-onboard.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:shop-onboard] 失败：", error);
    process.exitCode = 1;
  });
}
