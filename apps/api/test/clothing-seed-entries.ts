/** 种子「演示·示例服装」已核验演示链；脏链测例改完必须还原，避免串到别的测试。 */
export const CLOTHING_SEED_EXTERNAL_URL = "https://example.com/demo/clothing";

export const CLOTHING_SEED_MOBILE_ENTRIES = [
  {
    platform: "app" as const,
    label: "演示链接，非真实下单",
    search_hint: "演示·示例服装",
    url: CLOTHING_SEED_EXTERNAL_URL,
    verified: true,
  },
];
