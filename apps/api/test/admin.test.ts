import path from "node:path";

import {
  agentCodes,
  agents,
  createDb,
  organizations,
  restaurants,
  tables,
} from "@agent-code/db";
import { asc, eq } from "drizzle-orm";
import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { insertCodeWithGeneratedId, isUniqueViolation } from "../src/admin";

// 测试由根目录的 `pnpm -r --if-present test` 启动，cwd 就是本包目录，仓库根在它上两级。
// 不用 import.meta.url：本仓库 tsconfig 是 NodeNext + CJS，typecheck 会拒绝 import.meta。
const repoRoot = path.resolve(process.cwd(), "../..");

// 本地没设 DATABASE_URL 时回落到仓库根的 .env；已存在的环境变量不会被覆盖（CI 用 CI 注入的值）
config({ path: path.join(repoRoot, ".env") });

const ADMIN_TOKEN = "test-admin-token";
const MISSING_UUID = "99999999-9999-4999-8999-999999999999";
const MISSING_CODE_ID = "AC-ZZZZZZ";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL：请在仓库根目录创建 .env，或设置同名环境变量");
}

const db = createDb(databaseUrl);
const app = buildApp({ logger: false, db, adminToken: ADMIN_TOKEN });
const appWithoutToken = buildApp({ logger: false, db, adminToken: "" });

// ------------------------------------------------------------ 测试自建数据登记
// 种子数据一条都不动：只登记并清理本文件自己建出来的行。
const created = {
  organizationIds: [] as string[],
  restaurantIds: [] as string[],
  tableIds: [] as string[],
  agentIds: [] as string[],
  codeRowIds: [] as string[],
  codeValues: [] as string[],
};

// ------------------------------------------------------------------ 请求小工具

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

/** 带正确 token 发请求 */
function api(method: HttpMethod, url: string, payload?: Record<string, unknown>) {
  return app.inject({
    method,
    url,
    payload,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
  });
}

async function createAgent(input: Record<string, unknown>) {
  const response = await api("POST", "/api/admin/agents", input);
  expect(response.statusCode).toBe(201);

  const agent = response.json();
  created.agentIds.push(agent.id);

  return agent;
}

async function issueCode(agentId: string) {
  const response = await api("POST", `/api/admin/agents/${agentId}/codes`, {});
  expect(response.statusCode).toBe(201);

  const code = response.json();
  created.codeRowIds.push(code.id);
  created.codeValues.push(code.codeId);

  return code;
}

// 种子餐厅 / 桌位（按名字查，不写死 uuid）
let seedRestaurantId = "";
let seedTableId = "";

async function loadSeed() {
  if (!seedRestaurantId || !seedTableId) {
    const [restaurant] = await db
      .select({ id: restaurants.id })
      .from(restaurants)
      .where(eq(restaurants.name, "川味小馆"));

    if (!restaurant) {
      throw new Error("这组测试依赖种子数据：找不到餐厅「川味小馆」，请先跑 pnpm db:seed");
    }

    seedRestaurantId = restaurant.id;

    const [table] = await db
      .select({ id: tables.id })
      .from(tables)
      .where(eq(tables.restaurantId, seedRestaurantId))
      .orderBy(asc(tables.label));

    if (!table) {
      throw new Error("这组测试依赖种子数据：餐厅「川味小馆」下没有桌子，请先跑 pnpm db:seed");
    }

    seedTableId = table.id;
  }

  return { restaurantId: seedRestaurantId, tableId: seedTableId };
}

/** 临时建一个组织 / 餐厅 / 桌子，用来测"桌子属于别家餐厅" */
async function createForeignTable() {
  const suffix = Date.now().toString(36);

  const [organization] = await db
    .insert(organizations)
    .values({ name: `测试组织-${suffix}` })
    .returning();
  if (!organization) throw new Error("建立测试组织失败");
  created.organizationIds.push(organization.id);

  const [restaurant] = await db
    .insert(restaurants)
    .values({
      organizationId: organization.id,
      name: `测试餐厅-${suffix}`,
      address: "测试地址",
    })
    .returning();
  if (!restaurant) throw new Error("建立测试餐厅失败");
  created.restaurantIds.push(restaurant.id);

  const [table] = await db
    .insert(tables)
    .values({ restaurantId: restaurant.id, label: "别家桌" })
    .returning();
  if (!table) throw new Error("建立测试桌子失败");
  created.tableIds.push(table.id);

  return table.id;
}

afterAll(async () => {
  // 按外键顺序删：码 → 助手 → 桌子 → 餐厅 → 组织
  for (const id of created.codeRowIds) {
    await db.delete(agentCodes).where(eq(agentCodes.id, id));
  }
  for (const value of created.codeValues) {
    await db.delete(agentCodes).where(eq(agentCodes.codeId, value));
  }
  for (const id of created.agentIds) {
    await db.delete(agents).where(eq(agents.id, id));
  }
  for (const id of created.tableIds) {
    await db.delete(tables).where(eq(tables.id, id));
  }
  for (const id of created.restaurantIds) {
    await db.delete(restaurants).where(eq(restaurants.id, id));
  }
  for (const id of created.organizationIds) {
    await db.delete(organizations).where(eq(organizations.id, id));
  }

  await app.close();
  await appWithoutToken.close();
  await db.$client.end();
});

// ---------------------------------------------------------------------- 鉴权

const adminRoutes: Array<{ method: HttpMethod; url: string; payload?: Record<string, unknown> }> = [
  { method: "GET", url: "/api/admin/agents" },
  { method: "GET", url: `/api/admin/agents/${MISSING_UUID}` },
  {
    method: "POST",
    url: "/api/admin/agents",
    payload: { restaurantId: MISSING_UUID, name: "x" },
  },
  { method: "PATCH", url: `/api/admin/agents/${MISSING_UUID}`, payload: { name: "x" } },
  { method: "DELETE", url: `/api/admin/agents/${MISSING_UUID}` },
  { method: "GET", url: `/api/admin/agents/${MISSING_UUID}/codes` },
  { method: "POST", url: `/api/admin/agents/${MISSING_UUID}/codes`, payload: {} },
  { method: "PATCH", url: `/api/admin/codes/${MISSING_CODE_ID}`, payload: { status: "disabled" } },
];

describe("管理接口鉴权", () => {
  for (const route of adminRoutes) {
    const label = `${route.method} ${route.url}`;

    it(`${label} 不带 token → 401`, async () => {
      const response = await app.inject({ method: route.method, url: route.url, payload: route.payload });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthorized" });
    });

    it(`${label} 带错 token → 401`, async () => {
      const response = await app.inject({
        method: route.method,
        url: route.url,
        payload: route.payload,
        headers: { authorization: "Bearer definitely-wrong-token" },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthorized" });
    });

    it(`${label} 不是 Bearer 格式 → 401`, async () => {
      const response = await app.inject({
        method: route.method,
        url: route.url,
        payload: route.payload,
        headers: { authorization: `Token ${ADMIN_TOKEN}` },
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: "unauthorized" });
    });
  }

  it("没配 ADMIN_TOKEN 时，带任意 token 一律 401", async () => {
    const response = await appWithoutToken.inject({
      method: "GET",
      url: "/api/admin/agents",
      headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
  });
});

// ------------------------------------------------------------------ 完整流程

describe("完整流程", () => {
  it("建助手 → 查 → 改名 → 发两个码 → 停用一个码 → 停用助手 → 码全停", async () => {
    const { restaurantId, tableId } = await loadSeed();

    // 新建
    const createResponse = await api("POST", "/api/admin/agents", {
      restaurantId,
      name: "测试助手-流程",
      tableId,
    });
    expect(createResponse.statusCode).toBe(201);

    const createdAgent = createResponse.json();
    const agentId: string = createdAgent.id;
    created.agentIds.push(agentId);

    expect(createdAgent).toMatchObject({
      restaurantId,
      tableId,
      name: "测试助手-流程",
      status: "active",
    });
    expect(createdAgent.tableLabel).toEqual(expect.any(String));

    // GET 查得到
    const getResponse = await api("GET", `/api/admin/agents/${agentId}`);
    expect(getResponse.statusCode).toBe(200);
    expect(getResponse.json()).toMatchObject({ id: agentId, codes: [] });

    // 列表里也在
    const listResponse = await api("GET", "/api/admin/agents");
    expect(listResponse.statusCode).toBe(200);
    const list: Array<{ id: string; status: string; tableLabel: string | null }> =
      listResponse.json();
    expect(Array.isArray(list)).toBe(true);
    expect(list.some((item) => item.id === agentId)).toBe(true);
    for (const item of list) {
      expect(typeof item.status).toBe("string");
      expect("tableLabel" in item).toBe(true);
    }

    // PATCH 改名
    const patchResponse = await api("PATCH", `/api/admin/agents/${agentId}`, { name: "测试助手-改名" });
    expect(patchResponse.statusCode).toBe(200);
    expect(patchResponse.json()).toMatchObject({ id: agentId, name: "测试助手-改名" });

    // 发两个码
    const firstCode = await issueCode(agentId);
    const secondCode = await issueCode(agentId);

    expect(firstCode.codeId).toMatch(/^AC-[A-Z0-9]{6}$/);
    expect(secondCode.codeId).toMatch(/^AC-[A-Z0-9]{6}$/);
    expect(firstCode.codeId).not.toBe(secondCode.codeId);

    // 名下的码查得到
    const codesResponse = await api("GET", `/api/admin/agents/${agentId}/codes`);
    expect(codesResponse.statusCode).toBe(200);
    expect(codesResponse.json()).toHaveLength(2);

    // 停用一个码
    const stopCodeResponse = await api("PATCH", `/api/admin/codes/${firstCode.codeId}`, {
      status: "disabled",
    });
    expect(stopCodeResponse.statusCode).toBe(200);
    expect(stopCodeResponse.json()).toMatchObject({ codeId: firstCode.codeId, status: "disabled" });

    // 停用助手（不是真删）
    const deleteResponse = await api("DELETE", `/api/admin/agents/${agentId}`);
    expect(deleteResponse.statusCode).toBe(200);
    expect(deleteResponse.json()).toMatchObject({ id: agentId, status: "disabled" });

    // 再查：助手和名下所有码都是 disabled
    const afterResponse = await api("GET", `/api/admin/agents/${agentId}`);
    expect(afterResponse.statusCode).toBe(200);

    const after = afterResponse.json();
    expect(after.status).toBe("disabled");
    expect(after.codes).toHaveLength(2);
    for (const code of after.codes) {
      expect(code.status).toBe("disabled");
    }
  });
});

// ------------------------------------------------------------------ 400 分支

describe("参数与业务规则 400", () => {
  it("新建缺 name → 400", async () => {
    const { restaurantId } = await loadSeed();

    const response = await api("POST", "/api/admin/agents", { restaurantId });
    expect(response.statusCode).toBe(400);
  });

  it("新建时 restaurantId 指向不存在的餐厅 → 400", async () => {
    const response = await api("POST", "/api/admin/agents", {
      restaurantId: MISSING_UUID,
      name: "测试助手-无餐厅",
    });
    expect(response.statusCode).toBe(400);
  });

  it("status 填 deleted → 400", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-坏状态" });

    const response = await api("PATCH", `/api/admin/agents/${agent.id}`, { status: "deleted" });
    expect(response.statusCode).toBe(400);
  });

  it("PATCH 带 restaurantId → 400（不可改字段）", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-改餐厅" });

    const response = await api("PATCH", `/api/admin/agents/${agent.id}`, { restaurantId });
    expect(response.statusCode).toBe(400);
  });

  it("给已停用的助手发码 → 400", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-停用后发码" });

    const disableResponse = await api("DELETE", `/api/admin/agents/${agent.id}`);
    expect(disableResponse.statusCode).toBe(200);

    const response = await api("POST", `/api/admin/agents/${agent.id}/codes`, {});
    expect(response.statusCode).toBe(400);
  });

  it("已停用助手名下的码不能改回 active → 400", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-码复活" });
    const code = await issueCode(agent.id);

    const disableResponse = await api("DELETE", `/api/admin/agents/${agent.id}`);
    expect(disableResponse.statusCode).toBe(200);

    const response = await api("PATCH", `/api/admin/codes/${code.codeId}`, { status: "active" });
    expect(response.statusCode).toBe(400);
  });

  it("tableId 属于别家餐厅 → 400", async () => {
    const { restaurantId } = await loadSeed();
    const foreignTableId = await createForeignTable();

    const response = await api("POST", "/api/admin/agents", {
      restaurantId,
      name: "测试助手-串桌",
      tableId: foreignTableId,
    });
    expect(response.statusCode).toBe(400);
  });
});

// ------------------------------------------------------------------ 404 分支

describe("找不到对象 404", () => {
  it("不存在的 agent uuid → 404", async () => {
    const response = await api("GET", `/api/admin/agents/${MISSING_UUID}`);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "agent_not_found" });
  });

  it("不存在的 codeId → 404", async () => {
    const [existing] = await db
      .select({ id: agentCodes.id })
      .from(agentCodes)
      .where(eq(agentCodes.codeId, MISSING_CODE_ID));

    expect(existing).toBeUndefined();

    const response = await api("PATCH", `/api/admin/codes/${MISSING_CODE_ID}`, { status: "disabled" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "code_not_found" });
  });
});

describe("发码撞号", () => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

  function randomNewCode(): string {
    let suffix = "";

    for (let i = 0; i < 6; i += 1) {
      suffix += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }

    return `AC-${suffix}`;
  }

  it("isUniqueViolation 里外两层都认 23505", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
    expect(isUniqueViolation(Object.assign(new Error("wrapped"), { cause: { code: "23505" } }))).toBe(
      true,
    );
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation({ cause: { code: "23503" } })).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
    expect(isUniqueViolation("23505")).toBe(false);
  });

  it("真库撞号时 drizzle 包一层，isUniqueViolation 仍为 true", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-撞号形状" });
    const issued = await issueCode(agent.id);

    try {
      await db.insert(agentCodes).values({ codeId: issued.codeId, agentId: agent.id, status: "active" });
      throw new Error("expected unique violation");
    } catch (error) {
      expect(isUniqueViolation(error)).toBe(true);
    }
  });

  it("撞号后换码重试成功", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-撞号重试" });
    const issued = await issueCode(agent.id);

    let fresh = randomNewCode();

    while (fresh === issued.codeId || created.codeValues.includes(fresh)) {
      fresh = randomNewCode();
    }

    const [existing] = await db.select({ id: agentCodes.id }).from(agentCodes).where(eq(agentCodes.codeId, fresh));
    expect(existing).toBeUndefined();

    let calls = 0;
    const row = await insertCodeWithGeneratedId(db, agent.id, () => {
      calls += 1;
      return calls === 1 ? issued.codeId : fresh;
    });

    expect(row?.codeId).toBe(fresh);
    expect(row?.status).toBe("active");

    if (row) {
      created.codeRowIds.push(row.id);
      created.codeValues.push(row.codeId);
    }
  });

  it("一直撞号返回 undefined、不抛错", async () => {
    const { restaurantId } = await loadSeed();
    const agent = await createAgent({ restaurantId, name: "测试助手-一直撞号" });
    const issued = await issueCode(agent.id);

    const before = await db.select({ id: agentCodes.id }).from(agentCodes).where(eq(agentCodes.agentId, agent.id));

    const result = await insertCodeWithGeneratedId(db, agent.id, () => issued.codeId);
    expect(result).toBeUndefined();

    const after = await db.select({ id: agentCodes.id }).from(agentCodes).where(eq(agentCodes.agentId, agent.id));
    expect(after).toHaveLength(before.length);
  });
});
