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

/** 统计以问号结尾的问句数（中英问号） */
export function countTrailingQuestions(text: string): number {
  const parts = text.split(/[。！\n]/).map((s) => s.trim()).filter(Boolean);
  let n = 0;
  for (const p of parts) {
    if (/[?？]\s*$/.test(p)) n += 1;
  }
  // 也扫整段里独立短问句
  const matches = text.match(/[^。！\n？?]*[？?]/g) ?? [];
  return Math.max(n, matches.length);
}

/** 若问句超过 1 个，只保留第一个问句，其余改陈述或删掉 */
export function limitToOneQuestion(text: string): string {
  const matches = [...text.matchAll(/[^。！\n]*[？?]/g)];
  if (matches.length <= 1) return text;
  let kept = false;
  let out = text;
  for (const m of matches) {
    const q = m[0];
    if (!kept) {
      kept = true;
      continue;
    }
    out = out.replace(q, q.replace(/[？?]\s*$/, "。"));
  }
  return out;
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
