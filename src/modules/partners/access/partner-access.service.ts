import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { AuthUser } from '@/common/types/auth-user';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';

/**
 * Sejak alur "daftar = akun saja", merchant/kurir sudah bisa masuk sebelum pendaftarannya
 * disetujui admin. Fitur operasional (online, terima order, buka toko, tarik saldo) hanya untuk
 * `PartnerApplication.status = ACTIVE`. Peran lain (pelanggan, admin) tidak terpengaruh.
 */
@Injectable()
export class PartnerAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertActive(user: Pick<AuthUser, 'id' | 'role'>): Promise<void> {
    if (user.role !== 'MERCHANT' && user.role !== 'COURIER') return;
    const app = await this.prisma.partnerApplication.findUnique({
      where: { userId: user.id },
      select: { status: true },
    });
    if (app?.status === 'ACTIVE') return;
    throw new AppException(
      ErrorCode.PARTNER_NOT_APPROVED,
      'Fitur ini bisa dipakai setelah pendaftaranmu disetujui admin.',
      HttpStatus.FORBIDDEN,
      { applicationStatus: app?.status ?? null },
    );
  }
}
