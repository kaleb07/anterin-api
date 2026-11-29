import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { appConfig, type AppConfig } from '@/config/app.config';

/**
 * Untuk endpoint yang memakai cookie refresh (`/auth/refresh`, `/auth/logout`). Dengan
 * `REFRESH_COOKIE_SAMESITE=none` browser mengirim cookie juga dari situs lain, dan CORS hanya
 * mencegah situs lain MEMBACA respons — request-nya tetap diproses. Guard ini menolak request
 * browser dari origin di luar `CORS_ORIGINS` (CSRF). Request tanpa header Origin (aplikasi mobile,
 * server-to-server, curl) tetap diizinkan karena tidak membawa cookie browser dari situs lain.
 */
@Injectable()
export class TrustedOriginGuard implements CanActivate {
  constructor(@Inject(appConfig.KEY) private readonly cfg: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const origin = context.switchToHttp().getRequest<Request>().headers.origin;
    if (!origin || this.cfg.corsOrigins.includes(origin)) return true;
    throw new AppException(
      ErrorCode.FORBIDDEN,
      'Permintaan dari asal ini tidak diizinkan.',
      HttpStatus.FORBIDDEN,
    );
  }
}
