import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PaginationQueryDto } from '@/common/dto/pagination.dto';
import { COURIER_STAGES, type CourierStage } from '@/common/types/courier-job';

// ───────────── Statistik (K01, K03) ─────────────

export class CourierStatsToday {
  @ApiProperty({ example: 86_400, description: 'Pendapatan order selesai hari ini (WIB)' })
  earnings!: number;
  @ApiProperty({ example: 9, description: 'Order selesai hari ini' }) trips!: number;
  @ApiProperty({ example: 312, description: 'Menit online hari ini (sesi online ∩ hari ini)' })
  onlineMinutes!: number;
}

export class CourierStatsWeek {
  @ApiProperty({ example: '2026-11-30', description: 'Senin (WIB)' }) from!: string;
  @ApiProperty({ example: '2026-12-06', description: 'Minggu (WIB)' }) to!: string;
  @ApiProperty({ example: 412_000 }) earnings!: number;
  @ApiProperty({ example: 41 }) trips!: number;
}

export class CourierStatsRating {
  @ApiProperty({ nullable: true, type: Number, example: 4.8 }) average!: number | null;
  @ApiProperty({ example: 120 }) count!: number;
}

export class CourierStatsResponse {
  @ApiProperty({ type: CourierStatsToday }) today!: CourierStatsToday;
  @ApiProperty({ type: CourierStatsWeek }) week!: CourierStatsWeek;
  @ApiProperty({ type: CourierStatsRating }) rating!: CourierStatsRating;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 92,
    description:
      '% tawaran diterima dari tawaran yang dijawab/kedaluwarsa 30 hari terakhir; null bila belum ada tawaran',
  })
  acceptanceRate!: number | null;
  @ApiProperty({
    example: 0,
    description:
      'Pekerjaan yang sudah ditugaskan ke kurir lalu dibatalkan hari ini (pihak mana pun)',
  })
  cancellationsToday!: number;
}

// ───────────── Pekerjaan aktif & riwayat (K02, K04) ─────────────

export class CourierCurrentJobResponse {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'ANT-2392' }) code!: string;
  @ApiProperty({ example: 'COOKING' }) status!: string;
  @ApiProperty({ enum: COURIER_STAGES }) stage!: CourierStage;
}

export const COURIER_JOB_TYPES = ['ALL', 'FOOD', 'PARCEL'] as const;
export const COURIER_JOB_STATUSES = ['ALL', 'DONE', 'CANCELLED'] as const;

export class CourierJobsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: COURIER_JOB_TYPES, default: 'ALL' })
  @IsOptional()
  @IsIn(COURIER_JOB_TYPES)
  type: (typeof COURIER_JOB_TYPES)[number] = 'ALL';

  @ApiPropertyOptional({
    enum: COURIER_JOB_STATUSES,
    default: 'ALL',
    description: 'ALL = semua pekerjaan yang pernah ditugaskan (termasuk yang berjalan)',
  })
  @IsOptional()
  @IsIn(COURIER_JOB_STATUSES)
  status: (typeof COURIER_JOB_STATUSES)[number] = 'ALL';
}

export class CourierJobItemResponse {
  @ApiProperty({ enum: ['FOOD', 'PARCEL'] }) type!: 'FOOD' | 'PARCEL';
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'ANT-2392' }) code!: string;
  @ApiProperty({ example: 'DELIVERED' }) status!: string;
  @ApiProperty({ example: 'Selesai' }) statusLabel!: string;
  @ApiProperty({
    example: 'Bakmi Jaya → Jl. Melati No. 12',
    description: 'Makanan: "<Warung> → <alamat singkat>"; kiriman: "Paket ke <alamat singkat>"',
  })
  title!: string;
  @ApiProperty({ description: 'Waktu selesai / batal / dibuat' }) at!: Date;
  @ApiProperty({ example: 2.4, description: 'Jarak jemput → antar' }) distanceKm!: number;
  @ApiProperty({ example: 5400, description: 'Rp0 bila dibatalkan' }) earning!: number;
  @ApiProperty({ nullable: true, type: Number, example: 5 }) rating!: number | null;
}
