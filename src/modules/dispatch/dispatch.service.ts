import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { type PushConfig, pushConfig } from '@/config/push.config';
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
import { OFFER_CLOSED, OFFER_NEW, deepLink } from '@/modules/push/push-templates';
import { PushService } from '@/modules/push/push.service';
import { OFFER_PUSH_TTL_SEC } from '@/modules/push/push.types';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import type { OfferItem, OfferParcelInfo, OfferResponse } from './dispatch.dto';

/** Rupiah untuk teks push, mis. 12000 → "Rp12.000". */
const rupiah = (n: number) => `Rp${n.toLocaleString('id-ID')}`;

/** Gelombang 1: kurir dalam radius dekat dari titik jemput. */
export const NEAR_RADIUS_KM = 2;
/** Gelombang 2 (diperluas) & gelombang gabungan: sampai radius ini. */
export const MAX_RADIUS_KM = 6;
/** 1 = dekat · 2 = diperluas (cincin di luar radius dekat) · 3 = gabungan 1+2 (diulang). */
export type Wave = 1 | 2 | 3;
export const COMBINED_WAVE: Wave = 3;
/** Tidak ada kandidat sama sekali (gabungan) → coba lagi. */
export const RETRY_DELAY_MS = 30_000;
/**
 * Kurir yang menekan "Tolak" tidak ditawari pekerjaan yang sama dalam jendela ini; juga jendela
 * ingatan gelombang (tawaran terakhir lebih lama dari ini → mulai lagi dari gelombang 1).
 */
const EXCLUDE_WINDOW_MS = 10 * 60_000;

/** Gelombang berikutnya setelah gelombang terakhir (tanpa riwayat → 1; setelah 2 → gabungan terus). */
export function nextWave(last: number | null | undefined): Wave {
  if (!last) return 1;
  return last >= 2 ? COMBINED_WAVE : 2;
}

/** Kandidat gelombang menurut jarak ke titik jemput (meter). */
export function inWave(wave: Wave, distanceMeters: number): boolean {
  if (wave === 1) return distanceMeters <= NEAR_RADIUS_KM * 1000;
  if (wave === 2) return distanceMeters > NEAR_RADIUS_KM * 1000;
  return true;
}

export type OfferClosedReason = 'EXPIRED' | 'TAKEN' | 'BUSY' | 'UNAVAILABLE';

const TERMINAL: Record<JobType, readonly string[]> = {
  FOOD: ['DELIVERED', 'REJECTED', 'AUTO_CANCELLED', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_ADMIN'],
  PARCEL: ['DELIVERED', 'NO_COURIER', 'CANCELLED_BY_CUSTOMER', 'CANCELLED_BY_ADMIN'],
};

/** Kurir online di sekitar titik jemput (GEOSEARCH). */
interface Candidate {
  id: string;
  distanceMeters: number;
}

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
 * Dispatch REBUTAN: pekerjaan ditawarkan ke SEMUA kurir yang memenuhi syarat dalam satu gelombang
 * sekaligus (kurir online, tidak sedang mengantar, GPS & titik jemput di wilayah kerjanya); yang
 * pertama menekan "Terima" mendapatkannya, tawaran kurir lain ditutup (`offer:closed` TAKEN).
 * Gelombang (masing-masing selama `offerTimeoutSec`):
 *   1. radius ≤ 2 km → 2. diperluas 2–6 km → 3. gabungan ≤ 6 km, diulang sampai ada kurir
 *      atau pekerjaan tidak lagi dicarikan kurir (kiriman: batas `courierSearchMinutes`;
 *      makanan: tanpa batas, selama dimasak/siap).
 * Gelombang tanpa kandidat langsung dilewati. Satu kurir boleh memegang beberapa tawaran.
 * Makanan dicari saat COOKING; kiriman barang sejak dibuat.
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
    private readonly push: PushService,
    @Inject(pushConfig.KEY) private readonly pushCfg: PushConfig,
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
    if (e.courierAssigned) {
      // Rebutan selesai: tawaran kurir lain ditutup, dan kurir pemenang tidak lagi memegang tawaran lain.
      await this.closeOpenOffers({ jobType: e.type, jobId: e.id }, 'TAKEN');
      if (e.courierId) await this.closeOpenOffers({ courierId: e.courierId }, 'BUSY');
    } else if (TERMINAL[e.type].includes(e.status)) {
      await this.closeOpenOffers({ jobType: e.type, jobId: e.id }, 'UNAVAILABLE');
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

  /**
   * Satu langkah pencarian: bila gelombang berjalan sudah habis waktunya, tutup lalu siarkan
   * gelombang berikutnya ke semua kandidatnya (gelombang kosong dilewati); tanpa kandidat sama
   * sekali → jadwalkan ulang. Mengembalikan tawaran yang dibuat.
   */
  async search(type: JobType, id: string, now: Date = new Date()): Promise<DispatchOffer[]> {
    const job = await this.loadJob(type, id, now);
    if (!job) return [];

    const timeoutMs = (await this.settings.get('operations.timeouts')).offerTimeoutSec * 1000;
    const open = await this.prisma.dispatchOffer.findMany({
      where: { jobType: type, jobId: id, status: 'OFFERED' },
      select: { id: true, courierId: true, expiresAt: true, jobType: true, jobId: true },
    });
    if (open.some((o) => o.expiresAt > now)) return []; // gelombang masih berjalan
    if (open.length) await this.expireOffers(open, now);

    const since = new Date(now.getTime() - EXCLUDE_WINDOW_MS);
    const [last, declined, unassigned] = await Promise.all([
      this.prisma.dispatchOffer.findFirst({
        where: { jobType: type, jobId: id, offeredAt: { gte: since } },
        orderBy: { offeredAt: 'desc' },
        select: { wave: true },
      }),
      this.prisma.dispatchOffer.findMany({
        where: { jobType: type, jobId: id, status: 'DECLINED', offeredAt: { gte: since } },
        select: { courierId: true },
      }),
      // Kurir yang pernah dilepas admin dari pekerjaan ini ("Ganti kurir"), tanpa batas waktu.
      this.unassignedCouriers(type, id),
    ]);
    const excluded = new Set([...declined.map((d) => d.courierId), ...unassigned]);

    // Gelombang tanpa kandidat dilewati sampai gabungan.
    const pool = await this.candidatePool(job, excluded);
    let wave = nextWave(last?.wave);
    let candidates = pool.filter((c) => inWave(wave, c.distanceMeters));
    while (!candidates.length && wave !== COMBINED_WAVE) {
      wave = nextWave(wave);
      candidates = pool.filter((c) => inWave(wave, c.distanceMeters));
    }
    if (!candidates.length) {
      await this.kick(type, id, RETRY_DELAY_MS);
      return [];
    }
    // Batasi penerima satu gelombang (kurir terdekat dulu; wilayah utama sudah diprioritaskan).
    candidates = candidates.slice(0, this.pushCfg.offerMaxRecipients);

    const expiresAt = new Date(now.getTime() + timeoutMs);
    const offers: DispatchOffer[] = [];
    for (const c of candidates) {
      try {
        const offer = await this.prisma.dispatchOffer.create({
          data: {
            jobType: type,
            jobId: id,
            jobCode: job.code,
            courierId: c.id,
            wave,
            radiusKm: wave === 1 ? NEAR_RADIUS_KM : MAX_RADIUS_KM,
            distanceMeters: c.distanceMeters,
            offeredAt: now,
            expiresAt,
          },
        });
        offers.push(offer);
        this.realtime.toUser(c.id, 'offer', this.toOfferResponse(offer, job));
      } catch (err) {
        // Pencarian paralel keburu menawari kurir ini pekerjaan yang sama → lewati.
        if (isPrismaKnownError(err) && err.code === 'P2002') continue;
        throw err;
      }
    }
    if (offers.length) {
      await this.pushOffer(job, offers, wave);
      await this.queue.add(
        'round-timeout',
        { type, id },
        { delay: timeoutMs + 250, removeOnComplete: true, removeOnFail: 100 },
      );
    }
    return offers;
  }

  /**
   * Push "ada order baru" ke semua kurir yang ditawari gelombang ini (pelengkap event socket
   * `offer`). TANPA data sensitif (tanpa alamat): hanya kode & pendapatan. Best-effort.
   */
  private async pushOffer(job: DispatchJob, offers: DispatchOffer[], wave: Wave): Promise<void> {
    await this.push.enqueue(
      offers.map((o) => o.courierId),
      {
        type: OFFER_NEW,
        title: 'Ada order baru!',
        body: `${job.service === 'food' ? 'Pesanan makanan' : 'Kiriman'} ${job.code} • ${rupiah(
          job.courierEarning,
        )}. Buka aplikasi untuk menerima.`,
        url: deepLink(OFFER_NEW, { id: job.id, type: job.type }),
        data: { jobType: job.type, id: job.id, code: job.code },
        // Variabel template teks push A10 (tidak ikut dikirim ke perangkat).
        vars: {
          layanan: job.service === 'food' ? 'Pesanan makanan' : 'Kiriman',
          pendapatan: rupiah(job.courierEarning),
        },
        urgent: true,
        ttlSeconds: OFFER_PUSH_TTL_SEC,
      },
      { dedupeKey: `offer:${job.type}:${job.id}:${wave}` },
    );
  }

  /** Push senyap agar kartu tawaran hilang di perangkat kurir yang kalah/kedaluwarsa (data-only). */
  private async pushOfferClosed(
    o: Pick<DispatchOffer, 'id' | 'courierId' | 'jobType' | 'jobId'>,
    reason: OfferClosedReason,
  ): Promise<void> {
    // jobType + id = pasangan yang sama dengan push `offer.new` → SW menutup notifikasinya (tag).
    await this.push.enqueue([o.courierId], {
      type: OFFER_CLOSED,
      title: '',
      body: '',
      silent: true,
      data: { offerId: o.id, reason, jobType: o.jobType, id: o.jobId },
    });
  }

  /**
   * Semua kurir ≤ radius maksimal yang bisa ditawari: online, tidak dikecualikan, tidak sedang
   * mengantar, dan GPS + titik jemput di wilayah kerjanya. Urut: wilayah utama, lalu terdekat.
   */
  private async candidatePool(job: DispatchJob, excluded: Set<string>): Promise<Candidate[]> {
    const nearby = (await this.presence.nearby(job.pickup, MAX_RADIUS_KM)).filter(
      (c) => !excluded.has(c.id),
    );
    if (!nearby.length) return [];
    const ids = nearby.map((c) => c.id);
    const [busyOrders, busyParcels] = await Promise.all([
      this.ordersQuery.busyCourierIds(ids),
      this.parcelsQuery.busyCourierIds(ids),
    ]);
    const busy = new Set([...busyOrders, ...busyParcels]);
    const free = nearby.filter((c) => !busy.has(c.id));
    const eligible = await this.workAreas.eligibleForPickup(free, job.pickup, job.service);
    return free
      .filter((c) => eligible.has(c.id))
      .sort(
        (a, b) =>
          Number(eligible.get(b.id)!.primary) - Number(eligible.get(a.id)!.primary) ||
          a.distanceMeters - b.distanceMeters,
      );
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
    // Kurir memegang beberapa tawaran: yang sudah mengantar tidak boleh menerima pekerjaan lain.
    const [busyOrders, busyParcels] = await Promise.all([
      this.ordersQuery.busyCourierIds([courierId]),
      this.parcelsQuery.busyCourierIds([courierId]),
    ]);
    if (busyOrders.size || busyParcels.size) {
      throw new AppException(
        ErrorCode.COURIER_HAS_ACTIVE_JOB,
        'Selesaikan order yang sedang berjalan dulu.',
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
      // Biasanya kalah cepat dari kurir lain; gelombang lain (bila ada) tetap berjalan.
      this.logger.warn(`Tawaran ${offerId} diterima tapi pekerjaan tidak tersedia: ${String(err)}`);
      throw new AppException(
        ErrorCode.OFFER_UNAVAILABLE,
        'Order sudah diambil kurir lain.',
        HttpStatus.CONFLICT,
      );
    }
    return { type: offer.jobType, id: offer.jobId, code: offer.jobCode };
  }

  /** "Tolak": kurir ini dilewati; bila semua kurir di gelombang sudah menolak → gelombang berikutnya. */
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
    const stillOpen = await this.prisma.dispatchOffer.count({
      where: { jobType: offer.jobType, jobId: offer.jobId, status: 'OFFERED' },
    });
    if (!stillOpen) await this.kick(offer.jobType, offer.jobId);
  }

  /** Jaring pengaman: satu tawaran yang lewat waktu → EXPIRED, lalu lanjutkan pencarian. */
  async expire(offerId: string, now: Date = new Date()): Promise<boolean> {
    const offer = await this.prisma.dispatchOffer.findUnique({ where: { id: offerId } });
    if (!offer) return false;
    const n = await this.expireOffers([offer], now);
    if (!n) return false;
    await this.kick(offer.jobType, offer.jobId);
    return true;
  }

  /** Tandai EXPIRED (yang masih OFFERED & lewat waktu) + beri tahu kurirnya. */
  private async expireOffers(
    offers: Pick<DispatchOffer, 'id' | 'courierId' | 'jobType' | 'jobId'>[],
    now: Date,
  ): Promise<number> {
    let n = 0;
    for (const o of offers) {
      const r = await this.prisma.dispatchOffer.updateMany({
        where: { id: o.id, status: 'OFFERED', expiresAt: { lte: now } },
        data: { status: 'EXPIRED' },
      });
      if (r.count !== 1) continue;
      n++;
      this.realtime.toUser(o.courierId, 'offer:closed', {
        offerId: o.id,
        reason: 'EXPIRED' satisfies OfferClosedReason,
      });
      await this.pushOfferClosed(o, 'EXPIRED');
    }
    return n;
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

  /** Semua tawaran yang menunggu jawaban kurir ini (K01 "Order masuk"), yang paling cepat habis dulu. */
  async list(courierId: string, now: Date = new Date()): Promise<OfferResponse[]> {
    const offers = await this.prisma.dispatchOffer.findMany({
      where: { courierId, status: 'OFFERED', expiresAt: { gt: now } },
      orderBy: { expiresAt: 'asc' },
      take: 20,
    });
    const out: OfferResponse[] = [];
    for (const offer of offers) {
      const job = await this.loadJob(offer.jobType, offer.jobId, now);
      if (job) out.push(this.toOfferResponse(offer, job));
    }
    return out;
  }

  /** Satu tawaran (klien lama: kartu "Order baru" setelah aplikasi dibuka ulang). */
  async current(courierId: string, now: Date = new Date()): Promise<OfferResponse | null> {
    return (await this.list(courierId, now))[0] ?? null;
  }

  // ───────────── Internal ─────────────

  private async closeOpenOffers(
    where: { jobType: JobType; jobId: string } | { courierId: string },
    reason: OfferClosedReason,
  ): Promise<void> {
    const open = await this.prisma.dispatchOffer.findMany({
      where: { ...where, status: 'OFFERED' },
      select: { id: true, courierId: true, jobType: true, jobId: true },
    });
    if (!open.length) return;
    await this.prisma.dispatchOffer.updateMany({
      where: { id: { in: open.map((o) => o.id) }, status: 'OFFERED' },
      data: { status: 'CANCELLED' },
    });
    for (const o of open) {
      this.realtime.toUser(o.courierId, 'offer:closed', { offerId: o.id, reason });
      await this.pushOfferClosed(o, reason);
    }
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
