import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsString } from 'class-validator';
import { ServiceAreaResponse } from '@/modules/service-areas/service-areas.controller';

export const MAX_ADDITIONAL_AREAS = 2;

/** Layar 10b/K14 – wilayah utama (wajib) + tambahan (opsional, maks 2). */
export class WorkAreasDto {
  @ApiProperty({ description: 'Wilayah utama — dipakai untuk penempatan & prioritas tawaran' })
  @IsString()
  primaryAreaId!: string;

  @ApiProperty({ type: [String], description: 'Opsional, maks 2' })
  @IsArray()
  @ArrayMaxSize(MAX_ADDITIONAL_AREAS, { message: 'Wilayah tambahan maksimal 2.' })
  @ArrayUnique({ message: 'Wilayah tambahan tidak boleh duplikat.' })
  @IsString({ each: true })
  additionalAreaIds!: string[];
}

export class WorkAreasResponse {
  @ApiProperty({ nullable: true, type: String }) primaryAreaId!: string | null;
  @ApiProperty({ type: [String] }) additionalAreaIds!: string[];
  @ApiProperty({ type: [ServiceAreaResponse], description: 'Semua area aktif untuk dipilih' })
  areas!: ServiceAreaResponse[];
}
