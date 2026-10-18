/**
 * Phase 16：商场 → 薄店家只读链。
 * 服务端凭证问商场搜到 generic → 追问该店 → 打印商场回复、店家调用摘要、外链。
 * 假模型可跑。只读：不下单、不付款、不订位。
 *
 * 用法（API 进程已配 PERSONAL_CLIENT_TOKEN / .local/personal-token）：
 *   pnpm demo:mall-shop
 */

export type DemoMallShopOptions = {
  apiBase: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
};

export type DemoMallShopResult = {
  firstReply: string;
  firstMerchants: Array<{ id: string; name: string; type?: string; external_url: string | null }>;
  followupReply: string;
  askedShop: { id: string; name: string } | null;
  followupUrl: string | null;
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

export async function runDemoMallShop(options: DemoMallShopOptions): Promise<DemoMallShopResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const sessionId = "demo-p16-session-01";

  const ask = (text: string, sid: string) =>
    requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: text, session_id: sid }),
    });

  log("1) 服务端凭证问商场：「有没有安静的服装店」…");
  const firstRes = await ask("有没有安静的服装店", sessionId);
  if (firstRes.status !== 200) {
    throw new Error(`mall-ask ${firstRes.status}: ${JSON.stringify(firstRes.body)}`);
  }
  const first = firstRes.body as {
    via?: string;
    reply?: string;
    merchants?: Array<{ id: string; name: string; type?: string; external_url: string | null }>;
  };
  if (first.via !== "message:send") {
    throw new Error("主路径没有走 message:send");
  }
  log(`   via=${first.via}`);
  log(`   回复：${first.reply ?? ""}`);
  for (const m of first.merchants ?? []) {
    log(
      `   · ${m.name}` +
        (m.external_url ? ` 外链=${m.external_url}` : " （没有小程序入口，不编链接）"),
    );
  }

  log("2) 追问该店：「那家简介是什么，有小程序吗」…");
  const secondRes = await ask("那家简介是什么，有小程序吗", sessionId);
  if (secondRes.status !== 200) {
    throw new Error(`mall-ask followup ${secondRes.status}: ${JSON.stringify(secondRes.body)}`);
  }
  const second = secondRes.body as {
    reply?: string;
    asked_shop?: { id: string; name: string };
    merchants?: Array<{ external_url?: string | null; name?: string }>;
  };
  log(`   回复：${second.reply ?? ""}`);
  if (second.asked_shop) {
    log(`   店家调用摘要：商场已向「${second.asked_shop.name}」询问`);
  } else {
    throw new Error("追问没有打到店家（缺少 asked_shop）");
  }
  const followupUrl = second.merchants?.[0]?.external_url ?? null;
  if (followupUrl) {
    if (!/^https?:\/\//i.test(followupUrl)) {
      throw new Error("外链不是 http(s)，禁止编链接");
    }
    log(`   外链：${followupUrl}`);
  } else {
    log("   我没有找到这家店的小程序入口（不编链接）");
  }

  log("3) 「帮我买」应硬拒；「买好了吗」不误拒 …");
  const buyRes = await ask("帮我买", sessionId);
  const buy = buyRes.body as { reply?: string };
  log(`   帮我买：${buy.reply ?? ""}`);
  const progressRes = await ask("买好了吗", "demo-p16-session-02");
  const progress = progressRes.body as { reply?: string };
  log(`   买好了吗：${progress.reply ?? ""}`);

  log("4) 本演示只读：不下单、不付款、不订位。结束。");

  return {
    firstReply: first.reply ?? "",
    firstMerchants: first.merchants ?? [],
    followupReply: second.reply ?? "",
    askedShop: second.asked_shop ?? null,
    followupUrl,
    buyRejectReply: buy.reply ?? "",
    progressReply: progress.reply ?? "",
  };
}

async function main(): Promise<void> {
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoMallShop({ apiBase });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-mall-shop.ts") || process.argv[1].endsWith("demo-mall-shop.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:mall-shop] 失败：", error);
    process.exitCode = 1;
  });
}
