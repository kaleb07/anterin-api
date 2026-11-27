import { randomBytes } from 'node:crypto';

/**
 * ID bergaya cuid (25 karakter, diawali "c", huruf kecil + angka, kira-kira terurut waktu).
 * Untuk insert lewat raw SQL (mis. tabel dengan kolom PostGIS) yang tidak melewati
 * `@default(cuid())` Prisma. Cocok dengan ParseCuidPipe.
 */
export function newId(): string {
  const time = Date.now().toString(36).padStart(9, '0');
  let rand = '';
  while (rand.length < 15) rand += BigInt(`0x${randomBytes(8).toString('hex')}`).toString(36);
  return `c${time}${rand.slice(0, 15)}`;
}
