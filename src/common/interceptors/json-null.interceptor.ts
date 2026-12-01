import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { type Observable, map } from 'rxjs';

/**
 * Endpoint "atau null" (mis. GET /courier/jobs/current): Express mengirim body KOSONG untuk hasil
 * null/undefined, sehingga klien yang mem-parse JSON gagal. Interceptor ini mengirim JSON `null`.
 */
@Injectable()
export class JsonNullInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    return next.handle().pipe(
      map((body: unknown) => {
        if (body !== null && body !== undefined) return body;
        context.switchToHttp().getResponse<Response>().type('application/json');
        return 'null';
      }),
    );
  }
}
