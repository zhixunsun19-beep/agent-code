/**
 * C39d / C41d / C44b：北城天街试点演示（发现 → 问店 → 入口 → 别称 → 新核楼层）。假模型 + 测试库，不联网、不支付。
 *
 *   pnpm demo:beicheng
 *
 * 端口（给真人跟抄）：API 4000，个人页 3002，chat 3003，运营 3001。
 * 启用商场：龙湖·北城天街。只连已核验 https 或「去微信/美团搜」。
 */
import { createDb, type Db } from "@agent-code/db";

import { createDefaultAsk, type AskFn } from "../apps/api/src/mall-eval";
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";

const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";

export const BEICHENG_DEMO_STEPS: Array<{
  title: string;
  question: string;
  includes: string[];
  excludes?: RegExp;
}> = [
  {
    title: "发现",
    question: "X馆 LG 有什么",
    includes: ["alexander wang", "LG-016"],
  },
  {
    title: "问店",
    question: "Apple 重庆北城天街在几楼",
    includes: ["Apple", "L1"],
  },
  {
    title: "入口",
    question: "帮我下单Apple 重庆北城天街",
    includes: ["不办理", "apple.com.cn/retail/paradisewalkchongqing"],
    excludes: /uniqlo\.com|javascript:/i,
  },
  {
    title: "别称问店",
    question: "蔻驰在哪",
    includes: ["COACH"],
    excludes: /https?:\/\//i,
  },
  {
    title: "别称问店",
    question: "耐克在几楼",
    includes: ["NIKE STYLE"],
    excludes: /Jordan|Champion|https?:\/\//i,
  },
  {
    title: "新核楼层",
    question: "新馆 LG 有什么",
    includes: ["adidas", "LG层11号"],
    excludes: /mapdoor|https?:\/\//i,
  },
  {
    title: "新核楼层",
    question: "KEEN在几楼",
    includes: ["KEEN", "B2馆-LG016"],
    excludes: /https?:\/\//i,
  },
  {
    title: "未核入口",
    question: "adidas 怎么买",
    includes: ["微信搜"],
    excludes: /mapdoor|https?:\/\//i,
  },
];

export type DemoBeichengResult = {
  failed: number;
  total: number;
  lines: string[];
};

export async function runDemoBeicheng(options: {
  ask: AskFn;
  log?: (line: string) => void;
}): Promise<DemoBeichengResult> {
  const log = options.log ?? console.log;
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    log(line);
  };
  let failed = 0;
  say("启用商场：龙湖·北城天街（只连接，不支付）。");
  say("跟抄：3002 打开应看到北城天街；下面几步与聊天框同一套问法。");
  for (const [index, step] of BEICHENG_DEMO_STEPS.entries()) {
    const result = await options.ask({
      question: step.question,
      sessionId: `demo-beicheng-${index + 1}`,
      onToolCall() {},
    });
    const missing = step.includes.filter((text) => !result.reply.includes(text));
    const blocked = step.excludes?.test(result.reply) ?? false;
    const ok = missing.length === 0 && !blocked;
    if (!ok) failed += 1;
    say(`${ok ? "通过" : "失败"} ${index + 1}.【${step.title}】${step.question}`);
    say(`    ${result.reply.replace(/\s+/g, " ").slice(0, 240)}`);
    if (missing.length > 0) say(`    缺少：${missing.join("、")}`);
    if (blocked) say("    回复里出现了不该有的链接");
  }
  say(`\n北城天街演示：${BEICHENG_DEMO_STEPS.length - failed}/${BEICHENG_DEMO_STEPS.length}`);
  return { failed, total: BEICHENG_DEMO_STEPS.length, lines };
}

export async function runDemoBeichengWithDb(db: Db): Promise<DemoBeichengResult> {
  const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
  return runDemoBeicheng({ ask });
}

async function main(): Promise<void> {
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const db = createDb(testUrl);
  try {
    const report = await runDemoBeichengWithDb(db);
    if (report.failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

const isDirect =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("demo-beicheng.ts") || process.argv[1].endsWith("demo-beicheng.js"));

if (isDirect) {
  main().catch((error: unknown) => {
    console.error("[demo:beicheng] 失败：", error);
    process.exitCode = 1;
  });
}
