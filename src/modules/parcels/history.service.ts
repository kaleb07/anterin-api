import { Injectable } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import { statusLabel as orderStatusLabel } from '@/modules/orders/order-presenter';
import { ACTIVE_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { REVIEW_WINDOW_MS } from '@/modules/reviews/reviews.service';
import type { CustomerHistoryQueryDto, HistoryItemResponse } from './dto/parcel.dto';
import { PARCEL_ACTIVE, PARCEL_SIZES } from './parcel-rules';
import { ParcelsQueryService } from './parcels-query.service';

interface Row {
  id: string;
  kind: 'FOOD' | 'PARCEL';
}

/** Riwayat gabungan (06): pesanan makanan + kirim barang, terbaru dulu, satu pagination. */
@Injectable()
export class HistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
  ) {}

  async list(userId: string, q: CustomerHistoryQueryDto): Promise<Paginated<HistoryItemResponse>> {
    const active = q.tab === 'ACTIVE';
    const food =
      q.tab === 'PARCEL'
        ? Prisma.empty
        : Prisma.sql`SELECT id, 'FOOD' AS kind, created_at FROM orders WHERE customer_id = ${userId}
            ${active ? Prisma.sql`AND status::text IN (${Prisma.join([...ACTIVE_STATUSES])})` : Prisma.empty}`;
    const parcel =
      q.tab === 'FOOD'
        ? Prisma.empty
        : Prisma.sql`SELECT id, 'PARCEL' AS kind, created_at FROM parcels WHERE sender_id = ${userId}
            ${active ? Prisma.sql`AND status::text IN (${Prisma.join([...PARCEL_ACTIVE])})` : Prisma.empty}`;
    const union =
      q.tab === 'PARCEL'
        ? parcel
        : q.tab === 'FOOD'
          ? food
          : Prisma.sql`${food} UNION ALL ${parcel}`;

    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT id, kind FROM (${union}) h ORDER BY created_at DESC, id DESC LIMIT ${q.limit} OFFSET ${q.skip}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM (${union}) h`,
    ]);

    const ids = (k: Row['kind']) => rows.filter((r) => r.kind === k).map((r) => r.id);
    const [orders, parcels, shopReviews, courierRatings] = await Promise.all([
      this.orders.byIds(ids('FOOD')),
      this.parcels.byIds(ids('PARCEL')),
      ids('FOOD').length
        ? this.prisma.shopReview.findMany({
            where: { orderId: { in: ids('FOOD') } },
            select: { orderId: true, rating: true },
          })
        : [],
      ids('PARCEL').length
        ? this.prisma.courierRating.findMany({
            where: { jobType: 'PARCEL', jobId: { in: ids('PARCEL') } },
            select: { jobId: true, rating: true },
          })
        : [],
    ]);
    const shopRating = new Map(shopReviews.map((r) => [r.orderId, r.rating]));
    const parcelRating = new Map(courierRatings.map((r) => [r.jobId, r.rating]));
    const now = Date.now();
    // Sama dengan aturan ReviewsService: selesai & maksimal 7 hari setelah diterima.
    const inWindow = (status: string, deliveredAt: Date | null) =>
      status === 'DELIVERED' && !!deliveredAt && now - deliveredAt.getTime() <= REVIEW_WINDOW_MS;
    const byId = new Map<string, HistoryItemResponse>();
    for (const o of orders) {
      const itemCount = o.items.filter((i) => !i.removedAt).reduce((s, i) => s + i.qty, 0);
      byId.set(o.id, {
        kind: 'FOOD',
        id: o.id,
        code: o.code,
        title: o.shopName,
        subtitle: `Makanan · ${itemCount} item`,
        status: o.status,
        statusLabel: orderStatusLabel(o.status, 'CUSTOMER'),
        active: ACTIVE_STATUSES.includes(o.status),
        total: o.total,
        createdAt: o.createdAt,
        rating: shopRating.get(o.id) ?? null,
        canReview: !shopRating.has(o.id) && inWindow(o.status, o.deliveredAt),
      });
    }
    for (const p of parcels) {
      byId.set(p.id, {
        kind: 'PARCEL',
        id: p.id,
        code: p.code,
        title: `Paket ke ${p.dropAddress.split(',')[0]}`,
        subtitle: `Kirim barang · ${PARCEL_SIZES[p.size].label.toLowerCase()}`,
        status: p.status,
        statusLabel: this.parcels.statusLabel(p.status),
        active: PARCEL_ACTIVE.includes(p.status),
        total: p.total,
        createdAt: p.createdAt,
        rating: parcelRating.get(p.id) ?? null,
        canReview:
          !parcelRating.has(p.id) && p.courierId !== null && inWindow(p.status, p.deliveredAt),
      });
    }
    return paginate(
      rows.map((r) => byId.get(r.id)).filter((x): x is HistoryItemResponse => !!x),
      Number(count[0]?.n ?? 0),
      q,
    );
  }
}
