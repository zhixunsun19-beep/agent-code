import { restaurants, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";

import { DEFAULT_SEED_RESTAURANT_ID } from "./admin-menu";
import { isValidImageDataUrl } from "./image-data-url";

/** C24b：电话只允许数字、空格、+、-、括号，≤ 30 字 */
const PHONE_PATTERN = /^[0-9 +\-()]{1,30}$/;

export type RestaurantView = {
  id: string;
  name: string;
  address: string;
  opening_hours: Record<string, string> | null;
  is_open: boolean;
  /** C24a/C24b：电话、头图（data URL） */
  phone: string | null;
  cover_image: string | null;
  /** C24d：税率 / 服务费率（万分之一，600 = 6%） */
  tax_rate_bp: number;
  service_fee_bp: number;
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
      phone: restaurants.phone,
      coverImage: restaurants.coverImage,
      taxRateBp: restaurants.taxRateBp,
      serviceFeeBp: restaurants.serviceFeeBp,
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
    phone: row.phone ?? null,
    cover_image: row.coverImage ?? null,
    tax_rate_bp: row.taxRateBp ?? 0,
    service_fee_bp: row.serviceFeeBp ?? 0,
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
      phone?: string | null;
      coverImage?: string | null;
      taxRateBp?: number;
      serviceFeeBp?: number;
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
            // C24b：电话（≤30 字，只允许数字 / 空格 / + / - / 括号）、店铺头图（jpeg/webp data URL）
            phone: { type: ["string", "null"], maxLength: 30 },
            coverImage: { type: ["string", "null"] },
            // C24d：费率只在这里配置（整数，万分之一，0–3000）
            taxRateBp: { type: "integer", minimum: 0, maximum: 3000 },
            serviceFeeBp: { type: "integer", minimum: 0, maximum: 3000 },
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

      const { name, address, openingHours, isOpen, phone, coverImage, taxRateBp, serviceFeeBp } = request.body;

      if (typeof coverImage === "string" && !isValidImageDataUrl(coverImage)) {
        reply.code(400).send({ error: "invalid_image" });
        return;
      }

      let normalizedPhone: string | null | undefined;
      if (phone !== undefined) {
        const trimmed = phone === null ? "" : phone.trim();
        if (trimmed !== "" && !PHONE_PATTERN.test(trimmed)) {
          reply.code(400).send({ error: "invalid_phone" });
          return;
        }
        normalizedPhone = trimmed === "" ? null : trimmed;
      }

      if (openingHours !== undefined && !isOpeningHours(openingHours)) {
        reply.code(400).send({ error: "invalid_opening_hours" });
        return;
      }

      const patch: {
        name?: string;
        address?: string;
        openingHours?: Record<string, string> | null;
        isOpen?: boolean;
        phone?: string | null;
        coverImage?: string | null;
        taxRateBp?: number;
        serviceFeeBp?: number;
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

      if (normalizedPhone !== undefined) {
        patch.phone = normalizedPhone;
      }

      if (coverImage !== undefined) {
        patch.coverImage = coverImage;
      }

      if (taxRateBp !== undefined) {
        patch.taxRateBp = taxRateBp;
      }

      if (serviceFeeBp !== undefined) {
        patch.serviceFeeBp = serviceFeeBp;
      }

      await db.update(restaurants).set(patch).where(eq(restaurants.id, DEFAULT_SEED_RESTAURANT_ID));

      const updated = await loadRestaurant(db, DEFAULT_SEED_RESTAURANT_ID);
      reply.send({ restaurant: updated });
    },
  );
}
