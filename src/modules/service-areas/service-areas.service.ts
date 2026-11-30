import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { encodeGeohash, geohashBounds, type LatLng } from '@/common/utils/geo';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ServiceArea, ServiceAreaFee } from '@/infrastructure/prisma/generated/client';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { type AreaHoursRow, hoursToday, isAreaOpen, nextAreaOpening } from './area-hours';

export interface AreaWithStats {
  id: string;
  name: string;
  city: string;
  services: { food: boolean; parcel: boolean };
  /** Kurir aktif (terverifikasi) yang memilih area ini sebagai wilayah utama/tambahan. */
  courierCount: number;
  /** Badge "Butuh kurir" (diatur admin). */
  needsCouriers: boolean;
  /** Batas area (GeoJSON Polygon, WGS84 [lng, lat]); null bila belum digambar admin. */
  polygon: AreaPolygon | null;
}

/** GeoJSON Polygon publik – dipakai peta wilayah kerja (10b/K14) & 01d. */
export interface AreaPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export type AreaReason = 'OUTSIDE' | 'INACTIVE' | 'SERVICE_UNAVAILABLE' | 'CLOSED';
export type AreaService = 'food' | 'parcel';

export interface AreaRef {
  id: string;
  name: string;
  city: string;
}

/** Hasil cek ketersediaan sebuah titik untuk layanan tertentu. */
export interface AreaAvailability {
  available: boolean;
  reason: AreaReason | null;
  area: AreaRef | null;
  services: { food: boolean; parcel: boolean };
  open: boolean;
  /** Jadwal hari ini (null = 24 jam). */
  hoursToday: { open: string; close: string }[] | null;
  /** Bila tutup: kapan buka lagi. */
  nextOpenAt: Date | null;
}

interface AreaHit {
  id: string;
  name: string;
  city: string;
  active: boolean;
  food: boolean;
  parcel: boolean;
}

const CACHE_PREFIX = 'areas:locate:';
const CACHE_TTL_SEC = 300;

/**
 * Area layanan (Fase 8/10b): titik → area (`ST_Contains`), status aktif, layanan, jam operasional,
 * dan tarif khusus area. Hasil lokasi di-cache per sel geohash-7 (5 menit) — HANYA bila seluruh sel
 * berada di dalam satu area atau di luar semua area (sel di perbatasan selalu dihitung ulang).
 */
@Injectable()
export class ServiceAreasService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** Area yang memuat titik (aktif didahulukan), atau null. */
  async locate(point: LatLng): Promise<AreaHit | null> {
    const cell = encodeGeohash(point, 7);
    const cached = await this.redis.get(CACHE_PREFIX + cell);
    if (cached) return JSON.parse(cached) as AreaHit | null;

    const [minLng, minLat, maxLng, maxLat] = geohashBounds(cell);
    const rows = await this.prisma.$queryRaw<(AreaHit & { covers: boolean })[]>`
      SELECT id, name, city, active, serves_food AS food, serves_parcel AS parcel,
             ST_Covers(polygon, ST_MakeEnvelope(${minLng}, ${minLat}, ${maxLng}, ${maxLat}, 4326)) AS covers
      FROM service_areas
      WHERE polygon IS NOT NULL
        AND ST_Contains(polygon, ST_SetSRID(ST_MakePoint(${point.lng}, ${point.lat}), 4326))
      ORDER BY active DESC
      LIMIT 1`;
    const row = rows[0];
    const hit: AreaHit | null = row
      ? {
          id: row.id,
          name: row.name,
          city: row.city,
          active: row.active,
          food: row.food,
          parcel: row.parcel,
        }
      : null;
    let cacheable = !!row?.covers;
    if (!row) {
      const touches = await this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM service_areas
        WHERE polygon IS NOT NULL
          AND ST_Intersects(polygon, ST_MakeEnvelope(${minLng}, ${minLat}, ${maxLng}, ${maxLat}, 4326))`;
      cacheable = Number(touches[0]?.n ?? 0) === 0;
    }
    if (cacheable)
      await this.redis.set(CACHE_PREFIX + cell, JSON.stringify(hit), 'EX', CACHE_TTL_SEC);
    return hit;
  }

  /** Cek titik untuk layanan (beranda, checkout, kirim barang, 01d). */
  async availability(
    point: LatLng,
    service?: AreaService,
    at: Date = new Date(),
  ): Promise<AreaAvailability> {
    const hit = await this.locate(point);
    const closedServices = { food: false, parcel: false };
    if (!hit) {
      return {
        available: false,
        reason: 'OUTSIDE',
        area: null,
        services: closedServices,
        open: false,
        hoursToday: null,
        nextOpenAt: null,
      };
    }
    const area = { id: hit.id, name: hit.name, city: hit.city };
    if (!hit.active) {
      return {
        available: false,
        reason: 'INACTIVE',
        area,
        services: closedServices,
        open: false,
        hoursToday: null,
        nextOpenAt: null,
      };
    }
    const services = { food: hit.food, parcel: hit.parcel };
    const hours = await this.hours(hit.id);
    const open = isAreaOpen(hours, at);
    const base = {
      area,
      services,
      open,
      hoursToday: hoursToday(hours, at),
      nextOpenAt: nextAreaOpening(hours, at),
    };
    if (service && !services[service])
      return { ...base, available: false, reason: 'SERVICE_UNAVAILABLE' };
    if (!open) return { ...base, available: false, reason: 'CLOSED' };
    return { ...base, available: true, reason: null };
  }

  /** @deprecated nama Fase 8 — dipakai GET /areas/check. */
  check(point: LatLng, service?: AreaService): Promise<AreaAvailability> {
    return this.availability(point, service);
  }

  /** Tarif khusus area (kolom null = pakai default Pengaturan). */
  fees(areaId: string | null | undefined): Promise<ServiceAreaFee | null> {
    if (!areaId) return Promise.resolve(null);
    return this.prisma.serviceAreaFee.findUnique({ where: { areaId } });
  }

  async hours(areaId: string): Promise<AreaHoursRow[]> {
    return this.prisma.serviceAreaHours.findMany({
      where: { areaId },
      select: { days: true, openMinute: true, closeMinute: true },
    });
  }

  /** Dipanggil setiap area berubah (poligon/status/jam). */
  async invalidateCache(): Promise<void> {
    const stream = this.redis.scanStream({ match: `${CACHE_PREFIX}*`, count: 500 });
    for await (const keys of stream as AsyncIterable<string[]>) {
      if (keys.length) await this.redis.del(...keys);
    }
  }

  listActive(): Promise<ServiceArea[]> {
    return this.prisma.serviceArea.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
  }

  /** Layar 01d & 10b/K14: area aktif + layanan + jumlah kurir + "Butuh kurir". */
  async listActiveWithStats(): Promise<AreaWithStats[]> {
    const [areas, counts, polygons] = await Promise.all([
      this.listActive(),
      this.courierCounts(),
      this.activePolygons(),
    ]);
    return areas.map((a) => ({
      id: a.id,
      name: a.name,
      city: a.city,
      services: { food: a.servesFood, parcel: a.servesParcel },
      courierCount: counts.get(a.id) ?? 0,
      needsCouriers: a.needsCouriers,
      polygon: polygons.get(a.id) ?? null,
    }));
  }

  /** GeoJSON batas area aktif (6 desimal ≈ 0,1 m – cukup untuk peta, payload kecil). */
  async activePolygons(): Promise<Map<string, AreaPolygon>> {
    const rows = await this.prisma.$queryRaw<{ id: string; geojson: string }[]>`
      SELECT id, ST_AsGeoJSON(polygon, 6) AS geojson
      FROM service_areas
      WHERE active AND polygon IS NOT NULL`;
    return new Map(rows.map((r) => [r.id, JSON.parse(r.geojson) as AreaPolygon]));
  }

  async courierCounts(): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<{ area_id: string; n: bigint }[]>`
      SELECT w.area_id, count(*) AS n
      FROM courier_work_areas w
      JOIN users u ON u.id = w.courier_id AND u.status = 'ACTIVE'
      JOIN partner_applications a ON a.user_id = u.id AND a.status = 'ACTIVE'
      GROUP BY w.area_id`;
    return new Map(rows.map((c) => [c.area_id, Number(c.n)]));
  }

  /** Semua id harus area aktif; mengembalikan id unik. */
  async assertActiveIds(ids: string[], field = 'areaIds'): Promise<string[]> {
    const unique = [...new Set(ids)];
    const found = await this.prisma.serviceArea.count({
      where: { id: { in: unique }, active: true },
    });
    if (found !== unique.length) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [{ field, messages: ['Area tidak tersedia.'] }],
      );
    }
    return unique;
  }
}

/** Pesan & kode error checkout/kirim barang dari hasil cek area (409). */
export function areaError(a: AreaAvailability, point: 'PICKUP' | 'DROP'): AppException {
  if (a.reason === 'INACTIVE') {
    return new AppException(
      ErrorCode.AREA_INACTIVE,
      `Area ${a.area?.name ?? ''} sedang tidak aktif.`,
      HttpStatus.CONFLICT,
      {
        point,
        area: a.area,
      },
    );
  }
  if (a.reason === 'CLOSED') {
    return new AppException(
      ErrorCode.AREA_CLOSED,
      `Layanan di ${a.area?.name ?? ''} sedang di luar jam operasional.`,
      HttpStatus.CONFLICT,
      {
        point,
        area: a.area,
        nextOpenAt: a.nextOpenAt,
      },
    );
  }
  return new AppException(
    ErrorCode.AREA_UNAVAILABLE,
    point === 'DROP'
      ? 'Antarin belum tersedia di lokasi tujuan.'
      : 'Antarin belum tersedia di lokasi ini.',
    HttpStatus.CONFLICT,
    { point, reason: a.reason, area: a.area },
  );
}
