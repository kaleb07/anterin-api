import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle, seconds } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser, Roles } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { AreaWaitlistService, WAITLIST_LABEL_MAX } from './area-waitlist.service';

export class JoinWaitlistDto {
  @ApiProperty({ example: -6.9295 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ example: 107.7745 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @ApiPropertyOptional({
    type: String,
    example: 'Jatinangor, Sumedang',
    maxLength: WAITLIST_LABEL_MAX,
    nullable: true,
    description: 'Label lokasi untuk teks notifikasi (di-trim; kosong = tanpa label)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString({ message: 'Harus berupa teks.' })
  @MaxLength(WAITLIST_LABEL_MAX, { message: `Maksimal ${WAITLIST_LABEL_MAX} karakter.` })
  label?: string | null;
}

export class WaitlistEntryResponse {
  @ApiProperty({ example: -6.9295 }) lat!: number;
  @ApiProperty({ example: 107.7745 }) lng!: number;
  @ApiProperty({ nullable: true, type: String, example: 'Jatinangor, Sumedang' })
  label!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiProperty({
    nullable: true,
    type: Date,
    description: 'Waktu notifikasi "area.available" dikirim; null = masih menunggu',
  })
  notifiedAt!: Date | null;
}

export class WaitlistStatusResponse {
  @ApiProperty({ type: WaitlistEntryResponse, nullable: true })
  entry!: WaitlistEntryResponse | null;
}

/** 01d "Area belum tersedia" → "Kabari saya saat tersedia" (notifikasi in-app saja). */
@ApiTags('areas')
@ApiBearerAuth('access-token')
@Roles('CUSTOMER')
@Controller('areas/waitlist')
export class AreaWaitlistController {
  constructor(private readonly waitlist: AreaWaitlistService) {}

  @Get()
  @ApiOperation({ summary: 'Status daftar tunggu area milik pelanggan (01d)' })
  @ApiOkResponse({ type: WaitlistStatusResponse })
  async get(@CurrentUser() u: AuthUser): Promise<WaitlistStatusResponse> {
    return { entry: await this.waitlist.get(u.id) };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: seconds(60) } })
  @ApiOperation({
    summary: '"Kabari saya saat tersedia" (01d) — satu titik per pelanggan (mengganti yang lama)',
    description:
      '409 AREA_ALREADY_AVAILABLE bila titik sudah di dalam area aktif (details.area). ' +
      'Notifikasi in-app `area.available` dikirim sekali saat area aktif memuat titik ini.',
  })
  @ApiOkResponse({ type: WaitlistEntryResponse })
  @ApiConflictResponse({ description: 'AREA_ALREADY_AVAILABLE' })
  join(@CurrentUser() u: AuthUser, @Body() dto: JoinWaitlistDto): Promise<WaitlistEntryResponse> {
    return this.waitlist.join(u.id, dto);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Batal daftar tunggu area (idempoten)' })
  @ApiNoContentResponse()
  async leave(@CurrentUser() u: AuthUser): Promise<void> {
    await this.waitlist.leave(u.id);
  }
}
