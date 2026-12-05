import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { ShopsRepository } from '../shops.repository';
import { ShopsService } from '../shops.service';

/** 2026-11-23 = Senin. Jam WIB → Date. */
const wib = (s: string) => new Date(`${s}:00+07:00`);
// Senin–Jumat 08:00–22:00.
const hours = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  shopId: 'shop1',
  dayOfWeek,
  openMinute: 480,
  closeMinute: 1320,
}));

function setup() {
  const update = jest.fn().mockResolvedValue({});
  const prisma = { shop: { findUnique: jest.fn(), update } };
  const repo = {
    hoursFor: jest.fn().mockResolvedValue(hours),
    operationalFor: jest.fn().mockResolvedValue(new Map()),
  };
  const svc = new ShopsService(
    repo as unknown as ShopsRepository,
    prisma as unknown as PrismaService,
    {} as UploadsService,
    {} as never,
  );
  jest.spyOn(svc, 'getOwnedShopId').mockResolvedValue('shop1');
  jest.spyOn(svc, 'getMerchantShop').mockResolvedValue({ id: 'shop1' } as never);
  return { svc, update };
}

describe('ShopsService.setStatus – buka manual di luar jam', () => {
  afterEach(() => jest.useRealTimers());

  it('"Buka" setelah jam tutup (22:30) → manualOpenAt = sekarang', async () => {
    jest.useFakeTimers({ now: wib('2026-11-23T22:30') });
    const t = setup();
    await t.svc.setStatus('owner1', 'OPEN');
    expect(t.update).toHaveBeenCalledWith({
      where: { id: 'shop1' },
      data: { opStatus: 'OPEN', breakUntil: null, manualOpenAt: wib('2026-11-23T22:30') },
    });
  });

  it('"Buka" di dalam jam operasional → tanpa buka manual (jadwal yang berlaku)', async () => {
    jest.useFakeTimers({ now: wib('2026-11-23T12:00') });
    const t = setup();
    await t.svc.setStatus('owner1', 'OPEN');
    expect(t.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ manualOpenAt: null }) as unknown }),
    );
  });

  it('"Tutup" → manualOpenAt dikosongkan', async () => {
    jest.useFakeTimers({ now: wib('2026-11-23T23:00') });
    const t = setup();
    await t.svc.setStatus('owner1', 'CLOSED');
    expect(t.update).toHaveBeenCalledWith({
      where: { id: 'shop1' },
      data: { opStatus: 'CLOSED', breakUntil: null, manualOpenAt: null },
    });
  });
});
