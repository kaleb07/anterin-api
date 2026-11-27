import { HttpException, HttpStatus } from '@nestjs/common';

export interface ErrorBody {
  code: string;
  message: string;
  details: unknown;
}

/**
 * Exception domain dengan kode stabil untuk FE.
 * Contoh: `throw new AppException('EMAIL_UNVERIFIED', 'Email belum diverifikasi.', HttpStatus.FORBIDDEN)`.
 * `details` HARUS aman ditampilkan (tidak berisi data internal / secret).
 */
export class AppException extends HttpException {
  constructor(
    public readonly code: string,
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    public readonly details: unknown = null,
  ) {
    super({ code, message, details } satisfies ErrorBody, status);
  }
}
