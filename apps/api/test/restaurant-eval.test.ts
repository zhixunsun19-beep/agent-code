/**
 * C23d：餐厅评测集的 CI 版（**假模型**，不联网、不花钱）。
 *
 * 这些用例测的是「**已经解析好的调用 → 服务器落单是否正确**」：
 * 假模型按 `fake_steps` 把工具申请演出来，服务器照常校验、算价、落库，
 * 然后按 `expect` 检查库里的草稿和服务器补过的回复。
 */
import path from "node:path";

import { createFakeChatModel } from "@agent-code/agent-core";
import { createDb, sessions } from "@agent-code/db";
import { eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import {
  buildMenuIndex,
  cleanupSessionById,
  evalCasesPath,
  loadEvalCases,
  runEvalCase,
  summarizeResults,
  type EvalCase,
  type MenuIndex,
} from "../src/restaurant-eval";

const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);
const fake = createFakeChatModel();
const app = buildApp({ logger: false, db, chatModel: fake });

const CODE_ID = "AC-T00003";

let cases: EvalCase[] = [];
let index: MenuIndex = new Map();
let restaurantId = "";

beforeAll(async () => {
  // 种子里 AC-T00003 就是「川味小馆」3 号桌：借它查一次 restaurantId，然后删掉这条临时会话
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

  restaurantId = row!.restaurantId;
  index = await buildMenuIndex(db, restaurantId);
  cases = loadEvalCases(evalCasesPath(process.cwd()));

  await cleanupSessionById(db, sessionId);
});

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

describe("C23d 评测集：结构自检", () => {
  it("正好 30 条，id 唯一", () => {
    expect(cases).toHaveLength(30);

    const ids = cases.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(30);
    expect(ids[0]).toBe("E01");
    expect(ids.at(-1)).toBe("E30");
  });

  it("每条用到的菜名 / 规格名 / 加料名在种子里都存在", () => {
    const problems: string[] = [];

    for (const entry of cases) {
      const lines: Array<{ dish: string; variant?: string; addons?: string[] }> = [
        ...(entry.setup?.existing_draft?.lines ?? []),
        ...(entry.fake_steps ?? []).flatMap((step) => step.args?.items ?? []),
        ...(entry.expect.draft?.lines ?? []),
      ];

      for (const line of lines) {
        const item = index.get(line.dish);

        if (!item) {
          problems.push(`${entry.id}: 没有这道菜「${line.dish}」`);
          continue;
        }

        if (line.variant && !item.variants.some((variant) => variant.name === line.variant)) {
          problems.push(`${entry.id}: ${line.dish} 没有规格「${line.variant}」`);
        }

        for (const addon of line.addons ?? []) {
          if (!item.addons.some((entry2) => entry2.name === addon)) {
            problems.push(`${entry.id}: ${line.dish} 没有加料「${addon}」`);
          }
        }
      }

      for (const dish of [
        ...(entry.setup?.sold_out ?? []),
        ...Object.keys(entry.setup?.remaining ?? {}),
        ...(entry.expect.draft_absent_dishes ?? []),
      ]) {
        if (!index.has(dish)) {
          problems.push(`${entry.id}: 没有这道菜「${dish}」`);
        }
      }
    }

    expect(problems).toEqual([]);
  });
});

describe("C23d 评测集：30 条假模型全过", () => {
  it("逐条跑，全部通过", async () => {
    const results = [];

    for (const entry of cases) {
      const result = await runEvalCase(
        { db, app, fake, restaurantId, index, codeId: CODE_ID },
        entry,
      );
      results.push(result);
    }

    const failed = results.filter((result) => !result.passed);

    // 失败时把原因打出来，方便直接改种子或用例
    expect(
      failed.map((result) => `${result.id}：${result.reasons.join("；")}`).join("\n"),
    ).toBe("");

    expect(summarizeResults(results)).toBe(`通过 30/30（100%）`);
  });
});
