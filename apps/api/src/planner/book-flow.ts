/**
 * 方案发起（C21c / C21g）：按 activities 决定 hold_seats / create_reservation_request。
 * 失败时通过确认链接的 cancel 动作作废另一项。只走 HTTP。
 */

import type { AssistantHttpClient } from "./http-client";
import type { DatePlanOption } from "./plan-flow";

export type BookContact = {
  contact_name: string;
  contact_phone: string;
};

export type BookResult = {
  ok: boolean;
  reservation_id: string | null;
  reservation_confirm_url: string | null;
  ticket_order_id: string | null;
  ticket_confirm_url: string | null;
  error: string | null;
  /** 发起顺序记录（测试用） */
  steps: string[];
};

/** 手机号是否像样：没填或太短都当没填，绝不拿占位号凑数 */
export function usablePhone(phone: string | null | undefined): string | null {
  const trimmed = (phone ?? "").trim();
  return /^[0-9+\-\s]{5,20}$/.test(trimmed) && /\d{5,}/.test(trimmed.replace(/\D/g, "")) && !/^0+$/.test(trimmed.replace(/\D/g, ""))
    ? trimmed
    : null;
}

/**
 * 看商家公开 Agent Card 上这个能力是否把 contact_phone 列为必填。
 * 读不到 Card 时按「需要」处理：宁可让用户补填，也不发占位号。
 */
export async function merchantRequiresPhone(
  client: AssistantHttpClient,
  agentId: string,
  skill: string,
): Promise<boolean> {
  const res = await client.getCard(agentId);
  if (res.status !== 200) return true;
  const skills = (res.body as { skills?: Array<{ name?: string; input_schema?: { required?: unknown } }> })
    ?.skills;
  const def = Array.isArray(skills) ? skills.find((s) => s.name === skill) : undefined;
  if (!def) return true;
  const required = def.input_schema?.required;
  return Array.isArray(required) && required.includes("contact_phone");
}

/** 这套方案要发起的商家里，有谁要求手机号？返回店名（用于提示） */
export async function merchantsNeedingPhone(
  client: AssistantHttpClient,
  option: DatePlanOption,
): Promise<string[]> {
  const activities = option.activities ?? "both";
  const names: string[] = [];
  if (activities !== "eat_only" && option.cinema_agent_id) {
    if (await merchantRequiresPhone(client, option.cinema_agent_id, "hold_seats")) {
      names.push(option.cinema_name || "影院");
    }
  }
  if (activities !== "watch_only" && option.restaurant_agent_id) {
    if (await merchantRequiresPhone(client, option.restaurant_agent_id, "create_reservation_request")) {
      names.push(option.restaurant_name || "餐厅");
    }
  }
  return names;
}

function tokenFromConfirmUrl(url: string): string | null {
  const match = url.match(/\/[rt]\/([^/?#]+)/);
  return match?.[1] ?? null;
}

async function voidViaConfirmUrl(
  fetchImpl: typeof fetch,
  confirmUrl: string,
  kind: "r" | "t",
): Promise<void> {
  const token = tokenFromConfirmUrl(confirmUrl);
  if (!token) return;
  const path =
    kind === "r"
      ? `/api/reservations/confirm/${encodeURIComponent(token)}`
      : `/api/tickets/confirm/${encodeURIComponent(token)}`;
  const base = confirmUrl.replace(/\/[rt]\/[^/?#]+.*$/, "");
  await fetchImpl(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "cancel" }),
  });
}

export async function initiatePlanBooking(input: {
  client: AssistantHttpClient;
  option: DatePlanOption;
  contact: BookContact;
  fetchImpl?: typeof fetch;
  apiBaseUrl: string;
}): Promise<BookResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const steps: string[] = [];
  const { option, contact } = input;
  const activities = option.activities ?? "both";
  const partySize =
    option.party_size > 0
      ? option.party_size
      : option.seat_labels.length > 0
        ? option.seat_labels.length
        : 2;

  let holdBody: { order_id: string; confirm_url: string } | null = null;

  // 1) 需要电影时先锁座
  if (activities !== "eat_only") {
    if (!option.cinema_agent_id || !option.showtime_id || option.seat_labels.length === 0) {
      return {
        ok: false,
        reservation_id: null,
        reservation_confirm_url: null,
        ticket_order_id: null,
        ticket_confirm_url: null,
        error: "missing_cinema_fields",
        steps,
      };
    }
    steps.push("hold_seats");
    const hold = await input.client.callSkill(option.cinema_agent_id, "hold_seats", {
      showtime_id: option.showtime_id,
      seats: option.seat_labels,
      contact_name: contact.contact_name,
      // 没手机就不传，绝不塞占位号
      ...(usablePhone(contact.contact_phone) ? { contact_phone: usablePhone(contact.contact_phone) } : {}),
    });
    if (hold.status < 200 || hold.status >= 300) {
      return {
        ok: false,
        reservation_id: null,
        reservation_confirm_url: null,
        ticket_order_id: null,
        ticket_confirm_url: null,
        error:
          typeof (hold.body as { error?: string })?.error === "string"
            ? (hold.body as { error: string }).error
            : "hold_seats_failed",
        steps,
      };
    }
    holdBody = hold.body as { order_id: string; confirm_url: string };
  }

  // 2) 需要吃饭时再订位
  if (activities !== "watch_only") {
    if (!option.restaurant_agent_id || !option.dinner_start) {
      if (holdBody) {
        steps.push("void_ticket");
        await voidViaConfirmUrl(fetchImpl, holdBody.confirm_url, "t");
      }
      return {
        ok: false,
        reservation_id: null,
        reservation_confirm_url: null,
        ticket_order_id: holdBody?.order_id ?? null,
        ticket_confirm_url: holdBody?.confirm_url ?? null,
        error: "missing_restaurant_fields",
        steps,
      };
    }
    steps.push("create_reservation_request");
    const reserve = await input.client.callSkill(
      option.restaurant_agent_id,
      "create_reservation_request",
      {
        party_size: partySize,
        reserved_for: option.dinner_start,
        contact_name: contact.contact_name,
        ...(usablePhone(contact.contact_phone) ? { contact_phone: usablePhone(contact.contact_phone) } : {}),
        note: "私人助理约会方案",
      },
    );

    if (reserve.status < 200 || reserve.status >= 300) {
      if (holdBody) {
        steps.push("void_ticket");
        await voidViaConfirmUrl(fetchImpl, holdBody.confirm_url, "t");
      }
      return {
        ok: false,
        reservation_id: null,
        reservation_confirm_url: null,
        ticket_order_id: holdBody?.order_id ?? null,
        ticket_confirm_url: holdBody?.confirm_url ?? null,
        error:
          typeof (reserve.body as { error?: string })?.error === "string"
            ? (reserve.body as { error: string }).error
            : "reservation_failed",
        steps,
      };
    }

    const reserveBody = reserve.body as {
      reservation_id: string;
      confirm_url: string;
    };

    return {
      ok: true,
      reservation_id: reserveBody.reservation_id,
      reservation_confirm_url: reserveBody.confirm_url,
      ticket_order_id: holdBody?.order_id ?? null,
      ticket_confirm_url: holdBody?.confirm_url ?? null,
      error: null,
      steps,
    };
  }

  // 只看电影
  return {
    ok: true,
    reservation_id: null,
    reservation_confirm_url: null,
    ticket_order_id: holdBody?.order_id ?? null,
    ticket_confirm_url: holdBody?.confirm_url ?? null,
    error: null,
    steps,
  };
}

export async function refreshPlanStatuses(input: {
  client: AssistantHttpClient;
  restaurantAgentId: string | null;
  cinemaAgentId: string | null;
  reservationId: string | null;
  ticketOrderId: string | null;
}): Promise<{
  reservation_status: string | null;
  ticket_status: string | null;
  pickup_code: string | null;
  payment_status: string | null;
  refund_cents: number | null;
  ticket_total_cents: number | null;
}> {
  let reservation_status: string | null = null;
  let ticket_status: string | null = null;
  let pickup_code: string | null = null;
  let payment_status: string | null = null;
  let refund_cents: number | null = null;
  let ticket_total_cents: number | null = null;

  if (input.reservationId && input.restaurantAgentId) {
    const res = await input.client.callSkill(
      input.restaurantAgentId,
      "get_reservation_status",
      { reservation_id: input.reservationId },
    );
    if (res.status === 200) {
      reservation_status = String((res.body as { status?: string }).status ?? null);
    }
  }
  if (input.ticketOrderId && input.cinemaAgentId) {
    const res = await input.client.callSkill(input.cinemaAgentId, "get_ticket_status", {
      order_id: input.ticketOrderId,
    });
    if (res.status === 200) {
      const body = res.body as {
        status?: string;
        pickup_code?: string;
        payment_status?: string;
        refund_cents?: number;
        total_cents?: number;
      };
      ticket_status = String(body.status ?? null);
      pickup_code = body.pickup_code ?? null;
      payment_status = body.payment_status ?? null;
      refund_cents = typeof body.refund_cents === "number" ? body.refund_cents : null;
      ticket_total_cents = typeof body.total_cents === "number" ? body.total_cents : null;
    }
  }
  return {
    reservation_status,
    ticket_status,
    pickup_code,
    payment_status,
    refund_cents,
    ticket_total_cents,
  };
}
