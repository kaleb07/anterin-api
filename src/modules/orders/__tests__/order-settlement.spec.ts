import fc from 'fast-check';
import { validateLines } from '@/modules/ledger/ledger-rules';
import { settlementLines, splitOrder } from '../order-settlement';

const base = {
  subtotal: 59_000,
  itemDiscount: 0,
  deliveryFee: 6_000,
  deliveryDiscount: 0,
  commissionPct: 10,
  courierCutPct: 10,
};

describe('splitOrder', () => {
  it('contoh desain M01/K02: warung Rp53.100, kurir Rp5.400', () => {
    expect(splitOrder(base)).toEqual({
      total: 65_000,
      merchantEarning: 53_100,
      courierEarning: 5_400,
      platformEarning: 6_500,
      commission: 5_900,
      courierCut: 600,
    });
  });

  it('diskon warung ditanggung warung: komisi dihitung dari subtotal setelah diskon (04b)', () => {
    const s = splitOrder({ ...base, subtotal: 50_000, itemDiscount: 5_000 });
    expect(s.total).toBe(51_000);
    expect(s.merchantEarning).toBe(45_000 - 4_500);
    expect(s.courierEarning).toBe(5_400);
  });

  it('potongan ongkir platform: kurir tetap dapat ongkir penuh − 10%, platform menanggung', () => {
    const s = splitOrder({
      ...base,
      subtotal: 10_000,
      deliveryFee: 9_000,
      deliveryDiscount: 9_000,
    });
    expect(s.total).toBe(10_000);
    expect(s.courierEarning).toBe(8_100);
    expect(s.merchantEarning).toBe(9_000);
    expect(s.platformEarning).toBe(10_000 - 9_000 - 8_100); // negatif
  });

  it('pembulatan ke rupiah terdekat', () => {
    const s = splitOrder({ ...base, subtotal: 12_345, deliveryFee: 5_555 });
    expect(s.commission).toBe(1_235);
    expect(s.courierCut).toBe(556);
  });

  it('menolak input tidak valid', () => {
    expect(() => splitOrder({ ...base, subtotal: 1.5 })).toThrow();
    expect(() => splitOrder({ ...base, itemDiscount: 60_000 })).toThrow();
    expect(() => splitOrder({ ...base, deliveryDiscount: 7_000 })).toThrow();
  });

  it('property: warung + kurir + platform = total, dan jurnal settlement selalu seimbang', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 200_000 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        (subtotal, discPct, deliveryFee, deliveryDiscPct, commissionPct, courierCutPct) => {
          const input = {
            subtotal,
            itemDiscount: Math.floor((subtotal * discPct) / 100),
            deliveryFee,
            deliveryDiscount: Math.floor((deliveryFee * deliveryDiscPct) / 100),
            commissionPct,
            courierCutPct,
          };
          const s = splitOrder(input);
          expect(s.merchantEarning + s.courierEarning + s.platformEarning).toBe(s.total);
          expect(s.merchantEarning).toBeGreaterThanOrEqual(0);
          expect(s.courierEarning).toBeGreaterThanOrEqual(0);
          const lines = settlementLines({
            customerId: 'c',
            merchantId: 'm',
            courierId: 'k',
            ...s,
          });
          if (s.total > 0) expect(validateLines(lines).total).toBeGreaterThanOrEqual(s.total);
        },
      ),
    );
  });
});
