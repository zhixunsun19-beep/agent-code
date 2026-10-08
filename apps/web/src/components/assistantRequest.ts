/**
 * 私人助理请求体组装（C21f2 / C21h）：值为 null 的字段不放进 JSON，避免 Ajv 报 invalid_request。
 */

export type AssistantChatRequestInput = {
  message: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  contact_name?: string | null;
  contact_phone?: string | null;
  conversation_id?: string | null;
  requirements?: Record<string, unknown> | null;
  trace_id?: string | null;
};

export type AssistantPlanRequestInput = {
  option: unknown;
  requirements: Record<string, unknown>;
  options: unknown[];
  selected_index: number;
  contact_name: string;
  contact_phone: string;
  trace_id?: string | null;
};

/** 去掉值为 null / undefined 的键（保留空字符串以外的 falsy 数字等；本场景主要挡 null） */
export function omitNullFields<T extends Record<string, unknown>>(
  input: T,
): { [K in keyof T]?: Exclude<T[K], null | undefined> } {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined) continue;
    out[key] = value;
  }
  return out as { [K in keyof T]?: Exclude<T[K], null | undefined> };
}

export function buildAssistantChatBody(
  input: AssistantChatRequestInput,
): Record<string, unknown> {
  return omitNullFields({
    message: input.message,
    history: input.history,
    contact_name: input.contact_name,
    contact_phone: input.contact_phone,
    conversation_id: input.conversation_id,
    requirements: input.requirements,
    trace_id: input.trace_id,
  });
}

export function buildAssistantPlanBody(
  input: AssistantPlanRequestInput,
): Record<string, unknown> {
  return omitNullFields({
    option: input.option,
    requirements: input.requirements,
    options: input.options,
    selected_index: input.selected_index,
    contact_name: input.contact_name,
    contact_phone: input.contact_phone,
    trace_id: input.trace_id,
  });
}

/**
 * C21h：只有服务端返回了新的非空方案时才替换卡片；
 * 空数组且未声明 options_replaced 时保留上一轮。
 */
export function mergePlanOptions<T>(
  previous: T[],
  next: T[] | undefined | null,
  optionsReplaced?: boolean | null,
): T[] {
  if (optionsReplaced === true && Array.isArray(next)) {
    return next;
  }
  if (Array.isArray(next) && next.length > 0) {
    return next;
  }
  return previous;
}

/** 只吃饭 / 只看电影时是否隐藏「步行 → 电影/餐厅」那一行 */
export function shouldShowWalkFilmLine(opt: {
  activities?: string | null;
  restaurant_name?: string | null;
  film_title?: string | null;
}): boolean {
  if (opt.activities === "eat_only" || opt.activities === "watch_only") {
    return false;
  }
  const hasRest = Boolean(opt.restaurant_name && String(opt.restaurant_name).trim());
  const hasFilm = Boolean(opt.film_title && String(opt.film_title).trim());
  return hasRest && hasFilm;
}

export function assistantErrorMessage(body: {
  error?: string;
  message?: string;
  trace_id?: string;
}): string {
  if (body.error === "invalid_request") {
    if (typeof console !== "undefined" && console.error) {
      console.error(
        "[assistant] invalid_request",
        body.trace_id ? `trace_id=${body.trace_id}` : "trace_id=(none)",
      );
    }
    return "这句话我没收好，刷新页面再说一次试试";
  }
  if (body.message) return body.message;
  if (body.error === "assistant_busy") {
    return "刚才去问商家时卡住了，我再帮你试一次就好";
  }
  return "请求失败，请稍后再试";
}
