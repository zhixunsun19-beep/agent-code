/**
 * 方案发起（C21c）：先 hold_seats，再 create_reservation_request。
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
  // 确认页 API 不需要 Bearer；用链接里的令牌作废待确认项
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

  // 1) 先锁座
  steps.push("hold_seats");
  const hold = await input.client.callSkill(option.cinema_agent_id, "hold_seats", {
    showtime_id: option.showtime_id,
    seats: option.seat_labels,
    contact_name: contact.contact_name,
    contact_phone: contact.contact_phone,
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
  const holdBody = hold.body as {
    order_id: string;
    confirm_url: string;
  };

  // 2) 再订位
  steps.push("create_reservation_request");
  const reserve = await input.client.callSkill(
    option.restaurant_agent_id,
    "create_reservation_request",
    {
      party_size: option.seat_labels.length,
      reserved_for: option.dinner_start,
      contact_name: contact.contact_name,
      contact_phone: contact.contact_phone,
      note: "私人助理约会方案",
    },
  );

  if (reserve.status < 200 || reserve.status >= 300) {
    steps.push("void_ticket");
    await voidViaConfirmUrl(fetchImpl, holdBody.confirm_url, "t");
    return {
      ok: false,
      reservation_id: null,
      reservation_confirm_url: null,
      ticket_order_id: holdBody.order_id,
      ticket_confirm_url: holdBody.confirm_url,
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
    ticket_order_id: holdBody.order_id,
    ticket_confirm_url: holdBody.confirm_url,
    error: null,
    steps,
  };
}

export async function refreshPlanStatuses(input: {
  client: AssistantHttpClient;
  restaurantAgentId: string;
  cinemaAgentId: string;
  reservationId: string | null;
  ticketOrderId: string | null;
}): Promise<{
  reservation_status: string | null;
  ticket_status: string | null;
  pickup_code: string | null;
}> {
  let reservation_status: string | null = null;
  let ticket_status: string | null = null;
  let pickup_code: string | null = null;

  if (input.reservationId) {
    const res = await input.client.callSkill(
      input.restaurantAgentId,
      "get_reservation_status",
      { reservation_id: input.reservationId },
    );
    if (res.status === 200) {
      reservation_status = String((res.body as { status?: string }).status ?? null);
    }
  }
  if (input.ticketOrderId) {
    const res = await input.client.callSkill(input.cinemaAgentId, "get_ticket_status", {
      order_id: input.ticketOrderId,
    });
    if (res.status === 200) {
      const body = res.body as { status?: string; pickup_code?: string };
      ticket_status = String(body.status ?? null);
      pickup_code = body.pickup_code ?? null;
    }
  }
  return { reservation_status, ticket_status, pickup_code };
}
