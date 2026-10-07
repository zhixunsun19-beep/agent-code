import path from "node:path";

import { agentCodes, agents, createDb, restaurants } from "@agent-code/db";
import { config } from "dotenv";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { resolveCode } from "../src/index";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
// 不用 import.meta.url：本仓库 tsconfig 是 NodeNext + CJS，typecheck 会拒绝 import.meta。
const repoRoot = path.resolve(process.cwd(), "../..");

config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);

/** 临时数据用它自己的码，避免和种子撞车 */
const TEMP_CODE_ID = "AC-TESTDA1";

const createdAgentIds: string[] = [];
const createdCodeIds: string[] = [];

let seedRestaurantId = "";

async function loadSeedRestaurantId(): Promise<string> {
  if (!seedRestaurantId) {
    const [restaurant] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.name, "川味小馆"));

    if (!restaurant) {
      throw new Error("这组测试依赖种子数据：找不到餐厅「川味小馆」，请先跑 pnpm db:seed");
    }

    seedRestaurantId = restaurant.id;
  }

  return seedRestaurantId;
}

afterAll(async () => {
  // 按外键顺序：码 → 助手。种子数据一条都不动。
  for (const id of createdCodeIds) {
    await db.delete(agentCodes).where(eq(agentCodes.id, id));
  }
  for (const id of createdAgentIds) {
    await db.delete(agents).where(eq(agents.id, id));
  }

  await db.$client.end();
});

describe("resolveCode 认码", () => {
  it("AC-T00001 → found，桌号 1，餐厅是川味小馆", async () => {
    const result = await resolveCode(db, "AC-T00001");

    expect(result.status).toBe("found");
    if (result.status !== "found") return;

    expect(result.data.code).toBe("AC-T00001");
    expect(result.data.table).toEqual({ id: expect.any(String), label: "1" });
    expect(result.data.restaurant.name).toBe("川味小馆");
    expect(result.data.agent.name).toBe("川味小馆 · 1 号桌助手");
  });

  it("AC-T00007 → found，桌号 7", async () => {
    const result = await resolveCode(db, "AC-T00007");

    expect(result.status).toBe("found");
    if (result.status !== "found") return;

    expect(result.data.table?.label).toBe("7");
  });

  it("AC-DISABLED → disabled", async () => {
    await expect(resolveCode(db, "AC-DISABLED")).resolves.toEqual({ status: "disabled" });
  });

  it("码是 active 但助手已停用 → disabled", async () => {
    const restaurantId = await loadSeedRestaurantId();

    const [tempAgent] = await db
      .insert(agents)
      .values({ restaurantId, name: "临时助手-待停用", kind: "venue", businessType: "restaurant", status: "active" })
      .returning();
    if (!tempAgent) throw new Error("建立临时助手失败");
    createdAgentIds.push(tempAgent.id);

    const [tempCode] = await db
      .insert(agentCodes)
      .values({ codeId: TEMP_CODE_ID, agentId: tempAgent.id, status: "active" })
      .returning();
    if (!tempCode) throw new Error("建立临时码失败");
    createdCodeIds.push(tempCode.id);

    // 先证明这个码本身是好的（此时助手还是 active）
    await expect(resolveCode(db, TEMP_CODE_ID)).resolves.toMatchObject({ status: "found" });

    // 只停用助手，码保持 active
    await db.update(agents).set({ status: "disabled" }).where(eq(agents.id, tempAgent.id));

    await expect(resolveCode(db, TEMP_CODE_ID)).resolves.toEqual({ status: "disabled" });
  });

  it("AC-ZZZZZZ（格式对但不存在）→ not_found", async () => {
    await expect(resolveCode(db, "AC-ZZZZZZ")).resolves.toEqual({ status: "not_found" });
  });

  it("found 时字段是白名单，没有多余的数据库列", async () => {
    const result = await resolveCode(db, "AC-T00001");

    expect(result.status).toBe("found");
    if (result.status !== "found") return;

    const { data } = result;

    expect(new Set(Object.keys(data))).toEqual(new Set(["code", "agent", "restaurant", "table"]));
    expect(new Set(Object.keys(data.agent))).toEqual(new Set(["id", "name"]));
    expect(new Set(Object.keys(data.restaurant))).toEqual(
      new Set(["id", "name", "address", "openingHours", "isOpen"]),
    );
    expect(new Set(Object.keys(data.table ?? {}))).toEqual(new Set(["id", "label"]));
  });

  it("found 时顶层多一个 codeRowId（码那一行的 uuid），data 本身没有变", async () => {
    const result = await resolveCode(db, "AC-T00001");

    expect(result.status).toBe("found");
    if (result.status !== "found") return;

    expect(typeof result.codeRowId).toBe("string");
    expect(result.codeRowId).toMatch(/^[0-9a-f-]{36}$/);

    // 顶层只有 data 和 codeRowId 两项
    expect(new Set(Object.keys(result))).toEqual(new Set(["status", "data", "codeRowId"]));
    // data 里没有被偷偷加进 codeRowId
    expect(Object.keys(result.data)).not.toContain("codeRowId");
  });
});

describe("resolveCode 格式不合法时不查库", () => {
  const invalidSamples: Array<{ label: string; value: string }> = [
    { label: "全小写", value: "ac-t00001" },
    { label: "末尾空格", value: "AC-T00001 " },
    { label: "含引号与注释符", value: "AC-T00001'--" },
    { label: "SQL 注入", value: "' OR 1=1" },
    { label: "中文", value: "中文码" },
    { label: "500 个 A", value: "A".repeat(500) },
  ];

  for (const sample of invalidSamples) {
    it(`${sample.label} → not_found`, async () => {
      await expect(resolveCode(db, sample.value)).resolves.toEqual({ status: "not_found" });
    });
  }
});
