/**
 * 约会演示（C21e）：一句话 → 方案 → 选第一套 → 发起 → 打印确认链接 → 轮询到都确认/失败。
 *
 * 用法：
 *   pnpm assistant:init   # 首次
 *   pnpm demo:date
 *   pnpm demo:date -- "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场"
 *
 * 凭证：ASSISTANT_CLIENT_TOKEN 或 .local/assistant-token（同 C21a）
 */

import path from "node:path";

import { config } from "dotenv";

import {
  heuristicExtractRequirements,
  parseDateRequirements,
} from "../apps/api/src/assistant/requirements";
import { buildDatePlans, formatPlansForReply } from "../apps/api/src/assistant/plan-flow";
import { initiatePlanBooking, refreshPlanStatuses } from "../apps/api/src/assistant/book-flow";
import { createAssistantHttpClient } from "../apps/api/src/assistant/http-client";
import { readAssistantToken } from "../apps/api/src/assistant/token";

export type DemoDateOptions = {
  apiBase: string;
  webBase: string;
  clientToken: string;
  message: string;
  contactName?: string;
  contactPhone?: string;
  fetchImpl?: typeof fetch;
  waitForConfirm?: boolean;
  pollIntervalMs?: number;
  now?: Date;
  log?: (line: string) => void;
  /** 测试可注入：模拟真人确认 */
  confirmBoth?: (urls: {
    reservationConfirmUrl: string;
    ticketConfirmUrl: string;
  }) => Promise<void>;
};

export type DemoDateResult = {
  traceId: string;
  optionSummaries: string[];
  reservationConfirmUrl: string | null;
  ticketConfirmUrl: string | null;
  reservationId: string | null;
  ticketOrderId: string | null;
  finalReservationStatus: string | null;
  finalTicketStatus: string | null;
  arranged: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runDemoDate(options: DemoDateOptions): Promise<DemoDateResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const now = options.now ?? new Date();
  const traceId = `demo-date-${Date.now().toString(16)}`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const contactName = options.contactName ?? "演示用户";
  const contactPhone = options.contactPhone ?? "13800138000";

  log(`0) 用户原话：${options.message}`);
  const parsed = parseDateRequirements(
    heuristicExtractRequirements(options.message, now),
    now,
  );
  if (!parsed.ok) {
    throw new Error(parsed.ask);
  }

  const client = createAssistantHttpClient({
    apiBaseUrl: options.apiBase,
    clientToken: options.clientToken,
    traceId,
    fetchImpl,
  });

  log("1) 经公开接口查商场/餐厅/影院，代码排时间算钱");
  const plans = await buildDatePlans({
    client,
    requirements: parsed.requirements,
    now,
  });
  log(formatPlansForReply(plans));
  if (plans.options.length === 0) {
    throw new Error(plans.failure_reason ?? "无方案");
  }

  const option = plans.options[0]!;
  log("2) 选第一套，先锁座再订位");
  const book = await initiatePlanBooking({
    client,
    option,
    contact: { contact_name: contactName, contact_phone: contactPhone },
    fetchImpl,
    apiBaseUrl: options.apiBase,
  });
  if (!book.ok) {
    throw new Error(`发起失败：${book.error}`);
  }

  log(`3) 订位确认链接：${book.reservation_confirm_url}`);
  log(`   影票确认链接：${book.ticket_confirm_url}`);

  if (options.confirmBoth) {
    await options.confirmBoth({
      reservationConfirmUrl: book.reservation_confirm_url!,
      ticketConfirmUrl: book.ticket_confirm_url!,
    });
  }

  let finalReservationStatus: string | null = null;
  let finalTicketStatus: string | null = null;
  let arranged = false;

  if (options.waitForConfirm !== false) {
    log("4) 每 5 秒查状态，直到都确认或失败（演示可在确认页点确认）");
    const interval = options.pollIntervalMs ?? 5000;
    for (let i = 0; i < 60; i += 1) {
      const status = await refreshPlanStatuses({
        client,
        restaurantAgentId: option.restaurant_agent_id,
        cinemaAgentId: option.cinema_agent_id,
        reservationId: book.reservation_id,
        ticketOrderId: book.ticket_order_id,
      });
      finalReservationStatus = status.reservation_status;
      finalTicketStatus = status.ticket_status;
      log(
        `   … 订位=${finalReservationStatus ?? "?"} 影票=${finalTicketStatus ?? "?"} 取票码=${status.pickup_code ?? "—"}`,
      );
      if (finalReservationStatus === "confirmed" && finalTicketStatus === "issued") {
        arranged = true;
        log("5) 约会安排好了");
        break;
      }
      if (
        finalReservationStatus &&
        ["cancelled", "expired"].includes(finalReservationStatus) &&
        finalTicketStatus &&
        ["cancelled", "expired", "refunded"].includes(finalTicketStatus)
      ) {
        log("5) 两项都失败/取消");
        break;
      }
      await sleep(interval);
    }
  }

  return {
    traceId,
    optionSummaries: plans.options.map((o) => o.summary_lines.join(" / ")),
    reservationConfirmUrl: book.reservation_confirm_url,
    ticketConfirmUrl: book.ticket_confirm_url,
    reservationId: book.reservation_id,
    ticketOrderId: book.ticket_order_id,
    finalReservationStatus,
    finalTicketStatus,
    arranged,
  };
}

async function main(): Promise<void> {
  const repoRoot = path.resolve(process.cwd());
  config({ path: path.join(repoRoot, ".env") });

  const messageArg = process.argv.slice(2).join(" ").replace(/^--\s*/, "").trim();
  const message =
    messageArg ||
    "今晚在示例商场和女朋友吃饭看电影，预算 400，她不吃辣，想 8 点前开场";

  const resolved = readAssistantToken({ repoRoot, env: process.env });
  if (!resolved.token) {
    console.error(resolved.hint ?? "请先 pnpm assistant:init");
    process.exitCode = 1;
    return;
  }

  const apiBase =
    process.env.AGENTCODE_API_BASE ?? process.env.API_BASE_URL ?? "http://localhost:4000";
  const webBase = process.env.WEB_BASE_URL ?? "http://localhost:3000";

  try {
    await runDemoDate({
      apiBase,
      webBase,
      clientToken: resolved.token,
      message,
      waitForConfirm: process.env.DEMO_DATE_WAIT !== "0",
    });
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    console.error(`演示失败：${text}`);
    process.exitCode = 1;
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-date.ts") || process.argv[1].endsWith("demo-date.js"));

if (invokedDirectly) {
  void main();
}
