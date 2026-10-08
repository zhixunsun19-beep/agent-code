/**
 * 私人助理回复兜底（C21f）：去掉「演示数据」、残留 Markdown、日期追问守卫。
 */

const DEMO_PHRASE = /演示数据|演示用/g;
const DATE_ASK =
  /没有时钟|告诉我今天的日期|今天的日期|YYYY-MM-DD|我这边没有时钟|麻烦你确认一下.*日期/;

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
  if (options?.stripBold !== false) {
    // 前端会渲染 Markdown；服务端仍去掉多余 ** 对，避免双星号残留成噪音时可关
    // 默认保留 ** 给前端渲染；若前端不渲染再 strip
  }
  out = limitToOneQuestion(out);
  return out.trim();
}
