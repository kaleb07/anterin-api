import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { ServiceAreasService } from '@/modules/service-areas/service-areas.service';
import type { WorkAreasDto, WorkAreasResponse } from './work-areas.dto';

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
