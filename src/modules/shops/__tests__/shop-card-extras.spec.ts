import type { PromoRule } from '@/modules/pricing/promo-rules';
import { etaMinutesOf, promoSummariesOf } from '../shops.service';

describe('kartu warung /jelajahi – estimasi tiba & promo', () => {
  it('etaMinutesOf: siap bawaan + perjalanan (jarak × 1,3 pada 22 km/jam), dibulatkan ke atas', () => {
    // 1.000 m × 1,3 = 1,3 km → 3,55 mnt → 4 mnt.
    expect(etaMinutesOf(1000, 15)).toBe(19);
    // Jarak 0 tetap minimal 1 menit perjalanan.
    expect(etaMinutesOf(0, 10)).toBe(11);
  });

  it('promoSummariesOf: hanya promo keranjang (PCT/NOMINAL) milik warung itu', () => {
    const base = {
      status: 'ACTIVE',
      percent: null,
      amount: null,
      maxDiscount: null,
      minSubtotal: 40_000,
      scope: 'ALL',
      stackWithSpecialPrice: false,
      startsAt: new Date('2026-12-01'),
      endsAt: new Date('2026-12-31'),
      items: [],
    };
    const promos = [
      { ...base, id: 'p1', shopId: 's1', type: 'PCT', title: 'Diskon 65%', percent: 65 },
      { ...base, id: 'p2', shopId: 's1', type: 'ITEM_PRICE', title: 'Harga spesial' },
      { ...base, id: 'p3', shopId: 's2', type: 'NOMINAL', title: 'Potongan', amount: 5000 },
    ] as unknown as PromoRule[];
    const res = promoSummariesOf('s1', promos);
    expect(res.map((p) => p.id)).toEqual(['p1']);
    expect(res[0]).toMatchObject({ type: 'PCT', percent: 65, minSubtotal: 40_000 });
  });
});
