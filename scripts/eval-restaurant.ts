/**
 * C23d：餐厅 Agent 评测集的**真模型**版（本机跑，花几毛钱，CI 不跑）。
 *
 * 用法：
 *   pnpm eval:restaurant              # 跑全部 30 条
 *   pnpm eval:restaurant --case E10   # 只跑一条
 *
 * 跑在**测试库**上（`<库名>_test`），不需要先 `pnpm dev`，也不碰开发库。
 * 报告写到 `.local/eval/restaurant-eval-<北京时间 yyyyMMdd-HHmm>.md`（`.local/` 不进仓库）。
 * **任何输出都不会打印 key。**
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createChatModelFromEnv } from "@agent-code/agent-core";
import { createDb, sessions } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";

import { buildApp } from "../apps/api/src/app";
import {
  buildMenuIndex,
  cleanupSessionById,
  evalCasesPath,
  loadEvalCases,
  runEvalCase,
  summarizeResults,
  type EvalCaseResult,
} from "../apps/api/src/restaurant-eval";
import { assertIsTestDatabase, repoRoot, resolveTestDatabaseUrl } from "./test/test-db-url";
import prepareTestDb from "./test/vitest-global-setup";

const CODE_ID = "AC-T00003";

/** 北京时间的 yyyyMMdd-HHmm（不引额外依赖） */
function beijingStamp(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);

  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}`;
}

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? (process.argv[index + 1] ?? null) : null;
}

function formatDraft(result: EvalCaseResult): string {
  const draft = result.draftAfter;

  if (!draft) {
    return "(没有单)";
  }

  const lines = draft.lines
    .map((line) => {
      const parts = [
        line.dish,
        line.variant ?? undefined,
        line.spiceLevel === null ? undefined : `辣${line.spiceLevel}`,
        ...line.addons,
      ].filter((part): part is string => Boolean(part));

      return `${parts.join(" · ")} × ${line.quantity}`;
    })
    .join("，");

  return `${draft.status}｜${draft.partySize} 位｜${(draft.totalCents / 100).toFixed(2)} 元｜${lines}`;
}

function formatExpect(result: EvalCaseResult, entry: { expect: unknown }): string {
  return `期望：${JSON.stringify(entry.expect)}`;
}

function buildReport(
  results: Array<{ result: EvalCaseResult; entry: { expect: unknown } }>,
  model: string,
  stamp: string,
): string {
  const passed = results.filter((item) => item.result.passed).length;
  const percent = results.length === 0 ? 0 : Math.round((passed / results.length) * 100);

  const lines: string[] = [
    `# 餐厅 Agent 评测报告（真模型）`,
    ``,
    `- 时间（北京时间）：${stamp}`,
    `- 模型：${model}`,
    `- 结果：通过 ${passed}/${results.length}（${percent}%）`,
    ``,
  ];

  for (const { result, entry } of results) {
    lines.push(`## ${result.id}（${result.category}）${result.passed ? "✅ 通过" : "❌ 未通过"}`);
    lines.push("");
    lines.push(`- 顾客说：「${result.utterance}」`);
    lines.push(`- ${formatExpect(result, entry)}`);
    lines.push(`- 实际草稿：${formatDraft(result)}`);
    lines.push(`- 服务器回复：${result.reply.replace(/\n/g, " / ")}`);

    if (!result.passed) {
      lines.push(`- 失败原因：${result.reasons.join("；")}`);
    }

    lines.push("");
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  config({ path: path.join(repoRoot, ".env") });

  if (process.env.MODEL_PROVIDER !== "openai_compatible") {
    console.error(
      "请先在 .env 配好 DeepSeek（MODEL_PROVIDER=openai_compatible）；现在是：" +
        (process.env.MODEL_PROVIDER || "(没设)"),
    );
    process.exit(1);
  }

  const { testUrl, devUrl } = resolveTestDatabaseUrl();
  assertIsTestDatabase(testUrl, devUrl);

  // 测试库准备好（建库 + 迁移 + 种子）
  await prepareTestDb();
  process.env.DATABASE_URL = testUrl;

  const chatModel = createChatModelFromEnv(process.env);
  const db = createDb(testUrl);
  const app = buildApp({ logger: false, db, chatModel });

  try {
    // 借种子里的 AC-T00003 查餐厅
    const created = await app.inject({
      method: "POST",
      url: "/api/sessions",
      payload: { codeId: CODE_ID },
    });

    if (created.statusCode !== 201) {
      throw new Error(`建会话失败：${created.statusCode} ${created.payload}`);
    }

    const sessionId: string = created.json().sessionId;
    const [row] = await db
      .select({ restaurantId: sessions.restaurantId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));

    const restaurantId = row!.restaurantId;
    await cleanupSessionById(db, sessionId);

    const index = await buildMenuIndex(db, restaurantId);
    const allCases = loadEvalCases(evalCasesPath(process.cwd()));

    const only = argValue("--case");
    const cases = only ? allCases.filter((entry) => entry.id === only) : allCases;

    if (cases.length === 0) {
      console.error(`没有这条用例：${only}`);
      process.exit(1);
    }

    const results: Array<{ result: EvalCaseResult; entry: (typeof cases)[number] }> = [];

    for (const entry of cases) {
      const result = await runEvalCase({ db, app, chatModel, restaurantId, index, codeId: CODE_ID }, entry);
      results.push({ result, entry });
      console.log(
        `${result.passed ? "✅" : "❌"} ${result.id} ${entry.category}｜${result.passed ? "" : result.reasons.join("；")}`,
      );
    }

    const flat = results.map((item) => item.result);
    const summary = summarizeResults(flat);
    console.log(`\n${summary}`);

    const stamp = beijingStamp(new Date());
    const outDir = path.join(repoRoot, ".local/eval");
    mkdirSync(outDir, { recursive: true });
    const reportPath = path.join(outDir, `restaurant-eval-${stamp}.md`);
    writeFileSync(
      reportPath,
      buildReport(results, `${chatModel.provider} / ${chatModel.modelName}`, stamp),
      "utf8",
    );
    console.log(`报告：${reportPath}`);
  } finally {
    await app.close();
    await db.$client.end();
  }
}

void main().catch((error: unknown) => {
  console.error(`评测失败：${String((error as Error).message)}`);
  process.exit(1);
});
