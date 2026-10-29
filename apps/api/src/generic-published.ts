/**
 * C33d / C37d：统一的「已上架」条件。
 * 薄店家必须 is_published 且 review_status=published（AND）才对外可见；只改旧开关不够。
 * 用于 leftJoin(genericMerchants) 的查询：非 generic 的 Agent 不受影响。
 */
import { agents, genericMerchants } from "@agent-code/db";
import { sql } from "drizzle-orm";

export const GENERIC_PUBLISHED = sql`(${agents.businessType} IS DISTINCT FROM 'generic' OR (${genericMerchants.isPublished} = true AND ${genericMerchants.reviewStatus} = 'published'))`;
