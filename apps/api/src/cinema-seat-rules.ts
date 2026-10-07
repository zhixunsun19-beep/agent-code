/**
 * 选座规则（C19d）：情侣座成对、不留孤座、无障碍提示、开场前停售。
 */

/** 避免与 cinema-seats 循环依赖：本地行号字母 */
function rowLetter(rowIndex1Based: number): string {
  return String.fromCharCode(64 + rowIndex1Based);
}

export type SeatKind = "standard" | "couple" | "accessible" | "blocked";
export type SeatStatusLike = "available" | "sold" | "held" | "blocked";

export type HallSeatMeta = {
  rowCount: number;
  seatsPerRow: number;
  blockedSeats: string[];
  couplePairs: string[][];
  accessibleSeats: string[];
};

export function normalizeCouplePairs(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((pair): pair is unknown[] => Array.isArray(pair) && pair.length === 2)
    .map((pair) => [String(pair[0]).toUpperCase(), String(pair[1]).toUpperCase()]);
}

export function seatKindForLabel(label: string, meta: HallSeatMeta): SeatKind {
  const upper = label.toUpperCase();
  if ((meta.blockedSeats ?? []).map((s) => s.toUpperCase()).includes(upper)) {
    return "blocked";
  }
  if ((meta.accessibleSeats ?? []).map((s) => s.toUpperCase()).includes(upper)) {
    return "accessible";
  }
  for (const pair of normalizeCouplePairs(meta.couplePairs)) {
    if (pair.includes(upper)) return "couple";
  }
  return "standard";
}

/** 情侣座：选中其一必须带上配对座位 */
export function validateCoupleSeats(
  seats: string[],
  couplePairs: string[][],
): { ok: true } | { ok: false; error: string; message: string; pair?: string[] } {
  const selected = new Set(seats.map((s) => s.toUpperCase()));
  for (const pair of normalizeCouplePairs(couplePairs)) {
    const [a, b] = pair;
    const hasA = selected.has(a!);
    const hasB = selected.has(b!);
    if (hasA !== hasB) {
      return {
        ok: false,
        error: "couple_seat_must_pair",
        message: `情侣座必须成对锁：${a}+${b}`,
        pair: [a!, b!],
      };
    }
  }
  return { ok: true };
}

type CellOcc = "empty" | "taken" | "blocked" | "wall";

/**
 * 孤座：同一排被夹在中间的单个空座（两边是已售/已锁/不可售/墙）。
 * 例外：这一排剩下的空座本来就全是零散单座时允许。
 */
export function wouldLeaveOrphanSeats(
  meta: HallSeatMeta,
  occupiedBefore: Set<string>,
  newlyHeld: string[],
): { orphan: boolean; orphans: string[]; suggestions: string[] } {
  const blocked = new Set((meta.blockedSeats ?? []).map((s) => s.toUpperCase()));
  const after = new Set([...occupiedBefore].map((s) => s.toUpperCase()));
  for (const s of newlyHeld) after.add(s.toUpperCase());

  const orphans: string[] = [];
  const suggestions: string[] = [];

  for (let r = 1; r <= meta.rowCount; r++) {
    const row = rowLetter(r);
    const cells: CellOcc[] = [];
    for (let c = 1; c <= meta.seatsPerRow; c++) {
      const label = `${row}${c}`;
      if (blocked.has(label)) cells.push("blocked");
      else if (after.has(label)) cells.push("taken");
      else cells.push("empty");
    }

    // 锁座前该排是否「本来就全是零散单座」
    const beforeCells: CellOcc[] = [];
    for (let c = 1; c <= meta.seatsPerRow; c++) {
      const label = `${row}${c}`;
      if (blocked.has(label)) beforeCells.push("blocked");
      else if (occupiedBefore.has(label.toUpperCase())) beforeCells.push("taken");
      else beforeCells.push("empty");
    }
    if (rowAlreadyAllScatteredSingles(beforeCells)) {
      continue;
    }

    for (let i = 0; i < cells.length; i++) {
      if (cells[i] !== "empty") continue;
      const left = i === 0 ? "wall" : cells[i - 1]!;
      const right = i === cells.length - 1 ? "wall" : cells[i + 1]!;
      const leftSolid = left === "taken" || left === "blocked" || left === "wall";
      const rightSolid = right === "taken" || right === "blocked" || right === "wall";
      if (leftSolid && rightSolid) {
        orphans.push(`${row}${i + 1}`);
      }
    }
  }

  if (orphans.length > 0) {
    // 建议：同一排相邻的可选对
    for (let r = 1; r <= meta.rowCount; r++) {
      const row = rowLetter(r);
      for (let c = 1; c < meta.seatsPerRow; c++) {
        const a = `${row}${c}`;
        const b = `${row}${c + 1}`;
        if (
          !blocked.has(a) &&
          !blocked.has(b) &&
          !after.has(a) &&
          !after.has(b) &&
          !newlyHeld.map((s) => s.toUpperCase()).includes(a) &&
          !newlyHeld.map((s) => s.toUpperCase()).includes(b)
        ) {
          // 检查选这对是否仍留孤座太重；给前几个相邻空位即可
          suggestions.push(`${a}+${b}`);
          if (suggestions.length >= 5) break;
        }
      }
      if (suggestions.length >= 5) break;
    }
  }

  return { orphan: orphans.length > 0, orphans, suggestions };
}

/** 该排空座是否全都是被夹住的单座（例外条件） */
function rowAlreadyAllScatteredSingles(cells: CellOcc[]): boolean {
  const empties: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === "empty") empties.push(i);
  }
  if (empties.length === 0) return true;
  // 若存在相邻空座（长度≥2 的连续空段），则不是「全是零散单座」
  for (let i = 0; i < empties.length - 1; i++) {
    if (empties[i + 1] === empties[i]! + 1) return false;
  }
  // 全部空座都是孤立的 → 例外允许
  return empties.every((i) => {
    const left = i === 0 ? "wall" : cells[i - 1]!;
    const right = i === cells.length - 1 ? "wall" : cells[i + 1]!;
    const leftSolid = left === "taken" || left === "blocked" || left === "wall";
    const rightSolid = right === "taken" || right === "blocked" || right === "wall";
    return leftSolid && rightSolid;
  });
}

export function isStopSale(
  startsAt: Date,
  now: Date,
  stopSaleMinutesBefore: number,
): boolean {
  const ms = stopSaleMinutesBefore * 60 * 1000;
  return startsAt.getTime() - now.getTime() <= ms;
}

export function pickSeatsRespectingRules(
  seats: Array<{ label: string; status: SeatStatusLike; kind?: SeatKind }>,
  meta: HallSeatMeta,
  count: number,
): string[] | null {
  const available = new Set(
    seats.filter((s) => s.status === "available").map((s) => s.label.toUpperCase()),
  );
  const pairs = normalizeCouplePairs(meta.couplePairs);

  // 优先找相邻非情侣空座
  for (let r = 1; r <= meta.rowCount; r++) {
    const row = rowLetter(r);
    for (let c = 1; c <= meta.seatsPerRow - count + 1; c++) {
      const group: string[] = [];
      let ok = true;
      for (let k = 0; k < count; k++) {
        const label = `${row}${c + k}`;
        if (!available.has(label)) {
          ok = false;
          break;
        }
        // 不拆情侣：若命中情侣座，必须整对在 group 内
        group.push(label);
      }
      if (!ok) continue;
      const coupleCheck = validateCoupleSeats(group, pairs);
      if (!coupleCheck.ok) continue;
      const occupied = new Set(
        seats.filter((s) => s.status === "sold" || s.status === "held").map((s) => s.label),
      );
      const orphan = wouldLeaveOrphanSeats(meta, occupied, group);
      if (orphan.orphan) continue;
      return group;
    }
  }

  // 尝试一整对情侣座（count=2）
  if (count === 2) {
    for (const pair of pairs) {
      if (available.has(pair[0]!) && available.has(pair[1]!)) {
        const occupied = new Set(
          seats.filter((s) => s.status === "sold" || s.status === "held").map((s) => s.label),
        );
        const orphan = wouldLeaveOrphanSeats(meta, occupied, pair);
        if (!orphan.orphan) return pair;
      }
    }
  }

  return null;
}

