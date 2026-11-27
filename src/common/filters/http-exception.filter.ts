import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { defaultErrorFor } from '@/common/constants/error-codes';
import { AppException, type ErrorBody } from '@/common/exceptions/app.exception';
import { isPrismaKnownError, mapPrismaError } from './prisma-error.mapper';

export interface ErrorResponse {
  status: number;
  body: ErrorBody;
}

/** Error dari middleware express/body-parser (http-errors) yang aman diekspos. */
function httpErrorStatus(e: unknown): number | null {
  if (typeof e !== 'object' || e === null) return null;
  const { status, statusCode, expose } = e as {
    status?: unknown;
    statusCode?: unknown;
    expose?: unknown;
  };
  const s =
    typeof status === 'number' ? status : typeof statusCode === 'number' ? statusCode : null;
  return s !== null && s >= 400 && s < 500 && expose === true ? s : null;
}

/**
 * Ubah exception apa pun menjadi `{ code, message, details }`.
 * - AppException → kode & pesan miliknya.
 * - HttpException lain (bawaan Nest, Throttler, dll.) → kode & pesan default per status
 *   (pesan bawaan berbahasa Inggris / internal tidak diteruskan).
 * - Error Prisma yang dikenal → 404/409.
 * - Selain itu → 500 tanpa detail.
 */
export function toErrorResponse(exception: unknown): ErrorResponse {
  if (exception instanceof AppException) {
    return {
      status: exception.getStatus(),
      body: {
        code: exception.code,
        message: exception.message,
        details: exception.details ?? null,
      },
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    return { status, body: { ...defaultErrorFor(status), details: null } };
  }
  if (isPrismaKnownError(exception)) {
    const mapped = mapPrismaError(exception);
    if (mapped) return mapped;
  }
  const status = httpErrorStatus(exception);
  if (status !== null) {
    return { status, body: { ...defaultErrorFor(status), details: null } };
  }
  return { status: 500, body: { ...defaultErrorFor(500), details: null } };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    @InjectPinoLogger(AllExceptionsFilter.name)
    private readonly logger: PinoLogger,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    // WebSocket punya filter sendiri (Fase 8); di sini hanya HTTP.
    if (host.getType() !== 'http') throw exception;

    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = toErrorResponse(exception);

    if (status >= 500) {
      if (exception instanceof AppException) {
        // 5xx yang disengaja (mis. dependency down): cukup kode, tanpa stack.
        this.logger.warn({ code: body.code, status }, body.message);
      } else {
        this.logger.error({ err: exception }, 'Unhandled exception');
      }
    }

    if (res.headersSent) return;
    res.status(status).json(body);
  }
}
