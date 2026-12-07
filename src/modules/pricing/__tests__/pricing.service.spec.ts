import { foodDeliveryFee, parcelDeliveryFee } from '../delivery-fee';
import type { CustomerUsage, PromoRule } from '../promo-rules';
import { inArea, liveCheck } from '../promo-rules';
import { type CartLineInput, PricingService, type QuoteInput } from '../pricing.service';

/** Waktu WIB → Date. 2026-11-27 = Jumat (isoDay 5). */
const wib = (iso: string) => new Date(`${iso}+07:00`);
const NOW = wib('2026-11-27T12:00');

let seq = 0;
function promo(p: Partial<PromoRule> & Pick<PromoRule, 'type'>): PromoRule {
  return {
    id: `p${++seq}`,
    shopId: p.type === 'DELIVERY_FEE' ? null : 'shop1',
    status: 'ACTIVE',
    title: `Promo ${seq}`,
    percent: null,
    amount: null,
    maxDiscount: null,
    minSubtotal: 0,
    scope: 'ALL',
    stackWithSpecialPrice: false,
    startsAt: wib('2026-11-20T00:00'),
    endsAt: wib('2026-12-11T00:00'),
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
    startMinute: null,
    endMinute: null,
    quotaTotal: null,
    usedCount: 0,
    customerLimit: 'UNLIMITED',
    items: new Map(),
    areaIds: [],
    ...p,
  };
}

const bakmi: CartLineInput = {
  menuItemId: 'bakmi',
  name: 'Bakmi ayam pangsit',
  price: 22_000,
  qty: 2,
};
const esTeh: CartLineInput = { menuItemId: 'esteh', name: 'Es teh manis', price: 6_000, qty: 1 };
const pangsit: CartLineInput = {
  menuItemId: 'pangsit',
  name: 'Pangsit goreng',
  price: 18_000,
  qty: 1,
};

const svc = new PricingService();
const quote = (over: Partial<QuoteInput>) =>
  svc.quote({
    at: NOW,
    items: [bakmi, esTeh],
    itemPromos: [],
    cartPromos: [],
    usage: new Map(),
    deliveryFee: 6_000,
    ...over,
  });

describe('ongkir', () => {
  const food = { baseFee: 5_000, baseKm: 1, perKm: 1_000 };
  it.each([
    [0, 5_000],
    [600, 5_000],
    [1_000, 5_000],
    [1_001, 6_000],
    [1_200, 6_000], // 04b: 1,2 km → Rp6.000
    [2_000, 6_000],
    [2_100, 7_000],
    [7_450, 12_000],
  ])('makanan %i m → Rp%i', (m, fee) => expect(foodDeliveryFee(m, food)).toBe(fee));

  it('tarif dasar task (2 km) tetap didukung lewat pengaturan', () => {
    expect(foodDeliveryFee(1_900, { baseFee: 6_000, baseKm: 2, perKm: 1_000 })).toBe(6_000);
    expect(foodDeliveryFee(2_300, { baseFee: 6_000, baseKm: 2, perKm: 1_000 })).toBe(7_000);
  });

  const parcel = { small: 14_000, medium: 18_000, large: 25_000, freeKg: 3, perKgAbove: 1_000 };
  it.each([
    ['SMALL', 500, 14_000],
    ['MEDIUM', 3_000, 18_000],
    ['MEDIUM', 3_001, 19_000],
    ['LARGE', 4_500, 27_000],
    ['LARGE', 10_000, 32_000],
  ] as const)('barang %s %i g → Rp%i', (size, g, fee) =>
    expect(parcelDeliveryFee(size, g, parcel)).toBe(fee),
  );

  it('input tidak valid ditolak', () => {
    expect(() => foodDeliveryFee(-1, food)).toThrow();
    expect(() => parcelDeliveryFee('SMALL', 0, parcel)).toThrow();
    expect(() => parcelDeliveryFee('SMALL', 1.5, parcel)).toThrow();
  });
});

describe('PricingService – contoh desain', () => {
  it('04b: subtotal Rp50.000, diskon 10% maks 10.000 (min 40.000), ongkir 1,2 km → total Rp51.000', () => {
    const pct = promo({ type: 'PCT', percent: 10, maxDiscount: 10_000, minSubtotal: 40_000 });
    const r = quote({
      cartPromos: [pct],
      deliveryFee: foodDeliveryFee(1_200, { baseFee: 5_000, baseKm: 1, perKm: 1_000 }),
    });
    expect(r).toMatchObject({
      subtotal: 50_000,
      itemDiscount: 5_000,
      deliveryFee: 6_000,
      total: 51_000,
      appliedPromoId: pct.id,
    });
  });

  it('M06: pesanan Rp59.000, diskon 15% maks 10.000 → potongan Rp8.850', () => {
    const pct = promo({ type: 'PCT', percent: 15, maxDiscount: 10_000, minSubtotal: 30_000 });
    const r = quote({
      items: [{ ...bakmi, qty: 1, price: 59_000 }],
      cartPromos: [pct],
      deliveryFee: 0,
    });
    expect(r.itemDiscount).toBe(8_850);
  });
});

describe('PricingService – tabel kasus promo (AC)', () => {
  // subtotal default: 2 × 22.000 + 6.000 = 50.000
  const cases: {
    name: string;
    promo: Partial<PromoRule> & Pick<PromoRule, 'type'>;
    usage?: CustomerUsage;
    expect: { eligible: boolean; reason?: string; itemDiscount?: number; shortfall?: number };
  }[] = [
    {
      name: 'persen biasa',
      promo: { type: 'PCT', percent: 10 },
      expect: { eligible: true, itemDiscount: 5_000 },
    },
    {
      name: 'persen dibatasi maks potongan',
      promo: { type: 'PCT', percent: 50, maxDiscount: 10_000 },
      expect: { eligible: true, itemDiscount: 10_000 },
    },
    {
      name: 'potongan nominal',
      promo: { type: 'NOMINAL', amount: 5_000, minSubtotal: 50_000 },
      expect: { eligible: true, itemDiscount: 5_000 },
    },
    {
      name: 'nominal tidak melebihi belanja',
      promo: { type: 'NOMINAL', amount: 80_000 },
      expect: { eligible: true, itemDiscount: 50_000 },
    },
    {
      name: 'min belanja kurang',
      promo: { type: 'NOMINAL', amount: 15_000, minSubtotal: 100_000 },
      expect: { eligible: false, reason: 'MIN_SUBTOTAL', shortfall: 50_000 },
    },
    {
      name: 'kuota habis',
      promo: { type: 'PCT', percent: 10, quotaTotal: 300, usedCount: 300 },
      expect: { eligible: false, reason: 'QUOTA_EXHAUSTED' },
    },
    {
      name: 'belum dimulai',
      promo: { type: 'PCT', percent: 10, startsAt: wib('2026-11-28T00:00') },
      expect: { eligible: false, reason: 'NOT_STARTED' },
    },
    {
      name: 'sudah berakhir (akhir eksklusif)',
      promo: { type: 'PCT', percent: 10, endsAt: wib('2026-11-27T12:00') },
      expect: { eligible: false, reason: 'EXPIRED' },
    },
    {
      name: 'bukan hari berlaku (Jumat)',
      promo: { type: 'PCT', percent: 10, daysOfWeek: [6, 7] },
      expect: { eligible: false, reason: 'DAY_NOT_ALLOWED' },
    },
    {
      name: 'di luar happy hour 14–17',
      promo: { type: 'PCT', percent: 10, startMinute: 840, endMinute: 1020 },
      expect: { eligible: false, reason: 'OUTSIDE_TIME' },
    },
    {
      name: 'dalam jam tertentu 11–13',
      promo: { type: 'PCT', percent: 10, startMinute: 660, endMinute: 780 },
      expect: { eligible: true, itemDiscount: 5_000 },
    },
    {
      name: 'draf tidak berlaku',
      promo: { type: 'PCT', percent: 10, status: 'DRAFT' },
      expect: { eligible: false, reason: 'INACTIVE' },
    },
    {
      name: 'dinonaktifkan',
      promo: { type: 'PCT', percent: 10, status: 'INACTIVE' },
      expect: { eligible: false, reason: 'INACTIVE' },
    },
    {
      name: '1× per promo sudah dipakai',
      promo: { type: 'PCT', percent: 10, customerLimit: 'ONCE_PER_PROMO' },
      usage: { total: 1, today: 0 },
      expect: { eligible: false, reason: 'CUSTOMER_LIMIT' },
    },
    {
      name: '1× per hari: kemarin dipakai, hari ini boleh',
      promo: { type: 'PCT', percent: 10, customerLimit: 'ONCE_PER_DAY' },
      usage: { total: 1, today: 0 },
      expect: { eligible: true, itemDiscount: 5_000 },
    },
    {
      name: '1× per hari: hari ini sudah',
      promo: { type: 'PCT', percent: 10, customerLimit: 'ONCE_PER_DAY' },
      usage: { total: 2, today: 1 },
      expect: { eligible: false, reason: 'CUSTOMER_LIMIT' },
    },
    {
      name: 'menu pilihan saja (es teh)',
      promo: { type: 'PCT', percent: 50, scope: 'SELECTED', items: new Map([['esteh', null]]) },
      expect: { eligible: true, itemDiscount: 3_000 },
    },
    {
      name: 'menu pilihan tidak ada di keranjang',
      promo: { type: 'PCT', percent: 50, scope: 'SELECTED', items: new Map([['lain', null]]) },
      expect: { eligible: false, reason: 'NO_ELIGIBLE_ITEMS' },
    },
    {
      name: 'min belanja dihitung dari menu pilihan',
      promo: {
        type: 'NOMINAL',
        amount: 2_000,
        scope: 'SELECTED',
        items: new Map([['esteh', null]]),
        minSubtotal: 10_000,
      },
      expect: { eligible: false, reason: 'MIN_SUBTOTAL', shortfall: 4_000 },
    },
  ];

  it.each(cases)('$name', ({ promo: p, usage, expect: e }) => {
    const pr = promo(p);
    const r = quote({ cartPromos: [pr], usage: usage ? new Map([[pr.id, usage]]) : new Map() });
    const opt = r.promos[0];
    expect(opt.eligible).toBe(e.eligible);
    if (e.reason) expect(opt.reason).toBe(e.reason);
    if (e.itemDiscount !== undefined) expect(opt.itemDiscount).toBe(e.itemDiscount);
    if (e.shortfall !== undefined) expect(opt.shortfall).toBe(e.shortfall);
    if (!e.eligible) {
      expect(r.appliedPromoId).toBeNull();
      expect(opt.message).toBeTruthy();
    }
  });

  it('pesan kekurangan belanja (04b "Belanja Rp50.000 lagi…")', () => {
    const r = quote({
      cartPromos: [promo({ type: 'NOMINAL', amount: 15_000, minSubtotal: 100_000 })],
    });
    expect(r.promos[0].message).toBe('Belanja Rp50.000 lagi untuk memakai promo ini.');
  });
});

describe('PricingService – harga spesial (ITEM_PRICE)', () => {
  const special = (over: Partial<PromoRule> = {}) =>
    promo({ type: 'ITEM_PRICE', items: new Map([['bakmi', 18_000]]), ...over });

  it('otomatis terpasang di harga menu', () => {
    const r = quote({ itemPromos: [special()] });
    expect(r.lines[0]).toMatchObject({
      unitPrice: 22_000,
      effectiveUnitPrice: 18_000,
      lineTotal: 36_000,
    });
    expect(r).toMatchObject({ originalSubtotal: 50_000, subtotal: 42_000, total: 48_000 });
    expect(r.specialPromoIds).toHaveLength(1);
  });

  it('beberapa harga spesial → ambil termurah', () => {
    const a = special();
    const b = promo({ type: 'ITEM_PRICE', items: new Map([['bakmi', 17_500]]) });
    expect(quote({ itemPromos: [a, b] }).lines[0]).toMatchObject({
      effectiveUnitPrice: 17_500,
      specialPromoId: b.id,
    });
  });

  it('harga spesial yang kuotanya habis / di luar periode → harga normal', () => {
    expect(
      quote({ itemPromos: [special({ quotaTotal: 10, usedCount: 10 })] }).lines[0]
        .effectiveUnitPrice,
    ).toBe(22_000);
    expect(quote({ itemPromos: [special({ endsAt: NOW })] }).lines[0].effectiveUnitPrice).toBe(
      22_000,
    );
  });

  it('harga spesial yang tidak lebih murah diabaikan', () => {
    const r = quote({
      itemPromos: [promo({ type: 'ITEM_PRICE', items: new Map([['bakmi', 25_000]]) })],
    });
    expect(r.lines[0].specialPromoId).toBeNull();
  });

  it('AC: item sudah harga spesial tidak ikut promo keranjang (default tidak digabung)', () => {
    const pct = promo({ type: 'PCT', percent: 50 });
    const r = quote({ itemPromos: [special()], cartPromos: [pct] });
    // dasar hanya es teh 6.000 → 3.000
    expect(r.itemDiscount).toBe(3_000);
  });

  it('AC: semua item berharga spesial → promo keranjang tidak berlaku', () => {
    const r = quote({
      items: [bakmi],
      itemPromos: [special()],
      cartPromos: [promo({ type: 'PCT', percent: 10 })],
    });
    expect(r.promos[0]).toMatchObject({ eligible: false, reason: 'NO_ELIGIBLE_ITEMS' });
  });

  it('menu berharga spesial tidak dihitung untuk minimum belanja', () => {
    const r = quote({
      itemPromos: [special()],
      cartPromos: [promo({ type: 'NOMINAL', amount: 5_000, minSubtotal: 40_000 })],
    });
    expect(r.promos[0]).toMatchObject({
      eligible: false,
      reason: 'MIN_SUBTOTAL',
      shortfall: 34_000,
    });
  });

  it('"Boleh digabung dengan harga spesial" → dihitung dari harga spesial', () => {
    const r = quote({
      itemPromos: [special()],
      cartPromos: [promo({ type: 'PCT', percent: 10, stackWithSpecialPrice: true })],
    });
    expect(r.itemDiscount).toBe(4_200); // 10% × 42.000
  });
});

describe('PricingService – potongan ongkir (promo platform) & pemilihan promo', () => {
  it('potongan ongkir tidak melebihi ongkir', () => {
    const r = quote({ cartPromos: [promo({ type: 'DELIVERY_FEE', amount: 3_000 })] });
    expect(r).toMatchObject({
      deliveryDiscount: 3_000,
      itemDiscount: 0,
      total: 50_000 + 6_000 - 3_000,
    });
    expect(
      quote({ cartPromos: [promo({ type: 'DELIVERY_FEE', amount: 9_000 })] }).deliveryDiscount,
    ).toBe(6_000);
  });

  it('1 voucher ongkir + 1 voucher pesanan: otomatis pilih yang paling hemat per jenis', () => {
    const ongkir = promo({ type: 'DELIVERY_FEE', amount: 3_000 });
    const ongkirBesar = promo({ type: 'DELIVERY_FEE', amount: 5_000 });
    const pct = promo({ type: 'PCT', percent: 10, maxDiscount: 10_000 });
    const nominal = promo({ type: 'NOMINAL', amount: 2_000 });
    const r = quote({ cartPromos: [ongkir, pct, ongkirBesar, nominal] });
    expect(r).toMatchObject({
      appliedPromoId: pct.id,
      appliedDeliveryPromoId: ongkirBesar.id,
      itemDiscount: 5_000,
      deliveryDiscount: 5_000,
      total: 50_000 - 5_000 + 6_000 - 5_000,
    });
  });

  it('pelanggan memilih voucher per jenis ("ketuk untuk ganti")', () => {
    const ongkir = promo({ type: 'DELIVERY_FEE', amount: 3_000 });
    const ongkirBesar = promo({ type: 'DELIVERY_FEE', amount: 5_000 });
    const pct = promo({ type: 'PCT', percent: 10 });
    const r = quote({
      cartPromos: [ongkir, ongkirBesar, pct],
      selectedPromoId: null,
      selectedDeliveryPromoId: ongkir.id,
    });
    expect(r).toMatchObject({
      appliedPromoId: null,
      appliedDeliveryPromoId: ongkir.id,
      itemDiscount: 0,
      deliveryDiscount: 3_000,
    });
    const tanpaOngkir = quote({ cartPromos: [ongkir, pct], selectedDeliveryPromoId: null });
    expect(tanpaOngkir).toMatchObject({
      appliedPromoId: pct.id,
      appliedDeliveryPromoId: null,
      deliveryDiscount: 0,
    });
  });

  it('kompatibel klien lama: id voucher ongkir di promoId = voucher ongkir saja', () => {
    const ongkir = promo({ type: 'DELIVERY_FEE', amount: 3_000 });
    const pct = promo({ type: 'PCT', percent: 10 });
    const r = quote({ cartPromos: [ongkir, pct], selectedPromoId: ongkir.id });
    expect(r).toMatchObject({
      appliedPromoId: null,
      appliedDeliveryPromoId: ongkir.id,
      itemDiscount: 0,
      deliveryDiscount: 3_000,
      rejectedPromo: null,
    });
  });

  it('voucher salah jenis di slotnya ditolak (NOT_FOUND)', () => {
    const ongkir = promo({ type: 'DELIVERY_FEE', amount: 3_000 });
    const pct = promo({ type: 'PCT', percent: 10 });
    const r = quote({ cartPromos: [ongkir, pct], selectedDeliveryPromoId: pct.id });
    expect(r.appliedDeliveryPromoId).toBeNull();
    expect(r.appliedPromoId).toBe(pct.id);
    expect(r.rejectedPromo).toMatchObject({ promoId: pct.id, reason: 'NOT_FOUND' });
  });

  it('tanpa promo (null) & promo pilihan yang tidak berlaku', () => {
    const pct = promo({ type: 'PCT', percent: 10, minSubtotal: 100_000 });
    expect(quote({ cartPromos: [pct], selectedPromoId: null }).appliedPromoId).toBeNull();
    const r = quote({ cartPromos: [pct], selectedPromoId: pct.id });
    expect(r.appliedPromoId).toBeNull();
    expect(r.rejectedPromo).toMatchObject({ promoId: pct.id, reason: 'MIN_SUBTOTAL' });
    expect(quote({ cartPromos: [], selectedPromoId: 'tidak-ada' }).rejectedPromo?.reason).toBe(
      'NOT_FOUND',
    );
  });

  it('total tidak pernah negatif & selalu integer', () => {
    const r = quote({
      items: [{ ...esTeh, price: 333, qty: 3 }],
      cartPromos: [promo({ type: 'PCT', percent: 33 })],
      deliveryFee: 0,
    });
    expect(r.itemDiscount).toBe(329); // floor(999 × 33%)
    expect(Number.isInteger(r.total)).toBe(true);
    expect(r.total).toBeGreaterThanOrEqual(0);
  });

  it('voucher ongkir per wilayah: kosong = semua wilayah; warung tanpa wilayah → promo umum saja', () => {
    const semua = promo({ type: 'DELIVERY_FEE', amount: 3_000 });
    const coblong = promo({ type: 'DELIVERY_FEE', amount: 3_000, areaIds: ['coblong', 'dago'] });
    expect(inArea(semua, 'sukajadi')).toBe(true);
    expect(inArea(semua, null)).toBe(true);
    expect(inArea(coblong, 'dago')).toBe(true);
    expect(inArea(coblong, 'sukajadi')).toBe(false);
    expect(inArea(coblong, null)).toBe(false);
  });

  it('liveCheck: batas waktu periode memakai WIB', () => {
    const p = promo({
      type: 'PCT',
      percent: 10,
      startsAt: wib('2026-11-27T00:00'),
      endsAt: wib('2026-11-28T00:00'),
    });
    expect(liveCheck(p, wib('2026-11-26T23:59'))).toBe('NOT_STARTED');
    expect(liveCheck(p, wib('2026-11-27T00:00'))).toBeNull();
    expect(liveCheck(p, wib('2026-11-27T23:59'))).toBeNull();
    expect(liveCheck(p, wib('2026-11-28T00:00'))).toBe('EXPIRED');
  });

  it('deterministik: input sama → hasil sama', () => {
    const input = {
      items: [bakmi, esTeh, pangsit],
      cartPromos: [promo({ type: 'PCT', percent: 10 })],
      itemPromos: [promo({ type: 'ITEM_PRICE', items: new Map([['pangsit', 15_000]]) })],
    };
    expect(quote(input)).toEqual(quote(input));
  });
});
