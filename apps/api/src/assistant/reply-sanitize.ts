/**
 * 私人助理回复兜底（C21f / C21g / C21h）：
 * 去掉「演示数据」、日期追问守卫、状态中文化、Markdown 表格、菜名「（演示）」。
 */

const DEMO_PHRASE = /演示数据|演示用/g;
const DATE_ASK =
  /没有时钟|告诉我今天的日期|今天的日期|YYYY-MM-DD|我这边没有时钟|麻烦你确认一下.*日期/;

/** 内部英文状态 → 中文（对外回复） */
export const STATUS_ZH: Record<string, string> = {
  pending_confirm: "等你确认",
  confirmed: "已确认",
  issued: "已出票",
  expired: "已过期",
  cancelled: "已取消",
  refunded: "已退款",
  draft: "草稿",
  arranged: "已安排妥当",
  partial_failed: "部分未成",
  paid_virtual: "已付（虚拟）",
};

export function statusToZh(status: string | null | undefined): string {
  if (!status) return "未知";
  return STATUS_ZH[status] ?? status;
}

/** 把回复里残留的内部英文状态词换成中文 */
export function replaceInternalStatusWords(text: string): string {
  let out = text;
  // 较长的词先替换，避免误伤
  const keys = Object.keys(STATUS_ZH).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const zh = STATUS_ZH[key]!;
    out = out.replace(new RegExp(`\\b${key}\\b`, "gi"), zh);
  }
  return out;
}

export function stripDemoPhrases(text: string): string {
  return text
    .replace(DEMO_PHRASE, "")
    .replace(/（演示）|\(演示\)/g, "")
    .replace(/（\s*）/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** 不渲染 Markdown 时去掉残留 ** */
export function stripMarkdownArtifacts(text: string): string {
  return text.replace(/\*\*/g, "").replace(/__/g, "");
}

/**
 * Markdown 表格行 → 短行文字（去掉 | 与分隔行）。
 * 例：`| 菜 | 价 |` / `|---|---|` → `菜 价`
 */
export function stripMarkdownTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // 分隔行 |---|---|
    if (/^\|?[\s:-]*\|[\s|:-]*$/.test(trimmed) && trimmed.includes("-")) {
      continue;
    }
    if (trimmed.includes("|")) {
      const cells = trimmed
        .split("|")
        .map((c) => c.trim())
        .filter((c) => c.length > 0 && !/^-+$/.test(c));
      if (cells.length === 0) continue;
      out.push(cells.join(" "));
      continue;
    }
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * 聊天只能查不能写：模型若主动提议「我帮你订位/锁票/付款/退票」或「要不要重排」，
 * 整句去掉；同时去掉「用代码算好了」「摘要里」这类开发者口吻。
 */
const OVERREACH_SENTENCE =
  /(要|需要|要不要|是否需要)我.{0,10}(订位|订座|订好|预订|锁座|锁.{0,3}票|出票|下单|付款|扣款|退票|代付)|我(现在|这就|马上|可以|来|先)?(帮你|替你|给你)(订|预订|锁|出票|下单|付|扣|退)|(重排|重新排|改排).{0,4}(吗|？|\?)/;
const DEV_PHRASE = /用代码算好了?|按公开接口查完、?|摘要里的?|方案摘要|代码算|接口返回/g;

/**
 * 模型不能自己说「记下了」：记住一件事只走代码路径（问过「要我记住吗」、用户说了「记」、
 * 库里真写进一行）后由代码回复。模型嘴上的「记住了」一律删掉。
 */
const MEMORY_CLAIM = /记下了|记住了|已记住|已经记(住|下)|帮你记(住|下)|我会记(住|得)|存进(资料|记忆)/;

export function stripAgentOverreach(text: string): string {
  const sentences = text.split(/(?<=[。！？!?\n])/);
  const kept = sentences.filter(
    (sentence) => !OVERREACH_SENTENCE.test(sentence) && !MEMORY_CLAIM.test(sentence),
  );
  return kept.join("").replace(DEV_PHRASE, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function asksUserForDate(text: string): boolean {
  return DATE_ASK.test(text);
}

/** 统计问号个数（中英） */
export function countTrailingQuestions(text: string): number {
  return (text.match(/[？?]/g) ?? []).length;
}

/** 若问句超过 1 个，只保留第一个问号，其余问号改成句号 */
export function limitToOneQuestion(text: string): string {
  let seen = false;
  return text.replace(/[？?]/g, (mark) => {
    if (!seen) {
      seen = true;
      return mark;
    }
    return "。";
  });
}

/**
 * 若模型编的金额与店家权威数字不一致，用店家数字替换常见「约 N 元」表述。
 * 权威金额单位：分 → 展示元。
 */
export function alignReplyAmountsToAuthority(
  text: string,
  authority: { totalYuan?: number; perCapitaYuan?: number },
): string {
  let out = text;
  if (authority.totalYuan != null && Number.isFinite(authority.totalYuan)) {
    const y = authority.totalYuan;
    // 粗替换明显离谱的「合计/总价 … 元」；保留店家数字时由调用方拼好正文更稳
    out = out.replace(
      /(合计|总价|一共|总共)[^\n]{0,12}?(\d+(?:\.\d+)?)\s*元/g,
      (full, label, num) => {
        const n = Number(num);
        if (Math.abs(n - y) > 0.5) {
          return `${label} ${y} 元`;
        }
        return full;
      },
    );
  }
  if (authority.perCapitaYuan != null && Number.isFinite(authority.perCapitaYuan)) {
    const y = authority.perCapitaYuan;
    out = out.replace(/人均[约]?[^\n]{0,8}?(\d+(?:\.\d+)?)\s*元/g, (full, num) => {
      const n = Number(num);
      if (Math.abs(n - y) > 0.5) {
        return `人均约 ${y} 元`;
      }
      return full;
    });
  }
  return out;
}

export function sanitizeAssistantReply(text: string, options?: { stripBold?: boolean }): string {
  let out = stripDemoPhrases(text);
  out = out.replace(DEV_PHRASE, "");
  out = stripMarkdownTables(out);
  out = replaceInternalStatusWords(out);
  if (options?.stripBold !== false) {
    // 前端会渲染 Markdown；服务端仍去掉多余 ** 对，避免双星号残留成噪音时可关
    // 默认保留 ** 给前端渲染；若前端不渲染再 strip
  }
  out = limitToOneQuestion(out);
  return out.trim();
}
