import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

/** HMAC-SHA256 hex. Dipakai untuk hash OTP, refresh token, nomor rekening, email (lookup). */
export function hmacSha256(secret: string | Buffer, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Perbandingan constant-time untuk string hex/ascii sepanjang sama. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Token acak URL-safe (default 32 byte = 256 bit). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Kode numerik acak kriptografis, mis. OTP 6 digit / PIN 4 digit (dengan nol di depan). */
export function randomNumericCode(length: number): string {
  return Array.from({ length }, () => randomInt(0, 10)).join('');
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** AES-256-GCM → base64(iv | authTag | ciphertext). `key` harus 32 byte. */
export function encryptAesGcm(key: Buffer, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64');
}

/** Kebalikan `encryptAesGcm`; melempar error bila data diubah (auth tag tidak cocok). */
export function decryptAesGcm(key: Buffer, payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ct = buf.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
