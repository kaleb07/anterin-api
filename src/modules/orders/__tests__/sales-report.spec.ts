import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import {
  SalesReportService,
  buildSalesReport,
  customSalesRange,
  salesRange,
} from '../sales-report.service';

/** Waktu WIB → Date (UTC). */
const wib = (iso: string) => new Date(`${iso}+07:00`);

describe('salesRange', () => {
  it('TODAY = tanggal WIB hari ini (00:00–24:00 WIB)', () => {
    // 2026-12-01 23:30 WIB = 16:30 UTC; 2026-12-02 00:30 WIB sudah hari berikutnya.
    const r = salesRange('TODAY', wib('2026-12-01T23:30'));
    expect(r).toMatchObject({ from: '2026-12-01', to: '2026-12-01', dates: ['2026-12-01'] });
    expect(r.start).toEqual(wib('2026-12-01T00:00'));
    expect(r.end).toEqual(wib('2026-12-02T00:00'));
    expect(salesRange('TODAY', wib('2026-12-02T00:30')).from).toBe('2026-12-02');
  });

  it('7D / 30D = hari terakhir termasuk hari ini, urut naik', () => {
    const r7 = salesRange('7D', wib('2026-12-01T10:00'));
    expect(r7.dates).toEqual([
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
    ]);
    expect(r7.start).toEqual(wib('2026-11-25T00:00'));
    const r30 = salesRange('30D', wib('2026-12-01T10:00'));
    expect(r30.dates).toHaveLength(30);
    expect(r30.from).toBe('2026-11-02');
    expect(r30.to).toBe('2026-12-01');
  });
});

describe('customSalesRange', () => {
  const now = wib('2026-12-10T10:00');
  const field = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      expect(e).toBeInstanceOf(AppException);
      return ((e as AppException).details as { field: string; messages: string[] }[])[0];
    }
    throw new Error('seharusnya gagal');
  };

  it('from–to inklusif, satu titik per hari, [00:00 WIB from, 00:00 WIB setelah to)', () => {
    const r = customSalesRange('2026-11-28', '2026-12-02', now);
    expect(r.dates).toEqual(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
    expect(r.start).toEqual(wib('2026-11-28T00:00'));
    expect(r.end).toEqual(wib('2026-12-03T00:00'));
    expect(customSalesRange('2026-12-10', '2026-12-10', now).dates).toEqual(['2026-12-10']);
  });

  it('maks. 92 hari', () => {
    expect(customSalesRange('2026-09-10', '2026-12-10', now).dates).toHaveLength(92);
    expect(field(() => customSalesRange('2026-09-09', '2026-12-10', now))).toMatchObject({
      field: 'from',
    });
  });

  it.each([
    [undefined, '2026-12-01', 'from'],
    ['2026-12-01', undefined, 'to'],
    ['2026-02-30', '2026-03-01', 'from'],
    ['2026-12-01', '2026-12-11', 'to'],
    ['2026-12-05', '2026-12-01', 'from'],
  ])('menolak from=%p to=%p → field %s', (from, to, f) => {
    expect(field(() => customSalesRange(from, to, now)).field).toBe(f);
  });
});

describe('buildSalesReport', () => {
  const range = salesRange('7D', wib('2026-12-01T10:00'));

  it('total, komisi, rata-rata & seri harian terisi nol', () => {
    const report = buildSalesReport(
      '7D',
      range,
      [
        { day: '2026-11-26', commissionPct: 10, orders: 2, gross: 60_000, net: 54_000 },
        { day: '2026-12-01', commissionPct: 10, orders: 1, gross: 25_001, net: 22_501 },
        { day: '2026-12-01', commissionPct: 12, orders: 1, gross: 10_000, net: 8_800 },
      ],
      [{ menuItemId: 'm1', name: 'Bakmi', qty: 5 }],
      15,
    );
    expect(report.totals).toEqual({
      grossSales: 95_001,
      commission: 95_001 - 85_301,
      netEarnings: 85_301,
      completedOrders: 4,
      averageOrder: Math.round(95_001 / 4),
    });
    expect(report.commissionPct).toBe(10); // paling sering, bukan tarif saat ini
    expect(report.series).toHaveLength(7);
    expect(report.series[0]).toEqual({
      date: '2026-11-25',
      netEarnings: 0,
      orders: 0,
      items: [],
      otherMenus: 0,
      otherQty: 0,
    });
    expect(report.series[1]).toMatchObject({ date: '2026-11-26', netEarnings: 54_000, orders: 2 });
    expect(report.series[6]).toMatchObject({ date: '2026-12-01', netEarnings: 31_301, orders: 2 });
    expect(report.topItems).toEqual([{ menuItemId: 'm1', name: 'Bakmi', qty: 5 }]);
    expect(report).toMatchObject({ period: '7D', from: '2026-11-25', to: '2026-12-01' });
  });

  it('menu per hari: maks. 5 urut qty (seri → nama), sisanya diringkas', () => {
    const items = [
      ['m1', 'Bakmi', 6],
      ['m2', 'Es teh', 9],
      ['m3', 'Pangsit', 3],
      ['m4', 'Bakso', 3],
      ['m5', 'Kerupuk', 2],
      ['m6', 'Jus', 1],
      ['m7', 'Kopi', 4],
    ].map(([menuItemId, name, qty]) => ({
      day: '2026-12-01',
      menuItemId: menuItemId as string,
      name: name as string,
      qty: qty as number,
    }));
    const report = buildSalesReport('7D', range, [], [], 10, [
      ...items,
      { day: '2026-11-30', menuItemId: 'm1', name: 'Bakmi', qty: 1 },
    ]);
    const day = report.series[6];
    expect(day.items.map((i) => [i.name, i.qty])).toEqual([
      ['Es teh', 9],
      ['Bakmi', 6],
      ['Kopi', 4],
      ['Bakso', 3],
      ['Pangsit', 3],
    ]);
    expect(day).toMatchObject({ otherMenus: 2, otherQty: 3 });
    expect(report.series[5]).toMatchObject({
      items: [{ menuItemId: 'm1', name: 'Bakmi', qty: 1 }],
      otherMenus: 0,
      otherQty: 0,
    });
  });

  it('tanpa pesanan: semua nol, averageOrder 0, persen komisi = tarif saat ini', () => {
    const report = buildSalesReport('7D', range, [], [], 15);
    expect(report.totals).toEqual({
      grossSales: 0,
      commission: 0,
      netEarnings: 0,
      completedOrders: 0,
      averageOrder: 0,
    });
    expect(report.commissionPct).toBe(15);
    expect(report.series.every((p) => p.netEarnings === 0 && p.orders === 0)).toBe(true);
  });
});

describe('SalesReportService', () => {
  function setup(opts: { shop?: boolean } = {}) {
    const sql: { text: string; params: unknown[] }[] = [];
    const queryRaw = jest.fn((strings: TemplateStringsArray, ...params: unknown[]) => {
      const text = strings.join('?');
      sql.push({ text, params });
      if (text.includes('to_char') && text.includes('oi.menu_item_id')) {
        return Promise.resolve([{ day: '2026-12-01', menu_item_id: 'm1', name: 'Bakmi', qty: 4n }]);
      }
      if (text.includes('to_char')) {
        return Promise.resolve([
          { day: '2026-12-01', commission_pct: 10, orders: 3, gross: 90_000n, net: 81_000n },
        ]);
      }
      return Promise.resolve([{ menu_item_id: 'm1', name: 'Bakmi', qty: 4n }]);
    });
    const prisma = { $queryRaw: queryRaw } as unknown as PrismaService;
    const shops = {
      getOwnedShopId: jest.fn(() =>
        opts.shop === false
          ? Promise.reject(new AppException('SHOP_NOT_FOUND', 'Data warung belum diisi.', 404))
          : Promise.resolve('shop1'),
      ),
    } as unknown as ShopsService;
    const settings = {
      get: jest.fn(() => Promise.resolve({ merchantCommissionPct: 10, courierCutPct: 10 })),
    } as unknown as SettingsService;
    return { svc: new SalesReportService(prisma, shops, settings), sql };
  }

  it('hanya DELIVERED milik warung, rentang [00:00 WIB from, 00:00 WIB setelah to); bigint → number', async () => {
    const t = setup();
    const report = await t.svc.forMerchant('owner1', 'TODAY', wib('2026-12-01T10:00'));
    expect(t.sql).toHaveLength(3);
    for (const q of t.sql) {
      expect(q.text).toContain("o.status = 'DELIVERED'");
      expect(q.text).toContain('o.delivered_at >=');
      expect(q.params).toEqual(
        expect.arrayContaining(['shop1', wib('2026-12-01T00:00'), wib('2026-12-02T00:00')]),
      );
    }
    expect(t.sql[1].text).toContain('oi.removed_at IS NULL');
    expect(report.totals).toMatchObject({
      grossSales: 90_000,
      netEarnings: 81_000,
      averageOrder: 30_000,
    });
    expect(report.topItems).toEqual([{ menuItemId: 'm1', name: 'Bakmi', qty: 4 }]);
    expect(t.sql[2].text).toContain('oi.removed_at IS NULL');
    expect(report.series[0]).toMatchObject({
      date: '2026-12-01',
      items: [{ menuItemId: 'm1', name: 'Bakmi', qty: 4 }],
    });
  });

  it('CUSTOM memakai rentang from–to dan period CUSTOM di respons', async () => {
    const t = setup();
    const report = await t.svc.forMerchant('owner1', 'CUSTOM', wib('2026-12-10T10:00'), {
      from: '2026-12-01',
      to: '2026-12-03',
    });
    expect(report).toMatchObject({ period: 'CUSTOM', from: '2026-12-01', to: '2026-12-03' });
    expect(report.series).toHaveLength(3);
    expect(t.sql[0].params).toEqual(
      expect.arrayContaining([wib('2026-12-01T00:00'), wib('2026-12-04T00:00')]),
    );
  });

  it('404 SHOP_NOT_FOUND bila warung belum ada', async () => {
    const err = await setup({ shop: false })
      .svc.forMerchant('owner1', '7D')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).getStatus()).toBe(404);
  });
});
