import path from "node:path";

import { config } from "dotenv";
import { afterAll, describe, expect, it } from "vitest";
import { toSql } from "pgvector";

import { createDb } from "../src/index";

const repoRoot = path.resolve(process.cwd(), "../..");
config({ path: path.join(repoRoot, ".env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("缺少 DATABASE_URL");
}

const db = createDb(databaseUrl);
const sql = db.$client;

afterAll(async () => {
  await db.$client.end();
});

const VISITOR_A = "a".repeat(64);
const MALL = "c2000000-0000-4000-8000-000000000099";
const SHOP = "c4000000-0000-4000-8000-000000000001";

function fakeVec(): number[] {
  return Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0));
}

describe("C34e：visitor_memory 表", () => {
  it("vector 扩展已装，embedding 维度 512，HNSW 与唯一约束存在", async () => {
    const ext = await sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`;
    expect(ext.length).toBeGreaterThan(0);

    const dim = await sql`
      SELECT format_type(a.atttypid, a.atttypmod) AS typ
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relname = 'visitor_memory' AND a.attname = 'embedding' AND a.attnum > 0
    `;
    expect(String(dim[0]?.typ)).toBe("vector(512)");

    const idx = await sql`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = 'visitor_memory' AND indexname = 'visitor_memory_embedding_hnsw_idx'
    `;
    const indexdef = String(idx[0]?.indexdef);
    expect(indexdef).toMatch(/hnsw/i);
    expect(indexdef).toMatch(/vector_cosine_ops/);
    expect(indexdef).toMatch(/m\s*=\s*'?16'?/);
    expect(indexdef).toMatch(/ef_construction\s*=\s*'?200'?/);

    const uniq = await sql`
      SELECT pg_get_constraintdef(oid) AS def
      FROM pg_constraint
      WHERE conrelid = 'visitor_memory'::regclass AND conname = 'visitor_memory_scope_uidx'
    `;
    const def = String(uniq[0]?.def);
    expect(def.toUpperCase()).toContain("UNIQUE");
    expect(def.toUpperCase()).toContain("NULLS NOT DISTINCT");
  });

  it("kind 不在三类会被拒；同一 (visitor, mall, kind, shop) 插两次只剩一行", async () => {
    await sql`DELETE FROM visitor_memory WHERE visitor_id = ${VISITOR_A}`;

    await expect(
      sql`
        INSERT INTO visitor_memory (visitor_id, mall_agent_id, kind, shop_id, summary, content_hash, embedding, embedding_model)
        VALUES (
          ${VISITOR_A},
          ${MALL}::uuid,
          'health',
          NULL,
          'x',
          'h',
          ${toSql(fakeVec())}::vector,
          'fake-hash-512'
        )
      `,
    ).rejects.toThrow();

    await sql`
      INSERT INTO visitor_memory (visitor_id, mall_agent_id, kind, shop_id, summary, content_hash, embedding, embedding_model)
      VALUES (
        ${VISITOR_A},
        ${MALL}::uuid,
        'shop_visit',
        ${SHOP}::uuid,
        '问了服装店',
        'h1',
        ${toSql(fakeVec())}::vector,
        'fake-hash-512'
      )
    `;
    await sql`
      INSERT INTO visitor_memory (visitor_id, mall_agent_id, kind, shop_id, summary, content_hash, embedding, embedding_model)
      VALUES (
        ${VISITOR_A},
        ${MALL}::uuid,
        'shop_visit',
        ${SHOP}::uuid,
        '又问了服装店',
        'h2',
        ${toSql(fakeVec())}::vector,
        'fake-hash-512'
      )
      ON CONFLICT ON CONSTRAINT visitor_memory_scope_uidx
      DO UPDATE SET summary = EXCLUDED.summary, content_hash = EXCLUDED.content_hash
    `;

    const rows = await sql`SELECT summary FROM visitor_memory WHERE visitor_id = ${VISITOR_A}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.summary).toBe("又问了服装店");

    await sql`DELETE FROM visitor_memory WHERE visitor_id = ${VISITOR_A}`;
  });
});
