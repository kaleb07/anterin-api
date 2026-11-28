import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { LatLng } from '@/common/utils/geo';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { ServiceArea } from '@/infrastructure/prisma/generated/client';

export interface AreaWithStats {
  id: string;
  name: string;
  city: string;
  services: { food: boolean; parcel: boolean };
  /** Kurir aktif (terverifikasi) yang memilih area ini sebagai wilayah utama/tambahan. */
  courierCount: number;
  /** Badge "Butuh kurir" (diatur admin). */
  needsCouriers: boolean;
}

export interface AreaCheck {
  available: boolean;
  /** OUTSIDE = di luar semua area; INACTIVE = area nonaktif; SERVICE_UNAVAILABLE = layanan tidak tersedia di area. */
  reason: 'OUTSIDE' | 'INACTIVE' | 'SERVICE_UNAVAILABLE' | null;
  area: { id: string; name: string; city: string } | null;
  services: { food: boolean; parcel: boolean };
}

interface AreaHit {
  id: string;
  name: string;
  city: string;
  active: boolean;
  food: boolean;
  parcel: boolean;
}

const CHECK_CACHE_TTL_SEC = 300;

/** Area layanan + cek titik (`ST_Contains`). Jam operasional, tarif & editor poligon di Fase 10b. */
@Injectable()
export class ServiceAreasService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /**
   * 01d "Area belum tersedia" / beranda / checkout: area yang memuat titik. Cache Redis 5 menit per
   * titik yang dibulatkan ±10 m (invalidasi saat area diubah — Fase 10b).
   */
  async check(point: LatLng, service?: 'food' | 'parcel'): Promise<AreaCheck> {
    const key = `areas:check:${point.lat.toFixed(4)}:${point.lng.toFixed(4)}`;
    let hit: AreaHit | null;
    const cached = await this.redis.get(key);
    if (cached) {
      hit = JSON.parse(cached) as AreaHit | null;
    } else {
      const rows = await this.prisma.$queryRaw<AreaHit[]>`
        SELECT id, name, city, active, serves_food AS food, serves_parcel AS parcel
        FROM service_areas
        WHERE polygon IS NOT NULL
          AND ST_Contains(polygon, ST_SetSRID(ST_MakePoint(${point.lng}, ${point.lat}), 4326))
        ORDER BY active DESC
        LIMIT 1`;
      hit = rows[0] ?? null;
      await this.redis.set(key, JSON.stringify(hit), 'EX', CHECK_CACHE_TTL_SEC);
    }
    if (!hit) {
      return {
        available: false,
        reason: 'OUTSIDE',
        area: null,
        services: { food: false, parcel: false },
      };
    }
    const area = { id: hit.id, name: hit.name, city: hit.city };
    if (!hit.active) {
      return {
        available: false,
        reason: 'INACTIVE',
        area,
        services: { food: false, parcel: false },
      };
    }
    const services = { food: hit.food, parcel: hit.parcel };
    if (service && !services[service]) {
      return { available: false, reason: 'SERVICE_UNAVAILABLE', area, services };
    }
    return { available: true, reason: null, area, services };
  }

  listActive(): Promise<ServiceArea[]> {
    return this.prisma.serviceArea.findMany({ where: { active: true }, orderBy: { name: 'asc' } });
  }

  /** Layar 01d & 10b/K14: area aktif + layanan + jumlah kurir + "Butuh kurir". */
  async listActiveWithStats(): Promise<AreaWithStats[]> {
    const [areas, counts] = await Promise.all([
      this.listActive(),
      this.prisma.$queryRaw<{ area_id: string; n: bigint }[]>`
        SELECT w.area_id, count(*) AS n
        FROM courier_work_areas w
        JOIN users u ON u.id = w.courier_id AND u.status = 'ACTIVE'
        JOIN partner_applications a ON a.user_id = u.id AND a.status = 'ACTIVE'
        GROUP BY w.area_id`,
    ]);
    const byArea = new Map(counts.map((c) => [c.area_id, Number(c.n)]));
    return areas.map((a) => ({
      id: a.id,
      name: a.name,
      city: a.city,
      services: { food: a.servesFood, parcel: a.servesParcel },
      courierCount: byArea.get(a.id) ?? 0,
      needsCouriers: a.needsCouriers,
    }));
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
