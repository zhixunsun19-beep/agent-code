/**
 * C02 种子数据。
 *
 * 所有主键 uuid 都是写死的常量，配合 onConflictDoNothing() 保证跑多少遍数据都不变。
 * 运行：在仓库根目录执行 `pnpm db:seed`
 */
import 'dotenv/config';

import { eq, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';

import {
  agentCodes,
  agents,
  createDb,
  organizations,
  restaurants,
  tables,
  type Db,
} from '@agent-code/db';

// ---------------------------------------------------------------- 写死的 uuid

const ORGANIZATION_ID = 'a0000000-0000-4000-8000-000000000001';
const RESTAURANT_ID = 'a0000000-0000-4000-8000-000000000002';

/** 10 张桌，每张桌一一对应一个 agent 和一个启用中的码 */
const SEATS = [
  {
    tableId: 'b0000000-0000-4000-8000-000000000001',
    agentId: 'c0000000-0000-4000-8000-000000000001',
    codeRowId: 'd0000000-0000-4000-8000-000000000001',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000002',
    agentId: 'c0000000-0000-4000-8000-000000000002',
    codeRowId: 'd0000000-0000-4000-8000-000000000002',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000003',
    agentId: 'c0000000-0000-4000-8000-000000000003',
    codeRowId: 'd0000000-0000-4000-8000-000000000003',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000004',
    agentId: 'c0000000-0000-4000-8000-000000000004',
    codeRowId: 'd0000000-0000-4000-8000-000000000004',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000005',
    agentId: 'c0000000-0000-4000-8000-000000000005',
    codeRowId: 'd0000000-0000-4000-8000-000000000005',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000006',
    agentId: 'c0000000-0000-4000-8000-000000000006',
    codeRowId: 'd0000000-0000-4000-8000-000000000006',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000007',
    agentId: 'c0000000-0000-4000-8000-000000000007',
    codeRowId: 'd0000000-0000-4000-8000-000000000007',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000008',
    agentId: 'c0000000-0000-4000-8000-000000000008',
    codeRowId: 'd0000000-0000-4000-8000-000000000008',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000009',
    agentId: 'c0000000-0000-4000-8000-000000000009',
    codeRowId: 'd0000000-0000-4000-8000-000000000009',
  },
  {
    tableId: 'b0000000-0000-4000-8000-000000000010',
    agentId: 'c0000000-0000-4000-8000-000000000010',
    codeRowId: 'd0000000-0000-4000-8000-000000000010',
  },
];

/** 额外一个停用的码，挂在 1 号桌的 agent 上 */
const DISABLED_CODE_ROW_ID = 'd0000000-0000-4000-8000-000000000011';
const DISABLED_CODE_OWNER_AGENT_ID = 'c0000000-0000-4000-8000-000000000001';

// ------------------------------------------------------------------- 种子逻辑

const RESTAURANT_NAME = '川味小馆';

function buildRows() {
  return {
    organizationRows: [
      {
        id: ORGANIZATION_ID,
        name: 'Agent Code 演示集团',
      },
    ],
    restaurantRows: [
      {
        id: RESTAURANT_ID,
        organizationId: ORGANIZATION_ID,
        name: RESTAURANT_NAME,
        address: '上海市徐汇区示例路 88 号',
        openingHours: { 'mon-sun': '11:00-22:00' },
        isOpen: true,
      },
    ],
    tableRows: SEATS.map((seat, index) => ({
      id: seat.tableId,
      restaurantId: RESTAURANT_ID,
      label: String(index + 1),
    })),
    agentRows: SEATS.map((seat, index) => ({
      id: seat.agentId,
      restaurantId: RESTAURANT_ID,
      tableId: seat.tableId,
      name: `${RESTAURANT_NAME} · ${index + 1} 号桌助手`,
      status: 'active' as const,
    })),
    codeRows: [
      ...SEATS.map((seat, index) => ({
        id: seat.codeRowId,
        codeId: `AC-T${String(index + 1).padStart(5, '0')}`,
        agentId: seat.agentId,
        status: 'active' as const,
      })),
      {
        id: DISABLED_CODE_ROW_ID,
        codeId: 'AC-DISABLED',
        agentId: DISABLED_CODE_OWNER_AGENT_ID,
        status: 'disabled' as const,
      },
    ],
  };
}

async function countRows(db: Db, table: PgTable): Promise<number> {
  const [row] = await db.select({ value: sql<number>`count(*)::int` }).from(table);
  return row?.value ?? 0;
}

async function countActiveCodes(db: Db): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)::int` })
    .from(agentCodes)
    .where(eq(agentCodes.status, 'active'));
  return row?.value ?? 0;
}

async function seed(db: Db): Promise<void> {
  const rows = buildRows();

  await db.insert(organizations).values(rows.organizationRows).onConflictDoNothing();
  await db.insert(restaurants).values(rows.restaurantRows).onConflictDoNothing();
  await db.insert(tables).values(rows.tableRows).onConflictDoNothing();
  await db.insert(agents).values(rows.agentRows).onConflictDoNothing();
  await db.insert(agentCodes).values(rows.codeRows).onConflictDoNothing();

  const counts = {
    organizations: await countRows(db, organizations),
    restaurants: await countRows(db, restaurants),
    tables: await countRows(db, tables),
    agents: await countRows(db, agents),
    agent_codes: await countRows(db, agentCodes),
  };
  const activeCodes = await countActiveCodes(db);

  console.log('--- 种子数据写入完成 ---');
  console.log(`organizations : ${counts.organizations}`);
  console.log(`restaurants   : ${counts.restaurants}`);
  console.log(`tables        : ${counts.tables}`);
  console.log(`agents        : ${counts.agents}`);
  console.log(`agent_codes   : ${counts.agent_codes}（active ${activeCodes}）`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error('缺少 DATABASE_URL：请先在仓库根目录执行 `cp .env.example .env`');
  }

  const db = createDb(databaseUrl);

  try {
    await seed(db);
  } finally {
    // 关闭连接，避免进程挂住
    await db.$client.end();
  }
}

main().catch((error: unknown) => {
  console.error('[seed] 执行失败：', error);
  process.exitCode = 1;
});
