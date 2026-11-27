/**
 * Normalisasi nomor Indonesia ke E.164 (+62…). Menerima `0812…`, `62812…`, `+62 812-…`, `812…`.
 * Mengembalikan null bila bukan nomor Indonesia yang masuk akal.
 */
export function normalizeIndonesianPhone(input: string): string | null {
  const digits = input.replace(/[\s().-]/g, '');
  if (!/^\+?\d+$/.test(digits)) return null;
  let national: string;
  if (digits.startsWith('+62')) national = digits.slice(3);
  else if (digits.startsWith('62')) national = digits.slice(2);
  else if (digits.startsWith('0')) national = digits.slice(1);
  else national = digits;
  if (national.startsWith('0')) return null;
  // 8–13 digit nasional (HP 8xx… atau telepon rumah dengan kode area, mis. 22 420 1234).
  if (!/^\d{8,13}$/.test(national)) return null;
  return `+62${national}`;
}

/** Nomor HP (seluler) Indonesia: +628… */
export function isIndonesianMobile(e164: string): boolean {
  return /^\+628\d{7,11}$/.test(e164);
}
