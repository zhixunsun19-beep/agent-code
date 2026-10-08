/**
 * 幕后协作时间线（C21d）：按追踪编号汇总本凭证的调用日志。
 */

import { agents, externalCalls, type Db } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";

const SENSITIVE_KEY = /(phone|token|password|secret|authorization|confirm_url|pickup)/i;

function redactValue(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY.test(key)) {
    return "[已打码]";
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => redactValue(String(index), item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(k, v);
    }
    return out;
  }
  return value;
}

function summarizeResult(skill: string, result: string, rejectReason: string | null): string {
  if (result === "success") {
    if (skill === "search_merchants") return "查到商家列表";
    if (skill === "walking_minutes") return "算了步行时间";
    if (skill === "check_availability") return "查了空位";
    if (skill === "list_showtimes") return "查了场次";
    if (skill === "get_seat_map") return "看了座位图";
    if (skill === "hold_seats") return "发起锁座";
    if (skill === "create_reservation_request") return "发起订位";
    if (skill === "recommend_items") return "拿到推荐菜";
    if (skill === "get_mall_info") return "读了商场信息";
    return "调用成功";
  }
  if (result === "rejected") return `被拒绝${rejectReason ? `（${rejectReason}）` : ""}`;
  return "出错了";
}

export type TimelineEntry = {
  at: string;
  agent_name: string | null;
  agent_type: string | null;
  skill: string;
  summary: string;
  duration_ms: number | null;
  result: string;
  /** 已打码的入参摘要 */
  arguments: unknown;
};

export async function loadTimelineForClient(
  db: Db,
  input: { traceId: string; clientId: string },
): Promise<TimelineEntry[]> {
  const rows = await db
    .select({
      createdAt: externalCalls.createdAt,
      skill: externalCalls.skill,
      result: externalCalls.result,
      rejectReason: externalCalls.rejectReason,
      durationMs: externalCalls.durationMs,
      arguments: externalCalls.arguments,
      agentName: agents.name,
      businessType: agents.businessType,
    })
    .from(externalCalls)
    .leftJoin(agents, eq(agents.id, externalCalls.agentId))
    .where(
      and(eq(externalCalls.traceId, input.traceId), eq(externalCalls.clientId, input.clientId)),
    )
    .orderBy(asc(externalCalls.createdAt));

  return rows.map((row) => ({
    at: row.createdAt.toISOString(),
    agent_name: row.agentName,
    agent_type: row.businessType,
    skill: row.skill,
    summary: summarizeResult(row.skill, row.result, row.rejectReason),
    duration_ms: row.durationMs,
    result: row.result,
    arguments: redactValue("root", row.arguments),
  }));
}
