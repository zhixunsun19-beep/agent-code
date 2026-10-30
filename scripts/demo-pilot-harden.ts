/**
 * C38g：试点加固收口演示（改楼层 → 贴核验链 → 审店驳回/通过 → 演示店可点链 → 实店无瞎链）。
 *
 *   pnpm demo:pilot-harden
 *
 * 本演示只连接：不下单、不付款、不预约。
 */
export type DemoPilotHardenOptions = {
  apiBase: string;
  adminToken: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  shopName?: string;
};

export type DemoPilotHardenResult = {
  agentId: string;
  floorReply: string;
  pendingReply: string;
  rejectReasonSeen: string;
  afterApproveReply: string;
  buyHasVerifiedUrl: boolean;
  demoClothingHasUrl: boolean;
  demoJewelryHasUrl: boolean;
  coachBuyHasInventedUrl: boolean;
  forgeVerifiedStatus: number;
  dirtyHttpStatus: number;
  offAllowlistStatus: number;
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
type ShopBody = { shop?: { rejection_reason?: string | null; status_label?: string } };

const HARDEN_URL = "https://example.com/demo/pilot-harden";

export async function runDemoPilotHarden(options: DemoPilotHardenOptions): Promise<DemoPilotHardenResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const name = options.shopName ?? "试点加固茶饮店";
  const adminAuth = { authorization: `Bearer ${options.adminToken}` };
  const admin = { ...adminAuth, "content-type": "application/json" };
  const session = `demo-p24g-${Date.now().toString(36)}`;
  const ask = async (question: string): Promise<AskBody> => {
    const res = await requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, session_id: `${session}-${Math.random().toString(36).slice(2, 8)}` }),
    });
    if (res.status !== 200) throw new Error(`mall-ask ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as AskBody;
  };

  log("1) 运营建店并改楼层…");
  const created = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({
      name,
      category: "茶饮",
      floor: 1,
      unit_number: "未核·演示",
      opening_hours: "10:00-22:00",
      description: "试点加固（演示）",
      faq: [{ q: "能外送吗", a: "不外送" }],
      mobile_entries: [{ platform: "wechat_mp", label: "微信搜：试点加固", search_hint: name }],
    }),
  });
  if (created.status !== 201) throw new Error(`建店失败 ${created.status}: ${JSON.stringify(created.body)}`);
  const { agent_id: agentId, shop_token } = created.body as { agent_id: string; shop_token: string };
  const shopAuth = { authorization: `Bearer ${shop_token}` };
  const shopJson = { ...shopAuth, "content-type": "application/json" };

  const floorPatch = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: admin,
    body: JSON.stringify({ floor: 4, unit_number: "运营核验·4F（C38g）" }),
  });
  if (floorPatch.status !== 200) throw new Error(`改楼层失败 ${floorPatch.status}`);

  log("2) 店主提交待审，顾客不可见…");
  const submitted = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}/submit`, {
    method: "POST",
    headers: shopAuth,
  });
  if (submitted.status !== 200) throw new Error(`提交审核失败 ${submitted.status}`);
  const pending = await ask(`问问${name}营业到几点`);
  const queue = await requestJson(fetchImpl, `${base}/api/admin/mall/reviews/pending`, { headers: adminAuth });
  const queued = (queue.body as { shops?: Array<{ name: string }> }).shops ?? [];
  if (!queued.some((shop) => shop.name === name)) throw new Error("待审列表没有这家店");

  log("3) 运营驳回，店主看见原因…");
  const reason = "简介太短，请补一句营业说明";
  const rejected = await requestJson(fetchImpl, `${base}/api/admin/mall/generic-merchants/${agentId}/reject`, {
    method: "POST",
    headers: admin,
    body: JSON.stringify({ reason }),
  });
  if (rejected.status !== 200) throw new Error(`驳回失败 ${rejected.status}`);
  const shopView = await requestJson(fetchImpl, `${base}/api/admin/mall/shop/me`, { headers: shopAuth });
  const seen = (shopView.body as ShopBody).shop;

  log("4) 再提并通过，贴已核验演示链…");
  const fixed = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: shopJson,
    body: JSON.stringify({ description: "试点加固茶饮，每天十点到十点，不外送。" }),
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

  const paste = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: admin,
    body: JSON.stringify({
      mobile_entries: [
        {
          platform: "app",
          label: "演示链接，非真实下单",
          search_hint: name,
          url: HARDEN_URL,
          verified: true,
        },
      ],
    }),
  });
  if (paste.status !== 200) throw new Error(`贴核验链失败 ${paste.status}: ${JSON.stringify(paste.body)}`);

  const floorReply = (await ask(`${name}在几楼`)).reply ?? "";
  const after = await ask(`问问${name}营业到几点`);
  const buy = await ask(`帮我下单${name}`);
  const buyHasVerifiedUrl = JSON.stringify(buy).includes(HARDEN_URL);
  log(`5) 楼层：${floorReply}`);
  log(`   通过后：${after.reply ?? ""}`);
  log(`   想买演示链出现=${buyHasVerifiedUrl}`);

  const clothing = await ask("帮我下单演示·示例服装");
  const jewelry = await ask("帮我下单演示·示例首饰");
  const coach = await ask("帮我在COACH下单");
  const demoClothingHasUrl = JSON.stringify(clothing).includes("example.com/demo/clothing");
  const demoJewelryHasUrl = JSON.stringify(jewelry).includes("example.com/demo/jewelry");
  const coachDump = JSON.stringify(coach);
  const coachBuyHasInventedUrl = /coach\.com|uniqlo\.com|javascript:/i.test(coachDump);
  log(`6) 演示服装链=${demoClothingHasUrl} 演示首饰链=${demoJewelryHasUrl} 实店COACH瞎链=${coachBuyHasInventedUrl}`);

  log("7) 攻击：店主伪造 verified / http / 白名单外…");
  const forge = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: shopJson,
    body: JSON.stringify({
      mobile_entries: [
        {
          platform: "app",
          label: "演示链接，非真实下单",
          search_hint: name,
          url: HARDEN_URL,
          verified: true,
        },
      ],
    }),
  });
  const dirtyHttp = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: admin,
    body: JSON.stringify({
      mobile_entries: [
        {
          platform: "app",
          label: "演示链接，非真实下单",
          search_hint: name,
          url: "http://example.com/demo/pilot-harden",
          verified: true,
        },
      ],
    }),
  });
  const offAllowlist = await requestJson(fetchImpl, `${base}/api/admin/mall/shop-onboard/${agentId}`, {
    method: "PATCH",
    headers: admin,
    body: JSON.stringify({
      mobile_entries: [
        {
          platform: "app",
          label: "假核验",
          search_hint: name,
          url: "https://evil.test/fake",
          verified: true,
        },
      ],
    }),
  });
  log(`   伪造verified=${forge.status} http=${dirtyHttp.status} 白名单外=${offAllowlist.status}`);
  log("本演示只连接：不下单、不付款、不预约。结束。");

  return {
    agentId,
    floorReply,
    pendingReply: pending.reply ?? "",
    rejectReasonSeen: seen?.rejection_reason ?? "",
    afterApproveReply: after.reply ?? "",
    buyHasVerifiedUrl,
    demoClothingHasUrl,
    demoJewelryHasUrl,
    coachBuyHasInventedUrl,
    forgeVerifiedStatus: forge.status,
    dirtyHttpStatus: dirtyHttp.status,
    offAllowlistStatus: offAllowlist.status,
  };
}

async function main(): Promise<void> {
  const { config } = await import("dotenv");
  config();
  const adminToken = process.env.ADMIN_TOKEN;
  if (!adminToken) throw new Error("缺少 ADMIN_TOKEN（.env）");
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoPilotHarden({
    apiBase,
    adminToken,
    shopName: `试点加固${Date.now().toString(36).slice(-4)}`,
  });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-pilot-harden.ts") || process.argv[1].endsWith("demo-pilot-harden.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:pilot-harden] 失败：", error);
    process.exitCode = 1;
  });
}
