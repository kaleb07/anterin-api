import { DAY_MS, wibParts } from '@/common/utils/wib';

/** Jam operasional area (A11b): beberapa baris hari + jam buka–tutup (menit sejak 00:00 WIB). */
export interface AreaHoursRow {
  days: number[];
  openMinute: number;
  closeMinute: number;
}

/** Tanpa baris = buka 24 jam. */
export function isAreaOpen(rows: readonly AreaHoursRow[], at: Date): boolean {
  if (!rows.length) return true;
  const { isoDay, minute } = wibParts(at);
  return rows.some(
    (r) => r.days.includes(isoDay) && minute >= r.openMinute && minute < r.closeMinute,
  );
}

/** Waktu buka berikutnya (maks 7 hari ke depan), atau null bila tidak ada jadwal sama sekali. */
export function nextAreaOpening(rows: readonly AreaHoursRow[], at: Date): Date | null {
  if (!rows.length || isAreaOpen(rows, at)) return null;
  const { midnightMs, minute: nowMinute, isoDay } = wibParts(at);
  for (let d = 0; d <= 7; d++) {
    const day = ((isoDay - 1 + d) % 7) + 1;
    const opens = rows
      .filter((r) => r.days.includes(day))
      .map((r) => r.openMinute)
      .filter((m) => d > 0 || m > nowMinute)
      .sort((a, b) => a - b);
    if (opens.length) return new Date(midnightMs + d * DAY_MS + opens[0] * 60_000);
  }
  return null;
}

/** Jadwal hari ini untuk tampilan ("08.00–21.00"). */
export function hoursToday(
  rows: readonly AreaHoursRow[],
  at: Date,
): { open: string; close: string }[] | null {
  if (!rows.length) return null;
  const { isoDay } = wibParts(at);
  return rows
    .filter((r) => r.days.includes(isoDay))
    .sort((a, b) => a.openMinute - b.openMinute)
    .map((r) => ({ open: hhmm(r.openMinute), close: hhmm(r.closeMinute) }));
}

export function hhmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

export function parseHhmm(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  return value === '24:00' ? 1440 : null;
}
