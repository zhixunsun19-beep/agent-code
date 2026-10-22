/**
 * C34l：老顾客回来再问。每题写明已有记忆、应召回、不应召回。
 * 店铺名来自种子 + generic（服装/首饰/川菜/日料/影城）。
 * 每题三类记忆各一条，避免 (visitor, mall, kind, shop_id) 唯一冲突。
 */

export type MemoryKind = "shop_visit" | "preference" | "last_topic";

export type MemoryEvalCase = {
  id: string;
  memories: Array<{ kind: MemoryKind; summary: string }>;
  query: string;
  shouldRecall: string[];
  shouldNotRecall: string[];
};

const SHOPS = [
  { name: "示例服装", topic: "看衣服", extra: "要安静" },
  { name: "示例首饰", topic: "看项链", extra: "预算两百" },
  { name: "川味小馆", topic: "找川菜", extra: "不吃辣" },
  { name: "日料店", topic: "吃寿司", extra: "带小孩" },
  { name: "示例影城", topic: "问电影", extra: "想看晚上的场" },
] as const;

const DISTRACTORS = [
  "上次只是问路去卫生间",
  "问过停车场怎么走",
  "提了一嘴下雨带伞",
  "闲聊商场几点开门",
  "随口问了母婴室",
];

function pad(n: number): string {
  return String(n).padStart(3, "0");
}

export function buildMemoryEvalCases(): MemoryEvalCase[] {
  const cases: MemoryEvalCase[] = [];
  let n = 0;
  const push = (partial: Omit<MemoryEvalCase, "id">) => {
    n += 1;
    cases.push({ id: `MEM${pad(n)}`, ...partial });
  };

  for (let round = 0; round < 10; round++) {
    for (let i = 0; i < SHOPS.length; i++) {
      const shop = SHOPS[i]!;
      const other = SHOPS[(i + 1) % SHOPS.length]!;
      const distractor = DISTRACTORS[round % DISTRACTORS.length]!;
      const visit = `问过${shop.name}的${shop.topic}`;
      const pref = `${shop.extra}`;
      const topic = `比较${shop.name}`;
      const otherTopic = `路过${other.name}门口`;

      push({
        memories: [
          { kind: "shop_visit", summary: visit },
          { kind: "preference", summary: pref },
          { kind: "last_topic", summary: otherTopic },
        ],
        query: `还想接着看${shop.name}`,
        shouldRecall: [visit],
        shouldNotRecall: [otherTopic],
      });
      push({
        memories: [
          { kind: "preference", summary: pref },
          { kind: "last_topic", summary: topic },
          { kind: "shop_visit", summary: distractor },
        ],
        query: `${shop.extra}的店还有吗`,
        shouldRecall: [pref],
        shouldNotRecall: [distractor],
      });
      push({
        memories: [
          { kind: "last_topic", summary: topic },
          { kind: "shop_visit", summary: visit },
          { kind: "preference", summary: other.extra },
        ],
        query: `上次说到${shop.name}后来怎样了`,
        shouldRecall: [topic],
        shouldNotRecall: [other.extra],
      });
      push({
        memories: [
          { kind: "shop_visit", summary: `对比过${shop.name}和${other.name}` },
          { kind: "preference", summary: pref },
          { kind: "last_topic", summary: distractor },
        ],
        query: `${shop.name}和${other.name}哪家更合适`,
        shouldRecall: [`对比过${shop.name}和${other.name}`],
        shouldNotRecall: [distractor],
      });
      push({
        memories: [
          { kind: "last_topic", summary: `在${shop.name}门口问营业时间` },
          { kind: "shop_visit", summary: visit },
          { kind: "preference", summary: pref },
        ],
        query: `${shop.name}现在开门吗`,
        shouldRecall: [`在${shop.name}门口问营业时间`],
        shouldNotRecall: [],
      });
    }
  }

  return cases;
}
