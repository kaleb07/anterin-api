import { Logger, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { AppException } from '@/common/exceptions/app.exception';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import type { PromoRulesReadService } from '@/modules/promos/promo-rules-read.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import {
  type ShopJob,
  ShopOperationsService,
  assertHolidayDate,
  pauseUntil,
} from '../shop-operations.service';
import type { ShopsRepository } from '../shops.repository';
import { ShopsService } from '../shops.service';

/** Waktu WIB → Date (UTC). 2026-11-23 adalah Senin. */
const wib = (iso: string) => new Date(`${iso}+07:00`);
const weekdays = [1, 2, 3, 4, 5, 6].map((d) => ({
  dayOfWeek: d,
  openMinute: 480,
  closeMinute: 1260,
}));

const errorOf = async (p: Promise<unknown>) => p.then(() => null).catch((e: unknown) => e);

describe('pauseUntil', () => {
  it('menit → sekarang + menit', () => {
    expect(pauseUntil({ minutes: 60 }, weekdays, [], wib('2026-11-23T12:00'))).toEqual(
      wib('2026-11-23T13:00'),
    );
  });

  it('sampai akhir hari saat buka → jam tutup shift (termasuk tutup lebih awal)', () => {
    expect(pauseUntil({ untilEndOfDay: true }, weekdays, [], wib('2026-11-23T12:00'))).toEqual(
      wib('2026-11-23T21:00'),
    );
    expect(
      pauseUntil(
        { untilEndOfDay: true },
        weekdays,
        [{ date: '2026-11-23', closeMinute: 900 }],
        wib('2026-11-23T12:00'),
      ),
    ).toEqual(wib('2026-11-23T15:00'));
  });

  it('shift lewat tengah malam → akhir shift (bukan 00:00)', () => {
    const overnight = [{ dayOfWeek: 1, openMinute: 960, closeMinute: 120 }];
    expect(pauseUntil({ untilEndOfDay: true }, overnight, [], wib('2026-11-23T20:00'))).toEqual(
      wib('2026-11-24T02:00'),
    );
  });

  it('di luar jam → tengah malam WIB berikutnya', () => {
    expect(pauseUntil({ untilEndOfDay: true }, weekdays, [], wib('2026-11-23T22:00'))).toEqual(
      wib('2026-11-24T00:00'),
    );
  });
});

describe('assertHolidayDate', () => {
  const now = wib('2026-12-01T23:30');
  it.each(['2026-12-01', '2026-12-25', '2027-12-02'])('%s valid', (d) => {
    expect(() => assertHolidayDate(d, now)).not.toThrow();
  });
  it.each(['2026-11-30', '2027-12-03', '2026-02-30', '2026-13-01'])('%s ditolak 400', (d) => {
    try {
      assertHolidayDate(d, now);
      throw new Error('tidak dilempar');
    } catch (e) {
      expect(e).toBeInstanceOf(AppException);
      expect((e as AppException).code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('ShopOperationsService', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  function setup() {
    const shopUpdate = jest.fn((args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        autoAccept: false,
        defaultPrepMinutes: 15,
        maxActiveOrders: 5,
        breakUntil: null,
        ...args.data,
      }),
    );
    const holidayCreate = jest.fn((args: { data: Record<string, unknown> }) =>
      Promise.resolve({ id: 'h1', createdAt: new Date(), ...args.data }),
    );
    const holidayDeleteMany = jest.fn(() => Promise.resolve({ count: 1 }));
    const prisma = {
      shop: { update: shopUpdate },
      shopHoliday: { create: holidayCreate, deleteMany: holidayDeleteMany },
    } as unknown as PrismaService;
    const shops = {
      getOwnedShopId: jest.fn(() => Promise.resolve('shop1')),
      getMerchantShop: jest.fn(() => Promise.resolve({ id: 'shop1' })),
      reopenExpiredBreaks: jest.fn(() => Promise.resolve(0)),
    } as unknown as ShopsService;
    const repo = {
      hoursFor: jest.fn(() => Promise.resolve(weekdays.map((h) => ({ shopId: 'shop1', ...h })))),
      operationalFor: jest.fn(() =>
        Promise.resolve(new Map([['shop1', { breakUntil: null, busy: false, holidays: [] }]])),
      ),
    } as unknown as ShopsRepository;
    const add = jest.fn(() => Promise.resolve({}));
    const queue = { add } as unknown as Queue<ShopJob>;
    const svc = new ShopOperationsService(prisma, shops, repo, queue);
    return { svc, shopUpdate, holidayCreate, holidayDeleteMany, add };
  }

  describe('pause', () => {
    it.each([[{}], [{ minutes: 30, untilEndOfDay: true as const }]])(
      'harus tepat satu pilihan: %o → 400',
      async (dto) => {
        const t = setup();
        const err = await errorOf(t.svc.pause('owner1', dto));
        expect((err as AppException).code).toBe('VALIDATION_ERROR');
        expect(t.shopUpdate).not.toHaveBeenCalled();
      },
    );

    it('BREAK + breakUntil, lalu job tertunda break-end (jobId unik per waktu akhir)', async () => {
      const t = setup();
      const now = wib('2026-11-23T12:00');
      await t.svc.pause('owner1', { minutes: 30 }, now);
      expect(t.shopUpdate).toHaveBeenCalledWith({
        where: { id: 'shop1' },
        data: { opStatus: 'BREAK', breakUntil: wib('2026-11-23T12:30'), manualOpenAt: null },
      });
      expect(t.add).toHaveBeenCalledWith(
        'break-end',
        { shopId: 'shop1' },
        expect.objectContaining({
          jobId: `shop-break-end-shop1-${wib('2026-11-23T12:30').getTime()}`,
        }),
      );
    });

    it('gagal antre job tidak menggagalkan jeda (sapuan tiap menit menyusul)', async () => {
      const t = setup();
      t.add.mockRejectedValueOnce(new Error('redis down'));
      await expect(t.svc.pause('owner1', { untilEndOfDay: true })).resolves.toEqual({
        id: 'shop1',
      });
    });
  });

  describe('settings', () => {
    it('maxActiveOrders null = tanpa batas; tidak dikirim = tidak berubah', async () => {
      const t = setup();
      await t.svc.updateSettings('owner1', { maxActiveOrders: null });
      expect(t.shopUpdate.mock.calls[0][0].data).toEqual({
        autoAccept: undefined,
        defaultPrepMinutes: undefined,
        maxActiveOrders: null,
      });
      await t.svc.updateSettings('owner1', { autoAccept: true });
      expect(t.shopUpdate.mock.calls[1][0].data).not.toHaveProperty('maxActiveOrders');
    });
  });

  describe('holidays', () => {
    it('membuat hari libur (tutup lebih awal) → bentuk respons', async () => {
      const t = setup();
      const res = await t.svc.createHoliday(
        'owner1',
        { date: '2026-12-25', note: 'Natal', closesEarlyAt: '15:00' },
        wib('2026-12-01T10:00'),
      );
      expect(t.holidayCreate.mock.calls[0][0].data).toEqual({
        shopId: 'shop1',
        date: new Date('2026-12-25T00:00:00.000Z'),
        note: 'Natal',
        closesEarlyMinute: 900,
      });
      expect(res).toEqual({ id: 'h1', date: '2026-12-25', note: 'Natal', closesEarlyAt: '15:00' });
    });

    it('tanggal ganda → 409 CONFLICT', async () => {
      const t = setup();
      t.holidayCreate.mockRejectedValueOnce(
        Object.assign(new Error('unique'), {
          name: 'PrismaClientKnownRequestError',
          code: 'P2002',
        }),
      );
      const err = await errorOf(
        t.svc.createHoliday('owner1', { date: '2026-12-25' }, wib('2026-12-01T10:00')),
      );
      expect((err as AppException).code).toBe('CONFLICT');
      expect((err as AppException).getStatus()).toBe(409);
    });

    it('hapus milik warung lain / tidak ada → 404', async () => {
      const t = setup();
      t.holidayDeleteMany.mockResolvedValueOnce({ count: 0 });
      await expect(t.svc.deleteHoliday('owner1', 'hx')).rejects.toBeInstanceOf(NotFoundException);
      expect(t.holidayDeleteMany).toHaveBeenCalledWith({ where: { id: 'hx', shopId: 'shop1' } });
    });
  });
});

describe('ShopsService – kapasitas & terima otomatis', () => {
  function shopsService(opts: { max: number | null; active: number; autoAccept?: boolean }) {
    const queries: string[] = [];
    const tx = {
      $queryRaw: jest.fn((strings: TemplateStringsArray) => {
        queries.push(strings.join('?'));
        return Promise.resolve([{ max_active_orders: opts.max }]);
      }),
      order: { count: jest.fn(() => Promise.resolve(opts.active)) },
    };
    const prisma = {
      shop: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            ownerId: 'owner1',
            autoAccept: opts.autoAccept ?? true,
            defaultPrepMinutes: 20,
            maxActiveOrders: opts.max,
          }),
        ),
      },
      order: tx.order,
    } as unknown as PrismaService;
    const svc = new ShopsService(
      {} as ShopsRepository,
      prisma,
      {} as UploadsService,
      {} as PromoRulesReadService,
    );
    return { svc, tx: tx as unknown as Prisma.TransactionClient, queries, count: tx.order.count };
  }

  it('tanpa batas → tidak mengunci & tidak menghitung', async () => {
    const t = shopsService({ max: null, active: 99 });
    await t.svc.assertCapacity('shop1', t.tx);
    expect(t.queries.some((q) => q.includes('FOR UPDATE'))).toBe(false);
    expect(t.count).not.toHaveBeenCalled();
  });

  it('pesanan berjalan ≥ batas → 409 SHOP_BUSY (baris warung dikunci dulu)', async () => {
    const t = shopsService({ max: 3, active: 3 });
    const err = await errorOf(t.svc.assertCapacity('shop1', t.tx));
    expect((err as AppException).code).toBe('SHOP_BUSY');
    expect((err as AppException).getStatus()).toBe(409);
    expect(t.queries.some((q) => q.includes('FOR UPDATE'))).toBe(true);
    expect(t.count).toHaveBeenCalledWith({
      where: { shopId: 'shop1', status: { in: ['PENDING_MERCHANT', 'ACCEPTED', 'COOKING'] } },
    });
  });

  it('di bawah batas → lolos', async () => {
    const t = shopsService({ max: 3, active: 2 });
    await expect(t.svc.assertCapacity('shop1', t.tx)).resolves.toBeUndefined();
  });

  it('autoAcceptConfig: nonaktif → null; aktif → siap dalam bawaan; penuh → null', async () => {
    expect(
      await shopsService({ max: null, active: 0, autoAccept: false }).svc.autoAcceptConfig(
        'shop1',
        'o1',
      ),
    ).toBeNull();
    expect(
      await shopsService({ max: null, active: 0 }).svc.autoAcceptConfig('shop1', 'o1'),
    ).toEqual({ ownerId: 'owner1', prepMinutes: 20 });
    expect(await shopsService({ max: 2, active: 1 }).svc.autoAcceptConfig('shop1', 'o1')).toEqual({
      ownerId: 'owner1',
      prepMinutes: 20,
    });
    expect(
      await shopsService({ max: 2, active: 2 }).svc.autoAcceptConfig('shop1', 'o1'),
    ).toBeNull();
  });
});
