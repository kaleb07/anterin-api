import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { normalizeIndonesianPhone } from '@/common/utils/phone';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).+$/;
export const PASSWORD_MESSAGE = 'Kata sandi minimal 8 karakter, kombinasi huruf dan angka.';

/** Aturan sandi: ≥8, huruf + angka, maks 128 (batas atas mencegah DoS hashing). */
export function IsAppPassword(description = 'Minimal 8 karakter, kombinasi huruf dan angka.') {
  return applyDecorators(
    ApiProperty({
      minLength: PASSWORD_MIN,
      maxLength: PASSWORD_MAX,
      description,
      format: 'password',
    }),
    IsString(),
    MinLength(PASSWORD_MIN, { message: PASSWORD_MESSAGE }),
    MaxLength(PASSWORD_MAX, { message: `Kata sandi maksimal ${PASSWORD_MAX} karakter.` }),
    Matches(PASSWORD_RULE, { message: PASSWORD_MESSAGE }),
  );
}

/** Email dinormalisasi (trim + lowercase). */
export function IsAppEmail() {
  return applyDecorators(
    ApiProperty({ example: 'sinta@contoh.id', maxLength: 254 }),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim().toLowerCase() : value,
    ),
    IsEmail({}, { message: 'Format email tidak valid.' }),
    MaxLength(254),
  );
}

/**
 * Nomor telepon Indonesia → E.164 (+62…). `mobileOnly` untuk nomor HP/WhatsApp akun.
 * Input tidak valid dibiarkan apa adanya agar ditolak oleh `Matches`.
 */
export function IsIndonesianPhone(opts: { mobileOnly?: boolean } = {}) {
  const pattern = opts.mobileOnly ? /^\+628\d{7,11}$/ : /^\+62\d{8,13}$/;
  return applyDecorators(
    ApiProperty({ example: '081234567890', description: 'Dinormalisasi ke format +62…' }),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? (normalizeIndonesianPhone(value) ?? value) : value,
    ),
    IsString(),
    Matches(pattern, {
      message: opts.mobileOnly ? 'Nomor HP tidak valid.' : 'Nomor telepon tidak valid.',
    }),
  );
}

/** String teks bebas: trim + panjang min/maks. */
export function IsTrimmedString(min: number, max: number) {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() : value,
    ),
    IsString({ message: 'Harus berupa teks.' }),
    MinLength(min, { message: min <= 1 ? 'Wajib diisi.' : `Minimal ${min} karakter.` }),
    MaxLength(max, { message: `Maksimal ${max} karakter.` }),
  );
}
