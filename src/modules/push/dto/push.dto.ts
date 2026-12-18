import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PushPlatform } from '@/infrastructure/prisma/generated/enums';

const PLATFORMS = Object.values(PushPlatform);

export class RegisterDeviceDto {
  @ApiProperty({ description: 'Token registrasi FCM dari FE (Web Push/PWA).' })
  @IsString()
  @MinLength(10)
  @MaxLength(4096)
  token!: string;

  @ApiPropertyOptional({ enum: PushPlatform, default: 'WEB' })
  @IsOptional()
  @IsIn(PLATFORMS)
  platform?: PushPlatform;

  @ApiPropertyOptional({ description: 'Keterangan perangkat; default dari header User-Agent.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  userAgent?: string;
}

export class DeviceResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Token tersamar (token penuh tidak pernah dikembalikan).' })
  token!: string;
  @ApiProperty({ enum: PushPlatform }) platform!: PushPlatform;
  @ApiProperty({ nullable: true, type: String }) userAgent!: string | null;
  @ApiProperty() lastSeenAt!: Date;
  @ApiProperty() createdAt!: Date;
}

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({
    description: 'Tawaran order (kurir). Kritis — tetap dikirim bila nonaktif.',
  })
  @IsOptional()
  @IsBoolean()
  orderOffers?: boolean;

  @ApiPropertyOptional({ description: 'Status pesanan/kiriman.' })
  @IsOptional()
  @IsBoolean()
  orderStatus?: boolean;

  @ApiPropertyOptional({ description: 'Top up & penarikan.' })
  @IsOptional()
  @IsBoolean()
  wallet?: boolean;

  @ApiPropertyOptional({ description: 'Laporan kendala, mitra, area.' })
  @IsOptional()
  @IsBoolean()
  reports?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: 1439,
    description: 'Jam sunyi mulai (menit 0–1439 WIB); null = tanpa jam sunyi.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quietStart?: number | null;

  @ApiPropertyOptional({
    nullable: true,
    minimum: 0,
    maximum: 1439,
    description: 'Jam sunyi selesai (menit 0–1439 WIB); null = tanpa jam sunyi.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quietEnd?: number | null;
}

export class NotificationPreferencesResponse {
  @ApiProperty() orderOffers!: boolean;
  @ApiProperty() orderStatus!: boolean;
  @ApiProperty() wallet!: boolean;
  @ApiProperty() reports!: boolean;
  @ApiProperty({ nullable: true, type: Number }) quietStart!: number | null;
  @ApiProperty({ nullable: true, type: Number }) quietEnd!: number | null;
}
