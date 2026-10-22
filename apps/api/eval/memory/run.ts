/**
 * C34l：记忆召回评测。CI 走假向量只检查流程；真实模型另跑。
 */
import { createHash, randomBytes } from "node:crypto";

import {
  createFakeEmbeddingProvider,
  createTransformersEmbeddingProvider,
  type EmbeddingProvider,
} from "@agent-code/agent-core";
import { vectorToSql, visitorMemory, type Db } from "@agent-code/db";
import { eq, sql } from "drizzle-orm";

import { SEED_MALL_AGENT_ID } from "../../src/seed-ids";
import { searchMemory } from "../../src/visitor-memory-search";
import { buildMemoryEvalCases, type MemoryEvalCase } from "./cases";

export const MEMORY_EVAL_THRESHOLDS = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7] as const;

export type ThresholdRow = {
  threshold: number;
  hitRate: number;
  falseRecall: number;
  cases: number;
};

export type MemoryEvalReport = {
  provider: string;
  modelName: string;
  fake: boolean;
  caseCount: number;
  rows: ThresholdRow[];
};

function visitorKey(caseId: string): string {
  return createHash("sha256").update(`eval-memory:${caseId}:${randomBytes(8).toString("hex")}`).digest("hex");
}

async function insertCaseMemories(
  db: Db,
  embedding: EmbeddingProvider,
  visitorId: string,
  memories: MemoryEvalCase["memories"],
): Promise<void> {
  for (let i = 0; i < memories.length; i++) {
    const item = memories[i]!;
    const vector = await embedding.embed(item.summary);
    await db.execute(sql`
      INSERT INTO visitor_memory (visitor_id, mall_agent_id, kind, shop_id, summary, content_hash, embedding, embedding_model)
      VALUES (
        ${visitorId},
        ${SEED_MALL_AGENT_ID}::uuid,
        ${item.kind}::visitor_memory_kind,
        NULL,
        ${item.summary},
        ${`${item.kind}-${i}-${item.summary.slice(0, 24)}`},
        ${vectorToSql(vector)}::vector,
        ${embedding.modelName}
      )
    `);
  }
}

function scoreCase(
  hits: Array<{ summary: string }>,
  c: MemoryEvalCase,
): { hit: boolean; falseHits: number; totalHits: number } {
  const returned = hits.map((h) => h.summary);
  const hit = c.shouldRecall.every((want) => returned.includes(want));
  const falseHits = returned.filter((s) => c.shouldNotRecall.includes(s)).length;
  return { hit, falseHits, totalHits: returned.length };
}

export async function runMemoryEval(input: {
  db: Db;
  embedding: EmbeddingProvider;
  fake: boolean;
}): Promise<MemoryEvalReport> {
  const cases = buildMemoryEvalCases();
  if (cases.length < 200) {
    throw new Error(`memory eval needs >= 200 cases, got ${cases.length}`);
  }

  const tallies = MEMORY_EVAL_THRESHOLDS.map((threshold) => ({
    threshold,
    hitsOk: 0,
    falseHits: 0,
    hitSlots: 0,
  }));
  for (const c of cases) {
    const visitorId = visitorKey(c.id);
    try {
      await insertCaseMemories(input.db, input.embedding, visitorId, c.memories);
      for (const tally of tallies) {
        const found = await searchMemory({
          db: input.db,
          embedding: input.embedding,
          visitorId,
          query: c.query,
          threshold: tally.threshold,
        });
        const scored = scoreCase(found, c);
        if (scored.hit) tally.hitsOk += 1;
        tally.falseHits += scored.falseHits;
        tally.hitSlots += scored.totalHits;
      }
    } finally {
      await input.db.delete(visitorMemory).where(eq(visitorMemory.visitorId, visitorId));
    }
  }
  const rows: ThresholdRow[] = tallies.map((tally) => ({
    threshold: tally.threshold,
    hitRate: tally.hitsOk / cases.length,
    falseRecall: tally.hitSlots === 0 ? 0 : tally.falseHits / tally.hitSlots,
    cases: cases.length,
  }));

  return {
    provider: input.embedding.provider,
    modelName: input.embedding.modelName,
    fake: input.fake,
    caseCount: cases.length,
    rows,
  };
}

export function formatMemoryEvalTable(report: MemoryEvalReport): string {
  const lines = [
    `provider=${report.provider} model=${report.modelName} fake=${report.fake} cases=${report.caseCount}`,
    "threshold\thit_rate\tfalse_recall",
    ...report.rows.map(
      (row) =>
        `${row.threshold.toFixed(2)}\t${(row.hitRate * 100).toFixed(1)}%\t${(row.falseRecall * 100).toFixed(1)}%`,
    ),
  ];
  return lines.join("\n");
}

export function createEvalEmbedding(fake: boolean): Promise<EmbeddingProvider> | EmbeddingProvider {
  if (fake) return createFakeEmbeddingProvider();
  return createTransformersEmbeddingProvider();
}
