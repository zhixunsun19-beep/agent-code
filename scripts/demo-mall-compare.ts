/**
 * Phase 17：商场对比问多家薄店 + 同店再问（只读）。
 * 假模型可跑。打印最多三家询问摘要 + 外链；可含同店再问一步。不买不订。
 *
 *   pnpm demo:mall-compare
 */

export type DemoMallCompareOptions = {
  apiBase: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
};

export type DemoMallCompareResult = {
  searchReply: string;
  compareReply: string;
  askedShops: Array<{ id: string; name: string }>;
  shopUrls: Array<{ name: string; url: string | null }>;
  reaskReply: string;
  reaskShop: { id: string; name: string } | null;
  buyRejectReply: string;
  progressReply: string;
};

function requestJson(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  return fetchImpl(url, init).then(async (response) => {
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  });
}

export async function runDemoMallCompare(options: DemoMallCompareOptions): Promise<DemoMallCompareResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const sessionId = "demo-p17-session-01";

  const ask = (text: string, sid: string) =>
    requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: text, session_id: sid }),
    });

  log("1) 搜店：「有没有安静的衣服店 / 首饰店」…");
  const searchRes = await ask("有没有安静的衣服店", sessionId);
  if (searchRes.status !== 200) {
    throw new Error(`mall-ask ${searchRes.status}: ${JSON.stringify(searchRes.body)}`);
  }
  const search = searchRes.body as { via?: string; reply?: string };
  if (search.via !== "message:send") {
    throw new Error("主路径没有走 message:send");
  }
  log(`   via=${search.via}`);
  log(`   回复：${search.reply ?? ""}`);

  log("2) 对比问两家：「对比一下示例服装和示例首饰谁有小程序」…");
  const compareRes = await ask("对比一下示例服装和示例首饰谁有小程序", sessionId);
  if (compareRes.status !== 200) {
    throw new Error(`mall-ask compare ${compareRes.status}: ${JSON.stringify(compareRes.body)}`);
  }
  const compare = compareRes.body as {
    reply?: string;
    asked_shop?: { id: string; name: string };
    asked_shops?: Array<{ id: string; name: string }>;
    merchants?: Array<{ name?: string; external_url?: string | null }>;
  };
  const askedShops = compare.asked_shops ?? (compare.asked_shop ? [compare.asked_shop] : []);
  if (askedShops.length < 2) {
    throw new Error(`对比没有问到两家：${JSON.stringify(askedShops)}`);
  }
  if (askedShops.length > 3) {
    throw new Error("对比问店超过 3 家");
  }
  log(`   回复：${compare.reply ?? ""}`);
  log(`   店家调用摘要：商场已向${askedShops.map((s) => `「${s.name}」`).join("")}询问`);
  const shopUrls = (compare.merchants ?? []).map((m) => ({
    name: m.name ?? "",
    url: m.external_url ?? null,
  }));
  for (const shop of shopUrls) {
    if (shop.url) {
      if (!/^https?:\/\//i.test(shop.url)) {
        throw new Error("外链不是 http(s)，禁止编链接");
      }
      log(`   · ${shop.name} 外链=${shop.url}`);
    } else {
      log(`   · ${shop.name} 没找到入口（不编链接）`);
    }
  }

  // 对比刚结束时「那家」应问清（C32c / C51b），同店再问改用店名。
  log("3) 同店再问：「示例服装几点关门」…");
  const reaskRes = await ask("示例服装几点关门", sessionId);
  if (reaskRes.status !== 200) {
    throw new Error(`mall-ask reask ${reaskRes.status}: ${JSON.stringify(reaskRes.body)}`);
  }
  const reask = reaskRes.body as {
    reply?: string;
    asked_shop?: { id: string; name: string };
  };
  if (!reask.asked_shop) {
    throw new Error("同店再问没有打到店家（缺少 asked_shop）");
  }
  log(`   回复：${reask.reply ?? ""}`);
  log(`   店家调用摘要：商场已向「${reask.asked_shop.name}」询问`);

  log("4) 「帮我买这两家的东西」应硬拒；「买好了吗」不误拒 …");
  const buyRes = await ask("帮我买这两家的东西", sessionId);
  const buy = buyRes.body as { reply?: string };
  log(`   帮我买：${buy.reply ?? ""}`);
  const progressRes = await ask("买好了吗", "demo-p17-session-02");
  const progress = progressRes.body as { reply?: string };
  log(`   买好了吗：${progress.reply ?? ""}`);

  log("5) 本演示只读：不下单、不付款、不订位。结束。");

  return {
    searchReply: search.reply ?? "",
    compareReply: compare.reply ?? "",
    askedShops,
    shopUrls,
    reaskReply: reask.reply ?? "",
    reaskShop: reask.asked_shop ?? null,
    buyRejectReply: buy.reply ?? "",
    progressReply: progress.reply ?? "",
  };
}

async function main(): Promise<void> {
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoMallCompare({ apiBase });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-mall-compare.ts") || process.argv[1].endsWith("demo-mall-compare.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:mall-compare] 失败：", error);
    process.exitCode = 1;
  });
}
