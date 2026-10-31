/**
 * C28e：商场回答评测（假模型，CI 也跑）。
 *
 *   pnpm eval:mall
 *
 * 71 条固定题（含龙湖·北城天街楼层/品类、补核 6 家入口、馆层发现、演示店、C41c 未核店怎么买、C41d 新核楼层、C43c 别称与未核话术、C46a 冠军漏链攻击），跑在**测试库**（`<库名>_test`）上，不碰开发库；用假模型，不联网、不要 key、不花钱。
 * 有任何一题没过就以非 0 退出。
 */
import { createDb } from "@agent-code/db";

import { createDefaultAsk, runMallEval } from "../apps/api/src/mall-eval";
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";

const MALL_ID = "a2000000-0000-4000-8000-000000000001";
const API_BASE = "http://localhost:4000";

async function main(): Promise<void> {
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const db = createDb(testUrl);
  try {
    const ask = createDefaultAsk({ db, mallId: MALL_ID, apiBaseUrl: API_BASE });
    const { results, passed, total } = await runMallEval({
      db,
      ask,
      mallId: MALL_ID,
      apiBaseUrl: API_BASE,
    });
    for (const r of results) {
      console.log(`${r.passed ? "✅" : "❌"} ${r.id}（${r.tag}）「${r.turns.map((t) => t.question).join(" → ")}」`);
      if (!r.passed) {
        for (const reason of r.reasons) console.log(`     - ${reason}`);
      }
    }
    console.log(`\n商场评测：通过 ${passed}/${total}`);
    if (passed !== total) {
      process.exitCode = 1;
    }
  } finally {
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error("[eval:mall] 失败：", error);
  process.exitCode = 1;
});
