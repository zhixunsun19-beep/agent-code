/**
 * 商家排片（C19b）：同厅不撞场、厅规格校验、有票场次保护。
 * 全部后台 ADMIN_TOKEN；不进外部能力注册表。
 */

import {
  cinemas,
  films,
  halls,
  showtimes,
  ticketOrders,
  type Db,
} from "@agent-code/db";
import { and, eq, inArray, ne, sql } from "drizzle-orm";

import {
  computeHallOccupiedUntil,
  computeShowEndsAt,
  DEFAULT_CLEANUP_MINUTES,
  DEFAULT_TRAILER_MINUTES,
  hallSupportsFormat,
  isShowtimeFormat,
  isShowtimeLanguage,
  showtimesOverlap,
  type ShowtimeFormat,
  type ShowtimeLanguage,
} from "./cinema-schedule";

export type SchedulingError = {
  status: number;
  body: Record<string, unknown>;
};

export type ShowtimeInput = {
  filmId: string;
  hallId: string;
  startsAt: Date;
  priceCents: number;
  language: ShowtimeLanguage;
  format: ShowtimeFormat;
  isOnSale?: boolean;
};

async function loadCinemaConfig(
  db: Db,
  cinemaId: string,
): Promise<{ trailerMinutes: number; cleanupMinutes: number } | null> {
  const [row] = await db
    .select({
      trailerMinutes: cinemas.trailerMinutes,
      cleanupMinutes: cinemas.cleanupMinutes,
    })
    .from(cinemas)
    .where(eq(cinemas.id, cinemaId))
    .limit(1);
  if (!row) {
    return null;
  }
  return {
    trailerMinutes: row.trailerMinutes ?? DEFAULT_TRAILER_MINUTES,
    cleanupMinutes: row.cleanupMinutes ?? DEFAULT_CLEANUP_MINUTES,
  };
}

export async function showtimeHasOccupyingOrders(
  db: Db,
  showtimeId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: ticketOrders.id })
    .from(ticketOrders)
    .where(
      and(
        eq(ticketOrders.showtimeId, showtimeId),
        inArray(ticketOrders.status, ["pending_confirm", "issued"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

type ConflictHit = {
  id: string;
  startsAt: Date;
  filmTitle: string;
};

/**
 * 在事务内对厅行加锁后查冲突。返回冲突场次信息（若有）。
 */
export async function findHallConflict(
  db: Db,
  input: {
    hallId: string;
    cinemaId: string;
    startsAt: Date;
    durationMinutes: number;
    excludeShowtimeId?: string;
  },
): Promise<ConflictHit | null> {
  const config = await loadCinemaConfig(db, input.cinemaId);
  if (!config) {
    return null;
  }

  const occupiedUntil = computeHallOccupiedUntil(input.startsAt, input.durationMinutes, config);

  // 锁厅行，防止并发排同厅撞场
  await db.execute(sql`select id from halls where id = ${input.hallId} for update`);

  const existing = await db
    .select({
      id: showtimes.id,
      startsAt: showtimes.startsAt,
      durationMinutes: films.durationMinutes,
      filmTitle: films.title,
    })
    .from(showtimes)
    .innerJoin(films, eq(films.id, showtimes.filmId))
    .where(
      and(
        eq(showtimes.hallId, input.hallId),
        input.excludeShowtimeId
          ? ne(showtimes.id, input.excludeShowtimeId)
          : sql`true`,
      ),
    );

  const candidate = { startsAt: input.startsAt, occupiedUntil };
  for (const row of existing) {
    const otherUntil = computeHallOccupiedUntil(row.startsAt, row.durationMinutes, config);
    if (showtimesOverlap(candidate, { startsAt: row.startsAt, occupiedUntil: otherUntil })) {
      return { id: row.id, startsAt: row.startsAt, filmTitle: row.filmTitle };
    }
  }
  return null;
}

export async function validateAndCreateShowtime(
  db: Db,
  cinemaId: string,
  input: ShowtimeInput,
): Promise<{ ok: true; row: typeof showtimes.$inferSelect } | { ok: false; error: SchedulingError }> {
  if (!isShowtimeLanguage(input.language) || !isShowtimeFormat(input.format)) {
    return { ok: false, error: { status: 400, body: { error: "invalid_arguments" } } };
  }
  if (input.priceCents < 0 || Number.isNaN(input.startsAt.getTime())) {
    return { ok: false, error: { status: 400, body: { error: "invalid_arguments" } } };
  }

  try {
    const created = await db.transaction(async (tx) => {
      const [hall] = await tx
        .select()
        .from(halls)
        .where(and(eq(halls.id, input.hallId), eq(halls.cinemaId, cinemaId)))
        .limit(1);
      if (!hall) {
        return { ok: false as const, error: { status: 404, body: { error: "hall_not_found" } } };
      }
      if (!hallSupportsFormat(hall.supportedFormats, input.format)) {
        return {
          ok: false as const,
          error: {
            status: 400,
            body: {
              error: "format_not_supported",
              message: `该厅不支持 ${input.format}`,
              supported_formats: hall.supportedFormats,
            },
          },
        };
      }

      const [film] = await tx.select().from(films).where(eq(films.id, input.filmId)).limit(1);
      if (!film) {
        return { ok: false as const, error: { status: 404, body: { error: "film_not_found" } } };
      }

      const conflict = await findHallConflict(tx as unknown as Db, {
        hallId: input.hallId,
        cinemaId,
        startsAt: input.startsAt,
        durationMinutes: film.durationMinutes,
      });
      if (conflict) {
        return {
          ok: false as const,
          error: {
            status: 409,
            body: {
              error: "showtime_conflict",
              message: `与场次冲突：${conflict.filmTitle} @ ${conflict.startsAt.toISOString()}`,
              conflict_showtime_id: conflict.id,
              conflict_starts_at: conflict.startsAt.toISOString(),
              conflict_film_title: conflict.filmTitle,
            },
          },
        };
      }

      const [row] = await tx
        .insert(showtimes)
        .values({
          filmId: input.filmId,
          hallId: input.hallId,
          startsAt: input.startsAt,
          priceCents: input.priceCents,
          language: input.language,
          format: input.format,
          isOnSale: input.isOnSale ?? true,
        })
        .returning();
      return { ok: true as const, row: row! };
    });
    return created;
  } catch (error) {
    throw error;
  }
}

export async function validateAndUpdateShowtime(
  db: Db,
  cinemaId: string,
  showtimeId: string,
  patch: Partial<ShowtimeInput> & { isOnSale?: boolean },
): Promise<{ ok: true; row: typeof showtimes.$inferSelect } | { ok: false; error: SchedulingError }> {
  try {
    const updated = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          show: showtimes,
          cinemaId: halls.cinemaId,
          durationMinutes: films.durationMinutes,
        })
        .from(showtimes)
        .innerJoin(halls, eq(halls.id, showtimes.hallId))
        .innerJoin(films, eq(films.id, showtimes.filmId))
        .where(eq(showtimes.id, showtimeId))
        .limit(1);

      if (!existing || existing.cinemaId !== cinemaId) {
        return { ok: false as const, error: { status: 404, body: { error: "showtime_not_found" } } };
      }

      const changingSchedule =
        patch.startsAt !== undefined ||
        patch.hallId !== undefined ||
        patch.language !== undefined ||
        patch.format !== undefined ||
        patch.filmId !== undefined;

      if (changingSchedule) {
        const hasOrders = await showtimeHasOccupyingOrders(tx as unknown as Db, showtimeId);
        if (hasOrders) {
          return {
            ok: false as const,
            error: {
              status: 409,
              body: {
                error: "showtime_has_tickets",
                message: "已有锁座或出票，不能改时间/厅/版本；只能停售",
              },
            },
          };
        }
      }

      const nextFilmId = patch.filmId ?? existing.show.filmId;
      const nextHallId = patch.hallId ?? existing.show.hallId;
      const nextStartsAt = patch.startsAt ?? existing.show.startsAt;
      const nextLanguage = patch.language ?? (existing.show.language as ShowtimeLanguage);
      const nextFormat = patch.format ?? (existing.show.format as ShowtimeFormat);
      const nextPrice =
        patch.priceCents !== undefined ? patch.priceCents : existing.show.priceCents;
      const nextOnSale =
        patch.isOnSale !== undefined ? patch.isOnSale : existing.show.isOnSale;

      if (!isShowtimeLanguage(nextLanguage) || !isShowtimeFormat(nextFormat)) {
        return { ok: false as const, error: { status: 400, body: { error: "invalid_arguments" } } };
      }
      if (nextPrice < 0) {
        return { ok: false as const, error: { status: 400, body: { error: "invalid_arguments" } } };
      }

      const [hall] = await tx
        .select()
        .from(halls)
        .where(and(eq(halls.id, nextHallId), eq(halls.cinemaId, cinemaId)))
        .limit(1);
      if (!hall) {
        return { ok: false as const, error: { status: 404, body: { error: "hall_not_found" } } };
      }
      if (!hallSupportsFormat(hall.supportedFormats, nextFormat)) {
        return {
          ok: false as const,
          error: {
            status: 400,
            body: {
              error: "format_not_supported",
              message: `该厅不支持 ${nextFormat}`,
              supported_formats: hall.supportedFormats,
            },
          },
        };
      }

      const [film] = await tx.select().from(films).where(eq(films.id, nextFilmId)).limit(1);
      if (!film) {
        return { ok: false as const, error: { status: 404, body: { error: "film_not_found" } } };
      }

      if (changingSchedule) {
        const conflict = await findHallConflict(tx as unknown as Db, {
          hallId: nextHallId,
          cinemaId,
          startsAt: nextStartsAt,
          durationMinutes: film.durationMinutes,
          excludeShowtimeId: showtimeId,
        });
        if (conflict) {
          return {
            ok: false as const,
            error: {
              status: 409,
              body: {
                error: "showtime_conflict",
                message: `与场次冲突：${conflict.filmTitle} @ ${conflict.startsAt.toISOString()}`,
                conflict_showtime_id: conflict.id,
                conflict_starts_at: conflict.startsAt.toISOString(),
                conflict_film_title: conflict.filmTitle,
              },
            },
          };
        }
      }

      const [row] = await tx
        .update(showtimes)
        .set({
          filmId: nextFilmId,
          hallId: nextHallId,
          startsAt: nextStartsAt,
          priceCents: nextPrice,
          language: nextLanguage,
          format: nextFormat,
          isOnSale: nextOnSale,
          updatedAt: new Date(),
        })
        .where(eq(showtimes.id, showtimeId))
        .returning();
      return { ok: true as const, row: row! };
    });
    return updated;
  } catch (error) {
    throw error;
  }
}

export async function deleteShowtimeIfEmpty(
  db: Db,
  cinemaId: string,
  showtimeId: string,
): Promise<{ ok: true } | { ok: false; error: SchedulingError }> {
  const [existing] = await db
    .select({ id: showtimes.id, cinemaId: halls.cinemaId })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(showtimes.id, showtimeId))
    .limit(1);
  if (!existing || existing.cinemaId !== cinemaId) {
    return { ok: false, error: { status: 404, body: { error: "showtime_not_found" } } };
  }
  if (await showtimeHasOccupyingOrders(db, showtimeId)) {
    return {
      ok: false,
      error: {
        status: 409,
        body: {
          error: "showtime_has_tickets",
          message: "已有锁座或出票，不能删除；只能停售",
        },
      },
    };
  }
  await db.delete(showtimes).where(eq(showtimes.id, showtimeId));
  return { ok: true };
}

export function serializeShowtimeAdmin(
  row: typeof showtimes.$inferSelect,
  extra: {
    filmTitle: string;
    durationMinutes: number;
    hallName: string;
    trailerMinutes: number;
  },
): Record<string, unknown> {
  const endsAt = computeShowEndsAt(row.startsAt, extra.durationMinutes, extra.trailerMinutes);
  return {
    id: row.id,
    film_id: row.filmId,
    film_title: extra.filmTitle,
    hall_id: row.hallId,
    hall_name: extra.hallName,
    language: row.language,
    format: row.format,
    starts_at: row.startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
    price_cents: row.priceCents,
    is_on_sale: row.isOnSale,
  };
}
