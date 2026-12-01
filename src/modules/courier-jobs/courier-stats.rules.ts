import { DAY_MS, wibParts } from '@/common/utils/wib';

/**
 * Aturan statistik kurir (K01/K03) — murni, tanpa I/O. Semua batas hari & minggu memakai WIB.
 */

export interface Range {
  from: Date;
  /** Eksklusif. */
  to: Date;
}

/** Hari ini WIB: 00:00 WIB s/d 00:00 WIB besok. */
export function wibDayRange(now: Date): Range {
  const start = wibParts(now).midnightMs;
  return { from: new Date(start), to: new Date(start + DAY_MS) };
}

/** Minggu ini WIB: Senin 00:00 s/d Senin berikutnya 00:00; label tanggal Senin & Minggu. */
export function wibWeekRange(now: Date): Range & { fromDate: string; toDate: string } {
  const p = wibParts(now);
  const start = p.midnightMs - (p.isoDay - 1) * DAY_MS;
  const end = start + 7 * DAY_MS;
  return {
    from: new Date(start),
    to: new Date(end),
    fromDate: wibParts(new Date(start)).date,
    toDate: wibParts(new Date(end - DAY_MS)).date,
  };
}

export interface SessionSpan {
  startedAt: Date;
  /** null = masih online → dihitung sampai `now`. */
  endedAt: Date | null;
}

/**
 * Menit online di dalam rentang: jumlah irisan setiap sesi dengan [from, min(to, now)),
 * sesi terbuka dibatasi `now`. Dibulatkan ke bawah (menit penuh).
 */
export function onlineMinutes(sessions: SessionSpan[], range: Range, now: Date): number {
  const cap = Math.min(range.to.getTime(), now.getTime());
  let ms = 0;
  for (const s of sessions) {
    const start = Math.max(s.startedAt.getTime(), range.from.getTime());
    const end = Math.min((s.endedAt ?? now).getTime(), cap);
    if (end > start) ms += end - start;
  }
  return Math.floor(ms / 60_000);
}

/** % tawaran yang diterima dari tawaran yang dijawab/kedaluwarsa; null bila belum ada tawaran. */
export function acceptanceRate(accepted: number, total: number): number | null {
  return total > 0 ? Math.round((accepted / total) * 100) : null;
}

/** Rata-rata rating 1 desimal; null bila belum ada rating. */
export function ratingAverage(sum: number, count: number): number | null {
  return count > 0 ? Math.round((sum / count) * 10) / 10 : null;
}
