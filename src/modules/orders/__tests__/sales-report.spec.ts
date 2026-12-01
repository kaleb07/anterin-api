import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { SettingsService } from '@/modules/settings/settings.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import { SalesReportService, buildSalesReport, salesRange } from '../sales-report.service';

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
    expect(report.series[0]).toEqual({ date: '2026-11-25', netEarnings: 0, orders: 0 });
    expect(report.series[1]).toEqual({ date: '2026-11-26', netEarnings: 54_000, orders: 2 });
    expect(report.series[6]).toEqual({ date: '2026-12-01', netEarnings: 31_301, orders: 2 });
    expect(report.topItems).toEqual([{ menuItemId: 'm1', name: 'Bakmi', qty: 5 }]);
    expect(report).toMatchObject({ period: '7D', from: '2026-11-25', to: '2026-12-01' });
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
    expect(t.sql).toHaveLength(2);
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
  });

  it('404 SHOP_NOT_FOUND bila warung belum ada', async () => {
    const err = await setup({ shop: false })
      .svc.forMerchant('owner1', '7D')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).getStatus()).toBe(404);
  });
});
