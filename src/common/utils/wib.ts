/** Waktu Indonesia Barat (UTC+7, tanpa DST). Semua aturan jam/hari bisnis memakai WIB. */
export const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export interface WibParts {
  /** ISO: 1 = Senin … 7 = Minggu. */
  isoDay: number;
  /** Menit sejak 00:00 WIB. */
  minute: number;
  /** 00:00 WIB hari itu, dalam epoch ms (UTC). */
  midnightMs: number;
  /** "YYYY-MM-DD" menurut WIB. */
  date: string;
}

export function wibParts(at: Date): WibParts {
  const t = new Date(at.getTime() + WIB_OFFSET_MS);
  const midnightWib = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
  return {
    isoDay: ((t.getUTCDay() + 6) % 7) + 1,
    minute: t.getUTCHours() * 60 + t.getUTCMinutes(),
    midnightMs: midnightWib - WIB_OFFSET_MS,
    date: t.toISOString().slice(0, 10),
  };
}

/** "2026-11-27" (tanggal WIB) → Date 00:00 WIB. */
export function wibDateStart(date: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Tanggal tidak valid: ${date}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - WIB_OFFSET_MS);
}

/** Date → "YYYY-MM-DD" menurut WIB. */
export function toWibDate(at: Date): string {
  return wibParts(at).date;
}
