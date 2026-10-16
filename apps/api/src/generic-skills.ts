/**
 * C27b：通用薄模板店家对外能力（只读：名片 / 外链）。
 * 不暴露点餐、锁座、付款。
 */

import { agents, genericMerchants, malls, type Db } from "@agent-code/db";
import { and, eq } from "drizzle-orm";

import type { ExternalSkillContext } from "./external-skills";

async function loadGenericProfile(
  db: Db,
  agentId: string,
  genericMerchantId: string,
): Promise<{
  name: string;
  description: string;
  address: string;
  tags: string[];
  floor: number | null;
  unit_number: string | null;
  external_url: string | null;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
  mall: { id: string; name: string } | null;
  discoverable_in_mall: boolean;
} | null> {
  const [row] = await db
    .select({
      name: genericMerchants.name,
      description: genericMerchants.description,
      address: genericMerchants.address,
      externalUrl: genericMerchants.externalUrl,
      openingHours: genericMerchants.openingHours,
      isOpen: genericMerchants.isOpen,
      tags: agents.tags,
      floor: agents.floor,
      unitNumber: agents.unitNumber,
      discoverableInMall: agents.discoverableInMall,
      mallId: agents.mallId,
      mallName: malls.name,
    })
    .from(agents)
    .innerJoin(genericMerchants, eq(genericMerchants.id, agents.genericMerchantId))
    .leftJoin(malls, eq(malls.id, agents.mallId))
    .where(
      and(
        eq(agents.id, agentId),
        eq(agents.genericMerchantId, genericMerchantId),
        eq(agents.kind, "venue"),
        eq(agents.status, "active"),
      ),
    )
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    name: row.name,
    description: row.description,
    address: row.address,
    tags: row.tags ?? [],
    floor: row.floor,
    unit_number: row.unitNumber,
    external_url: row.externalUrl,
    opening_hours: row.openingHours,
    is_open: row.isOpen,
    mall: row.mallId && row.mallName ? { id: row.mallId, name: row.mallName } : null,
    discoverable_in_mall: row.discoverableInMall,
  };
}

export async function handleGetProfile(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType !== "generic" || !context.genericMerchantId) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const profile = await loadGenericProfile(
    context.db,
    context.agentId,
    context.genericMerchantId,
  );
  if (!profile) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  return {
    status: 200,
    body: {
      name: profile.name,
      description: profile.description,
      address: profile.address,
      tags: profile.tags,
      floor: profile.floor,
      unit_number: profile.unit_number,
      external_url: profile.external_url,
      opening_hours: profile.opening_hours,
      is_open: profile.is_open,
      mall: profile.mall,
      discoverable_in_mall: profile.discoverable_in_mall,
    },
  };
}

export async function handleListLinks(
  _args: Record<string, unknown>,
  context: ExternalSkillContext,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (context.businessType !== "generic" || !context.genericMerchantId) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const profile = await loadGenericProfile(
    context.db,
    context.agentId,
    context.genericMerchantId,
  );
  if (!profile) {
    return { status: 404, body: { error: "generic_not_found" } };
  }

  const links: Array<{ label: string; url: string }> = [];
  if (profile.external_url) {
    links.push({ label: "店铺外链", url: profile.external_url });
  }

  return {
    status: 200,
    body: {
      name: profile.name,
      links,
    },
  };
}
