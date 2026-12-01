import { DAY_MS, wibDateStart } from './wib';

/**
 * Rentang `createdAt` dari tanggal WIB "YYYY-MM-DD" (keduanya inklusif): `from` 00:00 WIB s.d.
 * sebelum 00:00 WIB hari setelah `to`. undefined bila keduanya kosong.
 */
export function wibCreatedRange(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined;
  return {
    ...(from && { gte: wibDateStart(from) }),
    ...(to && { lt: new Date(wibDateStart(to).getTime() + DAY_MS) }),
  };
}

/** Maks nilai kolom INTEGER PostgreSQL. */
const INT_MAX = 2_147_483_647;

/**
 * Kata kunci berupa nominal rupiah → angka ("100123", "100.123", "Rp 100.123"); null bila bukan
 * angka atau di luar rentang INTEGER (dipakai untuk pencocokan nominal persis).
 */
export function rupiahQuery(q: string): number | null {
  const digits = q
    .trim()
    .replace(/^rp\.?\s*/i, '')
    .replace(/[.,\s]/g, '');
  if (!/^\d{1,10}$/.test(digits)) return null;
  const n = Number(digits);
  return n <= INT_MAX ? n : null;
}

/** "081234…" → "+6281234…" agar pencarian nomor HP lokal cocok dengan format E.164 tersimpan. */
export function phoneQuery(q: string): string | null {
  const digits = q.replace(/[\s-]/g, '');
  if (/^0\d{4,}$/.test(digits)) return `+62${digits.slice(1)}`;
  if (/^\+?62\d{4,}$/.test(digits)) return digits.startsWith('+') ? digits : `+${digits}`;
  return null;
}
