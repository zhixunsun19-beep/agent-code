/**
 * Phase 15：个人 Agent（3002）接商场 A2A（Card → mall-ask / message:send）。
 * 顾客逛店现场演示改走 chatbot（3003，`pnpm demo:chat-memory`），本脚本只覆盖个人 Agent ↔ 商场。
 * 假模型可跑。只读：不下单、不付款、不订位。
 *
 * 用法（API 进程已配 PERSONAL_CLIENT_TOKEN / .local/personal-token）：
 *   pnpm demo:personal-mall
 *
 * 环境变量：
 *   AGENTCODE_API_BASE（默认 http://localhost:4000）
 */

export type DemoPersonalMallOptions = {
  apiBase: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  question?: string;
  followup?: string;
};

export type DemoPersonalMallResult = {
  mallName: string;
  skills: string[];
  messageSendUrl: string | null;
  via: string | null;
  firstReply: string;
  firstMerchants: Array<{ id: string; name: string; external_url: string | null }>;
  followupReply: string;
  followupResolved: { id: string; name: string } | null;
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

export async function runDemoPersonalMall(
  options: DemoPersonalMallOptions,
): Promise<DemoPersonalMallResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const question = options.question ?? "有没有安静的服装店";
  const followup = options.followup ?? "那家在几楼";
  const sessionId = "demo-p15-session-01";

  log("1) 发现商场名片 /.well-known/agent-card.json …");
  const cardRes = await requestJson(fetchImpl, `${base}/.well-known/agent-card.json`);
  if (cardRes.status !== 200) {
    throw new Error(`agent-card ${cardRes.status}：没有改走内部捷径`);
  }
  const card = cardRes.body as {
    name?: string;
    description?: string;
    skills?: Array<{ id?: string; readonly?: boolean }>;
    message_send_url?: string;
  };
  const skills = (card.skills ?? []).map((s) => s.id).filter((id): id is string => Boolean(id));
  log(`   商场：${card.name ?? "?"}`);
  log(`   简介：${card.description ?? ""}`);
  log(`   只读能力：${skills.join("、")}`);
  log(`   提问入口：${card.message_send_url ?? "（名片未写）"}`);

  const ask = (text: string, sid: string) =>
    requestJson(fetchImpl, `${base}/api/personal/mall-ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: text, session_id: sid }),
    });

  log(`2) 经 3002 BFF 问：「${question}」…`);
  const firstRes = await ask(question, sessionId);
  if (firstRes.status !== 200) {
    throw new Error(`mall-ask ${firstRes.status}: ${JSON.stringify(firstRes.body)}`);
  }
  const first = firstRes.body as {
    via?: string;
    reply?: string;
    merchants?: Array<{ id: string; name: string; external_url: string | null }>;
    message?: { parts?: unknown[] };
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

  log(`3) 同一 session_id 追问：「${followup}」…`);
  const secondRes = await ask(followup, sessionId);
  if (secondRes.status !== 200) {
    throw new Error(`mall-ask followup ${secondRes.status}: ${JSON.stringify(secondRes.body)}`);
  }
  const second = secondRes.body as {
    reply?: string;
    resolved_merchant?: { id: string; name: string };
  };
  log(`   回复：${second.reply ?? ""}`);
  if (second.resolved_merchant) {
    log(`   「那家」指的是：${second.resolved_merchant.name}`);
  }

  log("4) 「帮我买」应硬拒；「买好了吗」不误拒 …");
  const buyRes = await ask("帮我买", sessionId);
  const buy = buyRes.body as { reply?: string };
  log(`   帮我买：${buy.reply ?? ""}`);
  const progressRes = await ask("买好了吗", "demo-p15-session-02");
  const progress = progressRes.body as { reply?: string };
  log(`   买好了吗：${progress.reply ?? ""}`);

  log("5) 本演示只读：不下单、不付款、不订位。结束。");

  return {
    mallName: card.name ?? "",
    skills,
    messageSendUrl: card.message_send_url ?? null,
    via: first.via ?? null,
    firstReply: first.reply ?? "",
    firstMerchants: first.merchants ?? [],
    followupReply: second.reply ?? "",
    followupResolved: second.resolved_merchant ?? null,
    buyRejectReply: buy.reply ?? "",
    progressReply: progress.reply ?? "",
  };
}

async function main(): Promise<void> {
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  await runDemoPersonalMall({ apiBase });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-personal-mall.ts") ||
    process.argv[1].endsWith("demo-personal-mall.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:personal-mall] 失败：", error);
    process.exitCode = 1;
  });
}
