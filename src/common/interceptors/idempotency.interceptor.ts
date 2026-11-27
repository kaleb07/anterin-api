import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Redis } from 'ioredis';
import { type Observable, catchError, from, mergeMap, of, tap, throwError } from 'rxjs';
import { ErrorCode } from '@/common/constants/error-codes';
import type { AuthedRequest } from '@/common/decorators';
import { AppException } from '@/common/exceptions/app.exception';
import { sha256 } from '@/common/utils/crypto';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const KEY_FORMAT = /^[A-Za-z0-9_-]{8,100}$/;
const PROCESSING_TTL_SEC = 60;
const RESULT_TTL_SEC = 24 * 60 * 60;

interface Stored {
  state: 'processing' | 'done';
  fingerprint: string;
  status?: number;
  body?: unknown;
}

/**
 * Idempotency untuk operasi uang (task.md: "idempotency untuk operasi uang").
 * - Header `Idempotency-Key` wajib (8–100 karakter, mis. UUID dari FE per tombol "Ajukan").
 * - Request ulang dengan key & isi sama → respons tersimpan dikembalikan (tanpa efek ganda).
 * - Key sama dengan isi berbeda, atau masih diproses → 409 IDEMPOTENCY_CONFLICT.
 * - Disimpan per user 24 jam; error tidak disimpan (boleh dicoba ulang).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const key = req.headers[IDEMPOTENCY_HEADER];
    if (typeof key !== 'string' || !KEY_FORMAT.test(key)) {
      return throwError(
        () =>
          new AppException(
            ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
            'Header Idempotency-Key wajib diisi (8–100 karakter).',
            HttpStatus.BAD_REQUEST,
          ),
      );
    }
    const routePath = (req.route as { path?: string } | undefined)?.path ?? req.path;
    const body: unknown = req.body ?? null;
    const redisKey = `idem:${req.user?.id ?? 'anon'}:${req.method}:${routePath}:${key}`;
    const fingerprint = sha256(JSON.stringify({ params: req.params, body }));

    return from(this.claim(redisKey, fingerprint)).pipe(
      mergeMap((stored) => {
        if (stored) {
          if (stored.fingerprint !== fingerprint || stored.state === 'processing') {
            throw new AppException(
              ErrorCode.IDEMPOTENCY_CONFLICT,
              stored.state === 'processing'
                ? 'Permintaan yang sama sedang diproses.'
                : 'Idempotency-Key sudah dipakai untuk permintaan lain.',
              HttpStatus.CONFLICT,
            );
          }
          res.status(stored.status ?? HttpStatus.OK);
          res.setHeader('Idempotent-Replayed', 'true');
          return of(stored.body);
        }
        return next.handle().pipe(
          tap((body: unknown) => {
            const done: Stored = { state: 'done', fingerprint, status: res.statusCode, body };
            void this.redis.set(redisKey, JSON.stringify(done), 'EX', RESULT_TTL_SEC);
          }),
          catchError((err: unknown) => {
            void this.redis.del(redisKey);
            return throwError(() => err);
          }),
        );
      }),
    );
  }

  /** null = key baru (sudah ditandai processing); selain itu data tersimpan. */
  private async claim(redisKey: string, fingerprint: string): Promise<Stored | null> {
    const processing: Stored = { state: 'processing', fingerprint };
    const ok = await this.redis.set(
      redisKey,
      JSON.stringify(processing),
      'EX',
      PROCESSING_TTL_SEC,
      'NX',
    );
    if (ok === 'OK') return null;
    const raw = await this.redis.get(redisKey);
    return raw ? (JSON.parse(raw) as Stored) : null;
  }
}
