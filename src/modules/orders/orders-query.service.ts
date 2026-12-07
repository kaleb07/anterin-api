import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import type { CourierJobRef } from '@/common/types/courier-job';
import { wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Order, OrderItem, Prisma } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus } from '@/infrastructure/prisma/generated/enums';
import { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UsersService } from '@/modules/users/users.service';
import type {
  COURIER_TABS,
  CUSTOMER_TABS,
  CourierOrderResponse,
  MERCHANT_TABS,
  MerchantOrderResponse,
  MerchantOrdersOverview,
  OrderCourierResponse,
  OrderDeliveryResponse,
  OrderResponse,
} from './dto/order.dto';
import { courierProofs, courierReviews } from './courier-job-extras';
import {
  baseResponse,
  courierActions,
  courierStage,
  courierTimeline,
  estimateArrival,
  shortName,
  timeline,
} from './order-presenter';
import {
  ACTIVE_STATUSES,
  CANCELLED_STATUSES,
  COURIER_ACTIVE_STATUSES,
  canCustomerCancel,
} from './order-state-machine';
import type { ActorRef } from './orders.service';

/** Foto menu ikut dimuat agar item pesanan bisa menampilkan gambar aslinya (null bila tanpa foto). */
const itemPhoto = {
  menuItem: { select: { photo: { select: { publicId: true, version: true, format: true } } } },
} satisfies Prisma.OrderItemInclude;
export type OrderItemWithPhoto = OrderItem & {
  menuItem: { photo: { publicId: string; version: number | null; format: string | null } | null };
};
type OrderWithItems = Order & { items: OrderItemWithPhoto[] };

/** Titik jemput/antar + target berikutnya satu job (saran rute peta lacak). */
export interface RouteJobPoints {
  status: string;
  courierId: string | null;
  target: 'PICKUP' | 'DROP';
  pickup: { lat: number; lng: number };
  drop: { lat: number; lng: number };
}

/** Pekerjaan aktif kurir untuk tracking (siaran lokasi, ETA, jejak). */
export interface CourierJob {
  type: 'FOOD' | 'PARCEL';
  id: string;
  code: string;
  status: string;
  /** Tujuan berikutnya untuk ETA: titik jemput sebelum diambil, lalu titik antar. */
  target: 'PICKUP' | 'DROP';
  pickup: { lat: number; lng: number };
  drop: { lat: number; lng: number };
}

const withItems = {
  items: { orderBy: { id: 'asc' }, include: itemPhoto },
} satisfies Prisma.OrderInclude;

const CUSTOMER_TAB: Record<(typeof CUSTOMER_TABS)[number], OrderStatus[]> = {
  ACTIVE: [...ACTIVE_STATUSES],
  DONE: ['DELIVERED'],
  CANCELLED: [...CANCELLED_STATUSES],
};
const MERCHANT_TAB: Record<(typeof MERCHANT_TABS)[number], OrderStatus[]> = {
  NEW: ['PENDING_MERCHANT'],
  IN_PROGRESS: ['ACCEPTED', 'COOKING'],
  READY: ['READY'],
  DONE: ['PICKED_UP', 'DELIVERED'],
  CANCELLED: [...CANCELLED_STATUSES],
};
const COURIER_TAB: Record<(typeof COURIER_TABS)[number], OrderStatus[]> = {
  ACTIVE: [...COURIER_ACTIVE_STATUSES],
  DONE: ['DELIVERED'],
};

/** Bacaan pesanan per peran + ruang lingkup (scope) yang dipakai controller untuk anti-IDOR. */
@Injectable()
export class OrdersQueryService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shops: ShopsService,
    private readonly users: UsersService,
    private readonly partners: PartnerApplicationsService,
    private readonly deletion: AccountDeletionRegistry,
    private readonly uploads: UploadsService,
  ) {}

  /** URL CDN foto menu item pesanan (kecil, 240 px); null bila menu tidak berfoto. */
  readonly itemPhotoUrl = (i: OrderItemWithPhoto): string | null =>
    this.uploads.publicUrl(i.menuItem.photo, 240);

  onModuleInit(): void {
    // 12j: tidak bisa hapus akun selama ada pesanan berjalan (sebagai pelanggan, warung, atau kurir).
    this.deletion.registerCheck('orders', async (userId) => {
      const shopId = await this.shops.getOwnedShopId(userId).catch(() => null);
      const active = await this.prisma.order.count({
        where: {
          status: { in: [...ACTIVE_STATUSES] },
          OR: [{ customerId: userId }, { courierId: userId }, ...(shopId ? [{ shopId }] : [])],
        },
      });
      return active > 0 ? 'Masih ada pesanan yang berjalan.' : null;
    });
  }

  // ───────────── Scope (siapa boleh melihat apa) ─────────────

  customer(userId: string): ActorRef {
    return { role: 'CUSTOMER', userId, scope: { customerId: userId } };
  }

  async merchant(ownerId: string): Promise<ActorRef> {
    return {
      role: 'MERCHANT',
      userId: ownerId,
      scope: { shopId: await this.shops.getOwnedShopId(ownerId) },
    };
  }

  courier(userId: string): ActorRef {
    return { role: 'COURIER', userId, scope: { courierId: userId } };
  }

  // ───────────── Pelanggan ─────────────

  async listForCustomer(
    userId: string,
    q: { tab?: (typeof CUSTOMER_TABS)[number]; page: number; limit: number; skip: number },
  ): Promise<Paginated<OrderResponse>> {
    const where: Prisma.OrderWhereInput = {
      customerId: userId,
      ...(q.tab && { status: { in: CUSTOMER_TAB[q.tab] } }),
    };
    const [rows, total] = await this.page(where, q);
    return paginate(await this.toCustomer(rows), total, q);
  }

  async getForCustomer(userId: string, id: string): Promise<OrderResponse> {
    return (await this.toCustomer([await this.getScoped(this.customer(userId), id)]))[0];
  }

  async toCustomer(rows: OrderWithItems[]): Promise<OrderResponse[]> {
    const [couriers, shops, logos] = await Promise.all([
      this.couriers(rows),
      // Satu kueri untuk semua warung di halaman ini (relasi Restrict → warung selalu ada).
      this.shops.pickupInfos(rows.map((r) => r.shopId)),
      this.shops.logoUrls(rows.map((r) => r.shopId)),
    ]);
    const now = new Date();
    return rows.map((o) => ({
      ...baseResponse(o, 'CUSTOMER', this.itemPhotoUrl),
      shop: {
        id: o.shopId,
        name: o.shopName,
        address: shops.get(o.shopId)!.address,
        location: shops.get(o.shopId)!.location,
        logoUrl: logos.get(o.shopId) ?? null,
      },
      delivery: delivery(o),
      payment: {
        originalSubtotal: o.originalSubtotal,
        subtotal: o.subtotal,
        itemDiscount: o.itemDiscount,
        promoTitle: o.promoTitle,
        deliveryPromoTitle: o.deliveryPromoTitle,
        deliveryFee: o.deliveryFee,
        deliveryDiscount: o.deliveryDiscount,
        total: o.total,
        method: 'BALANCE' as const,
      },
      courier: o.courierId ? (couriers.get(o.courierId) ?? null) : null,
      canCancel: canCustomerCancel(o.status),
      merchantDeadline: o.merchantDeadline,
      eta: estimateArrival(o, now),
      timeline: timeline(o),
    }));
  }

  // ───────────── Warung ─────────────

  async listForMerchant(
    ownerId: string,
    q: { tab: (typeof MERCHANT_TABS)[number]; page: number; limit: number; skip: number },
  ): Promise<Paginated<MerchantOrderResponse>> {
    const actor = await this.merchant(ownerId);
    const where: Prisma.OrderWhereInput = {
      AND: [actor.scope, { status: { in: MERCHANT_TAB[q.tab] } }],
    };
    // Baru/diproses: paling lama dulu (antrean); riwayat: terbaru dulu.
    const oldestFirst = q.tab === 'NEW' || q.tab === 'IN_PROGRESS' || q.tab === 'READY';
    const [rows, total] = await this.page(where, q, oldestFirst ? 'asc' : 'desc');
    return paginate(await this.toMerchant(rows), total, q);
  }

  async getForMerchant(ownerId: string, id: string): Promise<MerchantOrderResponse> {
    return (await this.toMerchant([await this.getScoped(await this.merchant(ownerId), id)]))[0];
  }

  async overviewForMerchant(
    ownerId: string,
    now: Date = new Date(),
  ): Promise<MerchantOrdersOverview> {
    const { scope } = await this.merchant(ownerId);
    const count = (statuses: OrderStatus[]) =>
      this.prisma.order.count({ where: { AND: [scope, { status: { in: statuses } }] } });
    const startOfDay = new Date(wibParts(now).midnightMs);
    const [newCount, inProgress, ready, incoming, cancelled, today] = await Promise.all([
      count(MERCHANT_TAB.NEW),
      count(MERCHANT_TAB.IN_PROGRESS),
      count(MERCHANT_TAB.READY),
      this.prisma.order.findMany({
        where: { AND: [scope, { status: 'PENDING_MERCHANT' }] },
        include: withItems,
        orderBy: { createdAt: 'asc' },
        take: 10,
      }),
      this.prisma.order.findMany({
        where: {
          AND: [
            scope,
            {
              status: 'CANCELLED_BY_CUSTOMER',
              merchantAckAt: null,
              cancelledAt: { gte: new Date(now.getTime() - 24 * 3600_000) },
            },
          ],
        },
        include: withItems,
        orderBy: { cancelledAt: 'desc' },
        take: 10,
      }),
      this.prisma.order.aggregate({
        where: { AND: [scope, { status: 'DELIVERED', deliveredAt: { gte: startOfDay } }] },
        _sum: { subtotal: true, itemDiscount: true },
        _count: true,
      }),
    ]);
    return {
      counts: { new: newCount, inProgress, ready },
      incoming: await this.toMerchant(incoming),
      cancelledByCustomer: await this.toMerchant(cancelled),
      today: {
        sales: (today._sum.subtotal ?? 0) - (today._sum.itemDiscount ?? 0),
        orders: today._count,
      },
    };
  }

  async toMerchant(rows: OrderWithItems[]): Promise<MerchantOrderResponse[]> {
    const delivered = rows.filter((r) => r.status === 'DELIVERED').map((r) => r.id);
    const [couriers, customers, avatars, reviews] = await Promise.all([
      this.couriers(rows),
      this.names(rows.map((r) => r.customerId)),
      this.users.avatarUrls(rows.map((r) => r.customerId)),
      // Ulasan hanya ada untuk pesanan selesai.
      delivered.length
        ? this.prisma.shopReview.findMany({
            where: { orderId: { in: delivered } },
            select: {
              orderId: true,
              rating: true,
              tags: true,
              comment: true,
              reply: true,
              createdAt: true,
            },
          })
        : [],
    ]);
    const reviewOf = new Map(reviews.map(({ orderId, ...r }) => [orderId, r]));
    return rows.map((o) => {
      const base = baseResponse(o, 'MERCHANT', this.itemPhotoUrl);
      return {
        ...base,
        // "Serahkan ke kurir" baru muncul setelah ada kurir.
        actions: base.actions.filter((a) => a !== 'HAND_OVER' || o.courierId !== null),
        customerName: shortName(customers.get(o.customerId) ?? ''),
        customerAvatarUrl: avatars.get(o.customerId) ?? null,
        subtotal: o.subtotal,
        itemDiscount: o.itemDiscount,
        commissionPct: o.commissionPct,
        commission: o.subtotal - o.itemDiscount - o.merchantEarning,
        merchantEarning: o.merchantEarning,
        prepMinutes: o.prepMinutes,
        merchantDeadline: o.merchantDeadline,
        courier: o.courierId ? (couriers.get(o.courierId) ?? null) : null,
        acceptedAt: o.acceptedAt,
        cookingAt: o.cookingAt,
        readyAt: o.readyAt,
        pickedUpAt: o.pickedUpAt,
        review: reviewOf.get(o.id) ?? null,
      };
    });
  }

  // ───────────── Kurir ─────────────

  async listForCourier(
    userId: string,
    q: { tab: (typeof COURIER_TABS)[number]; page: number; limit: number; skip: number },
  ): Promise<Paginated<CourierOrderResponse>> {
    const where: Prisma.OrderWhereInput = { courierId: userId, status: { in: COURIER_TAB[q.tab] } };
    const [rows, total] = await this.page(where, q);
    return paginate(await this.toCourier(rows), total, q);
  }

  async getForCourier(userId: string, id: string): Promise<CourierOrderResponse> {
    return (await this.toCourier([await this.getScoped(this.courier(userId), id)]))[0];
  }

  /**
   * Kurir (K02/K04): tahap, tombol tahap, timeline dengan tempat, foto bukti (privat), ulasan.
   * Pendapatan Rp0 bila pesanan dibatalkan (pihak mana pun).
   */
  async toCourier(rows: OrderWithItems[]): Promise<CourierOrderResponse[]> {
    const assetIds = rows
      .flatMap((r) => [r.pickupProofAssetId, r.deliveryProofAssetId])
      .filter((x): x is string => !!x);
    const [pickups, assets, reviews, avatars] = await Promise.all([
      this.shops.pickupInfos(rows.map((r) => r.shopId)),
      assetIds.length
        ? this.prisma.uploadedAsset.findMany({ where: { id: { in: assetIds } } })
        : Promise.resolve([]),
      courierReviews(
        this.prisma,
        'FOOD',
        rows.map((r) => r.id),
      ),
      this.users.avatarUrls(rows.map((r) => r.customerId)),
    ]);
    const assetOf = new Map(assets.map((a) => [a.id, a]));
    return rows.map((o) => {
      const p = pickups.get(o.shopId)!;
      return {
        ...baseResponse(o, 'COURIER', this.itemPhotoUrl),
        actions: courierActions(o),
        stage: courierStage(o),
        pickup: { shopName: o.shopName, address: p.address, location: p.location, phone: p.phone },
        delivery: { ...delivery(o), receiverName: shortName(o.receiverName) },
        deliveryFee: o.deliveryFee,
        courierCutPct: o.courierCutPct,
        courierEarning: CANCELLED_STATUSES.includes(o.status) ? 0 : o.courierEarning,
        customerAvatarUrl: avatars.get(o.customerId) ?? null,
        readyAt: o.readyAt,
        arrivedAtPickupAt: o.courierArrivedPickupAt,
        pickedUpAt: o.pickedUpAt,
        arrivedAtDropAt: o.courierArrivedDropAt,
        deliveredAt: o.deliveredAt,
        timeline: courierTimeline(o),
        proofs: courierProofs(this.uploads, [
          {
            kind: 'PICKUP',
            asset: o.pickupProofAssetId ? assetOf.get(o.pickupProofAssetId) : null,
            at: o.pickedUpAt,
          },
          {
            kind: 'DELIVERY',
            asset: o.deliveryProofAssetId ? assetOf.get(o.deliveryProofAssetId) : null,
            at: o.deliveredAt,
          },
        ]),
        review: reviews.get(o.id) ?? null,
      };
    });
  }

  // ───────────── Bantuan ─────────────

  /** Status pesanan per id (riwayat saldo: Ditahan / Selesai / Dikembalikan). */
  async statusesByIds(ids: string[]): Promise<Map<string, OrderStatus>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.order.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  /** Pesanan pelanggan yang saldonya masih ditahan. */
  async activeIdsForCustomer(userId: string): Promise<string[]> {
    const rows = await this.prisma.order.findMany({
      where: { customerId: userId, status: { in: [...ACTIVE_STATUSES] } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Kurir (dari daftar) yang sedang membawa pesanan aktif — tidak ditawari order lain. */
  async busyCourierIds(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.order.findMany({
      where: {
        courierId: { in: ids },
        status: { in: [...COURIER_ACTIVE_STATUSES] },
      },
      select: { courierId: true },
      distinct: ['courierId'],
    });
    return new Set(rows.map((r) => r.courierId!));
  }

  /** Pesanan aktif kurir (paling awal ditugaskan), atau null. */
  async currentForCourier(courierId: string): Promise<CourierJobRef | null> {
    const o = await this.prisma.order.findFirst({
      where: { courierId, status: { in: [...COURIER_ACTIVE_STATUSES] } },
      orderBy: [{ courierAssignedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        status: true,
        courierAssignedAt: true,
        courierArrivedPickupAt: true,
        courierArrivedDropAt: true,
      },
    });
    if (!o) return null;
    return {
      type: 'FOOD',
      id: o.id,
      code: o.code,
      status: o.status,
      stage: courierStage(o),
      assignedAt: o.courierAssignedAt,
    };
  }

  /** Pesanan yang sedang dibawa/dijemput kurir. */
  async activeForCourier(courierId: string): Promise<CourierJob[]> {
    const rows = await this.prisma.order.findMany({
      where: { courierId, status: { in: [...COURIER_ACTIVE_STATUSES] } },
      select: {
        id: true,
        code: true,
        status: true,
        shopId: true,
        deliveryLat: true,
        deliveryLng: true,
      },
    });
    return Promise.all(
      rows.map(async (o) => ({
        type: 'FOOD' as const,
        id: o.id,
        code: o.code,
        status: o.status,
        target: o.status === 'PICKED_UP' ? ('DROP' as const) : ('PICKUP' as const),
        pickup: (await this.shops.pickupInfo(o.shopId)).location,
        drop: { lat: o.deliveryLat, lng: o.deliveryLng },
      })),
    );
  }

  /** Titik saran rute (peta lacak): warung → alamat antar, target sesuai status. */
  async routePoints(id: string): Promise<RouteJobPoints | null> {
    const o = await this.prisma.order.findUnique({
      where: { id },
      select: { status: true, courierId: true, shopId: true, deliveryLat: true, deliveryLng: true },
    });
    if (!o) return null;
    return {
      status: o.status,
      courierId: o.courierId,
      target: o.status === 'PICKED_UP' ? 'DROP' : 'PICKUP',
      pickup: (await this.shops.pickupInfo(o.shopId)).location,
      drop: { lat: o.deliveryLat, lng: o.deliveryLng },
    };
  }

  /** Siapa boleh berlangganan room tracking pesanan: pelanggan, warung, kurir yang ditugaskan. */
  async canWatch(user: { id: string; role: string }, id: string): Promise<boolean> {
    const o = await this.prisma.order.findUnique({
      where: { id },
      select: { customerId: true, courierId: true, shopId: true },
    });
    if (!o) return false;
    if (o.customerId === user.id || o.courierId === user.id) return true;
    if (user.role !== 'MERCHANT') return false;
    const shopId = await this.shops.getOwnedShopId(user.id).catch(() => null);
    return shopId === o.shopId;
  }

  async byIds(ids: string[]): Promise<OrderWithItems[]> {
    if (!ids.length) return [];
    return this.prisma.order.findMany({ where: { id: { in: ids } }, include: withItems });
  }

  async getScoped(actor: ActorRef, id: string): Promise<OrderWithItems> {
    const o = await this.prisma.order.findFirst({
      where: { AND: [actor.scope, { id }] },
      include: withItems,
    });
    if (!o) throw new NotFoundException();
    return o;
  }

  async getById(id: string): Promise<OrderWithItems> {
    const o = await this.prisma.order.findUnique({ where: { id }, include: withItems });
    if (!o) throw new NotFoundException();
    return o;
  }

  private page(
    where: Prisma.OrderWhereInput,
    q: { skip: number; limit: number },
    dir: 'asc' | 'desc' = 'desc',
  ): Promise<[OrderWithItems[], number]> {
    return Promise.all([
      this.prisma.order.findMany({
        where,
        include: withItems,
        orderBy: [{ createdAt: dir }, { id: dir }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.order.count({ where }),
    ]);
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    const users = await Promise.all(unique.map((id) => this.users.findById(id)));
    return new Map(unique.map((id, i) => [id, users[i]?.name ?? '']));
  }

  /** Kurir (nama singkat, kendaraan, HP untuk tombol telepon) — terlihat oleh pelanggan & warung pesanan itu. */
  private async couriers(rows: Order[]): Promise<Map<string, OrderCourierResponse>> {
    const ids = [...new Set(rows.map((r) => r.courierId).filter((x): x is string => !!x))];
    if (!ids.length) return new Map();
    const [vehicles, users, avatars] = await Promise.all([
      this.partners.courierVehicles(ids),
      Promise.all(ids.map((id) => this.users.findById(id))),
      this.users.avatarUrls(ids),
    ]);
    return new Map(
      ids.map((id, i) => {
        const v = vehicles.get(id);
        return [
          id,
          {
            id,
            name: shortName(users[i]?.name ?? ''),
            vehicle: v?.brand ?? '',
            plate: v?.plate ?? '',
            rating: v?.rating ?? null,
            phone: users[i]?.phone ?? null,
            avatarUrl: avatars.get(id) ?? null,
          },
        ];
      }),
    );
  }
}

function delivery(o: Order): OrderDeliveryResponse {
  return {
    label: o.deliveryLabel,
    address: o.deliveryAddress,
    detail: o.deliveryDetail,
    receiverName: o.receiverName,
    receiverPhone: o.receiverPhone,
    location: { lat: o.deliveryLat, lng: o.deliveryLng },
    courierNote: o.courierNote,
    distanceKm: Math.round(o.distanceMeters / 100) / 10,
  };
}
