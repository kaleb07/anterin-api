import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Redis } from 'ioredis';
import {
  JOB_STATUS_EVENT,
  type JobStatusEvent,
  type JobType,
  REASSIGNED_REASON,
} from '@/common/events/job-events';
import type { CancelledBy, CourierStage } from '@/common/types/courier-job';
import { haversineMeters } from '@/common/utils/geo';
import { MapsService } from '@/infrastructure/maps/maps.service';
import type { Parcel } from '@/infrastructure/prisma/generated/client';
import type { OrderStatus, ParcelStatus } from '@/infrastructure/prisma/generated/enums';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { WorkAreasService, type WorkAreaPresence } from '@/modules/couriers/work-areas.service';
import { courierStage, orderCancelledBy } from '@/modules/orders/order-presenter';
import { CANCELLED_STATUSES, COURIER_ACTIVE_STATUSES } from '@/modules/orders/order-state-machine';
import { type CourierJob, OrdersQueryService } from '@/modules/orders/orders-query.service';
import type { PublicTrackingResponse } from '@/modules/parcels/dto/parcel.dto';
import {
  PARCEL_CANCELLED,
  PARCEL_COURIER_ACTIVE,
  parcelCancelledBy,
  parcelCourierStage,
  publicLiveAllowed,
} from '@/modules/parcels/parcel-rules';
import {
  type PublicLiveTracking,
  ParcelsQueryService,
} from '@/modules/parcels/parcels-query.service';
import { type CourierFix, CourierPresenceService } from './courier-presence.service';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';

/** Kurir mengirim lokasi paling cepat 1×/4 dtk. */
export const LOCATION_MIN_INTERVAL_MS = 4_000;
/** > 150 km/jam antar dua titik = lompatan tidak wajar (GPS palsu / glitch). */
export const MAX_SPEED_MPS = 150 / 3.6;
/** Lompatan pendek di bawah ini diabaikan (akurasi GPS). */
const JUMP_TOLERANCE_M = 300;
/** Jejak disimpan tiap 30 dtk per pekerjaan. */
export const TRIP_SAMPLE_SEC = 30;
/** ETA dihitung ulang maks 1×/60 dtk per pekerjaan (hemat kuota Routes API). */
export const ETA_INTERVAL_SEC = 60;
const WORK_AREA_CHECK_SEC = 30;
/** Dibuang otomatis saat status pekerjaan kurir berubah (onJobStatus). */
const JOBS_CACHE_SEC = 60;

export type LocationRejectReason = 'OFFLINE' | 'TOO_FREQUENT' | 'IMPLAUSIBLE_JUMP';

export interface LocationInput {
  lat: number;
  lng: number;
  heading?: number | null;
  speed?: number | null;
  ts?: number;
}

export interface EtaPayload {
  type: JobType;
  id: string;
  target: 'PICKUP' | 'DROP';
  distanceMeters: number;
  durationSec: number;
  minutes: number;
  arrivesAt: string;
  computedAt: string;
  /**
   * Rute dari posisi kurir (saat ETA dihitung) ke target: Google encoded polyline presisi 5.
   * null bila mode estimasi (tanpa Routes API) atau Google tidak mengirim geometri.
   */
  polyline: string | null;
}

/** Posisi kurir di ack `subscribe`. */
export interface CourierLocationSnapshot {
  courierId: string;
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  /** Waktu perangkat kurir (epoch ms). */
  ts: number;
  /** true = heartbeat (30 dtk) sudah habis; ini posisi terakhir yang diterima (≤5 menit). */
  stale: boolean;
}

/** Saran rute peta lacak (lihat `TrackingService.suggestedRoute`). */
export interface SuggestedRoute {
  polyline: string | null;
  from: 'COURIER' | 'PICKUP';
  target: 'PICKUP' | 'DROP';
  source: 'ROUTES_API' | 'ESTIMATE' | 'NONE';
}

export interface TrackingSnapshot {
  location: CourierLocationSnapshot | null;
  eta: EtaPayload | null;
}

/** Status pekerjaan saat lokasi & ETA kurir disiarkan ke room-nya. */
export function isCourierActive(type: JobType, status: string): boolean {
  return type === 'FOOD'
    ? COURIER_ACTIVE_STATUSES.includes(status as OrderStatus)
    : PARCEL_COURIER_ACTIVE.includes(status as ParcelStatus);
}

/** Pekerjaan berstatus batal (makanan: ditolak/batal otomatis/pelanggan/admin; kiriman: + tanpa kurir). */
export function isCancelledStatus(type: JobType, status: string): boolean {
  return type === 'FOOD'
    ? CANCELLED_STATUSES.includes(status as OrderStatus)
    : PARCEL_CANCELLED.includes(status as ParcelStatus);
}

/** Socket `job:cancelled` ke kurir yang ditugaskan (K12). */
export interface JobCancelledPayload {
  type: JobType;
  id: string;
  code: string;
  cancelledBy: CancelledBy;
  /** Alasan terstruktur (OrderCancelReason / ParcelCancelReason), null bila tidak ada. */
  reason: string | null;
  /** Catatan bebas (alasan "Lainnya", alasan tolak, catatan admin). */
  note: string | null;
  at: string;
  /** Tahap kurir sesaat sebelum dibatalkan. */
  stageAtCancel: CourierStage;
}

export type IngestResult =
  | { ok: true; jobs: number; insideWorkArea: boolean | null }
  | { ok: false; reason: LocationRejectReason };

/**
 * Live tracking (task.md Fase 8): terima lokasi kurir → validasi (throttle 4 dtk, tolak lompatan),
 * siarkan `location` ke room pekerjaan aktif, sampling `TripPoint` tiap 30 dtk, dan ETA maks
 * 1×/menit per pekerjaan.
 */
@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly presence: CourierPresenceService,
    private readonly realtime: RealtimeService,
    private readonly maps: MapsService,
    private readonly workAreas: WorkAreasService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
  ) {}

  async ingest(
    courierId: string,
    input: LocationInput,
    now: number = Date.now(),
  ): Promise<IngestResult> {
    if (!(await this.presence.isOnline(courierId))) return { ok: false, reason: 'OFFLINE' };
    const last = await this.presence.last(courierId);
    if (last) {
      const dtMs = now - last.receivedAt;
      if (dtMs < LOCATION_MIN_INTERVAL_MS) return { ok: false, reason: 'TOO_FREQUENT' };
      const dist = haversineMeters(last, input);
      if (dist > JUMP_TOLERANCE_M && dist / (dtMs / 1000) > MAX_SPEED_MPS) {
        return { ok: false, reason: 'IMPLAUSIBLE_JUMP' };
      }
    }
    const fix: CourierFix = {
      lat: input.lat,
      lng: input.lng,
      heading: input.heading ?? null,
      speed: input.speed ?? null,
      ts: input.ts ?? now,
      receivedAt: now,
    };
    await this.presence.update(courierId, fix);

    const jobs = await this.activeJobs(courierId);
    const payload = {
      courierId,
      lat: fix.lat,
      lng: fix.lng,
      heading: fix.heading,
      speed: fix.speed,
      ts: fix.ts,
    };
    await Promise.all(
      jobs.map(async (job) => {
        this.realtime.toJob(job.type, job.id, 'location', {
          type: job.type,
          id: job.id,
          ...payload,
        });
        await Promise.all([this.sampleTrip(job, courierId, fix), this.maybeEta(job, fix)]);
      }),
    );
    const area = await this.maybeCheckWorkArea(courierId, fix);
    return { ok: true, jobs: jobs.length, insideWorkArea: area ? area.inside : null };
  }

  /** Dipakai POST /courier/status (online) — selalu cek ulang wilayah kerja. */
  async workAreaStatus(
    courierId: string,
    at: { lat: number; lng: number },
  ): Promise<WorkAreaPresence> {
    const presence = await this.workAreas.presence(courierId, at);
    await this.redis.set(`courier:wa:${courierId}`, presence.inside ? '1' : '0', 'EX', 3600);
    await this.redis.set(`courier:wa-check:${courierId}`, '1', 'EX', WORK_AREA_CHECK_SEC);
    return presence;
  }

  async canWatch(user: { id: string; role: string }, type: JobType, id: string): Promise<boolean> {
    return type === 'FOOD' ? this.orders.canWatch(user, id) : this.parcels.canWatch(user, id);
  }

  /**
   * Untuk ack `subscribe`: posisi kurir & ETA terakhir agar peta langsung terisi. Posisi segar
   * (≤30 dtk) selalu dipakai bila ada; bila heartbeat habis dan pekerjaan masih aktif untuk kurir
   * yang ditugaskan, posisi terakhir (≤5 menit) dikirim dengan `stale: true`.
   */
  async snapshot(type: JobType, id: string): Promise<TrackingSnapshot> {
    const job = await this.jobOf(type, id);
    const courierId = job?.courierId ?? null;
    const [fix, eta] = await Promise.all([
      courierId
        ? isCourierActive(type, job!.status)
          ? this.presence.latest(courierId)
          : this.presence.location(courierId).then((f) => (f ? { ...f, stale: false } : null))
        : null,
      this.lastEta(type, id),
    ]);
    return {
      location:
        fix && courierId
          ? {
              courierId,
              lat: fix.lat,
              lng: fix.lng,
              heading: fix.heading,
              speed: fix.speed,
              ts: fix.ts,
              stale: fix.stale,
            }
          : null,
      eta,
    };
  }

  /**
   * Saran rute jalan untuk peta lacak (pelanggan, warung, kurir yang ditugaskan). Prioritas:
   * polyline ETA terakhir (kurir → target) → rute kurir → target dari posisi terakhir → rute
   * jemput → antar (belum ada kurir / lokasi). Server key + cache 60 dtk (MapsService); tanpa key
   * → `polyline: null` (FE memakai garis lurus). Tidak ada saran untuk job yang sudah selesai/batal.
   */
  async suggestedRoute(
    user: { id: string; role: string },
    type: JobType,
    id: string,
  ): Promise<SuggestedRoute> {
    if (!(await this.canWatch(user, type, id))) throw new NotFoundException();
    const job =
      type === 'FOOD' ? await this.orders.routePoints(id) : await this.parcels.routePoints(id);
    if (!job) throw new NotFoundException();
    const none: SuggestedRoute = { polyline: null, from: 'PICKUP', target: 'DROP', source: 'NONE' };
    if (job.status === 'DELIVERED' || isCancelledStatus(type, job.status)) return none;

    const active = !!job.courierId && isCourierActive(type, job.status);
    if (active) {
      const eta = await this.lastEta(type, id);
      if (eta?.polyline && eta.target === job.target)
        return {
          polyline: eta.polyline,
          from: 'COURIER',
          target: eta.target,
          source: 'ROUTES_API',
        };
    }
    const fix = active ? await this.presence.latest(job.courierId!) : null;
    const origin = fix ? { lat: fix.lat, lng: fix.lng } : job.pickup;
    const target = fix ? job.target : 'DROP';
    const route = await this.maps.route(origin, target === 'PICKUP' ? job.pickup : job.drop);
    return {
      polyline: route.polyline,
      from: fix ? 'COURIER' : 'PICKUP',
      target,
      // ESTIMATE = backend memakai estimasi (server key / Routes API bermasalah) → FE garis lurus.
      source: route.source,
    };
  }

  /**
   * Bagian live halaman lacak publik (penerima, tanpa login). Privasi kurir: hanya saat paket
   * dibawa (PICKED_UP/IN_TRANSIT) oleh kurir yang ditugaskan; rute & menit hanya bila ETA terakhir
   * menuju titik antar. Tanpa titik jemput & tanpa nomor HP.
   */
  async publicLive(p: Pick<Parcel, 'id' | 'status' | 'courierId'>): Promise<PublicLiveTracking> {
    if (!publicLiveAllowed(p)) return { courierLocation: null, route: null, etaMinutes: null };
    const [fix, eta] = await Promise.all([
      this.presence.latest(p.courierId!),
      this.lastEta('PARCEL', p.id),
    ]);
    const toDrop = eta?.target === 'DROP' ? eta : null;
    return {
      courierLocation: fix
        ? { lat: fix.lat, lng: fix.lng, heading: fix.heading, ts: fix.ts, stale: fix.stale }
        : null,
      route: toDrop?.polyline ?? null,
      etaMinutes: toDrop?.minutes ?? null,
    };
  }

  /** GET /track/:token — data kiriman + posisi kurir/rute (lihat `publicLive`). */
  async publicTracking(token: string): Promise<PublicTrackingResponse> {
    const p = await this.parcels.publicParcel(token);
    return this.parcels.publicTracking(p, await this.publicLive(p));
  }

  /** Status pekerjaan berubah → siarkan ke room; cache pekerjaan kurir dibuang. */
  @OnEvent(JOB_STATUS_EVENT)
  async onJobStatus(e: JobStatusEvent): Promise<void> {
    this.realtime.toJob(e.type, e.id, 'status', {
      type: e.type,
      id: e.id,
      code: e.code,
      status: e.status,
      prevStatus: e.prevStatus,
      courierAssigned: e.courierAssigned ?? false,
      // Tambahan (additive): kurir dilepas admin → FE pelanggan kembali ke "Mencari kurir".
      ...(e.courierUnassigned && { courierUnassigned: true }),
      at: e.at,
    });
    if (e.courierUnassigned) await this.onCourierUnassigned(e);
    if (e.courierId) {
      await this.redis.del(`courier:jobs:${e.courierId}`);
      if (e.courierAssigned) {
        this.realtime.toUser(e.courierId, 'job:assigned', { type: e.type, id: e.id, code: e.code });
      } else if (
        isCancelledStatus(e.type, e.status) &&
        !(e.prevStatus && isCancelledStatus(e.type, e.prevStatus))
      ) {
        try {
          const payload = await this.cancelledPayload(e);
          if (payload) this.realtime.toUser(e.courierId, 'job:cancelled', payload);
        } catch (err) {
          this.logger.warn(`job:cancelled ${e.type} ${e.code} gagal: ${String(err)}`);
        }
      }
    }
  }

  /**
   * "Ganti kurir" (admin): kurir lama menerima `job:cancelled` (cancelledBy ADMIN, reason
   * REASSIGNED) agar layarnya ditutup; cache pekerjaan kurir lama & ETA pekerjaan dibuang.
   */
  private async onCourierUnassigned(e: JobStatusEvent): Promise<void> {
    const old = e.courierUnassigned!;
    await this.redis.del(
      `courier:jobs:${old.courierId}`,
      `eta:last:${e.type}:${e.id}`,
      `eta:lock:${e.type}:${e.id}`,
    );
    const payload: JobCancelledPayload = {
      type: e.type,
      id: e.id,
      code: e.code,
      cancelledBy: 'ADMIN',
      reason: REASSIGNED_REASON,
      note: old.note,
      at: e.at.toISOString(),
      stageAtCancel: old.stage,
    };
    this.realtime.toUser(old.courierId, 'job:cancelled', payload);
  }

  /** Isi `job:cancelled`: siapa, alasan, catatan, dan tahap kurir sebelum batal. */
  async cancelledPayload(e: JobStatusEvent): Promise<JobCancelledPayload | null> {
    const prev = e.prevStatus ?? e.status;
    if (e.type === 'FOOD') {
      const o = await this.orders.getById(e.id).catch(() => null);
      if (!o) return null;
      return {
        type: 'FOOD',
        id: o.id,
        code: o.code,
        cancelledBy: orderCancelledBy(o.status),
        reason: o.cancelReason,
        note: o.cancelNote,
        at: (o.cancelledAt ?? e.at).toISOString(),
        stageAtCancel: courierStage({ ...o, status: prev as OrderStatus }),
      };
    }
    const p = (await this.parcels.byIds([e.id]))[0];
    if (!p) return null;
    return {
      type: 'PARCEL',
      id: p.id,
      code: p.code,
      cancelledBy: parcelCancelledBy(p.status),
      reason: p.cancelReason,
      note: p.cancelNote,
      at: (p.cancelledAt ?? e.at).toISOString(),
      stageAtCancel: parcelCourierStage({ ...p, status: prev as ParcelStatus }),
    };
  }

  async cleanupTripPoints(olderThan: Date): Promise<number> {
    const r = await this.prisma.tripPoint.deleteMany({ where: { recordedAt: { lt: olderThan } } });
    return r.count;
  }

  private async activeJobs(courierId: string): Promise<CourierJob[]> {
    const key = `courier:jobs:${courierId}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached) as CourierJob[];
    const jobs = [
      ...(await this.orders.activeForCourier(courierId)),
      ...(await this.parcels.activeForCourier(courierId)),
    ];
    await this.redis.set(key, JSON.stringify(jobs), 'EX', JOBS_CACHE_SEC);
    return jobs;
  }

  private async sampleTrip(job: CourierJob, courierId: string, fix: CourierFix): Promise<void> {
    const ok = await this.redis.set(
      `trip:sample:${job.type}:${job.id}`,
      '1',
      'EX',
      TRIP_SAMPLE_SEC,
      'NX',
    );
    if (!ok) return;
    await this.prisma.tripPoint.create({
      data: {
        jobType: job.type,
        jobId: job.id,
        courierId,
        lat: fix.lat,
        lng: fix.lng,
        heading: fix.heading,
        speed: fix.speed,
        recordedAt: new Date(fix.receivedAt),
      },
    });
  }

  private async maybeEta(job: CourierJob, fix: CourierFix): Promise<void> {
    const ok = await this.redis.set(
      `eta:lock:${job.type}:${job.id}`,
      '1',
      'EX',
      ETA_INTERVAL_SEC,
      'NX',
    );
    if (!ok) return;
    const target = job.target === 'PICKUP' ? job.pickup : job.drop;
    const route = await this.maps.route({ lat: fix.lat, lng: fix.lng }, target);
    const eta: EtaPayload = {
      type: job.type,
      id: job.id,
      target: job.target,
      distanceMeters: route.distanceMeters,
      durationSec: route.durationSec,
      minutes: Math.max(1, Math.round(route.durationSec / 60)),
      arrivesAt: new Date(fix.receivedAt + route.durationSec * 1000).toISOString(),
      computedAt: new Date(fix.receivedAt).toISOString(),
      polyline: route.polyline,
    };
    await this.redis.set(`eta:last:${job.type}:${job.id}`, JSON.stringify(eta), 'EX', 600);
    this.realtime.toJob(job.type, job.id, 'eta', eta);
  }

  /** Cek wilayah kerja maks 1×/30 dtk; kirim `work-area` ke kurir hanya bila berubah. */
  private async maybeCheckWorkArea(
    courierId: string,
    fix: CourierFix,
  ): Promise<WorkAreaPresence | null> {
    const ok = await this.redis.set(
      `courier:wa-check:${courierId}`,
      '1',
      'EX',
      WORK_AREA_CHECK_SEC,
      'NX',
    );
    if (!ok) return null;
    const prev = await this.redis.get(`courier:wa:${courierId}`);
    const presence = await this.workAreas.presence(courierId, fix);
    await this.redis.set(`courier:wa:${courierId}`, presence.inside ? '1' : '0', 'EX', 3600);
    if (prev !== (presence.inside ? '1' : '0')) {
      this.realtime.toUser(courierId, 'work-area', {
        status: presence.inside ? 'inside_work_area' : 'outside_work_area',
        areas: presence.areas,
      });
    }
    return presence;
  }

  /** ETA terakhir (≤10 menit). Payload lama (sebelum ada polyline) dinormalkan ke `polyline: null`. */
  private async lastEta(type: JobType, id: string): Promise<EtaPayload | null> {
    const raw = await this.redis.get(`eta:last:${type}:${id}`);
    if (!raw) return null;
    const eta = JSON.parse(raw) as EtaPayload;
    return { ...eta, polyline: eta.polyline ?? null };
  }

  private async jobOf(
    type: JobType,
    id: string,
  ): Promise<{ courierId: string | null; status: string } | null> {
    const select = { courierId: true, status: true } as const;
    return type === 'FOOD'
      ? this.prisma.order.findUnique({ where: { id }, select })
      : this.prisma.parcel.findUnique({ where: { id }, select });
  }
}
