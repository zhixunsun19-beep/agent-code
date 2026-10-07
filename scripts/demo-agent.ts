/**
 * 假装「某人的私人助理 AI」调用门店 Agent。
 *
 * 用法：
 *   AGENTCODE_CLIENT_TOKEN=xxx pnpm demo:agent
 *
 * 环境变量：
 *   AGENTCODE_API_BASE（默认 http://localhost:4000）
 *   AGENTCODE_CLIENT_TOKEN（必填）
 */

export type DemoAgentOptions = {
  apiBase: string;
  clientToken: string;
  /** 注入 fetch（测试用） */
  fetchImpl?: typeof fetch;
  /** 是否轮询确认状态；测试可关 */
  waitForConfirm?: boolean;
  pollIntervalMs?: number;
  log?: (line: string) => void;
};

export type DemoAgentResult = {
  agentId: string;
  cardName: string;
  reservationId: string | null;
  confirmUrl: string | null;
  finalStatus: string | null;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

function todayYmdUtc8(now = new Date()): string {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function tomorrowYmdUtc8(now = new Date()): string {
  return todayYmdUtc8(new Date(now.getTime() + 24 * 60 * 60 * 1000));
}

/** 可导入的演示主流程（CI / 本机共用） */
export async function runDemoAgent(options: DemoAgentOptions): Promise<DemoAgentResult> {
  const apiBase = options.apiBase.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const auth = { Authorization: `Bearer ${options.clientToken}` };

  log("1) 读取平台入口 /.well-known/agent.json");
  const discovery = await requestJson(fetchImpl, `${apiBase}/.well-known/agent.json`);
  if (discovery.status !== 200) {
    throw new Error(`读取平台入口失败：HTTP ${discovery.status}`);
  }
  const agents =
    (
      discovery.body as {
        agents?: Array<{ name: string; card: string; business_type?: string }>;
      }
    ).agents ?? [];
  if (agents.length === 0) {
    throw new Error("平台入口没有启用中的门店 Agent");
  }
  // 餐厅演示脚本：优先选 restaurant（影院有独立 demo，见 C18e）
  const first =
    agents.find((a) => a.business_type === "restaurant") ??
    agents.find((a) => !a.business_type || a.business_type === "restaurant") ??
    agents[0]!;
  log(`   找到：${first.name}（${first.business_type ?? "restaurant"}）`);

  log("2) 读取门店 Agent Card");
  const cardRes = await requestJson(fetchImpl, first.card);
  if (cardRes.status !== 200) {
    throw new Error(`读取 Card 失败：HTTP ${cardRes.status}`);
  }
  const card = cardRes.body as {
    name: string;
    url?: string;
    skills?: Array<{ name: string }>;
  };
  const agentIdMatch = first.card.match(/\/api\/agents\/([^/]+)\/card/);
  const agentId = agentIdMatch?.[1];
  if (!agentId) {
    throw new Error("无法从 Card 地址解析 agentId");
  }
  log(`   Card：${card.name}，能力数 ${(card.skills ?? []).length}`);

  const skillUrl = (skill: string) => `${apiBase}/api/agents/${agentId}/skills/${skill}`;

  log("3) 拉取菜单 get_menu");
  const menuRes = await requestJson(fetchImpl, skillUrl("get_menu"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: "{}",
  });
  if (menuRes.status !== 200) {
    throw new Error(`get_menu 失败：HTTP ${menuRes.status} ${JSON.stringify(menuRes.body)}`);
  }
  const menu = menuRes.body as {
    categories: Array<{ items: unknown[] }>;
  };
  const itemCount = menu.categories.reduce((sum, c) => sum + c.items.length, 0);
  log(`   在售菜品 ${itemCount} 道`);

  log("4) 推荐 recommend_items（3 人、预算 300 元、不吃辣）");
  const recommendRes = await requestJson(fetchImpl, skillUrl("recommend_items"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      party_size: 3,
      budget_cents: 30000,
      constraints: { no_spicy: true },
    }),
  });
  if (recommendRes.status !== 200) {
    throw new Error(
      `recommend_items 失败：HTTP ${recommendRes.status} ${JSON.stringify(recommendRes.body)}`,
    );
  }
  const recommend = recommendRes.body as { total_cents: number; items: unknown[] };
  log(`   推荐 ${recommend.items.length} 道，服务端总价 ${recommend.total_cents} 分`);

  log("5) 查空位 check_availability");
  let date = todayYmdUtc8();
  let availRes = await requestJson(fetchImpl, skillUrl("check_availability"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ date, party_size: 3 }),
  });
  if (availRes.status !== 200) {
    throw new Error(`check_availability 失败：HTTP ${availRes.status}`);
  }
  let slots = (availRes.body as { slots: string[] }).slots ?? [];
  if (slots.length === 0) {
    date = tomorrowYmdUtc8();
    log(`   今天无时段，改试明天 ${date}`);
    availRes = await requestJson(fetchImpl, skillUrl("check_availability"), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ date, party_size: 3 }),
    });
    slots = (availRes.body as { slots: string[] }).slots ?? [];
  }
  if (slots.length === 0) {
    throw new Error("今天和明天都没有可订时段");
  }
  const reservedFor = slots[0]!;
  log(`   选用时段 ${reservedFor}`);

  log("6) 发起订位 create_reservation_request");
  const createRes = await requestJson(fetchImpl, skillUrl("create_reservation_request"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      party_size: 3,
      reserved_for: reservedFor,
      contact_name: "演示客人",
      contact_phone: "13800138000",
      note: "demo:agent",
    }),
  });
  if (createRes.status !== 201) {
    throw new Error(
      `create_reservation_request 失败：HTTP ${createRes.status} ${JSON.stringify(createRes.body)}`,
    );
  }
  const created = createRes.body as {
    reservation_id: string;
    confirm_url: string;
    status: string;
  };
  log(`   订位 ${created.reservation_id}（${created.status}）`);
  log(`   确认链接：${created.confirm_url}`);

  let finalStatus: string | null = created.status;
  if (options.waitForConfirm !== false) {
    log("7) 等待真人确认（每 5 秒查一次状态）…");
    const interval = options.pollIntervalMs ?? 5000;
    for (;;) {
      await sleep(interval);
      const statusRes = await requestJson(fetchImpl, skillUrl("get_reservation_status"), {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ reservation_id: created.reservation_id }),
      });
      if (statusRes.status !== 200) {
        throw new Error(`get_reservation_status 失败：HTTP ${statusRes.status}`);
      }
      finalStatus = (statusRes.body as { status: string }).status;
      log(`   当前状态：${finalStatus}`);
      if (finalStatus === "confirmed" || finalStatus === "cancelled" || finalStatus === "expired") {
        break;
      }
    }
    if (finalStatus === "confirmed") {
      log("已确认");
    } else if (finalStatus === "cancelled") {
      log("已取消");
    } else {
      log("已过期");
    }
  }

  return {
    agentId,
    cardName: card.name,
    reservationId: created.reservation_id,
    confirmUrl: created.confirm_url,
    finalStatus,
  };
}

async function main(): Promise<void> {
  const token = process.env.AGENTCODE_CLIENT_TOKEN?.trim();
  if (!token) {
    console.error("缺少 AGENTCODE_CLIENT_TOKEN。请在后台「对外接口」新建凭证后执行：");
    console.error("  AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:agent");
    process.exitCode = 1;
    return;
  }

  const apiBase = process.env.AGENTCODE_API_BASE?.trim() || "http://localhost:4000";

  try {
    await runDemoAgent({ apiBase, clientToken: token });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`演示失败：${message}`);
    process.exitCode = 1;
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-agent.ts") || process.argv[1].endsWith("demo-agent.js"));

if (invokedDirectly) {
  void main();
}
