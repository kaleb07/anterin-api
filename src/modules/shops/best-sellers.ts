/** "Pilihan terlaris" (01) — aturan urut & cadangan, fungsi murni (tanpa I/O). */

/** Jendela hitung "X terjual": pesanan DELIVERED dalam N hari terakhir. */
export const BEST_SELLER_WINDOW_DAYS = 30;

export interface BestSellerCandidate {
  id: string;
  /** Menu: Σ qty terjual; warung: jumlah pesanan selesai. 0 = kandidat cadangan. */
  soldCount: number;
  /** Rata-rata rating warung (tanpa pembulatan); null = belum ada ulasan. */
  ratingAverage: number | null;
  /** Jarak garis lurus ke pelanggan (meter). */
  distanceM: number;
  /** Hanya menu: cadangan mendahulukan menu "Rekomendasi" warung. */
  isRecommended?: boolean;
}

/** Rating tertinggi dulu, warung tanpa rating di akhir. */
function byRating(a: BestSellerCandidate, b: BestSellerCandidate): number {
  if (a.ratingAverage === b.ratingAverage) return 0;
  if (a.ratingAverage === null) return 1;
  if (b.ratingAverage === null) return -1;
  return b.ratingAverage - a.ratingAverage;
}

const byRatingThenDistance = (a: BestSellerCandidate, b: BestSellerCandidate) =>
  byRating(a, b) || a.distanceM - b.distanceM;

/**
 * Urutkan kandidat menjadi maksimal `limit` hasil:
 * 1. yang terjual (soldCount > 0): terjual terbanyak → rating warung → jarak;
 * 2. bila kurang dari `limit`, diisi cadangan (soldCount 0) agar bagian ini tidak kosong pada data
 *    baru: menu rekomendasi dulu → rating warung → jarak.
 * Id yang sama hanya muncul sekali (yang terjual menang).
 */
export function rankBestSellers<T extends BestSellerCandidate>(
  candidates: readonly T[],
  limit: number,
): T[] {
  const sold = candidates
    .filter((c) => c.soldCount > 0)
    .sort((a, b) => b.soldCount - a.soldCount || byRatingThenDistance(a, b));
  const fallback = candidates
    .filter((c) => c.soldCount <= 0)
    .sort(
      (a, b) => Number(!!b.isRecommended) - Number(!!a.isRecommended) || byRatingThenDistance(a, b),
    );
  const seen = new Set<string>();
  const out: T[] = [];
  for (const c of [...sold, ...fallback]) {
    if (out.length >= limit) break;
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out;
}

/** Rata-rata rating presisi penuh untuk pengurutan (respons tetap memakai pembulatan 1 desimal). */
export const ratingAverage = (sum: number, count: number): number | null =>
  count > 0 ? sum / count : null;
