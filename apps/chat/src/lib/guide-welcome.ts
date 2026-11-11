/** C50b：空态招呼与建议。澄清仍走后端既有规则，这里只提供可点问法。 */
export const GUIDE_TAGLINE = "只查店，不替你下单";
export const EMPTY_GREETING = "今天想找什么？";
export const CONTINUE_HINT = "继续问";
export const EMPTY_SUGGESTIONS = ["有什么店", "想买衣服", "运动品牌", "怎么走"] as const;

export function shouldShowEmptySuggestions(input: { ready: boolean; hasTurns: boolean }): boolean {
  return input.ready && !input.hasTurns;
}
