import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { CANCELLED_STATUSES } from '@/modules/orders/order-state-machine';
import { PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import type { CourierStatsResponse } from './dto/courier-jobs.dto';
import {
  type Range,
  acceptanceRate,
  onlineMinutes,
  ratingAverage,
  wibDayRange,
  wibWeekRange,
} from './courier-stats.rules';

/** Rentang tingkat penerimaan tawaran. */
export const ACCEPTANCE_WINDOW_MS = 30 * 86_400_000;

/**
 * Statistik kurir (K01 beranda, K03 pendapatan). Pendapatan = Σ `courierEarning` pekerjaan yang
 * selesai (DELIVERED — termasuk "Selesaikan order" admin) di hari/minggu WIB, makanan + kiriman.
 * Kurir baru → semua nol / null.
 */
@Injectable()
export class CourierStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async stats(courierId: string, now: Date = new Date()): Promise<CourierStatsResponse> {
    const day = wibDayRange(now);
    const week = wibWeekRange(now);
    const [today, thisWeek, sessions, app, offers, cancellations] = await Promise.all([
      this.earnings(courierId, day),
      this.earnings(courierId, week),
      this.prisma.courierOnlineSession.findMany({
        where: {
          courierId,
          startedAt: { lt: day.to },
          OR: [{ endedAt: null }, { endedAt: { gt: day.from } }],
        },
        select: { startedAt: true, endedAt: true },
      }),
      this.prisma.partnerApplication.findFirst({
        where: { userId: courierId, type: 'COURIER' },
        select: { ratingSum: true, ratingCount: true },
      }),
      this.offers(courierId, now),
      this.cancellations(courierId, day),
    ]);
    return {
      today: { ...today, onlineMinutes: onlineMinutes(sessions, day, now) },
      week: { from: week.fromDate, to: week.toDate, ...thisWeek },
      rating: {
        average: ratingAverage(app?.ratingSum ?? 0, app?.ratingCount ?? 0),
        count: app?.ratingCount ?? 0,
      },
      acceptanceRate: acceptanceRate(offers.accepted, offers.total),
      cancellationsToday: cancellations,
    };
  }

  private async earnings(
    courierId: string,
    r: Range,
  ): Promise<{ earnings: number; trips: number }> {
    const where = {
      courierId,
      status: 'DELIVERED' as const,
      deliveredAt: { gte: r.from, lt: r.to },
    };
    const [food, parcel] = await Promise.all([
      this.prisma.order.aggregate({ where, _sum: { courierEarning: true }, _count: true }),
      this.prisma.parcel.aggregate({ where, _sum: { courierEarning: true }, _count: true }),
    ]);
    return {
      earnings: (food._sum.courierEarning ?? 0) + (parcel._sum.courierEarning ?? 0),
      trips: food._count + parcel._count,
    };
  }

  /**
   * Tawaran 30 hari terakhir yang DIJAWAB (terima/tolak). Dispatch rebutan menyiarkan order ke
   * banyak kurir sekaligus, jadi tawaran yang dibiarkan habis / keburu diambil kurir lain tidak
   * dihitung sebagai penolakan.
   */
  private async offers(courierId: string, now: Date): Promise<{ accepted: number; total: number }> {
    const groups = await this.prisma.dispatchOffer.groupBy({
      by: ['status'],
      where: {
        courierId,
        status: { in: ['ACCEPTED', 'DECLINED'] },
        offeredAt: { gte: new Date(now.getTime() - ACCEPTANCE_WINDOW_MS) },
      },
      _count: true,
    });
    return {
      accepted: groups.find((g) => g.status === 'ACCEPTED')?._count ?? 0,
      total: groups.reduce((s, g) => s + g._count, 0),
    };
  }

  /** Pekerjaan yang ditugaskan ke kurir ini lalu dibatalkan hari ini (pihak mana pun). */
  private async cancellations(courierId: string, r: Range): Promise<number> {
    const cancelledAt = { gte: r.from, lt: r.to };
    const [food, parcel] = await Promise.all([
      this.prisma.order.count({
        where: { courierId, status: { in: [...CANCELLED_STATUSES] }, cancelledAt },
      }),
      this.prisma.parcel.count({
        where: { courierId, status: { in: [...PARCEL_CANCELLED] }, cancelledAt },
      }),
    ]);
    return food + parcel;
  }
}
