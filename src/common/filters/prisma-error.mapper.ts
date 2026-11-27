import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import type { ErrorBody } from '@/common/exceptions/app.exception';

interface PrismaKnownError {
  name: 'PrismaClientKnownRequestError';
  code: string;
  meta?: Record<string, unknown>;
}

/** Duck-typing agar tidak terikat ke path client hasil generate. */
export function isPrismaKnownError(e: unknown): e is PrismaKnownError {
  return (
    typeof e === 'object' &&
    e !== null &&
    (e as { name?: unknown }).name === 'PrismaClientKnownRequestError' &&
    typeof (e as { code?: unknown }).code === 'string'
  );
}

/**
 * Peta error Prisma yang "wajar" ke respons 4xx. Error lain → null (diperlakukan 500).
 * Detail SQL / nama constraint tidak pernah dikirim ke klien.
 */
export function mapPrismaError(e: PrismaKnownError): { status: number; body: ErrorBody } | null {
  switch (e.code) {
    case 'P2002': // unique constraint
      return {
        status: HttpStatus.CONFLICT,
        body: { code: ErrorCode.CONFLICT, message: 'Data sudah ada.', details: null },
      };
    case 'P2003': // foreign key
    case 'P2014': // relasi wajib
      return {
        status: HttpStatus.CONFLICT,
        body: {
          code: ErrorCode.CONFLICT,
          message: 'Data masih terkait dengan data lain.',
          details: null,
        },
      };
    case 'P2025': // record not found
      return {
        status: HttpStatus.NOT_FOUND,
        body: { code: ErrorCode.NOT_FOUND, message: 'Data tidak ditemukan.', details: null },
      };
    case 'P2034': // write conflict / deadlock / serialization failure
      return {
        status: HttpStatus.CONFLICT,
        body: {
          code: ErrorCode.CONFLICT,
          message: 'Terjadi konflik data, coba lagi.',
          details: null,
        },
      };
    default:
      return null;
  }
}
