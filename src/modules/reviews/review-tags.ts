/**
 * Tag ulasan per bintang. 4–5 = hal yang disukai; 1–3 = hal yang perlu diperbaiki (makin rendah
 * makin berat). Tag yang dikirim harus milik bintang yang dipilih (divalidasi di ReviewsService).
 * Salinan untuk FE: anterin/src/features/history/api.ts (SHOP_TAGS_BY_RATING, COURIER_TAGS_BY_RATING).
 */
export type Star = 1 | 2 | 3 | 4 | 5;

const SHOP_POSITIVE = ['Enak', 'Porsi pas', 'Kemasan rapi', 'Sesuai catatan', 'Harga sepadan'];
export const SHOP_TAGS_BY_RATING: Record<Star, readonly string[]> = {
  5: SHOP_POSITIVE,
  4: SHOP_POSITIVE,
  3: ['Rasa biasa saja', 'Porsi kurang', 'Kurang hangat', 'Kemasan kurang rapi', 'Lama disiapkan'],
  2: ['Kurang enak', 'Porsi sedikit', 'Tidak sesuai catatan', 'Kemasan bocor', 'Harga kemahalan'],
  1: ['Tidak enak', 'Pesanan salah', 'Ada item kurang', 'Makanan basi', 'Kemasan rusak'],
};

const COURIER_POSITIVE = ['Ramah', 'Cepat', 'Hati-hati', 'Tepat titik antar'];
export const COURIER_TAGS_BY_RATING: Record<Star, readonly string[]> = {
  5: COURIER_POSITIVE,
  4: COURIER_POSITIVE,
  3: ['Agak lama', 'Kurang komunikatif', 'Kurang teliti titik antar', 'Kurang hati-hati'],
  2: ['Terlambat', 'Kurang ramah', 'Salah titik antar', 'Pesanan/barang kurang terjaga'],
  1: ['Sangat terlambat', 'Tidak sopan', 'Tidak sampai titik antar', 'Pesanan/barang rusak'],
};

const unique = (byRating: Record<Star, readonly string[]>) => [
  ...new Set(([5, 4, 3, 2, 1] as const).flatMap((s) => byRating[s])),
];

/** Semua tag baku (urut 5 → 1, tanpa duplikat) – untuk validasi DTO & ringkasan. */
export const SHOP_REVIEW_TAGS = unique(SHOP_TAGS_BY_RATING);
export const COURIER_REVIEW_TAGS = unique(COURIER_TAGS_BY_RATING);

/** Tag yang tidak cocok dengan bintang yang dipilih (kosong = valid). */
export function invalidTags(
  byRating: Record<Star, readonly string[]>,
  rating: number,
  tags: readonly string[],
): string[] {
  const allowed = byRating[rating as Star] ?? [];
  return tags.filter((t) => !allowed.includes(t));
}
