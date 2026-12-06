import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { UploadsService } from '@/modules/uploads/uploads.service';
import type { ShopsRepository } from '../shops.repository';
import { ShopsService } from '../shops.service';

const item = (id: string, shopId: string, over: Record<string, unknown> = {}) => ({
  id,
  shopId,
  categoryId: 'c1',
  name: `Menu ${id}`,
  description: null,
  price: 20_000,
  isAvailable: true,
  isRecommended: false,
  sortOrder: 0,
  photo: null,
  ...over,
});

function setup(sold: Array<[string, number | null]>, rows: unknown[]) {
  const groupBy = jest
    .fn()
    .mockResolvedValue(sold.map(([menuItemId, qty]) => ({ menuItemId, _sum: { qty } })));
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = { orderItem: { groupBy }, menuItem: { findMany } };
  const svc = new ShopsService(
    {} as ShopsRepository,
    prisma as unknown as PrismaService,
    { publicUrl: () => null } as unknown as UploadsService,
    {} as never,
  );
  return { svc, groupBy, findMany };
}

describe('ShopsService.bestSellingMenuPreviews – menu terlaris beranda', () => {
  const since = new Date('2026-11-05T00:00:00Z');
  const now = new Date('2026-12-05T00:00:00Z');

  it('hanya menu terjual, urut jumlah terjual, per warung', async () => {
    const t = setup(
      [
        ['a', 5],
        ['b', 12],
        ['c', 0],
        ['d', 3],
      ],
      [item('a', 's1'), item('b', 's1'), item('d', 's2')],
    );
    const map = await t.svc.bestSellingMenuPreviews(['s1', 's2'], since, [], now);
    expect(map.get('s1')?.map((m) => m.id)).toEqual(['b', 'a']);
    expect(map.get('s2')?.map((m) => m.id)).toEqual(['d']);
    // Menu "c" (0 terjual) tidak diambil; menu dihapus / habis disaring di kueri.
    expect(t.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['a', 'b', 'd'] }, deletedAt: null, isAvailable: true },
      }),
    );
    // Hanya pesanan selesai dalam jendela, baris yang dihapus warung tidak dihitung.
    expect(t.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          removedAt: null,
          order: { shopId: { in: ['s1', 's2'] }, status: 'DELIVERED', deliveredAt: { gte: since } },
        },
      }),
    );
  });

  it('belum ada penjualan → kosong tanpa kueri menu', async () => {
    const t = setup([], []);
    await expect(t.svc.bestSellingMenuPreviews(['s1'], since, [], now)).resolves.toEqual(new Map());
    expect(t.findMany).not.toHaveBeenCalled();
  });
});
