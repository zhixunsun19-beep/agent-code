import { restaurants, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";

export type RestaurantView = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
};

function isOpeningHours(value: unknown): value is Record<string, string> {
  if (value === null) {
    return true;
  }

  if (typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  return Object.entries(value).every(
    ([key, entry]) => typeof key === "string" && key.length > 0 && typeof entry === "string",
  );
}

async function loadRestaurant(db: Db, restaurantId: string): Promise<RestaurantView | null> {
  const [row] = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      address: restaurants.address,
      openingHours: restaurants.openingHours,
      isOpen: restaurants.isOpen,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    address: row.address,
    opening_hours: row.openingHours,
    is_open: row.isOpen,
  };
}

export function registerAdminRestaurantRoutes(
  scope: FastifyInstance,
  options: { db: Db },
): void {
  const { db } = options;

  scope.get("/restaurant", async (_request, reply) => {
    const restaurant = await loadRestaurant(db, DEFAULT_SEED_RESTAURANT_ID);
    if (!restaurant) {
      reply.code(404).send({ error: "restaurant_not_found" });
      return;
    }

    reply.send({ restaurant });
  });

  scope.patch<{
    Body: {
      name?: string;
      address?: string;
      openingHours?: Record<string, string> | null;
      isOpen?: boolean;
    };
  }>(
    "/restaurant",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
            address: { type: "string", minLength: 1, maxLength: 200 },
            openingHours: {
              type: ["object", "null"],
              additionalProperties: { type: "string" },
            },
            isOpen: { type: "boolean" },
          },
        },
      },
    },
    async (request, reply) => {
      const existing = await loadRestaurant(db, DEFAULT_SEED_RESTAURANT_ID);
      if (!existing) {
        reply.code(404).send({ error: "restaurant_not_found" });
        return;
      }

      const { name, address, openingHours, isOpen } = request.body;

      if (openingHours !== undefined && !isOpeningHours(openingHours)) {
        reply.code(400).send({ error: "invalid_opening_hours" });
        return;
      }

      const patch: {
        name?: string;
        address?: string;
        openingHours?: Record<string, string> | null;
        isOpen?: boolean;
      } = {};

      if (name !== undefined) {
        const trimmed = name.trim();
        if (!trimmed) {
          reply.code(400).send({ error: "invalid_name" });
          return;
        }
        patch.name = trimmed;
      }

      if (address !== undefined) {
        const trimmed = address.trim();
        if (!trimmed) {
          reply.code(400).send({ error: "invalid_address" });
          return;
        }
        patch.address = trimmed;
      }

      if (openingHours !== undefined) {
        patch.openingHours = openingHours;
      }

      if (isOpen !== undefined) {
        patch.isOpen = isOpen;
      }

      await db.update(restaurants).set(patch).where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));

      const updated = await loadRestaurant(db, DEFAULT_SEED_RESTAURANT_ID);
      reply.send({ restaurant: updated });
    },
  );
}
