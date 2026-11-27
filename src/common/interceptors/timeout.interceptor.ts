import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  RequestTimeoutException,
} from '@nestjs/common';
import { type Observable, TimeoutError, catchError, throwError, timeout } from 'rxjs';

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/** Batas waktu respons HTTP agar request macet tidak menahan koneksi tanpa batas. */
@Injectable()
export class TimeoutInterceptor implements NestInterceptor {
  constructor(private readonly ms = DEFAULT_REQUEST_TIMEOUT_MS) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    return next.handle().pipe(
      timeout(this.ms),
      catchError((err: unknown) =>
        throwError(() => (err instanceof TimeoutError ? new RequestTimeoutException() : err)),
      ),
    );
  }
}
