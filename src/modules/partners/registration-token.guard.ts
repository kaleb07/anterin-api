import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import type { AuthedRequest } from '@/common/decorators';
import { AppException } from '@/common/exceptions/app.exception';
import { UsersService } from '@/modules/users/users.service';
import { REGISTRATION_HEADER, RegistrationTokenService } from './registration-token.service';

/**
 * Untuk endpoint `/partners/registrations/current/*`: identitas dari header
 * `X-Registration-Token` (bukan JWT). Hanya akun mitra UNVERIFIED (draft) yang lolos.
 */
@Injectable()
export class RegistrationTokenGuard implements CanActivate {
  constructor(
    private readonly tokens: RegistrationTokenService,
    private readonly users: UsersService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const token = req.headers[REGISTRATION_HEADER];
    const userId =
      typeof token === 'string' && token.length >= 20 ? await this.tokens.resolve(token) : null;
    const user = userId ? await this.users.findById(userId) : null;
    if (
      !user ||
      user.status !== 'UNVERIFIED' ||
      (user.role !== 'MERCHANT' && user.role !== 'COURIER')
    ) {
      throw new AppException(
        ErrorCode.REGISTRATION_TOKEN_INVALID,
        'Sesi pendaftaran berakhir. Silakan masuk atau daftar ulang.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    req.user = { id: user.id, role: user.role, sessionId: 'registration' };
    return true;
  }
}
