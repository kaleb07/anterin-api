import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '@/common/constants/error-codes';
import { type AuthedRequest, IS_PUBLIC_KEY } from '@/common/decorators';
import { AppException } from '@/common/exceptions/app.exception';
import { ACCESS_TOKEN_VERIFIER, type AccessTokenVerifier } from './access-token-verifier';

/** Global: semua endpoint wajib Bearer token kecuali yang ditandai `@Public()`. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(ACCESS_TOKEN_VERIFIER) private readonly verifier: AccessTokenVerifier,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true; // WebSocket memakai ws-jwt.guard (Fase 8)
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const user = scheme === 'Bearer' && token ? await this.verifier.verify(token) : null;

    // Endpoint publik: identitas opsional (mis. katalog menampilkan isFavorite bila login).
    if (isPublic) {
      if (user) req.user = user;
      return true;
    }
    if (!user) {
      throw new AppException(
        ErrorCode.TOKEN_INVALID,
        'Sesi berakhir, silakan masuk kembali.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    req.user = user;
    return true;
  }
}
