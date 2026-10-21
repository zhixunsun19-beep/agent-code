/**
 * C33d：统一的「已上架」条件。未上架的薄店家对商场、Agent Card、外部调用一律按不存在处理。
 * 用于 leftJoin(genericMerchants) 的查询：非 generic 的 Agent 不受影响。
 */
import { agents, genericMerchants } from "@agent-code/db";
import { sql } from "drizzle-orm";

export const GENERIC_PUBLISHED = sql`(${agents.businessType} IS DISTINCT FROM 'generic' OR ${genericMerchants.isPublished} = true)`;
