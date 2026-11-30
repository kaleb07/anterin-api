import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { AuthedRequest } from '@/common/decorators';
import { PartnerAccessService } from './partner-access.service';

/**
 * `@UseGuards(PartnerActiveGuard)` pada endpoint operasional mitra → `403 PARTNER_NOT_APPROVED`
 * selama pendaftaran belum `ACTIVE`. Berjalan setelah guard global (JWT + peran), jadi `req.user`
 * sudah terisi; pelanggan/admin selalu lolos.
 */
@Injectable()
export class PartnerActiveGuard implements CanActivate {
  constructor(private readonly access: PartnerAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest<AuthedRequest>().user;
    if (user) await this.access.assertActive(user);
    return true;
  }
}
