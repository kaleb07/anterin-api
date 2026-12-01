import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { LatLng } from '@/common/utils/geo';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';

/** Posisi terakhir kurir. `receivedAt` = waktu server (dasar throttle & deteksi lompatan). */
export interface CourierFix {
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  /** Waktu dari perangkat kurir (ms). */
  ts: number;
  receivedAt: number;
}

export interface NearbyCourier {
  id: string;
  distanceMeters: number;
  lat: number;
  lng: number;
}

const GEO_KEY = 'couriers:online';
/** Semua kurir dengan niat online — dasar sapuan offline otomatis (tanpa SCAN keyspace). */
const ONLINE_IDS_KEY = 'couriers:online-ids';
/** Heartbeat: tanpa lokasi baru 30 dtk → dianggap tidak tersedia untuk tawaran. */
export const HEARTBEAT_TTL_SEC = 30;
const LAST_TTL_SEC = 300;

const onlineKey = (id: string) => `courier:online:${id}`;
const aliveKey = (id: string) => `courier:loc:${id}`;
const lastKey = (id: string) => `courier:last:${id}`;

/**
 * Status online kurir di Redis (task.md Fase 8): GEO set `couriers:online` + key heartbeat TTL 30 dtk.
 * `courier:online:*` = niat online (tombol K01); `courier:loc:*` = masih mengirim lokasi.
 */
@Injectable()
export class CourierPresenceService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async goOnline(courierId: string, fix: CourierFix): Promise<void> {
    await this.redis.multi().set(onlineKey(courierId), '1').sadd(ONLINE_IDS_KEY, courierId).exec();
    await this.update(courierId, fix);
  }

  async goOffline(courierId: string): Promise<void> {
    await this.redis
      .multi()
      .del(onlineKey(courierId), aliveKey(courierId), lastKey(courierId))
      .zrem(GEO_KEY, courierId)
      .srem(ONLINE_IDS_KEY, courierId)
      .exec();
  }

  /** Kurir yang (pernah) menyalakan online dan belum offline — bisa memuat id basi, cek `isOnline`. */
  async onlineIds(): Promise<string[]> {
    return this.redis.smembers(ONLINE_IDS_KEY);
  }

  /** Buang id basi dari daftar online (status online-nya sudah hilang). */
  async forget(courierId: string): Promise<void> {
    await this.redis.srem(ONLINE_IDS_KEY, courierId);
  }

  async update(courierId: string, fix: CourierFix): Promise<void> {
    const json = JSON.stringify(fix);
    await this.redis
      .multi()
      .geoadd(GEO_KEY, fix.lng, fix.lat, courierId)
      .set(aliveKey(courierId), json, 'EX', HEARTBEAT_TTL_SEC)
      .set(lastKey(courierId), json, 'EX', LAST_TTL_SEC)
      .exec();
  }

  async isOnline(courierId: string): Promise<boolean> {
    return (await this.redis.exists(onlineKey(courierId))) === 1;
  }

  /** Lokasi yang masih segar (≤30 dtk), atau null. */
  async location(courierId: string): Promise<CourierFix | null> {
    const raw = await this.redis.get(aliveKey(courierId));
    return raw ? (JSON.parse(raw) as CourierFix) : null;
  }

  /** Lokasi terakhir yang diterima (≤5 menit) — untuk throttle & deteksi lompatan. */
  async last(courierId: string): Promise<CourierFix | null> {
    const raw = await this.redis.get(lastKey(courierId));
    return raw ? (JSON.parse(raw) as CourierFix) : null;
  }

  /**
   * Posisi terbaik yang diketahui: segar (≤30 dtk, `stale: false`), atau bila heartbeat sudah
   * habis, posisi terakhir (≤5 menit, `stale: true`). null bila tidak ada keduanya / sudah offline.
   */
  async latest(courierId: string): Promise<(CourierFix & { stale: boolean }) | null> {
    const [alive, last] = await this.redis.mget(aliveKey(courierId), lastKey(courierId));
    const raw = alive ?? last;
    return raw ? { ...(JSON.parse(raw) as CourierFix), stale: !alive } : null;
  }

  /** A01 "kurir online": online & masih mengirim lokasi. */
  async onlineCount(): Promise<number> {
    const ids = await this.redis.zrange(GEO_KEY, 0, -1);
    if (!ids.length) return 0;
    const [alive, online] = await Promise.all([
      this.redis.mget(ids.map(aliveKey)),
      this.redis.mget(ids.map(onlineKey)),
    ]);
    return ids.filter((_, i) => alive[i] && online[i]).length;
  }

  /** Kurir online & masih ber-heartbeat dalam radius, terdekat dulu (GEOSEARCH). */
  async nearby(point: LatLng, radiusKm: number, count = 30): Promise<NearbyCourier[]> {
    const rows = (await this.redis.geosearch(
      GEO_KEY,
      'FROMLONLAT',
      point.lng,
      point.lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'COUNT',
      count,
      'WITHCOORD',
      'WITHDIST',
    )) as [string, string, [string, string]][];
    if (!rows.length) return [];
    const ids = rows.map((r) => r[0]);
    const [alive, online] = await Promise.all([
      this.redis.mget(ids.map(aliveKey)),
      this.redis.mget(ids.map(onlineKey)),
    ]);
    const stale = ids.filter((_, i) => !alive[i] || !online[i]);
    // Bersihkan anggota GEO yang heartbeat-nya habis (akan ditambah lagi saat lokasi berikutnya masuk).
    if (stale.length) await this.redis.zrem(GEO_KEY, ...stale);
    return rows
      .filter((_, i) => alive[i] && online[i])
      .map(([id, dist, [lng, lat]]) => ({
        id,
        distanceMeters: Math.round(Number(dist) * 1000),
        lat: Number(lat),
        lng: Number(lng),
      }));
  }
}
