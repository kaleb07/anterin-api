import { Injectable } from '@nestjs/common';
import { DAY_MS, wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Promo, PromoItem } from '@/infrastructure/prisma/generated/client';
import type { CustomerUsage, PromoRule } from '@/modules/pricing/promo-rules';

export function toPromoRule(p: Promo & { items: PromoItem[] }): PromoRule {
  return {
    id: p.id,
    shopId: p.shopId,
    type: p.type,
    status: p.status,
    title: p.title,
    percent: p.percent,
    amount: p.amount,
    maxDiscount: p.maxDiscount,
    minSubtotal: p.minSubtotal,
    scope: p.scope,
    stackWithSpecialPrice: p.stackWithSpecialPrice,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    daysOfWeek: p.daysOfWeek,
    startMinute: p.startMinute,
    endMinute: p.endMinute,
    quotaTotal: p.quotaTotal,
    usedCount: p.usedCount,
    customerLimit: p.customerLimit,
    items: new Map(p.items.map((i) => [i.menuItemId, i.specialPrice])),
    areaIds: p.areaIds,
  };
}

/**
 * Baca promo kandidat (status ACTIVE & dalam periode) — dipakai katalog & pricing.
 * Aturan detail (hari, jam, kuota, batas pelanggan) dievaluasi oleh `liveCheck` yang murni.
 */
@Injectable()
export class PromoRulesReadService {
  constructor(private readonly prisma: PrismaService) {}

  async forShops(shopIds: string[], at: Date = new Date()): Promise<PromoRule[]> {
    if (!shopIds.length) return [];
    const rows = await this.prisma.promo.findMany({
      where: {
        shopId: { in: shopIds },
        status: 'ACTIVE',
        startsAt: { lte: at },
        endsAt: { gt: at },
      },
      include: { items: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toPromoRule);
  }

  /** Promo platform (potongan ongkir). */
  async platform(at: Date = new Date()): Promise<PromoRule[]> {
    const rows = await this.prisma.promo.findMany({
      where: { shopId: null, status: 'ACTIVE', startsAt: { lte: at }, endsAt: { gt: at } },
      include: { items: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toPromoRule);
  }

  /** Pemakaian per promo oleh pelanggan: total & hari ini (WIB). */
  async usage(
    userId: string,
    promoIds: string[],
    at: Date = new Date(),
  ): Promise<Map<string, CustomerUsage>> {
    const map = new Map<string, CustomerUsage>();
    if (!promoIds.length) return map;
    const startOfToday = new Date(wibParts(at).midnightMs);
    const rows = await this.prisma.promoRedemption.findMany({
      where: { userId, promoId: { in: promoIds } },
      select: { promoId: true, createdAt: true },
    });
    for (const r of rows) {
      const u = map.get(r.promoId) ?? { total: 0, today: 0 };
      u.total += 1;
      if (r.createdAt >= startOfToday && r.createdAt.getTime() < startOfToday.getTime() + DAY_MS)
        u.today += 1;
      map.set(r.promoId, u);
    }
    return map;
  }
}
