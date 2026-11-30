import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CurrentUser, Public, Roles } from '@/common/decorators';
import { ParseCuidPipe } from '@/common/pipes/parse-cuid.pipe';
import type { AuthUser } from '@/common/types/auth-user';
import { IsTrimmedString } from '@/common/validators';
import { AreasAdminService } from './areas-admin.service';
import {
  type AreaAvailability,
  type AreaPolygon,
  ServiceAreasService,
} from './service-areas.service';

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
  @ApiProperty({
    type: () => GeoJsonPolygonDto,
    nullable: true,
    description: 'Batas area (GeoJSON Polygon, [lng, lat]); null bila belum digambar admin',
  })
  polygon!: AreaPolygon | null;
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
  @ApiProperty({ nullable: true, enum: ['OUTSIDE', 'INACTIVE', 'SERVICE_UNAVAILABLE', 'CLOSED'] })
  reason!: AreaAvailability['reason'];
  @ApiProperty({ nullable: true }) area!: { id: string; name: string; city: string } | null;
  @ApiProperty({ type: AreaServicesResponse }) services!: AreaServicesResponse;
  @ApiProperty({ description: 'Sedang dalam jam operasional' }) open!: boolean;
  @ApiProperty({ nullable: true, description: 'Jadwal hari ini (null = 24 jam)' })
  hoursToday!: { open: string; close: string }[] | null;
  @ApiProperty({ nullable: true, type: Date, description: 'Bila tutup: buka lagi' })
  nextOpenAt!: Date | null;
}

// ───────────── Admin (A11) ─────────────

export class GeoJsonPolygonDto {
  @ApiProperty({ enum: ['Polygon'] })
  @IsIn(['Polygon'])
  type!: 'Polygon';

  @ApiProperty({
    example: [
      [
        [107.6, -6.9],
        [107.64, -6.9],
        [107.64, -6.865],
        [107.6, -6.865],
        [107.6, -6.9],
      ],
    ],
  })
  @IsArray()
  coordinates!: number[][][];
}

export class AreaHoursDto {
  @ApiProperty({ example: [1, 2, 3, 4, 5], description: 'ISO 1 = Senin … 7 = Minggu' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];

  @ApiProperty({ example: '08:00' }) @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) open!: string;
  @ApiProperty({ example: '21:00' }) @Matches(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/) close!: string;
}

export class AreaFeesDto {
  @ApiPropertyOptional({ nullable: true, description: 'Tarif dasar makanan (null = default)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  foodBase?: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Km yang termasuk tarif dasar' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  foodBaseKm?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  foodPerKm?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  parcelSmall?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  parcelMedium?: number | null;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  parcelLarge?: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Per kg di atas 3 kg' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  parcelPerKgAbove3?: number | null;
}

class ServicesDto {
  @ApiProperty() @IsBoolean() food!: boolean;
  @ApiProperty() @IsBoolean() parcel!: boolean;
}

export class UpdateAreaDto {
  @ApiPropertyOptional({ example: 'Lengkong' }) @IsOptional() @IsTrimmedString(2, 60) name?: string;
  @ApiPropertyOptional({ example: 'Kota Bandung' })
  @IsOptional()
  @IsTrimmedString(2, 60)
  city?: string;

  @ApiPropertyOptional({
    type: GeoJsonPolygonDto,
    description: 'Batas dari editor peta (lng, lat)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => GeoJsonPolygonDto)
  polygon?: GeoJsonPolygonDto;

  @ApiPropertyOptional({ description: '"Area aktif"' }) @IsOptional() @IsBoolean() active?: boolean;

  @ApiPropertyOptional({ type: ServicesDto, description: '"Layanan tersedia"' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServicesDto)
  services?: ServicesDto;

  @ApiPropertyOptional({ description: 'Badge "Butuh kurir"' })
  @IsOptional()
  @IsBoolean()
  needsCouriers?: boolean;

  @ApiPropertyOptional({
    type: [AreaHoursDto],
    description: 'Jam operasional (kosong = 24 jam; dikirim = mengganti)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(14)
  @ValidateNested({ each: true })
  @Type(() => AreaHoursDto)
  hours?: AreaHoursDto[];

  @ApiPropertyOptional({
    type: AreaFeesDto,
    description: 'Tarif khusus (null = default Pengaturan)',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => AreaFeesDto)
  fees?: AreaFeesDto;
}

export class CreateAreaDto extends UpdateAreaDto {
  @ApiProperty({ example: 'Lengkong' }) @IsTrimmedString(2, 60) declare name: string;
  @ApiProperty({ example: 'Kota Bandung' }) @IsTrimmedString(2, 60) declare city: string;

  @ApiProperty({ type: GeoJsonPolygonDto })
  @ValidateNested()
  @Type(() => GeoJsonPolygonDto)
  declare polygon: GeoJsonPolygonDto;
}

export class PreviewPolygonDto {
  @ApiProperty({ type: GeoJsonPolygonDto })
  @ValidateNested()
  @Type(() => GeoJsonPolygonDto)
  polygon!: GeoJsonPolygonDto;

  @ApiPropertyOptional({
    description: 'Area yang sedang diedit (diabaikan saat cek tumpang tindih)',
  })
  @IsOptional()
  @IsString()
  excludeId?: string;
}

export class AdminAreasQueryDto {
  @ApiPropertyOptional({ enum: ['ACTIVE', 'INACTIVE'] })
  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';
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
    summary: 'Cek titik (01d, beranda, checkout, kirim barang): area, layanan, jam operasional',
  })
  @ApiOkResponse({ type: AreaCheckResponse })
  check(@Query() q: AreaCheckQueryDto): Promise<AreaCheckResponse> {
    return this.areas.availability({ lat: q.lat, lng: q.lng }, q.service);
  }
}

@ApiTags('admin / area layanan')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/areas')
export class AdminAreasController {
  constructor(private readonly admin: AreasAdminService) {}

  @Get()
  @ApiOperation({
    summary: 'Area layanan (A11): ringkasan + daftar (luas, kurir, pesanan hari ini)',
  })
  list(@Query() q: AdminAreasQueryDto) {
    return this.admin.list(q.status);
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cek poligon sebelum simpan: valid, luas km², area yang tumpang tindih',
  })
  preview(@Body() dto: PreviewPolygonDto) {
    return this.admin.preview(dto.polygon, dto.excludeId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail area (A11b): poligon GeoJSON, jam, tarif khusus' })
  detail(@Param('id', ParseCuidPipe) id: string) {
    return this.admin.detail(id);
  }

  @Post()
  @ApiOperation({
    summary: '"Area baru" (A11c)',
    description:
      '409 AREA_OVERLAP bila aktif & tumpang tindih; 400 bila poligon tidak valid / < 3 titik.',
  })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateAreaDto) {
    return this.admin.create(u.id, dto);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      '"Simpan area" (A11b) — nonaktifkan = pesanan baru ditolak, yang berjalan tetap selesai',
  })
  update(
    @CurrentUser() u: AuthUser,
    @Param('id', ParseCuidPipe) id: string,
    @Body() dto: UpdateAreaDto,
  ) {
    return this.admin.update(u.id, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Hapus area — hanya bila belum dipakai pesanan/kurir (409 AREA_IN_USE)',
  })
  @ApiNoContentResponse()
  async remove(@CurrentUser() u: AuthUser, @Param('id', ParseCuidPipe) id: string): Promise<void> {
    await this.admin.remove(u.id, id);
  }
}
