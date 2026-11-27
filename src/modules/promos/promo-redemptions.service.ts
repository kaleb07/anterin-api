import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { DAY_MS, wibParts } from '@/common/utils/wib';
import type { Prisma } from '@/infrastructure/prisma/generated/client';

type Tx = Prisma.TransactionClient;

export interface RedeemInput {
  promoId: string;
  userId: string;
  orderId: string;
  discount: number;
  at: Date;
}

/**
 * Pemakaian promo saat checkout (Fase 6). Kuota dijaga dengan UPDATE bersyarat (aman dari
 * race); batas per pelanggan dicek ulang di dalam transaksi — pemanggil WAJIB sudah mengunci
 * baris user (`UsersService.lockForUpdate`) agar checkout paralel pelanggan yang sama berurutan.
 */
@Injectable()
export class PromoRedemptionsService {
  async redeem(tx: Tx, input: RedeemInput): Promise<void> {
    const updated = await tx.$executeRaw`
      UPDATE promos SET used_count = used_count + 1
      WHERE id = ${input.promoId} AND status = 'ACTIVE'
        AND starts_at <= ${input.at} AND ends_at > ${input.at}
        AND (quota_total IS NULL OR used_count < quota_total)`;
    if (updated !== 1) throw notApplicable('QUOTA_EXHAUSTED', 'Kuota promo sudah habis.');

    const promo = await tx.promo.findUniqueOrThrow({
      where: { id: input.promoId },
      select: { customerLimit: true },
    });
    if (promo.customerLimit !== 'UNLIMITED') {
      const since =
        promo.customerLimit === 'ONCE_PER_DAY'
          ? new Date(wibParts(input.at).midnightMs)
          : undefined;
      const used = await tx.promoRedemption.count({
        where: {
          promoId: input.promoId,
          userId: input.userId,
          ...(since && { createdAt: { gte: since, lt: new Date(since.getTime() + DAY_MS) } }),
        },
      });
      if (used > 0) {
        throw notApplicable(
          'CUSTOMER_LIMIT',
          promo.customerLimit === 'ONCE_PER_DAY'
            ? 'Promo ini sudah kamu pakai hari ini.'
            : 'Promo ini sudah pernah kamu pakai.',
        );
      }
    }
    await tx.promoRedemption.create({
      data: {
        promoId: input.promoId,
        userId: input.userId,
        orderId: input.orderId,
        discount: input.discount,
        createdAt: input.at,
      },
    });
  }

  /** Pesanan batal/ditolak: kuota & jatah pelanggan dikembalikan. */
  async release(tx: Tx, orderId: string): Promise<void> {
    const rows = await tx.promoRedemption.findMany({
      where: { orderId },
      select: { id: true, promoId: true },
    });
    for (const r of rows) {
      await tx.$executeRaw`UPDATE promos SET used_count = GREATEST(used_count - 1, 0) WHERE id = ${r.promoId}`;
    }
    if (rows.length) await tx.promoRedemption.deleteMany({ where: { orderId } });
  }
}

function notApplicable(reason: string, message: string): AppException {
  return new AppException(ErrorCode.PROMO_NOT_APPLICABLE, message, HttpStatus.CONFLICT, { reason });
}
