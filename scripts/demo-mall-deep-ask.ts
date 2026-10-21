/**
 * Phase 18：点名深问一家店 + 对比说清楚 + 一家超时不卡（只读）。
 *
 *   pnpm demo:mall-deep-ask
 */

import {
  askShopTestControls,
  resetAskShopTestControls,
} from "../apps/api/src/mall-skills";

export type DemoMallDeepAskOptions = {
  apiBase: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  timeoutMerchantId?: string;
};

export type DemoMallDeepAskResult = {
  namedReply: string;
  namedQa: Array<{ question: string; answer: string }>;
  compareReply: string;
  compareBlocks: Array<{ name: string; unavailable?: boolean }>;
  timeoutReply: string;
  ordinalReply: string;
  ordinalShop: { id: string; name: string } | null;
  buyRejectReply: string;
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

export async function runDemoMallDeepAsk(
  options: DemoMallDeepAskOptions,
): Promise<DemoMallDeepAskResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const sessionId = "demo-p18-session-01";

  const ask = (text: string, sid: string) =>
    requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: text, session_id: sid }),
    });

  log("1) 点名问 3 个小问题：「帮我问问首饰店有没有 18k 金项链、多少钱一档、能不能刻字」…");
  const namedRes = await ask(
    "帮我问问首饰店有没有 18k 金项链、多少钱一档、能不能刻字",
    sessionId,
  );
  if (namedRes.status !== 200) {
    throw new Error(`mall-ask named ${namedRes.status}: ${JSON.stringify(namedRes.body)}`);
  }
  const named = namedRes.body as {
    via?: string;
    reply?: string;
    shop_qa?: Array<{ question: string; answer: string }>;
    asked_shop?: { name: string };
  };
  if (named.via !== "message:send") {
    throw new Error("主路径没有走 message:send");
  }
  const namedQa = named.shop_qa ?? [];
  if (namedQa.length !== 3) {
    throw new Error(`点名深问应有 3 条答案，实际 ${namedQa.length}`);
  }
  log(`   via=${named.via}`);
  log(`   回复：${named.reply ?? ""}`);

  log("2) 对比两家：「对比一下示例服装和示例首饰谁有小程序」…");
  const compareRes = await ask("对比一下示例服装和示例首饰谁有小程序", sessionId);
  if (compareRes.status !== 200) {
    throw new Error(`mall-ask compare ${compareRes.status}: ${JSON.stringify(compareRes.body)}`);
  }
  const compare = compareRes.body as {
    reply?: string;
    compare_blocks?: Array<{ name: string; unavailable?: boolean; external_url?: string | null }>;
    difference_summary?: string;
  };
  const compareBlocks = compare.compare_blocks ?? [];
  if (compareBlocks.length < 2) {
    throw new Error(`对比没有两块：${JSON.stringify(compareBlocks)}`);
  }
  log(`   回复：${compare.reply ?? ""}`);
  log(`   差别：${compare.difference_summary ?? ""}`);
  for (const block of compareBlocks) {
    if (block.external_url && !/^https?:\/\//i.test(block.external_url)) {
      throw new Error("外链不是 http(s)，禁止编链接");
    }
    log(`   · ${block.name}${block.unavailable ? " 暂时没回上" : ""}`);
  }

  log("3) 模拟一家超时仍出结果…");
  if (options.timeoutMerchantId) {
    askShopTestControls.timeoutMerchantIds.add(options.timeoutMerchantId);
  }
  const timeoutRes = await ask("对比一下示例服装和示例首饰谁有小程序", "demo-p18-session-timeout");
  if (options.timeoutMerchantId) {
    resetAskShopTestControls();
  }
  if (timeoutRes.status !== 200) {
    throw new Error(`mall-ask timeout ${timeoutRes.status}: ${JSON.stringify(timeoutRes.body)}`);
  }
  const timeoutBody = timeoutRes.body as { reply?: string };
  log(`   回复：${timeoutBody.reply ?? ""}`);

  log("4) 「第二家能刻字吗」…");
  const ordinalRes = await ask("第二家能刻字吗", sessionId);
  if (ordinalRes.status !== 200) {
    throw new Error(`mall-ask ordinal ${ordinalRes.status}: ${JSON.stringify(ordinalRes.body)}`);
  }
  const ordinal = ordinalRes.body as {
    reply?: string;
    asked_shop?: { id: string; name: string };
  };
  log(`   回复：${ordinal.reply ?? ""}`);
  log(`   店家：${ordinal.asked_shop?.name ?? "（无）"}`);

  log("5) 「帮我买」应硬拒 …");
  const buyRes = await ask("帮我买", sessionId);
  const buy = buyRes.body as { reply?: string };
  log(`   帮我买：${buy.reply ?? ""}`);
  log("6) 本演示只读：不下单、不付款、不订位。结束。");

  return {
    namedReply: named.reply ?? "",
    namedQa,
    compareReply: compare.reply ?? "",
    compareBlocks,
    timeoutReply: timeoutBody.reply ?? "",
    ordinalReply: ordinal.reply ?? "",
    ordinalShop: ordinal.asked_shop ?? null,
    buyRejectReply: buy.reply ?? "",
  };
}

async function main(): Promise<void> {
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoMallDeepAsk({ apiBase });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-mall-deep-ask.ts") || process.argv[1].endsWith("demo-mall-deep-ask.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:mall-deep-ask] 失败：", error);
    process.exitCode = 1;
  });
}
