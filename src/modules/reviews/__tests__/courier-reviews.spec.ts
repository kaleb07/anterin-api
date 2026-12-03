import { ReviewsService } from '../reviews.service';

function setup() {
  const at = new Date('2026-12-01T03:00:00.000Z');
  const prisma = {
    courierRating: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'r1',
          jobType: 'FOOD',
          jobId: 'o1',
          courierId: 'c1',
          customerId: 'u1',
          rating: 5,
          tags: ['Ramah', 'Cepat'],
          createdAt: at,
        },
        {
          id: 'r2',
          jobType: 'PARCEL',
          jobId: 'p1',
          courierId: 'c1',
          customerId: 'u2',
          rating: 3,
          tags: [],
          createdAt: at,
        },
      ]),
      count: jest.fn().mockResolvedValue(2),
      groupBy: jest.fn().mockResolvedValue([
        { rating: 5, _count: 1 },
        { rating: 3, _count: 1 },
      ]),
    },
    $queryRaw: jest.fn().mockResolvedValue([
      { tag: 'Ramah', count: 1 },
      { tag: 'Cepat', count: 1 },
    ]),
    order: { findMany: jest.fn().mockResolvedValue([{ id: 'o1', code: 'ANT-2381' }]) },
    parcel: { findMany: jest.fn().mockResolvedValue([]) },
    user: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'u1', name: 'Sinta Rahmawati' },
        { id: 'u2', name: 'Rio' },
      ]),
    },
  };
  const svc = new ReviewsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { avatarUrls: () => Promise.resolve(new Map([['u1', 'https://cdn/u1.jpg']])) } as never,
  );
  return { svc, prisma };
}

describe('ReviewsService.listForCourier', () => {
  it('hanya rating milik kurir, terbaru dulu, dengan kode, nama singkat, ringkasan & tag', async () => {
    const { svc, prisma } = setup();
    const r = await svc.listForCourier('c1', { page: 1, limit: 20, skip: 0 });

    expect(prisma.courierRating.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { courierId: 'c1' },
        orderBy: { createdAt: 'desc' },
        skip: 0,
        take: 20,
      }),
    );
    expect(r.items[0]).toMatchObject({
      jobType: 'FOOD',
      code: 'ANT-2381',
      customerName: 'Sinta R.',
      customerAvatarUrl: 'https://cdn/u1.jpg',
      rating: 5,
      tags: ['Ramah', 'Cepat'],
    });
    // Kiriman yang datanya sudah tidak ada → kode null, tetap tampil.
    expect(r.items[1]).toMatchObject({
      jobType: 'PARCEL',
      code: null,
      rating: 3,
      customerAvatarUrl: null,
    });
    expect(r.summary).toEqual({
      average: 4,
      count: 2,
      distribution: { '5': 50, '4': 0, '3': 50, '2': 0, '1': 0 },
    });
    expect(r.tags).toEqual([
      { tag: 'Ramah', count: 1 },
      { tag: 'Cepat', count: 1 },
      { tag: 'Hati-hati', count: 0 },
      { tag: 'Tepat titik antar', count: 0 },
    ]);
    expect(r.meta).toMatchObject({ page: 1, total: 2 });
  });

  it('belum ada rating → rata-rata null, semua tag 0', async () => {
    const { svc, prisma } = setup();
    prisma.courierRating.findMany.mockResolvedValue([]);
    prisma.courierRating.count.mockResolvedValue(0);
    prisma.courierRating.groupBy.mockResolvedValue([]);
    prisma.$queryRaw.mockResolvedValue([]);
    const r = await svc.listForCourier('c1', { page: 1, limit: 20, skip: 0 });
    expect(r.items).toEqual([]);
    expect(r.summary.average).toBeNull();
    expect(r.tags.every((t) => t.count === 0)).toBe(true);
  });
});
