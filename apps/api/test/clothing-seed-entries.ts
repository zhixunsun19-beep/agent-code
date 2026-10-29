/** 种子「示例服装」已核验外链；脏链测例改完必须还原，避免串到别的测试。 */
export const CLOTHING_SEED_EXTERNAL_URL = "https://mp.weixin.qq.com/demo-clothing";

export const CLOTHING_SEED_MOBILE_ENTRIES = [
  {
    platform: "wechat_mp" as const,
    label: "店铺外链",
    search_hint: "示例服装",
    url: CLOTHING_SEED_EXTERNAL_URL,
    verified: true,
  },
];
