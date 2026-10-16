/**
 * Phase 13 连接优先演示：凭证客户端 → 读商场 Card/skills → ask 一句 → 打印结构化反馈。
 * 含 generic 店与外链；不下单不付款。
 *
 * 用法：
 *   AGENTCODE_CLIENT_TOKEN=xxx pnpm demo:connect
 *
 * 环境变量：
 *   AGENTCODE_API_BASE（默认 http://localhost:4000）
 *   AGENTCODE_CLIENT_TOKEN（必填）
 */

export type DemoConnectOptions = {
  apiBase: string;
  clientToken: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
  question?: string;
};

export type DemoConnectResult = {
  mallAgentId: string;
  skills: string[];
  reply: string;
  merchants: Array<{
    id: string;
    name: string;
    type: string;
    external_url: string | null;
    reason: string;
  }>;
  followups: string[];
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

export async function runDemoConnect(options: DemoConnectOptions): Promise<DemoConnectResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const base = options.apiBase.replace(/\/$/, "");
  const auth = { authorization: `Bearer ${options.clientToken}` };
  const question = options.question ?? "今晚想买条裙子，安静一点的店";

  log("1) 读平台入口 /.well-known/agent.json …");
  const discovery = await requestJson(fetchImpl, `${base}/.well-known/agent.json`);
  if (discovery.status !== 200) {
    throw new Error(`discovery ${discovery.status}`);
  }
  const agents = (discovery.body as { agents?: Array<{ business_type?: string; card?: string }> })
    .agents ?? [];
  const mall = agents.find((a) => a.business_type === "mall");
  if (!mall?.card) {
    throw new Error("平台入口没有商场 Agent");
  }
  const mallAgentId = mall.card.match(/\/api\/agents\/([^/]+)\/card/)?.[1];
  if (!mallAgentId) {
    throw new Error("无法解析商场 Agent id");
  }
  log(`   商场 Agent: ${mallAgentId}`);

  log("2) 读商场 Card …");
  const cardRes = await requestJson(fetchImpl, `${base}/api/agents/${mallAgentId}/card`);
  if (cardRes.status !== 200) {
    throw new Error(`card ${cardRes.status}`);
  }
  const card = cardRes.body as { name?: string; merchants?: Array<{ name: string; type: string }> };
  log(`   Card: ${card.name ?? "?"}`);
  const genericOnCard = (card.merchants ?? []).filter((m) => m.type === "generic");
  log(`   下属 generic 店: ${genericOnCard.map((m) => m.name).join("、") || "（无）"}`);

  log("3) 拉 skills 清单 …");
  const skillsRes = await requestJson(fetchImpl, `${base}/api/agents/${mallAgentId}/skills`);
  if (skillsRes.status !== 200) {
    throw new Error(`skills ${skillsRes.status}`);
  }
  const skillsBody = skillsRes.body as { skills: Array<{ name: string; readonly?: boolean }> };
  const skillNames = skillsBody.skills.map((s) => s.name);
  log(`   skills: ${skillNames.join(", ")}`);
  if (!skillsBody.skills.every((s) => s.readonly === true)) {
    throw new Error("skills 未全部标记 readonly");
  }

  log(`4) ask：「${question}」…`);
  const askRes = await requestJson(fetchImpl, `${base}/api/agents/${mallAgentId}/skills/ask`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ question }),
  });
  if (askRes.status !== 200) {
    throw new Error(`ask ${askRes.status}: ${JSON.stringify(askRes.body)}`);
  }
  const ask = askRes.body as {
    reply: string;
    merchants: Array<{
      id: string;
      name: string;
      type: string;
      external_url: string | null;
      reason: string;
    }>;
    followups: string[];
  };
  log(`   reply: ${ask.reply}`);
  for (const m of ask.merchants) {
    log(
      `   · ${m.name} (${m.type}) reason=${m.reason}` +
        (m.external_url ? ` external_url=${m.external_url}` : ""),
    );
  }
  if (ask.followups?.length) {
    log(`   followups: ${ask.followups.join(" / ")}`);
  }

  log("5) 本演示不下单、不付款。结束。");

  return {
    mallAgentId,
    skills: skillNames,
    reply: ask.reply,
    merchants: ask.merchants,
    followups: ask.followups ?? [],
  };
}

async function main(): Promise<void> {
  const apiBase = process.env.AGENTCODE_API_BASE ?? "http://localhost:4000";
  const clientToken = process.env.AGENTCODE_CLIENT_TOKEN;
  if (!clientToken) {
    console.error("请设置 AGENTCODE_CLIENT_TOKEN（可在后台建凭证并勾选 ask 等商场能力）");
    process.exitCode = 1;
    return;
  }
  await runDemoConnect({ apiBase, clientToken });
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-connect.ts") || process.argv[1].endsWith("demo-connect.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:connect] 失败：", error);
    process.exitCode = 1;
  });
}
