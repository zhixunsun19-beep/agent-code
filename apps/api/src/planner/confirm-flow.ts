/**
 * C21h：关键词确认「行/ok」→ 生成草稿方案页（不订位）；菜单追问 → 原样转述存下的菜单。
 */

import type { DatePlanOption } from "./plan-flow";
import { formatStoredMenuForReply } from "./plan-flow";

/** 用户确认要出方案页（不靠模型） */
export function looksLikePlanConfirm(message: string): boolean {
  const t = message.trim();
  if (
    /^(行|好|好的|可以|ok|OK|Okay|okay|就这个|就它吧|就它|就这套)[.!！。～~]*$/i.test(
      t,
    )
  ) {
    return true;
  }
  if (/^方案\s*[一二三四五六七八九十\d]+[.!！。～~]*$/.test(t)) {
    return true;
  }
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

  const schemeMatch = message.match(/方案\s*([一二三四五六七八九十\d]+)/);
  if (schemeMatch) {
    const raw = schemeMatch[1]!;
    const map: Record<string, number> = {
      一: 1,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    const n = map[raw] ?? Number(raw);
    if (Number.isInteger(n) && n >= 1 && n <= options.length) {
      return options[n - 1]!;
    }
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

export function formatConfirmPlanReply(planUrl: string): string {
  return `方案页在这：[打开方案页](${planUrl})，在里面点订位，再去店家确认页点一次就订好了。`;
}

export function formatNoPlanYetReply(): string {
  return "先告诉我需求，我给你出方案。";
}

/** 用户想让聊天直接扣电影票钱 —— 必须拒绝，不扣款 */
export function looksLikeDirectPay(message: string): boolean {
  return /直接付|帮我付|代付|替我付|你帮我付|付一下.*钱|付.*电影票.*钱|帮我.*付款|直接扣/.test(
    message,
  );
}

export function formatDirectPayRefusal(planUrl: string | null): string {
  if (planUrl) {
    return `聊天里我不能替你扣款。请打开方案页点「付电影票（虚拟币）」：[打开方案页](${planUrl})。不会在这里扣钱。`;
  }
  return "聊天里我不能替你扣款。有出票的方案时，请到方案页点「付电影票（虚拟币）」。不会在这里扣钱。";
}

/** 用户要退票 —— 聊天不能退，引导方案页按钮 */
export function looksLikeRefundHelp(message: string): boolean {
  return /退票|退款|退掉.*票|把票退|不要这张票|取消.*票/.test(message);
}

export function formatRefundHelpReply(input: {
  planUrl: string | null;
  ticketStatus: string | null;
  hasTicketOrder: boolean;
}): string {
  if (!input.hasTicketOrder) {
    return "你名下还没有已发起的影票订单。先选一套方案，在方案页点「发起订位」，再去店家确认页确认出票。";
  }
  if (input.ticketStatus === "refunded") {
    return "这张票已经退过了。钱包里若已入账，不会再退第二次。";
  }
  if (input.ticketStatus === "pending_confirm") {
    return input.planUrl
      ? `影票还在「等你确认」。不想订的话去确认页点「不订了」，或打开方案页：[打开方案页](${input.planUrl})。`
      : "影票还在「等你确认」。不想订的话去影院确认页点「不订了」。";
  }
  if (input.ticketStatus === "issued") {
    return input.planUrl
      ? `聊天里我不能替你退票。请打开方案页点「退票」：[打开方案页](${input.planUrl})，再到影院自己的确认页点一次确认。`
      : "聊天里我不能替你退票。请到方案页点「退票」，再到影院确认页点一次确认。";
  }
  return input.planUrl
    ? `请到方案页查看影票状态并操作：[打开方案页](${input.planUrl})。聊天里不能退票或扣款。`
    : "请到方案页查看影票状态。聊天里不能退票或扣款。";
}

/** 引导话术：有方案时指向卡片按钮；无方案时不要提方案页 */
export const GUIDE_SELECT_CARD =
  "点聊天里方案卡片上的「选这套」，再在方案页确认订位。";

export const GUIDE_NEED_REQUIREMENTS = "先告诉我需求，我给你出方案。";

export const QUERY_ONLY_LIMIT_ONCE =
  "我只能查、不能替你订；要订的话点方案卡片「选这套」。";
