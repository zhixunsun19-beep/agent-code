import { agentCodes, agents, restaurants, tables, type Db } from "@agent-code/db";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { insertCodeWithGeneratedId, isUniqueViolation } from "./admin";
import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";

type TableRow = {
  table_id: string;
  label: string;
  agent_id: string;
  code_id: string;
  code_status: "active" | "disabled";
  customer_url: string;
};

async function loadSeedRestaurant(db: Db) {
  const [row] = await db
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID))
    .limit(1);

  return row;
}

async function listTablesForRestaurant(
  db: Db,
  restaurantId: string,
  webBaseUrl: string,
): Promise<TableRow[]> {
  const rows = await db
    .select({
      tableId: tables.id,
      label: tables.label,
      agentId: agents.id,
      codeId: agentCodes.codeId,
      codeStatus: agentCodes.status,
    })
    .from(tables)
    .innerJoin(agents, eq(agents.tableId, tables.id))
    .innerJoin(agentCodes, eq(agentCodes.agentId, agents.id))
    .where(eq(tables.restaurantId, restaurantId))
    .orderBy(asc(tables.label), asc(agentCodes.codeId));

  const base = webBaseUrl.replace(/\/$/, "");

  return rows.map((row) => ({
    table_id: row.tableId,
    label: row.label,
    agent_id: row.agentId,
    code_id: row.codeId,
    code_status: row.codeStatus,
    customer_url: `${base}/a/${row.codeId}`,
  }));
}

export function registerAdminTableRoutes(
  scope: FastifyInstance,
  options: { db: Db; webBaseUrl: string },
): void {
  const { db, webBaseUrl } = options;

  scope.get("/tables", async (_request, reply) => {
    const restaurant = await loadSeedRestaurant(db);
    if (!restaurant) {
      reply.code(404).send({ error: "restaurant_not_found" });
      return;
    }

    reply.send({
      restaurant_id: restaurant.id,
      tables: await listTablesForRestaurant(db, restaurant.id, webBaseUrl),
    });
  });

  scope.post<{ Body: { label: string } }>(
    "/tables",
    {
      schema: {
        body: {
          type: "object",
          required: ["label"],
          additionalProperties: false,
          properties: {
            label: { type: "string", minLength: 1, maxLength: 32 },
          },
        },
      },
    },
    async (request, reply) => {
      const label = request.body.label.trim();
      if (!label) {
        reply.code(400).send({ error: "invalid_label" });
        return;
      }

      const restaurant = await loadSeedRestaurant(db);
      if (!restaurant) {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      try {
        const created = await db.transaction(async (tx) => {
          const [table] = await tx
            .insert(tables)
            .values({ restaurantId: restaurant.id, label })
            .returning();

          if (!table) {
            throw new Error("table_insert_failed");
          }

          const [agent] = await tx
            .insert(agents)
            .values({
              restaurantId: restaurant.id,
              tableId: table.id,
              name: `${restaurant.name} · ${label} 号桌助手`,
              kind: "table",
              status: "active",
            })
            .returning();

          if (!agent) {
            throw new Error("agent_insert_failed");
          }

          const code = await insertCodeWithGeneratedId(tx as unknown as Db, agent.id);
          if (!code) {
            throw new Error("code_generation_failed");
          }

          return { table, agent, code };
        });

        const base = webBaseUrl.replace(/\/$/, "");
        reply.code(201).send({
          table_id: created.table.id,
          label: created.table.label,
          agent_id: created.agent.id,
          code_id: created.code.codeId,
          code_status: created.code.status,
          customer_url: `${base}/a/${created.code.codeId}`,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          reply.code(409).send({ error: "table_label_exists" });
          return;
        }

        throw error;
      }
    },
  );
}

/** 供测试：确认某桌标签是否已存在 */
export async function tableLabelExists(
  db: Db,
  restaurantId: string,
  label: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.restaurantId, restaurantId), eq(tables.label, label)))
    .limit(1);

  return row !== undefined;
}
