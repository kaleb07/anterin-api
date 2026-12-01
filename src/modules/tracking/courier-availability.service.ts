import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import type { CourierJobRef } from '@/common/types/courier-job';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { RealtimeService } from '@/infrastructure/realtime/realtime.service';
import { OrdersQueryService } from '@/modules/orders/orders-query.service';
import { ParcelsQueryService } from '@/modules/parcels/parcels-query.service';
import { type CourierFix, CourierPresenceService } from './courier-presence.service';

/** Online tanpa lokasi masuk selama ini (dan tanpa pekerjaan aktif) → offline otomatis. */
export const INACTIVE_AFTER_MS = 2 * 60_000;

/**
 * Alasan sesi online berakhir (kolom `end_reason`):
 * MANUAL = tombol offline, INACTIVE = offline otomatis, ADMIN = akun ditangguhkan,
 * STALE = status online di Redis sudah hilang (mis. Redis dibersihkan) — ditutup sapuan.
 */
export type SessionEndReason = 'MANUAL' | 'INACTIVE' | 'ADMIN' | 'STALE';

/** Socket `courier:status` ke room `user:<id>`. */
export interface CourierStatusEvent {
  online: boolean;
  reason: 'MANUAL' | 'INACTIVE';
}

/**
 * Online/offline kurir (K01) di atas status Redis (`CourierPresenceService`): sesi online di DB
 * (dasar "online hari ini"), tolak offline selama ada pekerjaan berjalan, offline otomatis bila
 * tidak ada lokasi 2 menit, dan event `courier:status` ke aplikasi kurir.
 */
@Injectable()
export class CourierAvailabilityService {
  private readonly logger = new Logger(CourierAvailabilityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly presence: CourierPresenceService,
    private readonly realtime: RealtimeService,
    private readonly orders: OrdersQueryService,
    private readonly parcels: ParcelsQueryService,
  ) {}

  /** Pekerjaan aktif kurir (makanan atau kiriman, yang paling awal ditugaskan), atau null. */
  async currentJob(courierId: string): Promise<CourierJobRef | null> {
    const [food, parcel] = await Promise.all([
      this.orders.currentForCourier(courierId),
      this.parcels.currentForCourier(courierId),
    ]);
    if (!food || !parcel) return food ?? parcel;
    return (food.assignedAt?.getTime() ?? 0) <= (parcel.assignedAt?.getTime() ?? 0) ? food : parcel;
  }

  /** Tombol "Kamu online": status Redis + sesi online (dilanjutkan bila masih terbuka). */
  async goOnline(courierId: string, fix: CourierFix, now: Date = new Date()): Promise<void> {
    await this.presence.goOnline(courierId, fix);
    await this.openSession(courierId, now);
    this.emitStatus(courierId, { online: true, reason: 'MANUAL' });
  }

  /** Tombol offline: 409 COURIER_HAS_ACTIVE_JOB selama masih ada order/kiriman berjalan. */
  async goOffline(courierId: string, now: Date = new Date()): Promise<void> {
    const job = await this.currentJob(courierId);
    if (job) {
      throw new AppException(
        ErrorCode.COURIER_HAS_ACTIVE_JOB,
        'Selesaikan order yang sedang berjalan sebelum offline.',
        HttpStatus.CONFLICT,
        { type: job.type, id: job.id, code: job.code },
      );
    }
    await this.presence.goOffline(courierId);
    await this.closeSession(courierId, now, 'MANUAL');
    this.emitStatus(courierId, { online: false, reason: 'MANUAL' });
  }

  /** Offline paksa tanpa cek pekerjaan (akun ditangguhkan admin). */
  async forceOffline(courierId: string, now: Date = new Date()): Promise<void> {
    await this.presence.goOffline(courierId);
    await this.closeSession(courierId, now, 'ADMIN');
  }

  /**
   * Sapuan tiap menit: kurir online tanpa pekerjaan aktif yang lokasi terakhirnya > 2 menit lalu
   * → offline (sesi ditutup pada waktu lokasi terakhir) + `courier:status {online:false, reason:
   * 'INACTIVE'}`. Juga membersihkan id basi & sesi terbuka yang status online-nya sudah hilang.
   * Mengembalikan jumlah kurir yang di-offline-kan.
   */
  async sweepInactive(now: Date = new Date()): Promise<number> {
    let n = 0;
    for (const id of await this.presence.onlineIds()) {
      try {
        if (!(await this.presence.isOnline(id))) {
          await this.presence.forget(id);
          continue;
        }
        const last = await this.presence.last(id);
        if (last && now.getTime() - last.receivedAt < INACTIVE_AFTER_MS) continue;
        if (await this.currentJob(id)) continue;
        // Cek ulang tepat sebelum offline: lokasi bisa masuk di sela pengecekan di atas.
        const again = await this.presence.last(id);
        if (again && now.getTime() - again.receivedAt < INACTIVE_AFTER_MS) continue;
        await this.presence.goOffline(id);
        // Tanpa posisi terakhir (TTL 5 menit habis) → batas paling awal yang masih "aktif".
        const endedAt = again
          ? new Date(again.receivedAt)
          : new Date(now.getTime() - INACTIVE_AFTER_MS);
        await this.closeSession(id, endedAt, 'INACTIVE');
        this.emitStatus(id, { online: false, reason: 'INACTIVE' });
        n++;
      } catch (err) {
        this.logger.warn(`Sapuan offline kurir ${id} gagal: ${String(err)}`);
      }
    }
    await this.closeStaleSessions(now);
    return n;
  }

  // ───────────── Sesi online ─────────────

  private async openSession(courierId: string, at: Date): Promise<void> {
    const open = await this.prisma.courierOnlineSession.findFirst({
      where: { courierId, endedAt: null },
      select: { id: true },
    });
    if (open) return;
    try {
      await this.prisma.courierOnlineSession.create({ data: { courierId, startedAt: at } });
    } catch (err) {
      // Balapan dua "online" bersamaan → indeks unik parsial sesi terbuka; satu sesi sudah cukup.
      if (!(isPrismaKnownError(err) && err.code === 'P2002')) throw err;
    }
  }

  /** Tutup sesi terbuka; `ended_at` tidak pernah sebelum `started_at`. */
  private async closeSession(courierId: string, at: Date, reason: SessionEndReason): Promise<void> {
    const open = await this.prisma.courierOnlineSession.findFirst({
      where: { courierId, endedAt: null },
      select: { id: true, startedAt: true },
    });
    if (!open) return;
    await this.prisma.courierOnlineSession.updateMany({
      where: { id: open.id, endedAt: null },
      data: {
        endedAt: at < open.startedAt ? open.startedAt : at,
        endReason: reason,
      },
    });
  }

  /** Sesi terbuka milik kurir yang status online-nya di Redis sudah tidak ada. */
  private async closeStaleSessions(now: Date): Promise<void> {
    const open = await this.prisma.courierOnlineSession.findMany({
      where: { endedAt: null },
      select: { courierId: true },
      take: 500,
    });
    for (const { courierId } of open) {
      if (!(await this.presence.isOnline(courierId))) {
        await this.closeSession(courierId, now, 'STALE');
      }
    }
  }

  private emitStatus(courierId: string, e: CourierStatusEvent): void {
    this.realtime.toUser(courierId, 'courier:status', e);
  }
}
