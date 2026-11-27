import { HttpStatus, Injectable } from '@nestjs/common';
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

/** Area layanan. Fase 10b menambah poligon, cek titik (`ST_Contains`), jam & tarif. */
@Injectable()
export class ServiceAreasService {
  constructor(private readonly prisma: PrismaService) {}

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
