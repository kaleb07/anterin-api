import { AppException } from '@/common/exceptions/app.exception';
import type { OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import type { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import type { ShopsService } from '@/modules/shops/shops.service';
import type { UsersService } from '@/modules/users/users.service';
import type { PrismaService } from '@/infrastructure/prisma/prisma.service';
import {
  COURIER_REVIEW_TAGS,
  COURIER_TAGS_BY_RATING,
  SHOP_REVIEW_TAGS,
  SHOP_TAGS_BY_RATING,
  invalidTags,
} from '../review-tags';
import { ReviewsService } from '../reviews.service';

const NOW = new Date('2026-12-04T05:00:00.000Z');
const DELIVERED = new Date('2026-12-03T05:00:00.000Z');

function setup() {
  const tx = {
    shopReview: { create: jest.fn().mockResolvedValue({ id: 'sr1' }) },
    courierRating: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const orders = {
    getById: jest.fn().mockResolvedValue({
      id: 'o1',
      customerId: 'u1',
      shopId: 's1',
      courierId: 'k1',
      status: 'DELIVERED',
      deliveredAt: DELIVERED,
    }),
  };
  const parcels = {
    byIds: jest
      .fn()
      .mockResolvedValue([
        { id: 'p1', senderId: 'u1', courierId: 'k1', status: 'DELIVERED', deliveredAt: DELIVERED },
      ]),
  };
  const shops = { addRating: jest.fn() };
  const partners = { addCourierRating: jest.fn() };
  const svc = new ReviewsService(
    prisma as unknown as PrismaService,
    orders as unknown as OrdersQueryService,
    parcels as unknown as ParcelsQueryService,
    shops as unknown as ShopsService,
    partners as unknown as PartnerApplicationsService,
    {} as UsersService,
  );
  return { svc, tx };
}

describe('Tag ulasan per bintang', () => {
  it('setiap bintang 1–5 punya tag sendiri untuk warung & kurir', () => {
    for (const star of [1, 2, 3, 4, 5] as const) {
      expect(SHOP_TAGS_BY_RATING[star].length).toBeGreaterThan(0);
      expect(COURIER_TAGS_BY_RATING[star].length).toBeGreaterThan(0);
    }
    // Bintang rendah memakai tag "perlu diperbaiki", bukan tag pujian.
    expect(SHOP_TAGS_BY_RATING[1]).not.toContain('Enak');
    expect(COURIER_TAGS_BY_RATING[2]).not.toContain('Ramah');
  });

  it('daftar gabungan tanpa duplikat (validasi DTO)', () => {
    expect(new Set(SHOP_REVIEW_TAGS).size).toBe(SHOP_REVIEW_TAGS.length);
    expect(new Set(COURIER_REVIEW_TAGS).size).toBe(COURIER_REVIEW_TAGS.length);
  });

  it('invalidTags: tag milik bintang lain terdeteksi', () => {
    expect(invalidTags(SHOP_TAGS_BY_RATING, 5, ['Enak', 'Porsi pas'])).toEqual([]);
    expect(invalidTags(SHOP_TAGS_BY_RATING, 1, ['Enak', 'Tidak enak'])).toEqual(['Enak']);
  });
});

describe('ReviewsService – ulasan teks & tag kurir', () => {
  it('pesanan: teks ulasan kurir disimpan, tag bintang rendah diterima', async () => {
    const { svc, tx } = setup();
    await svc.reviewOrder(
      'u1',
      'o1',
      {
        shop: { rating: 2, tags: ['Kurang enak'] },
        courier: { rating: 1, tags: ['Sangat terlambat'], comment: 'Datang satu jam kemudian.' },
      },
      NOW,
    );
    expect(tx.courierRating.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rating: 1,
        tags: ['Sangat terlambat'],
        comment: 'Datang satu jam kemudian.',
      }),
    });
  });

  it('kiriman: teks ulasan kurir disimpan; tanpa teks → null', async () => {
    const { svc, tx } = setup();
    await svc.reviewParcel('u1', 'p1', { rating: 5, tags: ['Ramah'], comment: 'Mantap.' }, NOW);
    expect(tx.courierRating.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ comment: 'Mantap.' }),
    });
    await svc.reviewParcel('u1', 'p1', { rating: 4, tags: [] }, NOW);
    expect(tx.courierRating.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ comment: null }),
    });
  });

  it('tag tidak cocok dengan bintang → 400 VALIDATION_ERROR, tidak tersimpan', async () => {
    const { svc, tx } = setup();
    await expect(
      svc.reviewParcel('u1', 'p1', { rating: 1, tags: ['Ramah'] }, NOW),
    ).rejects.toBeInstanceOf(AppException);
    await expect(
      svc.reviewOrder('u1', 'o1', { shop: { rating: 5, tags: ['Tidak enak'] } }, NOW),
    ).rejects.toMatchObject({ status: 400 });
    expect(tx.courierRating.create).not.toHaveBeenCalled();
    expect(tx.shopReview.create).not.toHaveBeenCalled();
  });
});
