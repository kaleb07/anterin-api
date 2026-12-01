import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ErrorCode } from '@/common/constants/error-codes';
import { CurrentUser, Roles } from '@/common/decorators';
import { AppException } from '@/common/exceptions/app.exception';
import type { AuthUser } from '@/common/types/auth-user';
import { PartnerAccessService } from '@/modules/partners/access/partner-access.service';
import { CourierAvailabilityService } from './courier-availability.service';
import { CourierPresenceService } from './courier-presence.service';
import { TrackingService } from './tracking.service';

export class CourierLocationDto {
  @ApiProperty({ example: -6.8915 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ example: 107.6107 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  lng!: number;

  @ApiPropertyOptional({ description: 'Derajat 0–360' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @ApiPropertyOptional({ description: 'm/dtk' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  speed?: number;
}

export class CourierStatusDto {
  @ApiProperty({ description: 'Tombol "Kamu online" (K01)' })
  @IsBoolean()
  online!: boolean;

  @ApiPropertyOptional({ type: CourierLocationDto, description: 'Wajib saat online' })
  @ValidateIf((o: CourierStatusDto) => o.online)
  @IsDefined({ message: 'Lokasi wajib saat online.' })
  @ValidateNested()
  @Type(() => CourierLocationDto)
  location?: CourierLocationDto;
}

export class CourierStatusResponse {
  @ApiProperty() online!: boolean;
  @ApiProperty({
    nullable: true,
    type: Boolean,
    description: 'false = di luar wilayah kerja (status outside_work_area, tidak menerima tawaran)',
  })
  insideWorkArea!: boolean | null;
  @ApiProperty({
    type: [String],
    example: ['Coblong'],
    description: 'Wilayah kerja yang memuat posisi kurir',
  })
  workAreas!: string[];
}

@ApiTags('kurir / status & lokasi')
@ApiBearerAuth('access-token')
@Roles('COURIER')
@Controller('courier')
export class CourierStatusController {
  constructor(
    private readonly presence: CourierPresenceService,
    private readonly availability: CourierAvailabilityService,
    private readonly tracking: TrackingService,
    private readonly partnerAccess: PartnerAccessService,
  ) {}

  @Get('status')
  @ApiOkResponse({ type: CourierStatusResponse })
  async status(@CurrentUser() u: AuthUser): Promise<CourierStatusResponse> {
    const [online, loc] = await Promise.all([
      this.presence.isOnline(u.id),
      this.presence.last(u.id),
    ]);
    if (!online || !loc) return { online, insideWorkArea: null, workAreas: [] };
    const area = await this.tracking.workAreaStatus(u.id, loc);
    return { online, insideWorkArea: area.inside, workAreas: area.areas.map((a) => a.name) };
  }

  @Post('status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Online/offline (K01) — online masuk Redis GEO + heartbeat 30 dtk',
    description:
      'Kirim lokasi berkala lewat socket `location:update` (atau POST /courier/location) agar tetap tersedia. ' +
      'Online: 403 PARTNER_NOT_APPROVED sebelum pendaftaran disetujui admin. Offline: 409 COURIER_HAS_ACTIVE_JOB {type,id,code} ' +
      'selama masih ada order/kiriman berjalan. Online tanpa lokasi 2 menit & tanpa pekerjaan aktif → offline otomatis. ' +
      'Setiap perubahan dikirim lewat socket `courier:status {online, reason: MANUAL | INACTIVE}`.',
  })
  @ApiOkResponse({ type: CourierStatusResponse })
  async setStatus(
    @CurrentUser() u: AuthUser,
    @Body() dto: CourierStatusDto,
  ): Promise<CourierStatusResponse> {
    if (!dto.online || !dto.location) {
      await this.availability.goOffline(u.id);
      return { online: false, insideWorkArea: null, workAreas: [] };
    }
    await this.partnerAccess.assertActive(u);
    const now = Date.now();
    await this.availability.goOnline(u.id, {
      lat: dto.location.lat,
      lng: dto.location.lng,
      heading: dto.location.heading ?? null,
      speed: dto.location.speed ?? null,
      ts: now,
      receivedAt: now,
    });
    const area = await this.tracking.workAreaStatus(u.id, dto.location);
    return { online: true, insideWorkArea: area.inside, workAreas: area.areas.map((a) => a.name) };
  }

  @Post('location')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Kirim lokasi (alternatif REST untuk socket `location:update`)',
    description: '409 LOCATION_REJECTED {reason: OFFLINE | TOO_FREQUENT | IMPLAUSIBLE_JUMP}.',
  })
  async location(
    @CurrentUser() u: AuthUser,
    @Body() dto: CourierLocationDto,
  ): Promise<{ accepted: true; jobs: number; insideWorkArea: boolean | null }> {
    const r = await this.tracking.ingest(u.id, dto);
    if (!r.ok) {
      throw new AppException(
        ErrorCode.LOCATION_REJECTED,
        'Lokasi tidak diterima.',
        HttpStatus.CONFLICT,
        {
          reason: r.reason,
        },
      );
    }
    return { accepted: true, jobs: r.jobs, insideWorkArea: r.insideWorkArea };
  }
}
