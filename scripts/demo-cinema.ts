/**
 * 假装「某人的私人助理 AI」调用影院 Agent。
 *
 * 用法：
 *   AGENTCODE_CLIENT_TOKEN=xxx pnpm demo:cinema
 *
 * 环境变量：
 *   AGENTCODE_API_BASE（默认 http://localhost:4000）
 *   AGENTCODE_CLIENT_TOKEN（必填）
 */

export type DemoCinemaOptions = {
  apiBase: string;
  clientToken: string;
  /** 注入 fetch（测试用） */
  fetchImpl?: typeof fetch;
  /** 是否轮询确认状态；测试可关 */
  waitForConfirm?: boolean;
  pollIntervalMs?: number;
  log?: (line: string) => void;
};

export type DemoCinemaResult = {
  agentId: string;
  cardName: string;
  orderId: string | null;
  confirmUrl: string | null;
  seats: string[];
  finalStatus: string | null;
  pickupCode: string | null;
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

type SeatCell = {
  label: string;
  row: string;
  col: number;
  status: string;
  kind?: string;
};

/**
 * 同一行相邻的两个 available 座位（C19d）：
 * - 不拆情侣座（若一侧是 couple，另一侧必须是其配对且同为 couple）
 * - 优先选 standard，避免无障碍除非别无选择
 */
export function pickTwoAdjacentAvailable(seats: SeatCell[]): [string, string] | null {
  const available = seats.filter((s) => s.status === "available");
  const byRow = new Map<string, SeatCell[]>();
  for (const seat of available) {
    const list = byRow.get(seat.row) ?? [];
    list.push(seat);
    byRow.set(seat.row, list);
  }

  const tryPick = (preferNonAccessible: boolean): [string, string] | null => {
    for (const rowSeats of byRow.values()) {
      rowSeats.sort((a, b) => a.col - b.col);
      for (let i = 0; i < rowSeats.length - 1; i += 1) {
        const left = rowSeats[i]!;
        const right = rowSeats[i + 1]!;
        if (right.col !== left.col + 1) continue;
        if (preferNonAccessible) {
          if (left.kind === "accessible" || right.kind === "accessible") continue;
        }
        // 情侣座：必须整对（两格都是 couple 且列相邻即可视为一对）
        if (left.kind === "couple" || right.kind === "couple") {
          if (left.kind !== "couple" || right.kind !== "couple") continue;
        }
        return [left.label, right.label];
      }
    }
    return null;
  };

  return tryPick(true) ?? tryPick(false);
}

/** 可导入的影院演示主流程（CI / 本机共用） */
export async function runDemoCinema(options: DemoCinemaOptions): Promise<DemoCinemaResult> {
  const apiBase = options.apiBase.replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  const auth = { Authorization: `Bearer ${options.clientToken}` };

  log("1) 读取平台入口 /.well-known/agent.json（期望 2 个门店 Agent）");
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
  if (agents.length < 2) {
    throw new Error(`平台入口 Agent 数不足（期望 ≥2，实际 ${agents.length}）`);
  }
  log(`   共 ${agents.length} 个 Agent`);

  const cinema =
    agents.find((a) => a.business_type === "cinema") ??
    agents.find((a) => a.name.includes("影"));
  if (!cinema) {
    throw new Error("入口列表里没有影院 Agent");
  }
  log(`   选用影院：${cinema.name}`);

  log("2) 读取影院 Agent Card");
  const cardRes = await requestJson(fetchImpl, cinema.card);
  if (cardRes.status !== 200) {
    throw new Error(`读取 Card 失败：HTTP ${cardRes.status}`);
  }
  const card = cardRes.body as {
    name: string;
    skills?: Array<{ name: string }>;
  };
  const agentIdMatch = cinema.card.match(/\/api\/agents\/([^/]+)\/card/);
  const agentId = agentIdMatch?.[1];
  if (!agentId) {
    throw new Error("无法从 Card 地址解析 agentId");
  }
  log(`   Card：${card.name}，能力数 ${(card.skills ?? []).length}`);

  const skillUrl = (skill: string) => `${apiBase}/api/agents/${agentId}/skills/${skill}`;

  log("3) 查今晚场次 list_showtimes");
  let date = todayYmdUtc8();
  let showsRes = await requestJson(fetchImpl, skillUrl("list_showtimes"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ date }),
  });
  if (showsRes.status !== 200) {
    throw new Error(`list_showtimes 失败：HTTP ${showsRes.status}`);
  }
  let showtimes =
    (showsRes.body as { showtimes?: Array<{ id: string; film_title: string; starts_at: string }> })
      .showtimes ?? [];
  if (showtimes.length === 0) {
    date = tomorrowYmdUtc8();
    log(`   今晚无场次，改试明天 ${date}`);
    showsRes = await requestJson(fetchImpl, skillUrl("list_showtimes"), {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ date }),
    });
    showtimes =
      (showsRes.body as { showtimes?: Array<{ id: string; film_title: string; starts_at: string }> })
        .showtimes ?? [];
  }
  if (showtimes.length === 0) {
    throw new Error("今晚和明天都没有可售场次");
  }
  const show = showtimes[0]!;
  log(`   选用：${show.film_title} @ ${show.starts_at}`);

  log("4) 拉座位图 get_seat_map，选两个相邻空座");
  const mapRes = await requestJson(fetchImpl, skillUrl("get_seat_map"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ showtime_id: show.id }),
  });
  if (mapRes.status !== 200) {
    throw new Error(`get_seat_map 失败：HTTP ${mapRes.status}`);
  }
  const seats = ((mapRes.body as { seats?: SeatCell[] }).seats ?? []) as SeatCell[];
  const pair = pickTwoAdjacentAvailable(seats);
  if (!pair) {
    throw new Error("没有找到两个相邻的空座位");
  }
  log(`   选座：${pair[0]}、${pair[1]}`);

  log("5) 锁座 hold_seats");
  const holdRes = await requestJson(fetchImpl, skillUrl("hold_seats"), {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      showtime_id: show.id,
      seats: pair,
      contact_name: "演示影迷",
      contact_phone: "13900139000",
    }),
  });
  if (holdRes.status !== 201) {
    throw new Error(`hold_seats 失败：HTTP ${holdRes.status} ${JSON.stringify(holdRes.body)}`);
  }
  const held = holdRes.body as {
    order_id: string;
    confirm_url: string;
    status: string;
    total_cents?: number;
    line_items?: Array<{ seat: string; ticket_type: string; unit_price_cents: number }>;
  };
  log(`   订单 ${held.order_id}（${held.status}）`);
  if (held.line_items?.length) {
    for (const item of held.line_items) {
      log(`   票：${item.seat} ${item.ticket_type} ¥${(item.unit_price_cents / 100).toFixed(2)}`);
    }
  }
  if (typeof held.total_cents === "number") {
    log(`   合计 ¥${(held.total_cents / 100).toFixed(2)}`);
  }
  log(`   确认链接：${held.confirm_url}`);

  let finalStatus: string | null = held.status;
  let pickupCode: string | null = null;
  if (options.waitForConfirm !== false) {
    log("6) 等待真人确认出票（每 5 秒查一次状态）…");
    const interval = options.pollIntervalMs ?? 5000;
    for (;;) {
      await sleep(interval);
      const statusRes = await requestJson(fetchImpl, skillUrl("get_ticket_status"), {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: held.order_id }),
      });
      if (statusRes.status !== 200) {
        throw new Error(`get_ticket_status 失败：HTTP ${statusRes.status}`);
      }
      const statusBody = statusRes.body as { status: string; pickup_code?: string };
      finalStatus = statusBody.status;
      log(`   当前状态：${finalStatus}`);
      if (finalStatus === "issued" || finalStatus === "cancelled" || finalStatus === "expired") {
        if (finalStatus === "issued" && statusBody.pickup_code) {
          pickupCode = statusBody.pickup_code;
          log(`   取票码：${pickupCode}`);
        }
        break;
      }
    }
    if (finalStatus === "issued") {
      log("已出票");
    } else if (finalStatus === "cancelled") {
      log("已取消");
    } else {
      log("已过期");
    }
  }

  return {
    agentId,
    cardName: card.name,
    orderId: held.order_id,
    confirmUrl: held.confirm_url,
    seats: [...pair],
    finalStatus,
    pickupCode,
  };
}

async function main(): Promise<void> {
  const token = process.env.AGENTCODE_CLIENT_TOKEN?.trim();
  if (!token) {
    console.error("缺少 AGENTCODE_CLIENT_TOKEN。请在后台「对外接口」新建凭证后执行：");
    console.error("  AGENTCODE_CLIENT_TOKEN=你的凭证 pnpm demo:cinema");
    process.exitCode = 1;
    return;
  }

  const apiBase = process.env.AGENTCODE_API_BASE?.trim() || "http://localhost:4000";

  try {
    await runDemoCinema({ apiBase, clientToken: token });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`演示失败：${message}`);
    process.exitCode = 1;
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-cinema.ts") || process.argv[1].endsWith("demo-cinema.js"));

if (invokedDirectly) {
  void main();
}
