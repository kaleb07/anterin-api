import fc from 'fast-check';
import { CATEGORY_RULES, categoriesFor, refundCap, refundShares } from '../report-categories';

describe('report categories', () => {
  it('jenis laporan per peran sesuai desain (06e, M13, K07)', () => {
    expect(categoriesFor('CUSTOMER')).toEqual([
      'ITEM_MISSING',
      'DAMAGED',
      'QUALITY',
      'NOT_RECEIVED',
      'COURIER_ISSUE',
      'CUSTOMER_OTHER',
    ]);
    expect(categoriesFor('MERCHANT')).toEqual([
      'CANNOT_PROCESS',
      'CUSTOMER_CANCEL_REQUEST',
      'MERCHANT_OTHER',
    ]);
    expect(categoriesFor('COURIER')).toHaveLength(6);
    expect(CATEGORY_RULES.DAMAGED.photoRequired).toBe(true);
    expect(CATEGORY_RULES.ACCIDENT.priority).toBe('HIGH');
  });
});

describe('refundCap (AC: refund ≤ nilai item/pesanan)', () => {
  it.each([
    [{ jobTotal: 38_000, itemsValue: 16_000, alreadyRefunded: 0 }, 16_000],
    [{ jobTotal: 38_000, itemsValue: null, alreadyRefunded: 0 }, 38_000],
    [{ jobTotal: 38_000, itemsValue: 50_000, alreadyRefunded: 0 }, 38_000],
    [{ jobTotal: 38_000, itemsValue: 16_000, alreadyRefunded: 30_000 }, 8_000],
    [{ jobTotal: 38_000, itemsValue: null, alreadyRefunded: 38_000 }, 0],
  ])('%o → %d', (input, cap) => {
    expect(refundCap(input)).toBe(cap);
  });

  it('property: total refund bertahap tidak pernah melebihi total pesanan', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.array(fc.option(fc.integer({ min: 0, max: 1_000_000 }), { nil: null }), {
          maxLength: 6,
        }),
        (jobTotal, items) => {
          let refunded = 0;
          for (const itemsValue of items) {
            refunded += refundCap({ jobTotal, itemsValue, alreadyRefunded: refunded });
          }
          expect(refunded).toBeLessThanOrEqual(jobTotal);
        },
      ),
    );
  });
});

describe('refundShares', () => {
  it('mitra menanggung sejauh saldonya, sisanya platform', () => {
    expect(refundShares(16_000, 'MERCHANT', 50_000)).toEqual({ partner: 16_000, platform: 0 });
    expect(refundShares(16_000, 'MERCHANT', 10_000)).toEqual({ partner: 10_000, platform: 6_000 });
    expect(refundShares(16_000, 'COURIER', 0)).toEqual({ partner: 0, platform: 16_000 });
    expect(refundShares(16_000, 'PLATFORM', 99_000)).toEqual({ partner: 0, platform: 16_000 });
  });
});
