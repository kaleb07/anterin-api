import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ShopReview } from '@/infrastructure/prisma/generated/client';
import { shortName } from '@/modules/orders/order-presenter';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { UsersService } from '@/modules/users/users.service';

/** Ulasan bisa diberikan sampai 7 hari setelah pesanan selesai. */
export const REVIEW_WINDOW_MS = 7 * 86_400_000;
import {
  COURIER_REVIEW_TAGS,
  COURIER_TAGS_BY_RATING,
  SHOP_TAGS_BY_RATING,
  invalidTags,
} from './review-tags';

export { COURIER_REVIEW_TAGS, SHOP_REVIEW_TAGS } from './review-tags';

export interface RatingInput {
  rating: number;
  tags: string[];
  comment?: string;
}

export interface ShopReviewItem {
  id: string;
  /** "Sinta R." — nama depan + inisial. */
  customerName: string;
  /** Foto profil pelanggan; null → inisial. */
  customerAvatarUrl: string | null;
  /** Menu pertama pesanan ("Bakmi ayam pangsit"). */
  itemName: string | null;
  rating: number;
  tags: string[];
  comment: string | null;
  reply: string | null;
  repliedAt: Date | null;
  createdAt: Date;
}

/** Rating kurir untuk kurir itu sendiri (K-ulasan): bintang + tag + ulasan teks (opsional). */
export interface CourierReviewItem {
  id: string;
  jobType: 'FOOD' | 'PARCEL';
  jobId: string;
  /** Kode pesanan/kiriman ("ANT-2381"); null bila datanya sudah tidak ada. */
  code: string | null;
  /** "Sinta R." — nama depan + inisial. */
  customerName: string;
  /** Foto profil pelanggan; null → inisial. */
  customerAvatarUrl: string | null;
  rating: number;
  tags: string[];
  comment: string | null;
  createdAt: Date;
}

export interface ReviewSummary {
  average: number | null;
  count: number;
  /** Persentase per bintang 5..1 (M09). */
  distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
}

/**
 * Rating & ulasan (06b, M09): ulasan warung tampil publik (nama depan + inisial), rating kurir
 * hanya untuk tim Antarin (yang tampil ke pelanggan hanya rata-ratanya).
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
    private readonly shops: ShopsService,
    private readonly partners: PartnerApplicationsService,
    private readonly users: UsersService,
  ) {}

  async reviewOrder(
    customerId: string,
    orderId: string,
    input: { shop: RatingInput; courier?: RatingInput },
    now: Date = new Date(),
  ): Promise<{ shopReviewId: string; courierRated: boolean }> {
    const o = await this.orders.getById(orderId).catch(() => null);
    if (!o || o.customerId !== customerId) throw new NotFoundException();
    this.assertReviewable(o.status, o.deliveredAt, now);
    if (input.courier && !o.courierId) throw this.notAllowed('NO_COURIER');
    this.assertTags('shop', input.shop);
    if (input.courier) this.assertTags('courier', input.courier);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const review = await tx.shopReview.create({
          data: {
            orderId,
            shopId: o.shopId,
            customerId,
            rating: input.shop.rating,
            tags: input.shop.tags,
            comment: input.shop.comment ?? null,
          },
        });
        await this.shops.addRating(o.shopId, input.shop.rating, tx);
        if (input.courier && o.courierId) {
          await tx.courierRating.create({
            data: {
              jobType: 'FOOD',
              jobId: orderId,
              courierId: o.courierId,
              customerId,
              rating: input.courier.rating,
              tags: input.courier.tags,
              comment: input.courier.comment ?? null,
            },
          });
          await this.partners.addCourierRating(o.courierId, input.courier.rating, tx);
        }
        return { shopReviewId: review.id, courierRated: !!input.courier };
      });
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002')
        throw this.notAllowed('ALREADY_REVIEWED');
      throw err;
    }
  }

  async reviewParcel(
    senderId: string,
    parcelId: string,
    courier: RatingInput,
    now: Date = new Date(),
  ): Promise<void> {
    const p = (await this.parcels.byIds([parcelId]))[0];
    if (!p || p.senderId !== senderId) throw new NotFoundException();
    this.assertReviewable(p.status, p.deliveredAt, now);
    this.assertTags('courier', courier);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.courierRating.create({
          data: {
            jobType: 'PARCEL',
            jobId: parcelId,
            courierId: p.courierId!,
            customerId: senderId,
            rating: courier.rating,
            tags: courier.tags,
            comment: courier.comment ?? null,
          },
        });
        await this.partners.addCourierRating(p.courierId!, courier.rating, tx);
      });
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002')
        throw this.notAllowed('ALREADY_REVIEWED');
      throw err;
    }
  }

  /** Status ulasan pesanan (06c "Beri ulasan" tampil bila canReview). */
  async orderReviewState(customerId: string, orderId: string, now: Date = new Date()) {
    const o = await this.orders.getById(orderId).catch(() => null);
    if (!o || o.customerId !== customerId) throw new NotFoundException();
    const [shop, courier] = await Promise.all([
      this.prisma.shopReview.findUnique({ where: { orderId } }),
      this.prisma.courierRating.findUnique({
        where: { jobType_jobId: { jobType: 'FOOD', jobId: orderId } },
      }),
    ]);
    const open =
      o.status === 'DELIVERED' &&
      !!o.deliveredAt &&
      now.getTime() - o.deliveredAt.getTime() <= REVIEW_WINDOW_MS;
    return {
      canReview: open && !shop,
      shop: shop
        ? { rating: shop.rating, tags: shop.tags, comment: shop.comment, reply: shop.reply }
        : null,
      courier: courier
        ? { rating: courier.rating, tags: courier.tags, comment: courier.comment }
        : null,
    };
  }

  // ───────────── Ulasan warung (publik & M09) ─────────────

  async listForShop(
    shopId: string,
    q: { page: number; limit: number; skip: number },
  ): Promise<Paginated<ShopReviewItem> & { summary: ReviewSummary }> {
    const where = { shopId };
    const [rows, total, groups] = await Promise.all([
      this.prisma.shopReview.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.shopReview.count({ where }),
      this.prisma.shopReview.groupBy({ by: ['rating'], where, _count: true }),
    ]);
    return { ...paginate(await this.toItems(rows), total, q), summary: summaryOf(groups) };
  }

  async listForMerchant(ownerId: string, q: { page: number; limit: number; skip: number }) {
    return this.listForShop(await this.shops.getOwnedShopId(ownerId), q);
  }

  /**
   * Ulasan untuk kurir yang sedang masuk (terbaru dulu) + ringkasan bintang + jumlah per tag.
   * Hanya rating miliknya sendiri; pelanggan ditampilkan "Sinta R." seperti di detail riwayat.
   */
  async listForCourier(
    courierId: string,
    q: { page: number; limit: number; skip: number },
  ): Promise<
    Paginated<CourierReviewItem> & {
      summary: ReviewSummary;
      tags: { tag: string; count: number }[];
    }
  > {
    const where = { courierId };
    const [rows, total, groups, tagRows] = await Promise.all([
      this.prisma.courierRating.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.courierRating.count({ where }),
      this.prisma.courierRating.groupBy({ by: ['rating'], where, _count: true }),
      this.prisma.$queryRaw<{ tag: string; count: number }[]>`
        SELECT tag, COUNT(*)::int AS count
        FROM courier_ratings, unnest(tags) AS tag
        WHERE courier_id = ${courierId}
        GROUP BY tag`,
    ]);
    const ids = (type: 'FOOD' | 'PARCEL') =>
      rows.filter((r) => r.jobType === type).map((r) => r.jobId);
    const [orders, parcels, users] = await Promise.all([
      this.prisma.order.findMany({
        where: { id: { in: ids('FOOD') } },
        select: { id: true, code: true },
      }),
      this.prisma.parcel.findMany({
        where: { id: { in: ids('PARCEL') } },
        select: { id: true, code: true },
      }),
      this.prisma.user.findMany({
        where: { id: { in: [...new Set(rows.map((r) => r.customerId))] } },
        select: { id: true, name: true },
      }),
    ]);
    const codeOf = new Map([
      ...orders.map((o) => [`FOOD:${o.id}`, o.code] as const),
      ...parcels.map((p) => [`PARCEL:${p.id}`, p.code] as const),
    ]);
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    const avatars = await this.users.avatarUrls(rows.map((r) => r.customerId));
    const items: CourierReviewItem[] = rows.map((r) => ({
      id: r.id,
      jobType: r.jobType,
      jobId: r.jobId,
      code: codeOf.get(`${r.jobType}:${r.jobId}`) ?? null,
      customerName: shortName(nameOf.get(r.customerId) ?? 'Pengguna'),
      customerAvatarUrl: avatars.get(r.customerId) ?? null,
      rating: r.rating,
      tags: r.tags,
      comment: r.comment,
      createdAt: r.createdAt,
    }));
    const tagCount = new Map(tagRows.map((t) => [t.tag, Number(t.count)]));
    return {
      ...paginate(items, total, q),
      summary: summaryOf(groups),
      // Semua tag baku (bintang 5 → 1) selalu ada (0 bila belum pernah dipilih), urut sesuai daftar.
      tags: COURIER_REVIEW_TAGS.map((tag) => ({ tag, count: tagCount.get(tag) ?? 0 })),
    };
  }

  /** "Balas ulasan" (M09) — balasan bisa diubah. */
  async reply(ownerId: string, reviewId: string, reply: string): Promise<ShopReviewItem> {
    const shopId = await this.shops.getOwnedShopId(ownerId);
    const r = await this.prisma.shopReview.updateMany({
      where: { id: reviewId, shopId },
      data: { reply, repliedAt: new Date() },
    });
    if (r.count !== 1) throw new NotFoundException();
    const row = await this.prisma.shopReview.findUniqueOrThrow({ where: { id: reviewId } });
    return (await this.toItems([row]))[0];
  }

  private async toItems(rows: ShopReview[]): Promise<ShopReviewItem[]> {
    const [orders, users, avatars] = await Promise.all([
      this.orders.byIds(rows.map((r) => r.orderId)),
      Promise.all([...new Set(rows.map((r) => r.customerId))].map((id) => this.users.findById(id))),
      this.users.avatarUrls(rows.map((r) => r.customerId)),
    ]);
    const itemOf = new Map(
      orders.map((o) => [o.id, o.items.find((i) => !i.removedAt)?.name ?? null]),
    );
    const nameOf = new Map(users.filter((u) => !!u).map((u) => [u.id, u.name]));
    return rows.map((r) => ({
      id: r.id,
      customerName: shortName(nameOf.get(r.customerId) ?? 'Pengguna'),
      customerAvatarUrl: avatars.get(r.customerId) ?? null,
      itemName: itemOf.get(r.orderId) ?? null,
      rating: r.rating,
      tags: r.tags,
      comment: r.comment,
      reply: r.reply,
      repliedAt: r.repliedAt,
      createdAt: r.createdAt,
    }));
  }

  /** Tag harus milik bintang yang dipilih (4–5: hal yang disukai · 1–3: yang perlu diperbaiki). */
  private assertTags(target: 'shop' | 'courier', input: RatingInput): void {
    const byRating = target === 'shop' ? SHOP_TAGS_BY_RATING : COURIER_TAGS_BY_RATING;
    const bad = invalidTags(byRating, input.rating, input.tags);
    if (!bad.length) return;
    throw new AppException(
      ErrorCode.VALIDATION_ERROR,
      'Tag ulasan tidak sesuai dengan bintang yang dipilih.',
      HttpStatus.BAD_REQUEST,
      [
        {
          field: `${target}.tags`,
          messages: [`Tidak cocok untuk bintang ${input.rating}: ${bad.join(', ')}.`],
        },
      ],
    );
  }

  private assertReviewable(status: string, deliveredAt: Date | null, now: Date): void {
    if (status !== 'DELIVERED' || !deliveredAt) throw this.notAllowed('NOT_DELIVERED');
    if (now.getTime() - deliveredAt.getTime() > REVIEW_WINDOW_MS)
      throw this.notAllowed('WINDOW_CLOSED');
  }

  private notAllowed(reason: string): AppException {
    const message: Record<string, string> = {
      NOT_DELIVERED: 'Ulasan hanya untuk pesanan yang sudah selesai.',
      WINDOW_CLOSED: 'Batas memberi ulasan 7 hari sudah lewat.',
      ALREADY_REVIEWED: 'Pesanan ini sudah kamu ulas.',
      NO_COURIER: 'Pesanan ini tidak punya kurir.',
    };
    return new AppException(
      ErrorCode.REVIEW_NOT_ALLOWED,
      message[reason] ?? 'Ulasan tidak bisa dikirim.',
      HttpStatus.CONFLICT,
      {
        reason,
      },
    );
  }
}

function summaryOf(groups: { rating: number; _count: number }[]): ReviewSummary {
  const count = groups.reduce((s, g) => s + g._count, 0);
  const sum = groups.reduce((s, g) => s + g.rating * g._count, 0);
  const pct = (star: number) =>
    count ? Math.round(((groups.find((g) => g.rating === star)?._count ?? 0) / count) * 100) : 0;
  return {
    average: count ? Math.round((sum / count) * 10) / 10 : null,
    count,
    distribution: { '5': pct(5), '4': pct(4), '3': pct(3), '2': pct(2), '1': pct(1) },
  };
}
