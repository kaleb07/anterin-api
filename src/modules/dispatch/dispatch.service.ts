import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { ErrorCode } from '@/common/constants/error-codes';
import {
  COURIER_UNASSIGNED_NOTE,
  JOB_STATUS_EVENT,
  type JobStatusEvent,
  type JobType,
} from '@/common/events/job-events';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import type { LatLng } from '@/common/utils/geo';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { DispatchOffer } from '@/infrastructure/prisma/generated/client';
import { QueueName } from '@/infrastructure/queue/queue.constants';
import { WorkAreasService } from '@/modules/couriers/work-areas.service';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { OrdersService } from '@/modules/orders/orders.service';
import { PARCEL_SIZES } from '@/modules/parcels/parcel-rules';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { ParcelsService } from '@/modules/parcels/parcels.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { ShopsService } from '@/modules/shops/shops.service';
import { CourierPresenceService } from '@/modules/tracking/courier-presence.service';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { OfferItem, OfferParcelInfo, OfferResponse } from './dispatch.dto';

/** Radius bertahap dari titik jemput (task.md Fase 8). */
export const SEARCH_RADII_KM = [2, 4, 6] as const;
/** Tidak ada kandidat di 6 km → coba lagi. */
export const RETRY_DELAY_MS = 30_000;
/** Kurir yang menolak/membiarkan tawaran tidak ditawari pekerjaan yang sama dalam jendela ini. */
const EXCLUDE_WINDOW_MS = 10 * 60_000;

const TERMINAL: Record<JobType, readonly string[]> = {
  FOOD: ['DELIVERED', 'REJECTED', 'AUTO_CANCELLED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_ADMIN'],
  PARCEL: ['DELIVERED', 'NO_COURIER', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_ADMIN'],
};

interface DispatchJob {
  type: JobType;
  id: string;
  code: string;
  pickup: LatLng & { name: string; address: string };
  drop: LatLng & { address: string };
  service: 'food' | 'parcel';
  courierEarning: number;
  /** Jemput → antar. */
  distanceMeters: number;
  travelMinutes: number;
  itemCount: number | null;
  /** Makanan: menu yang tidak dihapus. */
  items: OfferItem[] | null;
  /** Kirim barang: ukuran, berat, isi. */
  parcel: OfferParcelInfo | null;
}

/**
 * Kurir dilepas admin ("Ganti kurir"): cari ulang sekarang bila pekerjaan memang sedang mencari
 * kurir — makanan COOKING/READY (ACCEPTED menunggu "Mulai masak"), kiriman SEARCHING_COURIER.
 */
export function restartsSearch(type: JobType, status: string): boolean {
  return type === 'FOOD'
    ? status === 'COOKING' || status === 'READY'
    : status === 'SEARCHING_COURIER';
}

export interface DispatchJobData {
  type?: JobType;
  id?: string;
  offerId?: string;
}

/**
 * Dispatch (task.md Fase 8): cari kurir online terdekat dengan GEOSEARCH radius 2 → 4 → 6 km,
 * hanya yang GPS-nya di wilayah kerjanya & titik jemput di wilayah yang sama (utama didahulukan),
 * tawarkan ke SATU kurir dengan batas 20 dtk, lalu lanjut ke kurir berikutnya.
 * Makanan dicari saat COOKING; kiriman barang sejak dibuat (sampai batas 15 menit).
 */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly presence: CourierPresenceService,
    private readonly realtime: RealtimeService,
    private readonly workAreas: WorkAreasService,
    private readonly orders: OrdersService,
    private readonly ordersQuery: OrdersQueryService,
    private readonly parcels: ParcelsService,
    private readonly parcelsQuery: ParcelsQueryService,
    private readonly shops: ShopsService,
    private readonly settings: SettingsService,
    @InjectQueue(QueueName.DISPATCH) private readonly queue: Queue<DispatchJobData>,
  ) {}

  // ───────────── Pemicu ─────────────

  @OnEvent(JOB_STATUS_EVENT)
  async onJobStatus(e: JobStatusEvent): Promise<void> {
    const start =
      (e.type === 'PARCEL' && e.status === 'SEARCHING_COURIER' && e.prevStatus === null) ||
      (e.type === 'FOOD' && e.status === 'COOKING' && !e.courierId) ||
      (!!e.courierUnassigned && restartsSearch(e.type, e.status));
    if (start) await this.kick(e.type, e.id);
    if (e.courierAssigned || TERMINAL[e.type].includes(e.status)) {
      await this.closeOpenOffers(e.type, e.id);
    }
  }

  async kick(type: JobType, id: string, delayMs = 0): Promise<void> {
    await this.queue.add(
      'search',
      { type, id },
      { delay: delayMs, removeOnComplete: true, removeOnFail: 100 },
    );
  }

  // ───────────── Pencarian ─────────────

  /** Satu langkah pencarian: buat tawaran ke kandidat terbaik, atau jadwalkan ulang. */
  async search(type: JobType, id: string, now: Date = new Date()): Promise<DispatchOffer | null> {
    const job = await this.loadJob(type, id, now);
    if (!job) return null;

    const timeoutMs = (await this.settings.get('operations.timeouts')).offerTimeoutSec * 1000;
    const open = await this.prisma.dispatchOffer.findFirst({
      where: { jobType: type, jobId: id, status: 'OFFERED' },
    });
    if (open) {
      if (open.expiresAt > now) return null; // masih menunggu jawaban kurir
      await this.expire(open.id, now, false);
    }

    const tried = await this.prisma.dispatchOffer.findMany({
      where: {
        jobType: type,
        jobId: id,
        offeredAt: { gte: new Date(now.getTime() - EXCLUDE_WINDOW_MS) },
      },
      select: { courierId: true },
    });
    // + kurir yang pernah dilepas admin dari pekerjaan ini ("Ganti kurir"), tanpa batas waktu.
    const excluded = new Set([
      ...tried.map((t) => t.courierId),
      ...(await this.unassignedCouriers(type, id)),
    ]);

    for (const radiusKm of SEARCH_RADII_KM) {
      const nearby = (await this.presence.nearby(job.pickup, radiusKm)).filter(
        (c) => !excluded.has(c.id),
      );
      if (!nearby.length) continue;
      const ids = nearby.map((c) => c.id);
      const [busyOrders, busyParcels, offered] = await Promise.all([
        this.ordersQuery.busyCourierIds(ids),
        this.parcelsQuery.busyCourierIds(ids),
        this.prisma.dispatchOffer.findMany({
          where: { courierId: { in: ids }, status: 'OFFERED', expiresAt: { gt: now } },
          select: { courierId: true },
        }),
      ]);
      const busy = new Set([...busyOrders, ...busyParcels, ...offered.map((o) => o.courierId)]);
      const free = nearby.filter((c) => !busy.has(c.id));
      const eligible = await this.workAreas.eligibleForPickup(free, job.pickup, job.service);
      const ranked = free
        .filter((c) => eligible.has(c.id))
        .sort(
          (a, b) =>
            Number(eligible.get(b.id)!.primary) - Number(eligible.get(a.id)!.primary) ||
            a.distanceMeters - b.distanceMeters,
        );

      for (const c of ranked) {
        try {
          const offer = await this.prisma.dispatchOffer.create({
            data: {
              jobType: type,
              jobId: id,
              jobCode: job.code,
              courierId: c.id,
              radiusKm,
              distanceMeters: c.distanceMeters,
              offeredAt: now,
              expiresAt: new Date(now.getTime() + timeoutMs),
            },
          });
          this.realtime.toUser(c.id, 'offer', this.toOfferResponse(offer, job));
          await this.queue.add(
            'offer-timeout',
            { offerId: offer.id },
            { delay: timeoutMs + 250, removeOnComplete: true, removeOnFail: 100 },
          );
          return offer;
        } catch (err) {
          // Kurir keburu ditawari pekerjaan lain / pekerjaan ini keburu punya tawaran → lanjut.
          if (isPrismaKnownError(err) && err.code === 'P2002') {
            if (
              await this.prisma.dispatchOffer.count({
                where: { jobType: type, jobId: id, status: 'OFFERED' },
              })
            ) {
              return null;
            }
            continue;
          }
          throw err;
        }
      }
    }
    await this.kick(type, id, RETRY_DELAY_MS);
    return null;
  }

  // ───────────── Jawaban kurir ─────────────

  async accept(
    courierId: string,
    offerId: string,
    now: Date = new Date(),
  ): Promise<{ type: JobType; id: string; code: string }> {
    const offer = await this.ownedOffer(courierId, offerId);
    // Mis. sudah offline otomatis (tidak aktif 2 menit) sebelum menekan "Terima order".
    if (!(await this.presence.isOnline(courierId))) {
      throw new AppException(
        ErrorCode.COURIER_OFFLINE,
        'Kamu sedang offline. Nyalakan online untuk menerima order.',
        HttpStatus.CONFLICT,
      );
    }
    const claimed = await this.prisma.dispatchOffer.updateMany({
      where: { id: offerId, courierId, status: 'OFFERED', expiresAt: { gt: now } },
      data: { status: 'ACCEPTED', respondedAt: now },
    });
    if (claimed.count !== 1) {
      throw new AppException(
        ErrorCode.OFFER_EXPIRED,
        'Tawaran sudah berakhir.',
        HttpStatus.CONFLICT,
      );
    }
    try {
      if (offer.jobType === 'FOOD') await this.orders.assignCourier(offer.jobId, courierId);
      else await this.parcels.assignCourier(offer.jobId, courierId);
    } catch (err) {
      await this.prisma.dispatchOffer.update({
        where: { id: offerId },
        data: { status: 'CANCELLED' },
      });
      this.logger.warn(`Tawaran ${offerId} diterima tapi pekerjaan tidak tersedia: ${String(err)}`);
      await this.kick(offer.jobType, offer.jobId);
      throw new AppException(
        ErrorCode.OFFER_UNAVAILABLE,
        'Order sudah tidak tersedia.',
        HttpStatus.CONFLICT,
      );
    }
    return { type: offer.jobType, id: offer.jobId, code: offer.jobCode };
  }

  async decline(courierId: string, offerId: string, now: Date = new Date()): Promise<void> {
    const offer = await this.ownedOffer(courierId, offerId);
    const r = await this.prisma.dispatchOffer.updateMany({
      where: { id: offerId, status: 'OFFERED' },
      data: { status: 'DECLINED', respondedAt: now },
    });
    if (r.count !== 1) {
      throw new AppException(
        ErrorCode.OFFER_EXPIRED,
        'Tawaran sudah berakhir.',
        HttpStatus.CONFLICT,
      );
    }
    await this.kick(offer.jobType, offer.jobId);
  }

  /** Timeout 20 dtk: tawaran yang belum dijawab → EXPIRED, lanjut ke kurir berikutnya. */
  async expire(offerId: string, now: Date = new Date(), continueSearch = true): Promise<boolean> {
    const offer = await this.prisma.dispatchOffer.findUnique({ where: { id: offerId } });
    if (!offer) return false;
    const r = await this.prisma.dispatchOffer.updateMany({
      where: { id: offerId, status: 'OFFERED', expiresAt: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    if (r.count !== 1) return false;
    this.realtime.toUser(offer.courierId, 'offer:closed', { offerId, reason: 'EXPIRED' });
    if (continueSearch) await this.kick(offer.jobType, offer.jobId);
    return true;
  }

  /** Jaring pengaman bila job timeout hilang. */
  async expireOverdue(now: Date = new Date()): Promise<number> {
    const rows = await this.prisma.dispatchOffer.findMany({
      where: { status: 'OFFERED', expiresAt: { lte: new Date(now.getTime() - 5_000) } },
      select: { id: true },
      take: 200,
    });
    let n = 0;
    for (const r of rows) if (await this.expire(r.id, now)) n++;
    return n;
  }

  /** Kartu "Order baru" (K01) setelah aplikasi dibuka ulang. */
  async current(courierId: string, now: Date = new Date()): Promise<OfferResponse | null> {
    const offer = await this.prisma.dispatchOffer.findFirst({
      where: { courierId, status: 'OFFERED', expiresAt: { gt: now } },
    });
    if (!offer) return null;
    const job = await this.loadJob(offer.jobType, offer.jobId, now);
    return job ? this.toOfferResponse(offer, job) : null;
  }

  // ───────────── Internal ─────────────

  private async closeOpenOffers(type: JobType, id: string): Promise<void> {
    const open = await this.prisma.dispatchOffer.findMany({
      where: { jobType: type, jobId: id, status: 'OFFERED' },
    });
    if (!open.length) return;
    await this.prisma.dispatchOffer.updateMany({
      where: { id: { in: open.map((o) => o.id) }, status: 'OFFERED' },
      data: { status: 'CANCELLED' },
    });
    for (const o of open)
      this.realtime.toUser(o.courierId, 'offer:closed', { offerId: o.id, reason: 'UNAVAILABLE' });
  }

  /** Kurir yang dilepas admin dari pekerjaan ini (jejak `COURIER_UNASSIGNED:<courierId>`). */
  async unassignedCouriers(type: JobType, id: string): Promise<string[]> {
    const where = { note: { startsWith: COURIER_UNASSIGNED_NOTE } };
    const rows =
      type === 'FOOD'
        ? await this.prisma.orderEvent.findMany({
            where: { orderId: id, ...where },
            select: { note: true },
          })
        : await this.prisma.parcelEvent.findMany({
            where: { parcelId: id, ...where },
            select: { note: true },
          });
    return rows.map((r) => r.note!.slice(COURIER_UNASSIGNED_NOTE.length)).filter(Boolean);
  }

  private async ownedOffer(courierId: string, offerId: string): Promise<DispatchOffer> {
    const offer = await this.prisma.dispatchOffer.findFirst({ where: { id: offerId, courierId } });
    if (!offer) throw new NotFoundException();
    return offer;
  }

  /** null bila pekerjaan sudah tidak perlu dicarikan kurir. */
  private async loadJob(type: JobType, id: string, now: Date): Promise<DispatchJob | null> {
    if (type === 'FOOD') {
      const o = await this.ordersQuery.getById(id).catch(() => null);
      if (!o || o.courierId || !['COOKING', 'READY'].includes(o.status)) return null;
      const shop = await this.shops.pickupInfo(o.shopId);
      return {
        type,
        id,
        code: o.code,
        pickup: { ...shop.location, name: o.shopName, address: shop.address },
        drop: { lat: o.deliveryLat, lng: o.deliveryLng, address: o.deliveryAddress },
        service: 'food',
        courierEarning: o.courierEarning,
        distanceMeters: o.distanceMeters,
        travelMinutes: o.travelMinutes,
        itemCount: o.items.filter((i) => !i.removedAt).reduce((s, i) => s + i.qty, 0),
        items: o.items.filter((i) => !i.removedAt).map((i) => ({ name: i.name, qty: i.qty })),
        parcel: null,
      };
    }
    const p = (await this.parcelsQuery.byIds([id]))[0];
    if (!p || p.courierId || p.status !== 'SEARCHING_COURIER' || p.searchDeadline <= now)
      return null;
    return {
      type,
      id,
      code: p.code,
      pickup: { lat: p.pickupLat, lng: p.pickupLng, name: p.senderName, address: p.pickupAddress },
      drop: { lat: p.dropLat, lng: p.dropLng, address: p.dropAddress },
      service: 'parcel',
      courierEarning: p.courierEarning,
      distanceMeters: p.distanceMeters,
      travelMinutes: p.travelMinutes,
      itemCount: null,
      items: null,
      parcel: {
        size: p.size,
        sizeLabel: PARCEL_SIZES[p.size].label,
        weightKg: p.weightGrams / 1000,
        goodsType: p.goodsType,
      },
    };
  }

  private toOfferResponse(offer: DispatchOffer, job: DispatchJob): OfferResponse {
    const totalMeters = offer.distanceMeters + job.distanceMeters;
    return {
      offerId: offer.id,
      type: job.type,
      jobId: job.id,
      code: job.code,
      expiresAt: offer.expiresAt,
      timeoutSec: Math.round((offer.expiresAt.getTime() - offer.offeredAt.getTime()) / 1000),
      pickup: {
        name: job.pickup.name,
        address: job.pickup.address,
        distanceMeters: offer.distanceMeters,
        location: { lat: job.pickup.lat, lng: job.pickup.lng },
      },
      drop: {
        address: job.drop.address,
        distanceMeters: job.distanceMeters,
        location: { lat: job.drop.lat, lng: job.drop.lng },
      },
      itemCount: job.itemCount,
      // Tambahan (additive): hanya ada sesuai jenis pekerjaan.
      ...(job.items && { items: job.items }),
      ...(job.parcel && { parcel: job.parcel }),
      earning: job.courierEarning,
      totalDistanceKm: Math.round(totalMeters / 100) / 10,
      // Ke titik jemput (~22 km/jam) + perjalanan antar.
      estMinutes: Math.round((offer.distanceMeters / 1000 / 22) * 60) + job.travelMinutes,
    };
  }
}
