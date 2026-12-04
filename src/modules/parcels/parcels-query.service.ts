import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { type Paginated, paginate } from '@/common/dto/pagination.dto';
import { type CourierJobRef, shortAddress } from '@/common/types/courier-job';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Parcel, Prisma, UploadedAsset } from '@/infrastructure/prisma/generated/client';
import type { ParcelGoodsType, ParcelStatus } from '@/infrastructure/prisma/generated/enums';
import { courierProofs, courierReviews } from '@/modules/orders/courier-job-extras';
import type {
  CourierTimelineStep,
  OrderCourierResponse,
  OrderEtaResponse,
} from '@/modules/orders/dto/order.dto';
import { ETA_WINDOW_MINUTES, shortName } from '@/modules/orders/order-presenter';
import type { RouteJobPoints, CourierJob } from '@/modules/orders/orders-query.service';
import { PartnerApplicationsService } from '@/modules/partners/partner-applications.service';
import { UploadsService } from '@/modules/uploads/uploads.service';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UsersService } from '@/modules/users/users.service';
import type {
  COURIER_PARCEL_TABS,
  CourierParcelResponse,
  ParcelOptionsResponse,
  ParcelResponse,
  ParcelTimelineStep,
  PublicTrackingResponse,
} from './dto/parcel.dto';
import {
  type CourierParcelAction,
  type ParcelActor,
  PARCEL_ACTIVE,
  PARCEL_CANCELLED,
  PARCEL_COURIER_ACTIVE,
  PARCEL_SIZES,
  PIN_MAX_ATTEMPTS,
  parcelActions,
  parcelCourierStage,
} from './parcel-rules';
import { type ParcelActorRef, ParcelsService } from './parcels.service';
import { SettingsService } from '@/modules/settings/settings.service';

type ParcelWithProof = Parcel & {
  pickupProof: UploadedAsset | null;
  deliveryProof: UploadedAsset | null;
};
const withProofs = { pickupProof: true, deliveryProof: true } satisfies Prisma.ParcelInclude;

/** Bagian live halaman lacak publik — diisi TrackingService (Redis), sudah difilter privasi. */
export type PublicLiveTracking = Pick<
  PublicTrackingResponse,
  'courierLocation' | 'route' | 'etaMinutes'
>;

const SENDER_LABEL: Record<ParcelStatus, string> = {
  SEARCHING_COURIER: 'Mencari kurir',
  ASSIGNED: 'Kurir menuju lokasi jemput',
  PICKED_UP: 'Paket dijemput',
  IN_TRANSIT: 'Paket menuju penerima',
  DELIVERED: 'Selesai',
  NO_COURIER: 'Kurir tidak ditemukan',
  CANCELLED_BY_CUSTOMER: 'Dibatalkan',
  CANCELLED_BY_ADMIN: 'Dibatalkan admin',
};
const COURIER_LABEL: Record<ParcelStatus, string> = {
  ...SENDER_LABEL,
  ASSIGNED: 'Ke titik jemput',
  PICKED_UP: 'Jemput paket',
  IN_TRANSIT: 'Antar',
  CANCELLED_BY_CUSTOMER: 'Dibatalkan pengirim',
};

export const GOODS_LABEL: Record<ParcelGoodsType, string> = {
  DOCUMENT: 'Dokumen',
  CLOTHING: 'Pakaian',
  FOOD: 'Makanan',
  ELECTRONICS: 'Elektronik',
  OTHER: 'Lainnya',
};

const COURIER_TAB: Record<(typeof COURIER_PARCEL_TABS)[number], ParcelStatus[]> = {
  ACTIVE: [...PARCEL_COURIER_ACTIVE],
  DONE: ['DELIVERED', 'CANCELLED_BY_CUSTOMER'],
};

/** "Ke titik jemput" dst. — label status untuk kurir (riwayat gabungan K04). */
export function courierParcelStatusLabel(status: ParcelStatus): string {
  return COURIER_LABEL[status];
}

/** Bacaan kiriman per peran + halaman lacak publik. */
@Injectable()
export class ParcelsQueryService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly parcels: ParcelsService,
    private readonly users: UsersService,
    private readonly partners: PartnerApplicationsService,
    private readonly uploads: UploadsService,
    private readonly settings: SettingsService,
    private readonly deletion: AccountDeletionRegistry,
  ) {}

  onModuleInit(): void {
    this.deletion.registerCheck('parcels', async (userId) => {
      const active = await this.prisma.parcel.count({
        where: {
          status: { in: [...PARCEL_ACTIVE] },
          OR: [{ senderId: userId }, { courierId: userId }],
        },
      });
      return active > 0 ? 'Masih ada kiriman yang berjalan.' : null;
    });
  }

  sender(userId: string): ParcelActorRef {
    return { role: 'CUSTOMER', userId, scope: { senderId: userId } };
  }

  courier(userId: string): ParcelActorRef {
    return { role: 'COURIER', userId, scope: { courierId: userId } };
  }

  async options(): Promise<ParcelOptionsResponse> {
    const t = await this.settings.get('pricing.parcel');
    const base = { SMALL: t.small, MEDIUM: t.medium, LARGE: t.large };
    return {
      sizes: (Object.keys(PARCEL_SIZES) as (keyof typeof PARCEL_SIZES)[]).map((size) => ({
        size,
        ...PARCEL_SIZES[size],
        baseFee: base[size],
      })),
      freeKg: t.freeKg,
      perKgAbove: t.perKgAbove,
      goodsTypes: (Object.keys(GOODS_LABEL) as ParcelGoodsType[]).map((value) => ({
        value,
        label: GOODS_LABEL[value],
      })),
    };
  }

  // ───────────── Pengirim ─────────────

  async getForSender(userId: string, id: string): Promise<ParcelResponse> {
    return (await this.toSender([await this.load(this.sender(userId).scope, id)]))[0];
  }

  async toSender(rows: ParcelWithProof[]): Promise<ParcelResponse[]> {
    const couriers = await this.couriers(rows);
    return rows.map((p) => {
      const open = PARCEL_ACTIVE.includes(p.status);
      return {
        ...this.base(p, 'CUSTOMER'),
        baseFee: p.baseFee,
        weightFee: p.weightFee,
        total: p.total,
        pin: open ? this.parcels.pinOf(p) : null,
        trackingUrl: this.parcels.trackingUrl(p.id),
        courier: p.courierId ? (couriers.get(p.courierId) ?? null) : null,
        pickupProofUrl: this.uploads.privateUrl(p.pickupProof),
        canCancel: parcelActions(p.status, 'CUSTOMER').includes('CANCEL'),
        searchDeadline: p.searchDeadline,
        eta: eta(p),
        pinLocked: p.pinLockedAt !== null,
      };
    });
  }

  // ───────────── Kurir ─────────────

  async listForCourier(
    userId: string,
    q: { tab: (typeof COURIER_PARCEL_TABS)[number]; page: number; limit: number; skip: number },
  ): Promise<Paginated<CourierParcelResponse>> {
    const where: Prisma.ParcelWhereInput = {
      courierId: userId,
      status: { in: COURIER_TAB[q.tab] },
    };
    const [rows, total] = await Promise.all([
      this.prisma.parcel.findMany({
        where,
        include: withProofs,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.parcel.count({ where }),
    ]);
    return paginate(await this.toCourier(rows), total, q);
  }

  /** Juga kiriman yang dibatalkan setelah kurir ini ditugaskan (K12). */
  async getForCourier(userId: string, id: string): Promise<CourierParcelResponse> {
    return (await this.toCourier([await this.load(this.courier(userId).scope, id)]))[0];
  }

  async toCourier(rows: ParcelWithProof[]): Promise<CourierParcelResponse[]> {
    const [reviews, avatars] = await Promise.all([
      courierReviews(
        this.prisma,
        'PARCEL',
        rows.map((r) => r.id),
      ),
      this.users.avatarUrls(rows.map((r) => r.senderId)),
    ]);
    return rows.map((p) => {
      const base = this.base(p, 'COURIER');
      return {
        ...base,
        actions: courierParcelActions(base.actions, p),
        stage: parcelCourierStage(p),
        // Kurir hanya melihat nama singkat pengirim/penerima.
        pickup: { ...base.pickup, name: shortName(p.senderName) },
        drop: { ...base.drop, name: shortName(p.receiverName) },
        deliveryFee: p.total,
        courierCutPct: p.courierCutPct,
        // K12: dibatalkan (pengirim/admin/tanpa kurir) → pendapatan Rp0.
        courierEarning: PARCEL_CANCELLED.includes(p.status) ? 0 : p.courierEarning,
        arrivedAtPickupAt: p.arrivedAtPickupAt,
        arrivedAtDropAt: p.arrivedAtDropAt,
        timeline: courierTimeline(p),
        proofs: courierProofs(this.uploads, [
          { kind: 'PICKUP', asset: p.pickupProof, at: p.pickedUpAt },
          { kind: 'DELIVERY', asset: p.deliveryProof, at: p.deliveredAt },
        ]),
        review: reviews.get(p.id) ?? null,
        pinAttemptsLeft: PIN_MAX_ATTEMPTS - p.pinAttempts,
        pinLocked: p.pinLockedAt !== null,
        senderAvatarUrl: avatars.get(p.senderId) ?? null,
      };
    });
  }

  // ───────────── Publik (penerima) ─────────────

  /** Kiriman dari token lacak publik; token salah/kedaluwarsa → 404. */
  async publicParcel(token: string): Promise<Parcel> {
    const id = this.parcels.parcelIdFromToken(token);
    const p = id ? await this.prisma.parcel.findUnique({ where: { id } }) : null;
    // Tautan berlaku sampai 7 hari setelah kiriman berakhir.
    const endedAt = p?.deliveredAt ?? p?.cancelledAt;
    if (!p || (endedAt && Date.now() - endedAt.getTime() > 7 * 86_400_000))
      throw new NotFoundException();
    return p;
  }

  /**
   * Respons lacak publik. Tanpa titik jemput & tanpa nomor HP pengirim/kurir (privasi);
   * `live` (posisi kurir, rute, menit) dari TrackingService.publicLive.
   */
  async publicTracking(p: Parcel, live: PublicLiveTracking): Promise<PublicTrackingResponse> {
    const couriers = await this.couriers([p]);
    const c = p.courierId ? couriers.get(p.courierId) : undefined;
    return {
      code: p.code,
      status: p.status,
      statusLabel: SENDER_LABEL[p.status],
      senderName: shortName(p.senderName),
      receiverName: shortName(p.receiverName),
      dropAddress: p.dropAddress,
      dropLocation: { lat: p.dropLat, lng: p.dropLng },
      pin: PARCEL_ACTIVE.includes(p.status) ? this.parcels.pinOf(p) : null,
      courier: c ? { name: c.name, vehicle: c.vehicle, plate: c.plate } : null,
      timeline: timeline(p),
      eta: eta(p),
      courierLocation: live.courierLocation,
      route: live.route,
      etaMinutes: live.etaMinutes,
    };
  }

  // ───────────── Bantuan ─────────────

  async statusesByIds(ids: string[]): Promise<Map<string, ParcelStatus>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.parcel.findMany({
      where: { id: { in: ids } },
      select: { id: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  async activeIdsForSender(userId: string): Promise<string[]> {
    const rows = await this.prisma.parcel.findMany({
      where: { senderId: userId, status: { in: [...PARCEL_ACTIVE] } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async busyCourierIds(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.prisma.parcel.findMany({
      where: { courierId: { in: ids }, status: { in: [...PARCEL_COURIER_ACTIVE] } },
      select: { courierId: true },
      distinct: ['courierId'],
    });
    return new Set(rows.map((r) => r.courierId!));
  }

  /** Kiriman aktif kurir (paling awal ditugaskan), atau null. */
  async currentForCourier(courierId: string): Promise<CourierJobRef | null> {
    const p = await this.prisma.parcel.findFirst({
      where: { courierId, status: { in: [...PARCEL_COURIER_ACTIVE] } },
      orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        code: true,
        status: true,
        assignedAt: true,
        arrivedAtPickupAt: true,
        arrivedAtDropAt: true,
      },
    });
    if (!p) return null;
    return {
      type: 'PARCEL',
      id: p.id,
      code: p.code,
      status: p.status,
      stage: parcelCourierStage(p),
      assignedAt: p.assignedAt,
    };
  }

  /** Kiriman yang sedang dijemput/diantar kurir. */
  async activeForCourier(courierId: string): Promise<CourierJob[]> {
    const rows = await this.prisma.parcel.findMany({
      where: { courierId, status: { in: [...PARCEL_COURIER_ACTIVE] } },
    });
    return rows.map((p) => ({
      type: 'PARCEL' as const,
      id: p.id,
      code: p.code,
      status: p.status,
      target: p.status === 'ASSIGNED' ? ('PICKUP' as const) : ('DROP' as const),
      pickup: { lat: p.pickupLat, lng: p.pickupLng },
      drop: { lat: p.dropLat, lng: p.dropLng },
    }));
  }

  /** Titik saran rute (peta lacak): titik jemput → tujuan, target sesuai status. */
  async routePoints(id: string): Promise<RouteJobPoints | null> {
    const p = await this.prisma.parcel.findUnique({
      where: { id },
      select: {
        status: true,
        courierId: true,
        pickupLat: true,
        pickupLng: true,
        dropLat: true,
        dropLng: true,
      },
    });
    if (!p) return null;
    return {
      status: p.status,
      courierId: p.courierId,
      target: p.status === 'ASSIGNED' ? 'PICKUP' : 'DROP',
      pickup: { lat: p.pickupLat, lng: p.pickupLng },
      drop: { lat: p.dropLat, lng: p.dropLng },
    };
  }

  async canWatch(user: { id: string }, id: string): Promise<boolean> {
    const p = await this.prisma.parcel.findUnique({
      where: { id },
      select: { senderId: true, courierId: true },
    });
    return !!p && (p.senderId === user.id || p.courierId === user.id);
  }

  async byIds(ids: string[]): Promise<Parcel[]> {
    if (!ids.length) return [];
    return this.prisma.parcel.findMany({ where: { id: { in: ids } } });
  }

  statusLabel(status: ParcelStatus): string {
    return SENDER_LABEL[status];
  }

  private async load(scope: Prisma.ParcelWhereInput, id: string): Promise<ParcelWithProof> {
    const p = await this.prisma.parcel.findFirst({
      where: { AND: [scope, { id }] },
      include: withProofs,
    });
    if (!p) throw new NotFoundException();
    return p;
  }

  private base(p: Parcel, actor: ParcelActor) {
    const size = PARCEL_SIZES[p.size];
    return {
      id: p.id,
      code: p.code,
      status: p.status,
      statusLabel: (actor === 'COURIER' ? COURIER_LABEL : SENDER_LABEL)[p.status],
      pickup: {
        address: p.pickupAddress,
        detail: p.pickupDetail,
        location: { lat: p.pickupLat, lng: p.pickupLng },
        name: p.senderName,
        phone: p.senderPhone,
      },
      drop: {
        address: p.dropAddress,
        detail: p.dropDetail,
        location: { lat: p.dropLat, lng: p.dropLng },
        name: p.receiverName,
        phone: p.receiverPhone,
      },
      size: p.size,
      sizeLabel: size.label,
      dimensions: size.dimensions,
      weightKg: p.weightGrams / 1000,
      goodsType: p.goodsType,
      goodsNote: p.goodsNote,
      courierNote: p.courierNote,
      distanceKm: Math.round(p.distanceMeters / 100) / 10,
      cancelReason: p.cancelReason,
      cancelNote: p.cancelNote,
      cancelledAt: p.cancelledAt,
      timeline: timeline(p),
      // ASSIGN hanya lewat dispatch; DELIVER butuh PIN & tidak tersedia saat terkunci.
      actions: parcelActions(p.status, actor).filter((a) => !(a === 'DELIVER' && p.pinLockedAt)),
      createdAt: p.createdAt,
    };
  }

  private async couriers(rows: Parcel[]): Promise<Map<string, OrderCourierResponse>> {
    const ids = [...new Set(rows.map((r) => r.courierId).filter((x): x is string => !!x))];
    if (!ids.length) return new Map();
    const [vehicles, users, avatars] = await Promise.all([
      this.partners.courierVehicles(ids),
      Promise.all(ids.map((id) => this.users.findById(id))),
      this.users.avatarUrls(ids),
    ]);
    return new Map(
      ids.map((id, i) => [
        id,
        {
          id,
          name: shortName(users[i]?.name ?? ''),
          vehicle: vehicles.get(id)?.brand ?? '',
          plate: vehicles.get(id)?.plate ?? '',
          rating: vehicles.get(id)?.rating ?? null,
          phone: users[i]?.phone ?? null,
          avatarUrl: avatars.get(id) ?? null,
        },
      ]),
    );
  }
}

function timeline(p: Parcel): ParcelTimelineStep[] {
  const steps: ParcelTimelineStep[] = [
    { step: 'CREATED', label: 'Pesanan dibuat', at: p.createdAt },
    { step: 'ASSIGNED', label: 'Kurir ditugaskan', at: p.assignedAt },
    { step: 'PICKED_UP', label: 'Paket dijemput', at: p.pickedUpAt },
    { step: 'IN_TRANSIT', label: 'Dalam perjalanan', at: p.inTransitAt },
    { step: 'DELIVERED', label: 'Diterima dengan PIN', at: p.deliveredAt },
  ];
  if (!PARCEL_CANCELLED.includes(p.status)) return steps;
  return [
    ...steps.filter((s) => s.at !== null),
    { step: 'CANCELLED', label: SENDER_LABEL[p.status], at: p.cancelledAt },
  ];
}

/** Timeline kurir: sama dengan pengirim + tempat (alamat jemput/tujuan singkat). */
function courierTimeline(p: Parcel): CourierTimelineStep[] {
  const pickup = shortAddress(p.pickupAddress);
  const drop = shortAddress(p.dropAddress);
  const place: Record<string, string | null> = {
    PICKED_UP: pickup,
    IN_TRANSIT: drop,
    DELIVERED: drop,
  };
  return timeline(p).map((s) => ({ ...s, place: place[s.step] ?? null }));
}

/** Tombol kurir: aksi state machine + "Saya sudah di tujuan" sebelum "Serahkan (PIN)" (tidak saat PIN terkunci). */
function courierParcelActions(
  base: ReturnType<typeof parcelActions>,
  p: Pick<Parcel, 'status' | 'arrivedAtDropAt' | 'pinLockedAt'>,
): CourierParcelAction[] {
  const actions: CourierParcelAction[] = base.filter((a) => a !== 'DELIVER');
  if (p.status === 'IN_TRANSIT' && !p.arrivedAtDropAt && !p.pinLockedAt) {
    actions.push('ARRIVED_DROP');
  }
  if (base.includes('DELIVER')) actions.push('DELIVER');
  return actions;
}

/** Estimasi tiba setelah paket dijemput (sebelumnya bergantung dispatch Fase 8). */
function eta(p: Parcel): OrderEtaResponse | null {
  const departed = p.inTransitAt ?? p.pickedUpAt;
  if (!departed || !['PICKED_UP', 'IN_TRANSIT'].includes(p.status)) return null;
  const earliest = departed.getTime() + p.travelMinutes * 60_000;
  return { earliest: new Date(earliest), latest: new Date(earliest + ETA_WINDOW_MINUTES * 60_000) };
}
