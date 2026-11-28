import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { ServiceAreasService } from '@/modules/service-areas/service-areas.service';
import type { LatLng } from '@/common/utils/geo';
import type { WorkAreasDto, WorkAreasResponse } from './work-areas.dto';

export interface WorkAreaPresence {
  inside: boolean;
  /** Wilayah kerja yang memuat titik kurir. */
  areas: { id: string; name: string; isPrimary: boolean }[];
}

/**
 * Wilayah kerja kurir (task.md Fase 3; 10b, K06, K14): tepat 1 utama + maks 2 tambahan,
 * hanya dari area aktif. Bisa diganti kapan saja; order yang sedang berjalan tidak terpengaruh
 * (dispatch Fase 8 membaca wilayah saat menawarkan order baru). Perubahan dicatat di audit log.
 */
@Injectable()
export class WorkAreasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: ServiceAreasService,
    private readonly audit: AuditService,
  ) {}

  async get(courierId: string): Promise<WorkAreasResponse> {
    const [rows, areas] = await Promise.all([
      this.prisma.courierWorkArea.findMany({ where: { courierId }, orderBy: { createdAt: 'asc' } }),
      this.areas.listActiveWithStats(),
    ]);
    return {
      primaryAreaId: rows.find((r) => r.isPrimary)?.areaId ?? null,
      additionalAreaIds: rows.filter((r) => !r.isPrimary).map((r) => r.areaId),
      areas,
    };
  }

  /** Apakah GPS kurir di dalam salah satu wilayah kerjanya (status `outside_work_area`). */
  async presence(courierId: string, at: LatLng): Promise<WorkAreaPresence> {
    const rows = await this.prisma.$queryRaw<{ id: string; name: string; is_primary: boolean }[]>`
      SELECT sa.id, sa.name, w.is_primary
      FROM courier_work_areas w JOIN service_areas sa ON sa.id = w.area_id
      WHERE w.courier_id = ${courierId} AND sa.active AND sa.polygon IS NOT NULL
        AND ST_Contains(sa.polygon, ST_SetSRID(ST_MakePoint(${at.lng}, ${at.lat}), 4326))
      ORDER BY w.is_primary DESC`;
    return {
      inside: rows.length > 0,
      areas: rows.map((r) => ({ id: r.id, name: r.name, isPrimary: r.is_primary })),
    };
  }

  /**
   * Dispatch (Fase 8): kurir yang GPS-nya di dalam salah satu wilayah kerjanya DAN titik jemput
   * berada di wilayah yang sama (yang melayani jenis order itu). `primary` = cocok di wilayah utama.
   */
  async eligibleForPickup(
    candidates: { id: string; lat: number; lng: number }[],
    pickup: LatLng,
    service: 'food' | 'parcel',
  ): Promise<Map<string, { primary: boolean }>> {
    if (!candidates.length) return new Map();
    const ids = candidates.map((c) => c.id);
    const lats = candidates.map((c) => c.lat);
    const lngs = candidates.map((c) => c.lng);
    const rows = await this.prisma.$queryRaw<{ courier_id: string; primary: boolean }[]>`
      SELECT c.id AS courier_id, bool_or(w.is_primary) AS primary
      FROM unnest(${ids}::text[], ${lats}::float8[], ${lngs}::float8[]) AS c(id, lat, lng)
      JOIN courier_work_areas w ON w.courier_id = c.id
      JOIN service_areas sa ON sa.id = w.area_id
      WHERE sa.active AND sa.polygon IS NOT NULL
        AND (CASE WHEN ${service} = 'food' THEN sa.serves_food ELSE sa.serves_parcel END)
        AND ST_Contains(sa.polygon, ST_SetSRID(ST_MakePoint(c.lng, c.lat), 4326))
        AND ST_Contains(sa.polygon, ST_SetSRID(ST_MakePoint(${pickup.lng}, ${pickup.lat}), 4326))
      GROUP BY c.id`;
    return new Map(rows.map((r) => [r.courier_id, { primary: r.primary }]));
  }

  async hasPrimary(courierId: string): Promise<boolean> {
    return (await this.prisma.courierWorkArea.count({ where: { courierId, isPrimary: true } })) > 0;
  }

  async set(courierId: string, dto: WorkAreasDto): Promise<WorkAreasResponse> {
    if (dto.additionalAreaIds.includes(dto.primaryAreaId)) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Data yang dikirim tidak valid.',
        HttpStatus.BAD_REQUEST,
        [
          {
            field: 'additionalAreaIds',
            messages: ['Wilayah utama tidak boleh juga dipilih sebagai tambahan.'],
          },
        ],
      );
    }
    await this.areas.assertActiveIds([dto.primaryAreaId], 'primaryAreaId');
    if (dto.additionalAreaIds.length)
      await this.areas.assertActiveIds(dto.additionalAreaIds, 'additionalAreaIds');

    const before = await this.prisma.courierWorkArea.findMany({ where: { courierId } });
    await this.prisma.$transaction(async (tx) => {
      await tx.courierWorkArea.deleteMany({ where: { courierId } });
      await tx.courierWorkArea.createMany({
        data: [
          { courierId, areaId: dto.primaryAreaId, isPrimary: true },
          ...dto.additionalAreaIds.map((areaId) => ({ courierId, areaId, isPrimary: false })),
        ],
      });
      await this.audit.record(
        {
          actorId: courierId,
          action: 'courier.work_areas.update',
          entityType: 'courier',
          entityId: courierId,
          before: {
            primaryAreaId: before.find((b) => b.isPrimary)?.areaId ?? null,
            additionalAreaIds: before.filter((b) => !b.isPrimary).map((b) => b.areaId),
          },
          after: { primaryAreaId: dto.primaryAreaId, additionalAreaIds: dto.additionalAreaIds },
        },
        tx,
      );
    });
    return this.get(courierId);
  }
}
