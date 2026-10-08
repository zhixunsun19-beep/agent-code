/**
 * 私人助理回复兜底（C21f / C21g）：去掉「演示数据」、日期追问守卫、状态中文化。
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
  refunded: "已退票",
  draft: "草稿",
  arranged: "已安排妥当",
  partial_failed: "部分未成",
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
    .replace(/（\s*）/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** 不渲染 Markdown 时去掉残留 ** */
export function stripMarkdownArtifacts(text: string): string {
  return text.replace(/\*\*/g, "").replace(/__/g, "");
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

export function sanitizeAssistantReply(text: string, options?: { stripBold?: boolean }): string {
  let out = stripDemoPhrases(text);
  out = replaceInternalStatusWords(out);
  if (options?.stripBold !== false) {
    // 前端会渲染 Markdown；服务端仍去掉多余 ** 对，避免双星号残留成噪音时可关
    // 默认保留 ** 给前端渲染；若前端不渲染再 strip
  }
  out = limitToOneQuestion(out);
  return out.trim();
}
