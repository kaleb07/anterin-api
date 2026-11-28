import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { Redis } from 'ioredis';
import { JOB_STATUS_EVENT, type JobStatusEvent, type JobType } from '@/common/events/job-events';
import { haversineMeters } from '@/common/utils/geo';
import { MapsService } from '@/infrastructure/maps/maps.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { WorkAreasService, type WorkAreaPresence } from '@/modules/couriers/work-areas.service';
import { type CourierJob, OrdersQueryService } from '@/modules/orders/orders-query.service';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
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

  /** Untuk ack `subscribe`: posisi kurir & ETA terakhir agar peta langsung terisi. */
  async snapshot(
    type: JobType,
    id: string,
  ): Promise<{ location: unknown; eta: EtaPayload | null }> {
    const courierId = await this.courierOf(type, id);
    const [location, eta] = await Promise.all([
      courierId ? this.presence.location(courierId) : null,
      this.redis.get(`eta:last:${type}:${id}`),
    ]);
    return {
      location: location
        ? {
            courierId,
            lat: location.lat,
            lng: location.lng,
            heading: location.heading,
            speed: location.speed,
            ts: location.ts,
          }
        : null,
      eta: eta ? (JSON.parse(eta) as EtaPayload) : null,
    };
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
      at: e.at,
    });
    if (e.courierId) {
      await this.redis.del(`courier:jobs:${e.courierId}`);
      if (e.courierAssigned) {
        this.realtime.toUser(e.courierId, 'job:assigned', { type: e.type, id: e.id, code: e.code });
      }
    }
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

  private async courierOf(type: JobType, id: string): Promise<string | null> {
    const row =
      type === 'FOOD'
        ? await this.orders.getById(id).catch(() => null)
        : (await this.parcels.byIds([id]))[0];
    return row?.courierId ?? null;
  }
}
