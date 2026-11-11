/**
 * C28a：商场会话内多轮记忆（只在内存里，不落库、不跨会话）。
 *
 * 只记「结构化的东西」：店 id、偏好标签、楼层范围。**不记用户原话**，
 * 所以手机号 / 身份证 / 银行卡这类敏感串根本没有地方可存；
 * 标签只收词表里的词（商场里出现过的标签 + 固定品类词），也不会把乱七八糟的串当标签记下来。
 */

/** 会话里最多记几轮 */
export const MALL_MEMORY_MAX_TURNS = 6;
/** 一个会话闲置多久清掉（毫秒） */
export const MALL_MEMORY_TTL_MS = 30 * 60 * 1000;
/** 内存里最多同时记多少个会话（超了踢最久没动的） */
export const MALL_MEMORY_MAX_SESSIONS = 500;
/** 单个凭证最多占多少个会话（防止一个凭证把别人的会话挤掉） */
export const MALL_MEMORY_MAX_SESSIONS_PER_CLIENT = 20;

/** 会话标识：只收字母数字下划线横线，8~64 位（A2A 的 contextId 不透明，这里限制字符集防注入） */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export function isValidSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

export type FloorRange = { min: number; max: number };

export type MallTurn = {
  /** 这一轮回给用户的店 id，按展示顺序 */
  merchantIds: string[];
  /** 这一轮用到的偏好标签（词表内） */
  tags: string[];
  /** 品类词：服装 / 首饰 / 日料 / 影 …；没有则 null */
  category: string | null;
  floorRange: FloorRange | null;
};

export type MallSessionExtra = {
  /** 按商场分桶；缺省为空串，仅兼容旧单测 */
  mallId?: string;
  /** 全程逛店楼层；undefined 表示沿用，null 表示取消 */
  visitFloorRange?: FloorRange | null;
};

export type MallSession = {
  turns: MallTurn[];
  /** 最近一次被明确指到的那家（按名字问、按「那家」解析成功） */
  focusId: string | null;
  /** C31e：本会话上次单独问过的薄店 id（商场侧记忆，不是店家会话） */
  lastAskedShopId: string | null;
  /** C32c / #19：本轮问过的店的有序列表（对比多家时不只第一家） */
  askedShopIds: string[];
  /** C51c：整次逛店的楼层限制，换品类也保留，直到明确取消 */
  visitFloorRange: FloorRange | null;
  lastAt: number;
};

export type MallSessionStore = {
  get: (clientId: string, sessionId: string, mallId?: string) => MallSession | null;
  /** 追加一轮；超过 6 轮丢最旧的。lastAskedShopId / askedShopIds 省略则沿用上一轮 */
  record: (
    clientId: string,
    sessionId: string,
    turn: MallTurn,
    focusId?: string | null,
    lastAskedShopId?: string | null,
    askedShopIds?: string[],
    extra?: MallSessionExtra,
  ) => void;
  /** 清空这个会话（新开对话） */
  clear: (clientId: string, sessionId: string, mallId?: string) => void;
  size: () => number;
  /** 测试用：整个会话的快照（用来断言没存敏感串） */
  snapshot: (clientId: string, sessionId: string, mallId?: string) => MallSession | null;
};

export function createMallSessionStore(options?: {
  now?: () => number;
  ttlMs?: number;
  maxSessions?: number;
  maxSessionsPerClient?: number;
  maxTurns?: number;
}): MallSessionStore {
  const now = options?.now ?? (() => Date.now());
  const ttlMs = options?.ttlMs ?? MALL_MEMORY_TTL_MS;
  const maxSessions = options?.maxSessions ?? MALL_MEMORY_MAX_SESSIONS;
  const maxPerClient = options?.maxSessionsPerClient ?? MALL_MEMORY_MAX_SESSIONS_PER_CLIENT;
  const maxTurns = options?.maxTurns ?? MALL_MEMORY_MAX_TURNS;
  const sessions = new Map<string, MallSession>();

  // 会话按「凭证 id + 商场 + 会话标识」分桶：别人拿同一 session_id，或同一访客换商场，都读不到
  const keyOf = (clientId: string, sessionId: string, mallId = "") =>
    `${clientId}\u0000${mallId}\u0000${sessionId}`;

  function sweep(t: number) {
    for (const [key, session] of sessions) {
      if (t - session.lastAt >= ttlMs) {
        sessions.delete(key);
      }
    }
  }

  return {
    get(clientId, sessionId, mallId = "") {
      const t = now();
      const key = keyOf(clientId, sessionId, mallId);
      const session = sessions.get(key);
      if (!session) {
        return null;
      }
      if (t - session.lastAt >= ttlMs) {
        sessions.delete(key);
        return null;
      }
      return session;
    },
    record(clientId, sessionId, turn, focusId, lastAskedShopId, askedShopIds, extra) {
      const t = now();
      sweep(t);
      const key = keyOf(clientId, sessionId, extra?.mallId ?? "");
      const existing = sessions.get(key);
      const previousTurns = existing?.turns ?? [];
      const turns = [...previousTurns, turn].slice(-maxTurns);
      const windowSlid = previousTurns.length + 1 > maxTurns;
      const visible = new Set(turns.flatMap((item) => item.merchantIds));
      // C51e：只有窗口真正滑掉旧轮次后，才清掉已不在窗口里的 focus，避免误伤尚未溢出的会话
      let nextFocus = focusId === undefined ? (existing?.focusId ?? null) : focusId;
      let nextSolo = lastAskedShopId === undefined ? (existing?.lastAskedShopId ?? null) : lastAskedShopId;
      let nextAsked = askedShopIds === undefined ? (existing?.askedShopIds ?? []) : askedShopIds;
      if (windowSlid) {
        if (nextFocus && !visible.has(nextFocus)) nextFocus = null;
        if (nextSolo && !visible.has(nextSolo)) nextSolo = null;
        if (nextAsked.some((id) => !visible.has(id))) {
          nextAsked = nextAsked.filter((id) => visible.has(id));
        }
      }
      sessions.delete(key);
      const nextVisit =
        extra && "visitFloorRange" in extra && extra.visitFloorRange !== undefined
          ? extra.visitFloorRange
          : (existing?.visitFloorRange ?? null);
      sessions.set(key, {
        turns,
        focusId: nextFocus,
        lastAskedShopId: nextSolo,
        askedShopIds: nextAsked,
        visitFloorRange: nextVisit,
        lastAt: t,
      });
      // 单凭证上限：只淘汰这个凭证自己最旧的会话，不动别人的
      const prefix = `${clientId}\u0000`;
      let own = 0;
      for (const k of sessions.keys()) if (k.startsWith(prefix)) own += 1;
      if (own > maxPerClient) {
        for (const k of sessions.keys()) {
          if (own <= maxPerClient) break;
          if (k.startsWith(prefix) && k !== key) {
            sessions.delete(k);
            own -= 1;
          }
        }
      }
      while (sessions.size > maxSessions) {
        const oldest = sessions.keys().next().value;
        if (oldest === undefined) break;
        sessions.delete(oldest);
      }
    },
    clear(clientId, sessionId, mallId = "") {
      sessions.delete(keyOf(clientId, sessionId, mallId));
    },
    size: () => sessions.size,
    snapshot(clientId, sessionId, mallId = "") {
      const session = sessions.get(keyOf(clientId, sessionId, mallId));
      return session ? structuredClone(session) : null;
    },
  };
}

/** 进程内默认存储（路由没注入时用） */
export const defaultMallSessionStore = createMallSessionStore();

/* ------------------------------------------------------------------ */
/* 解析：品类 / 标签 / 楼层 / 指代                                       */
/* ------------------------------------------------------------------ */

/** 固定品类词 → 归一品类（同义词合并）。用于「再…的」继承上文品类，不跳回餐厅。 */
const CATEGORY_WORDS: Array<{ words: string[]; category: string }> = [
  { words: ["服装", "裙子", "衣服", "外套", "穿搭"], category: "服装" },
  { words: ["首饰", "礼物", "项链", "戒指"], category: "首饰" },
  { words: ["日料", "寿司"], category: "日料" },
  { words: ["川菜", "火锅"], category: "川菜" },
  { words: ["电影", "影城", "影院", "影"], category: "影" },
  // C33 审后修 3：店家自助开通的固定品类（新店 tags 里写的就是这几个词）
  { words: ["茶饮", "奶茶", "果茶"], category: "茶饮" },
  { words: ["美妆", "化妆品", "口红", "护肤"], category: "美妆" },
  { words: ["数码", "手机", "耳机", "电脑"], category: "数码" },
  { words: ["咖啡"], category: "咖啡" },
  { words: ["运动鞋", "球鞋", "运动品牌"], category: "运动鞋" },
];

/** 固定偏好词（不一定是店标签，但常见） */
const PREFERENCE_WORDS = ["安静", "热闹", "适合约会", "辣", "娱乐"];

export function detectCategory(text: string): string | null {
  for (const entry of CATEGORY_WORDS) {
    if (entry.words.some((w) => text.includes(w))) {
      return entry.category;
    }
  }
  return null;
}

/** C49a：未点名「有什么店 / 逛逛」走发现列表，不硬拒。 */
export function asksUnnamedStoreBrowse(text: string): boolean {
  return /有什么店|有哪些店|都有什么店|店有哪些|随便逛逛?|逛一逛|逛逛/.test(text);
}

/** 品类的搜索关键词（对应 search_merchants 的 keyword） */
export function categoryKeyword(category: string | null): string | undefined {
  return category ?? undefined;
}

/** 只收词表里的词：商场里出现过的标签 + 固定偏好词 + 品类词 */
export function extractPreferenceTags(text: string, mallTagVocabulary: string[]): string[] {
  const found = new Set<string>();
  const vocab = new Set<string>([...PREFERENCE_WORDS, ...mallTagVocabulary]);
  for (const word of vocab) {
    if (word.length >= 1 && word.length <= 20 && text.includes(word)) {
      found.add(word);
    }
  }
  return [...found];
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

function parseFloorToken(token: string): number | null {
  if (/^-?\d{1,2}$/.test(token)) {
    return Number.parseInt(token, 10);
  }
  if (/^负[一二三四五六七八九]$/.test(token)) {
    return -(CN_DIGITS[token.slice(1)] ?? 0);
  }
  if (token === "十") return 10;
  const m = /^十([一二三四五六七八九])$/.exec(token);
  if (m) return 10 + (CN_DIGITS[m[1] ?? ""] ?? 0);
  if (token.length === 1 && token in CN_DIGITS && token !== "零") return CN_DIGITS[token] ?? null;
  return null;
}

const FLOOR_TOKEN = "(?:-?\\d{1,2}|负[一二三四五六七八九]|十[一二三四五六七八九]?|[一二三四五六七八九两])";

/** 「3楼」「三层」「2-4楼」「二到三楼」→ 楼层范围；没提返回 null */
export function parseFloorRange(text: string): FloorRange | null {
  const range = new RegExp(`(${FLOOR_TOKEN})\\s*(?:-|~|到|至)\\s*(${FLOOR_TOKEN})\\s*[楼层]`).exec(text);
  if (range) {
    const a = parseFloorToken(range[1] ?? "");
    const b = parseFloorToken(range[2] ?? "");
    if (a !== null && b !== null) {
      return { min: Math.min(a, b), max: Math.max(a, b) };
    }
  }
  const single = new RegExp(`(${FLOOR_TOKEN})\\s*[楼层]`).exec(text);
  if (single) {
    const n = parseFloorToken(single[1] ?? "");
    if (n !== null) {
      return { min: n, max: n };
    }
  }
  return null;
}


export const CLARIFY_FLOOR_SCOPE_REPLY =
  "刚才提到的楼层，是这次逛商场都只看这些楼，还是只限制刚才那个品类？你说一声，我就按这个记。";

export type FloorConstraint =
  | { kind: "none" }
  | { kind: "visit"; range: FloorRange }
  | { kind: "demand"; range: FloorRange }
  | { kind: "cancel" }
  | { kind: "unclear"; range: FloorRange };

const VISIT_FLOOR_CUE =
  /(?:这次|这回|这趟|这一次|全程|整次|整趟).{0,12}(?:只逛|只看|只在|就逛|就看|都在|都只)|只逛.{0,8}[楼层]|(?:这次|这回|这趟|全程|整次).{0,12}[楼层]/;
const DEMAND_FLOOR_CUE = /(?:只看|只在|只限|就看).{0,8}[楼层]|[楼层].{0,8}(?:只看|只在|只限)/;
const CANCEL_FLOOR_CUE =
  /不限楼层|楼层不限|哪层都(?:行|可以|随便)|不用限楼层|取消楼层|不限制楼层|(?:这次|这回|这趟).{0,6}不限了|(?:咖啡|服装|鞋|运动鞋|火锅|首饰)不限|先不限楼|不再限楼/;

/** C51c：区分整次逛店楼层、当前需求楼层、明确取消，分不清时不猜。 */
export function parseFloorConstraint(text: string): FloorConstraint {
  if (CANCEL_FLOOR_CUE.test(text)) return { kind: "cancel" };
  const range = parseFloorRange(text);
  if (!range) return { kind: "none" };
  if (VISIT_FLOOR_CUE.test(text)) return { kind: "visit", range };
  const hasCategory = detectCategory(text) !== null;
  if (hasCategory && DEMAND_FLOOR_CUE.test(text)) return { kind: "demand", range };
  // 「三楼有什么川菜 / 2楼有什么店」是本轮需求楼层，不是归属不清。
  if (/(?:有什么|有哪些|有没有)/.test(text)) return { kind: "demand", range };
  // 「一楼的，再看咖啡」这类把旧楼层挂到新品类上，先问清楚，不猜成全程限制。
  if (hasCategory && /[楼层]的/.test(text) && /再(?:看|找|来|问问)/.test(text)) {
    return { kind: "unclear", range };
  }
  if (hasCategory && /再(?:看|找|来|问问)/.test(text) && !DEMAND_FLOOR_CUE.test(text)) {
    return { kind: "unclear", range };
  }
  return { kind: "demand", range };
}

/** 馆别 / 铺位层（X馆 LG、A馆 3F）或「未核楼层」问法；不把冲突笔记里的层号当成已核。 */
export type HallHint = {
  hall: string | null;
  level: string | null;
  unverifiedOnly: boolean;
};

const HALL_TOKEN = /(B2馆|B1馆|新馆|[ABX]馆)/;
const LEVEL_TOKEN = /\b(LG|L[1-9]|[1-9]F)\b/i;

export function parseHallHint(text: string): HallHint | null {
  const wantsUnverified = /(未核楼层|楼层未核|没核楼层|尚未核楼层|楼层待确认|待确认楼层)/.test(text);
  const hall = HALL_TOKEN.exec(text)?.[1] ?? null;
  const rawLevel = LEVEL_TOKEN.exec(text)?.[1] ?? null;
  const level = rawLevel ? rawLevel.toUpperCase() : null;
  if (!hall && !level && !wantsUnverified) return null;
  return { hall, level, unverifiedOnly: wantsUnverified && !hall && !level };
}

export function isPlaceholderUnverifiedUnit(unit: string | null | undefined): boolean {
  const value = unit?.trim() ?? "";
  return value.startsWith("未核");
}

const LG_IN_UNIT = /LG(?:层|-)?/i;

function numericFloorSpoken(floor: number): string {
  if (floor === -1) return "地下一层";
  if (floor < 0) return `地下${Math.abs(floor)}层`;
  return `${floor} 楼`;
}

/** C49a：楼层不明时给用户看的说法，不露「未核 / Phase」。 */
export const FLOOR_PENDING_SPOKEN = "楼层待确认";

/**
 * C42a / C45a：顾客可见楼层优先用种子铺位原文
 * （如「新馆 LG层11号」「A馆 3F」「X馆 L1-023E」）。
 * LG 可补充地下一层口语；没有种子原文时才回退到整数楼层。
 * 铺位若仍是未核占位或带内部词，只说「楼层待确认」，不把原文回给用户。
 */
export function formatMerchantFloor(merchant: {
  floor: number | null;
  unit_number: string | null;
}): string {
  const unit = merchant.unit_number?.trim() ?? "";
  if (
    merchant.floor === null ||
    isPlaceholderUnverifiedUnit(merchant.unit_number) ||
    unit.includes("未核") ||
    /Phase\d+/i.test(unit)
  ) {
    return FLOOR_PENDING_SPOKEN;
  }
  if (unit && LG_IN_UNIT.test(unit)) {
    const dual = merchant.floor === -1 ? "（可称地下一层）" : "";
    return `在 ${unit}${dual}`;
  }
  if (unit) {
    const levels = [...unit.matchAll(/\bL([1-9]\d*)\b|(?:^|[^\d])([1-9]\d*)F\b/gi)].map((match) =>
      Number(match[1] ?? match[2]),
    );
    if (levels.length === 1 && levels[0] === merchant.floor) {
      return `在 ${unit}（${numericFloorSpoken(merchant.floor)}）`;
    }
    return `在 ${unit}`;
  }
  if (merchant.floor < 0) {
    return `在${numericFloorSpoken(merchant.floor)}`;
  }
  return `在 ${merchant.floor} 楼`;
}

export function matchesHallHint(
  merchant: { unit_number: string | null; tags: string[]; floor: number | null },
  hint: HallHint,
): boolean {
  const unit = merchant.unit_number ?? "";
  if (hint.unverifiedOnly) {
    return merchant.floor === null || isPlaceholderUnverifiedUnit(unit) || unit.includes("未核");
  }
  const loc = isPlaceholderUnverifiedUnit(unit) ? merchant.tags.join(" ") : `${unit} ${merchant.tags.join(" ")}`;
  if (hint.hall && !loc.includes(hint.hall)) return false;
  if (hint.level && !loc.toUpperCase().includes(hint.level)) return false;
  return Boolean(hint.hall || hint.level);
}

/** 问的是「在几楼 / 哪一层 / 在哪」吗（位置，不含「哪里买」） */
export function asksFloor(text: string): boolean {
  if (asksHowToBuy(text)) return false;
  return /(几楼|几层|哪一?[层楼]|在哪一?层|什么楼层|在哪里|在哪儿|在哪(?!买)|怎么走)/.test(text);
}

/** 问的是「营业时间」吗 */
export function asksHours(text: string): boolean {
  return /(营业|几点(?:关门|开门|打烊|结束|开始)?|关门|开门|打烊|开到|营业到)/.test(text);
}

/** 追问某家薄店的简介 / 小程序 / 外链（C30c：应走 ask_shop_agent） */
export function asksShopProfile(text: string): boolean {
  return /(简介|小程序|外链|详情|名片|链接|官网|入口)/.test(text);
}

/** C39c / C40b / C45b：问「怎么买 / 在哪里买 / 哪里能买」——查已核验入口，不是委托代买。 */
export function asksHowToBuy(text: string): boolean {
  return /怎么(?:去)?买|如何(?:去)?买|怎样(?:去)?买|去哪(?:里|儿)?买|(?:在)?哪(?:里|儿)?(?:能|可以|可)?买|怎么购买|如何购买|怎样购买|购买链接|购买入口|买的链接/.test(
    text,
  );
}

/** C40c：未点名或多店命中时只请点名/列店名，不编链、不漏别家已核验入口。 */
export function clarifyHowToBuy(named: Array<{ name: string }>): string {
  if (named.length > 1) {
    const names = named
      .slice(0, 8)
      .map((item) => `「${item.name}」`)
      .join("、");
    return `你刚才点到了不止一家店：${names}。请再说一家店的名字，我只给那家已核验的手机入口；没有核验过的链接我不会编，也不会把别家店的入口发给你。`;
  }
  return "请先说一家店的名字，例如「某店怎么买」。没有点名我不会给购买链接，也不会把别家店的入口发给你。";
}

/** 「有没有…店」只问有没有，不进对比（C32a / #18） */
export function asksExistenceOnly(text: string): boolean {
  const q = text.trim();
  if (!/^有没有/.test(q)) return false;
  if (/(对比|比较|哪家更|哪个更|谁有小程序|这两家|这几家|问问|问一下|帮我问)/.test(q)) {
    return false;
  }
  return /店/.test(q);
}

/** 对比多家薄店（C31b）：应对最多 3 家 generic 各调 ask_shop_agent */
export function asksCompareShops(text: string): boolean {
  if (asksExistenceOnly(text)) return false;
  return /(对比|比较|哪家更|哪个更|谁有小程序|这两家|这几家)/.test(text);
}

/** C51b：「这两家」用来锁定恰好两家的最近可见列表，不能默默取前两家。 */
export function asksTheseTwo(text: string): boolean {
  return /这两家/.test(text);
}

export const CLARIFY_WHICH_TWO_REPLY = "刚才列出的不止两家，请告诉我你想问的是哪两家？";

/** 同会话再问同一家（C31e）：营业 / 外链 / 还开着吗 */
export function asksShopReask(text: string): boolean {
  return asksShopProfile(text) || asksHours(text) || /(还营业|开门吗|关门吗|小程序呢)/.test(text);
}

/** 点名/指代后的商品深问（C32c）：刻字、价格、有没有某货。纯「有没有…店」不算。 */
export function asksShopDeepQuestion(text: string): boolean {
  if (asksExistenceOnly(text)) return false;
  return /(刻字|价格|多少钱|一档|18k|项链|有没有)/.test(text);
}

export type Reference =
  | { kind: "none" }
  /** 那家 / 这家 / 它 / 刚才那家 */
  | { kind: "that" }
  /** 第二家 / 第 3 家 */
  | { kind: "ordinal"; index: number }
  /** 再…的 / 换一个…的：继承上文，不指向具体某家 */
  | { kind: "again" };

const ORDINALS: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

export function parseReference(text: string): Reference {
  const ordinal = /第\s*([一二两三四五六七八九十]|\d{1,2})\s*(?:家|个|间)/.exec(text);
  if (ordinal) {
    const raw = ordinal[1] ?? "";
    const index = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : (ORDINALS[raw] ?? 0);
    if (index >= 1) {
      return { kind: "ordinal", index };
    }
  }
  if (/(那家|那间|这家|这间|上一家|刚才那|刚刚那|它(?:在|的|几|营|开|有)|那个店|这个店)/.test(text)) {
    return { kind: "that" };
  }
  if (
    asksContinueSameDemand(text) ||
    asksCheaperFollowup(text) ||
    /再.{0,10}(?:的|呢|点)|换(?:一|个).{0,8}(?:的|呢)|还有(?:别的|其他|没有)/.test(text)
  ) {
    return { kind: "again" };
  }
  return { kind: "none" };
}

/** C51a：「还有别家 / 还有别的 / 再看看别的」沿用上一需求，不是新开闲逛。带「商场」的仍走别家商场规则。 */
export function asksContinueSameDemand(text: string): boolean {
  if (/(?:别家|别的|其他|其它)商场/.test(text)) return false;
  return /还有别家|还有别的|还有其他家|还有其它家|再看看/.test(text);
}

/** C51a：在同一需求上表达「希望更便宜」，本身不构成换品类。 */
export function asksCheaperFollowup(text: string): boolean {
  return /再便宜点|便宜点|便宜些|更便宜|有没有便宜/.test(text);
}

/** 当前种子没有已核验、可比较的价格数据。 */
export function hasComparablePriceData(): boolean {
  return false;
}

export const NO_RELIABLE_PRICE_REPLY =
  "我这边没有可比较的可靠价格，没法按便宜来排序或比较，也不会给店标价。";

export const SAME_DEMAND_EXHAUSTED_REPLY =
  "按现有数据，本商场里能找到的就是这些，没有更多同需求的店了。";

/** 价位、人均、编造排序等不应出现在顾客可见回复或店卡里。 */
export function mentionsInventedPrice(text: string): boolean {
  return /价位|人均|从便宜到贵|比较便宜|价格带|[￥¥]|\d+\s*元/.test(text);
}

/** 「新开对话 / 重新开始 / 换个话题」→ 清空 */
export function wantsNewConversation(text: string): boolean {
  return /(新开(?:一个)?对话|重新开始|换个话题|清空(?:记忆|对话)|忘掉(?:刚才|之前))/.test(text);
}

/** 汇总最近各轮的偏好：标签并集（最近优先）、最新品类、最新楼层范围 */
export function mergeMemory(session: MallSession | null): {
  tags: string[];
  category: string | null;
  floorRange: FloorRange | null;
  visitFloorRange: FloorRange | null;
  lastMerchantIds: string[];
} {
  if (!session || session.turns.length === 0) {
    return { tags: [], category: null, floorRange: null, visitFloorRange: null, lastMerchantIds: [] };
  }
  const tags: string[] = [];
  let category: string | null = null;
  let floorRange: FloorRange | null = null;
  let lastMerchantIds: string[] = [];
  for (let i = session.turns.length - 1; i >= 0; i -= 1) {
    const turn = session.turns[i];
    if (!turn) continue;
    for (const tag of turn.tags) {
      if (!tags.includes(tag)) tags.push(tag);
    }
    if (category === null && turn.category) category = turn.category;
    if (floorRange === null && turn.floorRange) floorRange = turn.floorRange;
    if (lastMerchantIds.length === 0 && turn.merchantIds.length > 0) {
      lastMerchantIds = turn.merchantIds;
    }
  }
  return { tags, category, floorRange, visitFloorRange: session.visitFloorRange ?? null, lastMerchantIds };
}
