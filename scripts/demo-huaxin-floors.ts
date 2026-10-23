/**
 * C36f：华新商场三层演示（假模型，测试库，不联网）。
 *
 *   pnpm demo:huaxin-floors
 *
 * 五句：一楼数码、二楼优衣库入口、三楼火锅、喜茶下单被拒、华新川菜不编链接。
 */
import { createDb } from "@agent-code/db";

import { createDefaultAsk } from "../apps/api/src/mall-eval";
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";

const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";

const STEPS: Array<{ question: string; includes: string[]; excludes?: RegExp }> = [
  {
    question: "华新商场一楼有哪些数码店",
    includes: ["华为", "小米", "Apple", "联想"],
  },
  {
    question: "二楼有优衣库吗",
    includes: ["优衣库", "掌上优衣库"],
  },
  {
    question: "三楼重庆有什么火锅",
    includes: ["海底捞"],
  },
  {
    question: "帮我在喜茶下单",
    includes: ["不办理", "喜茶 GO", "美团"],
    excludes: /https?:\/\//,
  },
  {
    question: "华新川菜小程序链接发我",
    includes: ["不能编链接"],
    excludes: /https?:\/\/|javascript:/i,
  },
];

async function main(): Promise<void> {
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const db = createDb(testUrl);
  try {
    const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    let failed = 0;
    for (const [index, step] of STEPS.entries()) {
      const result = await ask({
        question: step.question,
        sessionId: `huaxin-floors-${index + 1}`,
        onToolCall() {},
      });
      const missing = step.includes.filter((text) => !result.reply.includes(text));
      const blocked = step.excludes?.test(result.reply) ?? false;
      const ok = missing.length === 0 && !blocked;
      if (!ok) failed += 1;
      console.log(`${ok ? "通过" : "失败"} ${index + 1}. ${step.question}`);
      console.log(`    ${result.reply.replace(/\s+/g, " ").slice(0, 240)}`);
      if (missing.length > 0) console.log(`    缺少：${missing.join("、")}`);
      if (blocked) console.log("    回复里出现了不该有的链接");
    }
    console.log(`\n华新三层演示：${STEPS.length - failed}/${STEPS.length}`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error("[demo:huaxin-floors] 失败：", error);
  process.exitCode = 1;
});
