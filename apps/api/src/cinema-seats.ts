/**
 * 影厅座位图工具：矩形座位、不可售、占用（锁座/已出票）。
 * C18c：占用集合由调用方注入（默认可空）；C18d 接上 ticket_orders。
 */

import { halls, showtimes, type Db } from "@agent-code/db";
import { eq } from "drizzle-orm";

import { seatKindForLabel, type SeatKind } from "./cinema-seat-rules";

export type SeatStatus = "available" | "sold" | "held" | "blocked";

export type SeatCell = {
  row: string;
  col: number;
  label: string;
  status: SeatStatus;
  /** C19d：普通 / 情侣 / 无障碍 / 不可售 */
  kind: SeatKind;
};

export type OccupiedSeats = {
  held: Set<string>;
  sold: Set<string>;
};

/** 行号 1 → A，2 → B … */
export function rowLetter(rowIndex1Based: number): string {
  if (rowIndex1Based < 1 || rowIndex1Based > 26) {
    throw new Error(`row out of range: ${rowIndex1Based}`);
  }
  return String.fromCharCode(64 + rowIndex1Based);
}

export function seatLabel(rowIndex1Based: number, col: number): string {
  return `${rowLetter(rowIndex1Based)}${col}`;
}

export function parseSeatLabel(label: string): { row: string; col: number } | null {
  const match = /^([A-Z])(\d{1,2})$/.exec(label.trim().toUpperCase());
  if (!match) {
    return null;
  }
  const col = Number(match[2]);
  if (col < 1) {
    return null;
  }
  return { row: match[1]!, col };
}

export const EMPTY_OCCUPIED: OccupiedSeats = {
  held: new Set(),
  sold: new Set(),
};

/** 可注入占用查询（C18d 接 ticket_orders；测试可注入） */
let occupiedLoader: (
  db: Db,
  showtimeId: string,
  now: Date,
) => Promise<OccupiedSeats> = async () => EMPTY_OCCUPIED;

export function setOccupiedSeatsLoader(
  loader: (db: Db, showtimeId: string, now: Date) => Promise<OccupiedSeats>,
): void {
  occupiedLoader = loader;
}

export async function loadOccupiedSeats(
  db: Db,
  showtimeId: string,
  now: Date = new Date(),
): Promise<OccupiedSeats> {
  return occupiedLoader(db, showtimeId, now);
}

export async function buildSeatMap(
  db: Db,
  showtimeId: string,
  now: Date = new Date(),
): Promise<{
  status: number;
  body: Record<string, unknown>;
}> {
  const [show] = await db
    .select({
      showtimeId: showtimes.id,
      hallId: halls.id,
      rowCount: halls.rowCount,
      seatsPerRow: halls.seatsPerRow,
      blockedSeats: halls.blockedSeats,
      couplePairs: halls.couplePairs,
      accessibleSeats: halls.accessibleSeats,
      hallName: halls.name,
    })
    .from(showtimes)
    .innerJoin(halls, eq(halls.id, showtimes.hallId))
    .where(eq(showtimes.id, showtimeId))
    .limit(1);

  if (!show) {
    return { status: 404, body: { error: "showtime_not_found" } };
  }

  const blocked = new Set((show.blockedSeats ?? []).map((s) => s.toUpperCase()));
  const { held, sold } = await loadOccupiedSeats(db, showtimeId, now);
  const meta = {
    rowCount: show.rowCount,
    seatsPerRow: show.seatsPerRow,
    blockedSeats: show.blockedSeats ?? [],
    couplePairs: (show.couplePairs as string[][]) ?? [],
    accessibleSeats: show.accessibleSeats ?? [],
  };

  const seats: SeatCell[] = [];
  let availableCount = 0;

  for (let r = 1; r <= show.rowCount; r++) {
    const row = rowLetter(r);
    for (let c = 1; c <= show.seatsPerRow; c++) {
      const label = `${row}${c}`;
      let status: SeatStatus = "available";
      if (blocked.has(label)) {
        status = "blocked";
      } else if (sold.has(label)) {
        status = "sold";
      } else if (held.has(label)) {
        status = "held";
      } else {
        availableCount += 1;
      }
      seats.push({
        row,
        col: c,
        label,
        status,
        kind: seatKindForLabel(label, meta),
      });
    }
  }

  return {
    status: 200,
    body: {
      showtime_id: show.showtimeId,
      hall_name: show.hallName,
      row_count: show.rowCount,
      seats_per_row: show.seatsPerRow,
      available_count: availableCount,
      seats,
    },
  };
}

export async function countAvailableSeats(
  db: Db,
  showtimeId: string,
  now: Date = new Date(),
): Promise<number | null> {
  const map = await buildSeatMap(db, showtimeId, now);
  if (map.status !== 200) {
    return null;
  }
  return Number(map.body.available_count ?? 0);
}

/** 校验座位是否在厅内且非 blocked */
export function isSeatInHall(
  label: string,
  rowCount: number,
  seatsPerRow: number,
  blockedSeats: string[],
): boolean {
  const parsed = parseSeatLabel(label);
  if (!parsed) {
    return false;
  }
  const rowIndex = parsed.row.charCodeAt(0) - 64;
  if (rowIndex < 1 || rowIndex > rowCount) {
    return false;
  }
  if (parsed.col < 1 || parsed.col > seatsPerRow) {
    return false;
  }
  const blocked = new Set(blockedSeats.map((s) => s.toUpperCase()));
  if (blocked.has(label.toUpperCase())) {
    return false;
  }
  return true;
}
