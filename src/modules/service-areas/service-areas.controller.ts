import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { Public } from '@/common/decorators';
import { ServiceAreasService } from './service-areas.service';

export class AreaServicesResponse {
  @ApiProperty() food!: boolean;
  @ApiProperty() parcel!: boolean;
}

export class ServiceAreaResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Coblong' }) name!: string;
  @ApiProperty({ example: 'Bandung' }) city!: string;
  @ApiProperty({
    type: AreaServicesResponse,
    description: '"Makanan & kirim barang" / "Makanan saja"',
  })
  services!: AreaServicesResponse;
  @ApiProperty({ example: 31, description: 'Kurir aktif di area ini' }) courierCount!: number;
  @ApiProperty({ description: 'Badge "Butuh kurir"' }) needsCouriers!: boolean;
}

export class AreaCheckQueryDto {
  @ApiProperty({ example: -6.8915 })
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ example: 107.6107 })
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @ApiPropertyOptional({ enum: ['food', 'parcel'], description: 'Layanan yang ingin dipakai' })
  @IsOptional()
  @IsIn(['food', 'parcel'])
  service?: 'food' | 'parcel';
}

export class AreaCheckResponse {
  @ApiProperty() available!: boolean;
  @ApiProperty({ nullable: true, enum: ['OUTSIDE', 'INACTIVE', 'SERVICE_UNAVAILABLE'] })
  reason!: 'OUTSIDE' | 'INACTIVE' | 'SERVICE_UNAVAILABLE' | null;
  @ApiProperty({ nullable: true }) area!: { id: string; name: string; city: string } | null;
  @ApiProperty({ type: AreaServicesResponse }) services!: AreaServicesResponse;
}

@ApiTags('areas')
@Controller('areas')
export class ServiceAreasController {
  constructor(private readonly areas: ServiceAreasService) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'Area aktif (01d "Area belum tersedia", pilihan wilayah kerja kurir 10b/K14)',
  })
  @ApiOkResponse({ type: [ServiceAreaResponse] })
  list(): Promise<ServiceAreaResponse[]> {
    return this.areas.listActiveWithStats();
  }

  @Public()
  @Get('check')
  @ApiOperation({
    summary:
      'Cek titik (01d, beranda, checkout, kirim barang): area aktif yang memuat titik + layanan',
  })
  @ApiOkResponse({ type: AreaCheckResponse })
  check(@Query() q: AreaCheckQueryDto): Promise<AreaCheckResponse> {
    return this.areas.check({ lat: q.lat, lng: q.lng }, q.service);
  }
}
