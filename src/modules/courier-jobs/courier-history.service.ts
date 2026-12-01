import { Injectable } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { shortAddress } from '@/common/types/courier-job';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { Prisma } from '@/infrastructure/prisma/generated/client';
import { statusLabel as orderStatusLabel } from '@/modules/orders/order-presenter';
import { CANCELLED_STATUSES } from '@/modules/orders/order-state-machine';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { PARCEL_CANCELLED } from '@/modules/parcels/parcel-rules';
import {
  ParcelsQueryService,
  courierParcelStatusLabel,
} from '@/modules/parcels/parcels-query.service';
import type { CourierJobItemResponse, CourierJobsQueryDto } from './dto/courier-jobs.dto';

interface Row {
  id: string;
  kind: 'FOOD' | 'PARCEL';
}

const km = (meters: number) => Math.round(meters / 100) / 10;

/**
 * Riwayat kurir gabungan (K04): makanan + kiriman yang pernah ditugaskan ke kurir ini — termasuk
 * yang dibatalkan setelah ditugaskan (pelanggan/pengirim/admin) — terbaru dulu menurut waktu
 * selesai/batal/dibuat, satu pagination.
 */
@Injectable()
export class CourierHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
  ) {}

  async list(
    courierId: string,
    q: Pick<CourierJobsQueryDto, 'type' | 'status' | 'page' | 'limit' | 'skip'>,
  ): Promise<Paginated<CourierJobItemResponse>> {
    const foodStatus =
      q.status === 'DONE'
        ? Prisma.sql`AND status::text = 'DELIVERED'`
        : q.status === 'CANCELLED'
          ? Prisma.sql`AND status::text IN (${Prisma.join([...CANCELLED_STATUSES])})`
          : Prisma.empty;
    const parcelStatus =
      q.status === 'DONE'
        ? Prisma.sql`AND status::text = 'DELIVERED'`
        : q.status === 'CANCELLED'
          ? Prisma.sql`AND status::text IN (${Prisma.join([...PARCEL_CANCELLED])})`
          : Prisma.empty;
    const food = Prisma.sql`SELECT id, 'FOOD' AS kind, COALESCE(delivered_at, cancelled_at, created_at) AS at
      FROM orders WHERE courier_id = ${courierId} ${foodStatus}`;
    const parcel = Prisma.sql`SELECT id, 'PARCEL' AS kind, COALESCE(delivered_at, cancelled_at, created_at) AS at
      FROM parcels WHERE courier_id = ${courierId} ${parcelStatus}`;
    const union =
      q.type === 'FOOD'
        ? food
        : q.type === 'PARCEL'
          ? parcel
          : Prisma.sql`${food} UNION ALL ${parcel}`;

    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<Row[]>`
        SELECT id, kind FROM (${union}) h ORDER BY at DESC, id DESC LIMIT ${q.limit} OFFSET ${q.skip}`,
      this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM (${union}) h`,
    ]);

    const ids = (k: Row['kind']) => rows.filter((r) => r.kind === k).map((r) => r.id);
    const [orders, parcels, ratings] = await Promise.all([
      this.orders.byIds(ids('FOOD')),
      this.parcels.byIds(ids('PARCEL')),
      rows.length
        ? this.prisma.courierRating.findMany({
            where: { OR: rows.map((r) => ({ jobType: r.kind, jobId: r.id })) },
            select: { jobType: true, jobId: true, rating: true },
          })
        : Promise.resolve([]),
    ]);
    const ratingOf = new Map(ratings.map((r) => [`${r.jobType}:${r.jobId}`, r.rating]));
    const byId = new Map<string, CourierJobItemResponse>();
    for (const o of orders) {
      const cancelled = CANCELLED_STATUSES.includes(o.status);
      byId.set(`FOOD:${o.id}`, {
        type: 'FOOD',
        id: o.id,
        code: o.code,
        status: o.status,
        statusLabel: orderStatusLabel(o.status, 'COURIER'),
        title: `${o.shopName} → ${shortAddress(o.deliveryAddress)}`,
        at: o.deliveredAt ?? o.cancelledAt ?? o.createdAt,
        distanceKm: km(o.distanceMeters),
        earning: cancelled ? 0 : o.courierEarning,
        rating: ratingOf.get(`FOOD:${o.id}`) ?? null,
      });
    }
    for (const p of parcels) {
      const cancelled = PARCEL_CANCELLED.includes(p.status);
      byId.set(`PARCEL:${p.id}`, {
        type: 'PARCEL',
        id: p.id,
        code: p.code,
        status: p.status,
        statusLabel: courierParcelStatusLabel(p.status),
        title: `Paket ke ${shortAddress(p.dropAddress)}`,
        at: p.deliveredAt ?? p.cancelledAt ?? p.createdAt,
        distanceKm: km(p.distanceMeters),
        earning: cancelled ? 0 : p.courierEarning,
        rating: ratingOf.get(`PARCEL:${p.id}`) ?? null,
      });
    }
    return paginate(
      rows
        .map((r) => byId.get(`${r.kind}:${r.id}`))
        .filter((x): x is CourierJobItemResponse => !!x),
      Number(count[0]?.n ?? 0),
      q,
    );
  }
}
