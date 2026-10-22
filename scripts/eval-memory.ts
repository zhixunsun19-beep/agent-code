/**
 * C34l：记忆召回评测。
 *
 *   pnpm eval:memory --fake
 *   EMBEDDING_PROVIDER=transformers pnpm eval:memory
 *
 * CI 只跑假向量：检查流程和表头，不卡分数。真实模型不要在 CI 下载。
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

import { createFakeEmbeddingProvider, createTransformersEmbeddingProvider } from "@agent-code/agent-core";
import { createDb } from "@agent-code/db";

import { formatMemoryEvalTable, runMemoryEval } from "../apps/api/eval/memory/run";
import { assertIsTestDatabase, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";

function wantsFake(argv: string[], env: NodeJS.ProcessEnv): boolean {
  if (argv.includes("--fake")) return true;
  if (argv.includes("--transformers")) return false;
  return (env.EMBEDDING_PROVIDER ?? "fake") !== "transformers";
}

async function main(): Promise<void> {
  const fake = wantsFake(process.argv.slice(2), process.env);
  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const embedding = fake ? createFakeEmbeddingProvider() : await createTransformersEmbeddingProvider();

  const db = createDb(testUrl);
  try {
    const report = await runMemoryEval({ db, embedding, fake });
    const table = formatMemoryEvalTable(report);
    console.log(table);
    if (!fake) {
      const stamp = new Date().toISOString().slice(0, 10);
      const out = path.resolve(process.cwd(), `apps/api/eval/memory/结果-${stamp}.md`);
      writeFileSync(
        out,
        `# 记忆召回评测 ${stamp}\n\n建议标准：top-5 命中率 ≥85%，误召回 ≤10%。阈值默认仍为 0.5，不以本表自动改模型。\n\n\`\`\`\n${table}\n\`\`\`\n`,
        "utf8",
      );
      console.log(`已写入 ${out}`);
    }
    const row05 = report.rows.find((r) => r.threshold === 0.5);
    if (!row05) throw new Error("missing 0.50 row");
    if (report.caseCount < 200) throw new Error("too few cases");
    if (!table.includes("hit_rate") || !table.includes("false_recall")) {
      throw new Error("malformed table");
    }
  } finally {
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error("[eval:memory] 失败：", error);
  process.exitCode = 1;
});
