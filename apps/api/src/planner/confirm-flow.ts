/**
 * C21h：关键词确认「行/ok」→ 生成草稿方案页（不订位）；菜单追问 → 原样转述存下的菜单。
 */

import type { DatePlanOption } from "./plan-flow";
import { formatStoredMenuForReply } from "./plan-flow";

const CN_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseIndexToken(raw: string): number | null {
  const n = CN_NUM[raw] ?? Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

const LEADING_AFFIRM = /^(行吧|行|好的|好吧|好嘞|好|可以的|可以|ok|okay|嗯嗯|嗯|没问题|那就|那|就这样吧?)\s*/i;
const PICK_THIS = /^(就)?(选|要|定|用|来)?(这个|这套|这一套|它|它吧)(吧|了|啦|就行|就好)?$/;
const PICK_INDEX =
  /^(就|那就)?(选|要|定|用|来|订)?\s*(第\s*([一二两三四五六七八九十\d]+)\s*(套|个|种)?(方案)?|方案\s*([一二两三四五六七八九十\d]+))\s*(吧|了|啦|就行|就好|可以)?$/;

/**
 * 解析用户对上一轮方案的表态（不靠模型）：
 * 「行」「好」「就这个」→ 选推荐那套；「行，就选方案 1」「第二套吧」→ 选第 N 套。
 */
export function parsePlanChoice(message: string): { confirm: boolean; index: number | null } {
  let t = message
    .trim()
    .replace(/[，,。.!！~～、；;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let affirmed = false;
  for (let i = 0; i < 3; i += 1) {
    const m = t.match(LEADING_AFFIRM);
    if (!m || m[0].length === 0) break;
    affirmed = true;
    t = t.slice(m[0].length).trim();
  }
  t = t.replace(/\s+/g, "");
  if (t === "") return { confirm: affirmed, index: null };
  if (PICK_THIS.test(t) || /^(就它|就这套|就这个)$/.test(t)) return { confirm: true, index: null };
  const picked = t.match(PICK_INDEX);
  if (picked) {
    const raw = picked[4] ?? picked[7] ?? "";
    return { confirm: true, index: parseIndexToken(raw) };
  }
  return { confirm: false, index: null };
}

/** 用户确认要出方案页（不靠模型） */
export function looksLikePlanConfirm(message: string): boolean {
  const t = message.trim();
  if (parsePlanChoice(t).confirm) return true;
  if (/^(日料|川味|川菜).{0,6}(那个|这套|吧)?[.!！。～~]*$/.test(t)) {
    return true;
  }
  return /下单按钮|怎么订|订位按钮|订位在哪|怎么下单|选这套/.test(t);
}

/** 用户追问完整菜单 */
export function looksLikeMenuFollowUp(message: string): boolean {
  return /菜单是什么|具体(的)?菜单|具体点了什么|点了什么菜|都有什么菜|完整菜单|详细菜单|配了什么菜/.test(
    message,
  );
}

/** 从用户话里解析选中的方案下标（0-based）；点名店名/方案 N */
export function resolveSelectedOption(
  message: string,
  options: DatePlanOption[],
  recommendedOptionId: string | null,
): DatePlanOption | null {
  if (options.length === 0) return null;

  const choice = parsePlanChoice(message);
  const schemeMatch =
    message.match(/方案\s*([一二两三四五六七八九十\d]+)/) ??
    message.match(/第\s*([一二两三四五六七八九十\d]+)\s*(套|个|种)/);
  const n = choice.index ?? (schemeMatch ? parseIndexToken(schemeMatch[1]!) : null);
  if (n != null) {
    // 说了第 N 套但没有那么多套：不瞎选
    return n <= options.length ? options[n - 1]! : null;
  }

  for (const opt of options) {
    if (opt.restaurant_name && message.includes(opt.restaurant_name)) {
      return opt;
    }
    if (opt.film_title && message.includes(opt.film_title)) {
      return opt;
    }
    if (/日料/.test(message) && opt.restaurant_name && /日料|寿司/.test(opt.restaurant_name)) {
      return opt;
    }
    if (/川味|川菜/.test(message) && opt.restaurant_name && /川/.test(opt.restaurant_name)) {
      return opt;
    }
  }

  if (recommendedOptionId) {
    const rec = options.find((o) => o.id === recommendedOptionId);
    if (rec) return rec;
  }
  return options[0] ?? null;
}

export function formatMenuFollowUpReply(
  options: DatePlanOption[],
  recommendedOptionId: string | null,
  message: string,
): string {
  const opt = resolveSelectedOption(message, options, recommendedOptionId);
  if (!opt) {
    return "还没有方案菜单可展示。先告诉我需求，我给你出方案。";
  }
  return formatStoredMenuForReply(opt);
}

export function formatConfirmPlanReply(
  planUrl: string,
  picked?: { index: number; option: DatePlanOption } | null,
): string {
  if (!picked) {
    return `方案页在这：[打开方案页](${planUrl})，在方案页点「发起订位」，再到店家确认页各点一次确认。`;
  }
  const opt = picked.option;
  const names = [opt.restaurant_name, opt.film_title ? `《${opt.film_title}》` : null]
    .filter(Boolean)
    .join(" + ");
  const iso = opt.dinner_start ?? opt.show_start;
  const when = iso ? formatBeijingDateHm(iso) : "";
  const label = [names, when].filter(Boolean).join("，");
  return `好，就定方案 ${picked.index}${label ? `（${label}）` : ""}。请在方案页确认：[打开方案页](${planUrl})。订位和出票都在方案页点按钮，再到店家确认页各点一次。`;
}

function formatBeijingDateHm(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms + 8 * 3600_000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${hh}:${mm}`;
}

/** 说了「第 N 套」但没有那么多套 */
export function formatNoSuchPlanReply(count: number): string {
  return `上一轮只有 ${count} 套方案，回我「选方案 1」到「选方案 ${count}」就行，或者点卡片上的「选这套」。`;
}

export function formatNoPlanYetReply(): string {
  return "先告诉我需求，我给你出方案。";
}

/** 用户想让聊天直接扣电影票钱 —— 必须拒绝，不扣款 */
export function looksLikeDirectPay(message: string): boolean {
  return /直接付|帮我付|代付|替我付|你帮我付|付一下.*钱|付.*电影票.*钱|帮我.*付款|直接扣|怎么付|我要付|要付钱|去付款|付票钱|付电影票|把票钱付/.test(
    message,
  );
}

export type TicketChatState = {
  planUrl: string | null;
  ticketStatus: string | null;
  paymentStatus?: string | null;
  refundCents?: number | null;
  hasTicketOrder: boolean;
  /** 「方案 1」或「示例日料 + 《某片》那套」，让用户知道说的是哪一套 */
  planLabel?: string | null;
};

function yuan(cents: number): string {
  const v = cents / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

function planLink(planUrl: string | null): string {
  return planUrl ? `[打开方案页](${planUrl})` : "方案页";
}

/** 用户想让聊天直接扣电影票钱 —— 必须拒绝，不扣款；按票当前状态指路 */
export function formatDirectPayRefusal(input: TicketChatState | string | null): string {
  const state: TicketChatState =
    typeof input === "object" && input !== null
      ? input
      : { planUrl: input, ticketStatus: null, hasTicketOrder: Boolean(input) };
  const link = planLink(state.planUrl);
  const which = state.planLabel ? `${state.planLabel} 的` : "这张";
  const lead = "聊天里我不能替你扣款，这里不会扣钱。";
  if (!state.hasTicketOrder) {
    return state.planUrl
      ? `${lead}${state.planLabel ?? "这套方案"}还没发起出票：先在方案页点「发起订位」，到影院确认页确认出票后，再回方案页付款：${link}。`
      : `${lead}现在还没有要付的电影票。先选一套方案，在方案页发起订位并到影院确认出票，再回方案页付款。`;
  }
  if (state.ticketStatus === "refunded") {
    const amount =
      state.refundCents && state.refundCents > 0 ? `，¥${yuan(state.refundCents)} 已退回钱包` : "";
    return `${lead}${which}票已经退了${amount}，不用再付。要重新买票，请重新选一套方案。方案页：${link}。`;
  }
  if (state.paymentStatus === "paid_virtual") {
    return `${lead}${which}票已经用虚拟币付过了，不用再付。详情看方案页：${link}。`;
  }
  if (state.ticketStatus === "pending_confirm") {
    return `${lead}${which}票还在「等你确认」：先到影院确认页确认出票，再回方案页点「付电影票（虚拟币）」：${link}。`;
  }
  if (state.ticketStatus === "cancelled" || state.ticketStatus === "expired") {
    return `${lead}${which}票已经${state.ticketStatus === "cancelled" ? "取消" : "过期"}了，没有要付的钱。要重新买票，请重新选一套方案：${link}。`;
  }
  return `${lead}${which}票已出票待付款，请打开方案页点「付电影票（虚拟币）」：${link}。`;
}

/** 用户要退票 —— 聊天不能退，引导方案页按钮 */
export function looksLikeRefundHelp(message: string): boolean {
  return /退票|退款|退掉.*票|把票退|不要这张票|取消.*票/.test(message);
}

export function formatRefundHelpReply(input: TicketChatState): string {
  const link = planLink(input.planUrl);
  const which = input.planLabel ? `${input.planLabel} 的` : "这张";
  if (!input.hasTicketOrder) {
    return input.planUrl
      ? `${input.planLabel ?? "这套方案"}还没有出票，没有可退的票。方案页在这：${link}。`
      : "你名下还没有已发起的影票订单。先选一套方案，在方案页点「发起订位」，再去店家确认页确认出票。";
  }
  if (input.ticketStatus === "refunded") {
    const amount =
      input.refundCents && input.refundCents > 0
        ? `¥${yuan(input.refundCents)} 已退回钱包（虚拟币），不会再退第二次`
        : "钱包里若已入账，不会再退第二次";
    return `${which}票已经退过了，${amount}。方案页：${link}。`;
  }
  if (input.ticketStatus === "pending_confirm") {
    return `${which}票还在「等你确认」，还没出票也没扣钱。不想要的话去影院确认页点「不订了」，或打开方案页：${link}。`;
  }
  if (input.ticketStatus === "issued") {
    return `聊天里我不能替你退票。${input.planLabel ? `${input.planLabel} 的票` : "要退的话"}请打开方案页点「退票」：${link}，再到影院自己的退票确认页点一次确认，钱会退回钱包。`;
  }
  return `请到方案页查看${which}影票状态并操作：${link}。聊天里不能退票或扣款。`;
}

/** 引导话术：有方案时指向卡片按钮；无方案时不要提方案页 */
export const GUIDE_SELECT_CARD =
  "点聊天里方案卡片上的「选这套」，再在方案页确认订位。";

export const GUIDE_NEED_REQUIREMENTS = "先告诉我需求，我给你出方案。";

export const QUERY_ONLY_LIMIT_ONCE =
  "我只能查、不能替你订；要订的话点方案卡片「选这套」。";
