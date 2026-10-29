/**
 * C33a–C33c：店家自助开通的集中常量（以后改数字只改这里）。
 * 后台 3001 通过 GET /api/admin/mall/shop-onboard/rules 读同一份，前后端不会各写一套。
 */

import { MINIAPP_DOMAIN_ALLOWLIST } from "@agent-code/shared";

export { MINIAPP_DOMAIN_ALLOWLIST };

/** 店铺类别：固定六个（已拍板）。数据库 generic_merchants_category_check 同步这六个。 */
export const SHOP_CATEGORIES = ["服装", "首饰", "茶饮", "美妆", "数码", "其他"] as const;
export type ShopCategory = (typeof SHOP_CATEGORIES)[number];

/** 常见问答上限（已拍板：最多 20 条，问题 ≤30 字，回答 ≤120 字）。 */
export const FAQ_LIMITS = {
  maxItems: 20,
  maxQuestionChars: 30,
  maxAnswerChars: 120,
} as const;

/** 一句话介绍上限 */
export const DESCRIPTION_MAX_CHARS = 200;
export const NAME_MAX_CHARS = 40;
export const LOCATION_MAX_CHARS = 40;

/** 超上限时给店主看的话 */
export const TOO_LONG_MESSAGE = "请写短一点";

/**
 * 小程序 / 店铺链接域名白名单。名单本身在 @agent-code/shared，三端共用。
 * 命中规则：host 等于该域名，或是它的子域名（如 mp.weixin.qq.com、v.douyin.com、m.tb.cn）。
 */

export function onboardRulesPayload() {
  return {
    /** 卖家侧表单不含审核状态；上架只走运营 approve/reject */
    status_fields: [] as string[],
    categories: [...SHOP_CATEGORIES],
    faq: { ...FAQ_LIMITS },
    description_max_chars: DESCRIPTION_MAX_CHARS,
    name_max_chars: NAME_MAX_CHARS,
    location_max_chars: LOCATION_MAX_CHARS,
    too_long_message: TOO_LONG_MESSAGE,
    miniapp_domains: [...MINIAPP_DOMAIN_ALLOWLIST],
  };
}
