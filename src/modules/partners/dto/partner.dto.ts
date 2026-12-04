import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsTrimmedString } from '@/common/validators';
import {
  ApplicationItemKind,
  ApplicationStatus,
  PartnerType,
  ReviewStatus,
  VehicleType,
} from '@/infrastructure/prisma/generated/enums';
import { RegisterDto } from '@/modules/auth/dto/auth.dto';
import { BankAccountResponse } from '@/modules/bank-accounts/bank-accounts.dto';
import { ShopCategoryResponse, ShopHoursResponse } from '@/modules/shops/dto/shop.response';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';

/** Layar 09/10 langkah 1 – akun pemilik / kurir. */
export class StartPartnerRegistrationDto extends RegisterDto {
  @ApiProperty({ enum: PartnerType, example: PartnerType.MERCHANT })
  @IsEnum(PartnerType)
  type!: PartnerType;
}

const PLATE = /^[A-Z]{1,2} \d{1,4}( [A-Z]{1,3})?$/;

/** Layar 10 – data kendaraan kurir (Lengkapi data). */
export class VehicleDto {
  @ApiProperty({
    enum: VehicleType,
    example: VehicleType.MOTOR,
    description: 'Mobil: segera hadir',
  })
  @IsEnum(VehicleType)
  vehicleType!: VehicleType;

  @ApiProperty({ example: 'Honda Beat' })
  @IsTrimmedString(2, 40)
  brand!: string;

  @ApiProperty({ example: 2021 })
  @IsInt()
  @Min(1990)
  @Max(new Date().getFullYear() + 1)
  year!: number;

  @ApiProperty({ example: 'D 1234 ABC', description: 'Dinormalisasi: huruf besar, spasi tunggal' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .toUpperCase()
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^([A-Z]{1,2})(\d)/, '$1 $2')
          .replace(/(\d)([A-Z])/, '$1 $2')
      : value,
  )
  @IsString()
  @Matches(PLATE, { message: 'Nomor polisi tidak valid (contoh: D 1234 ABC).' })
  plate!: string;

  @ApiProperty({ example: 'Hitam' })
  @IsTrimmedString(2, 20)
  color!: string;
}

const DOCS = [
  ApplicationItemKind.KTP,
  ApplicationItemKind.SHOP_PHOTO,
  ApplicationItemKind.MENU_PHOTO,
  ApplicationItemKind.NIB,
  ApplicationItemKind.SIM_C,
  ApplicationItemKind.STNK,
  ApplicationItemKind.SELFIE_KTP,
] as const;

export class DocumentKindParam {
  @ApiProperty({ enum: DOCS })
  @IsIn(DOCS)
  kind!: (typeof DOCS)[number];
}

// ───────────── Respons ─────────────

export class ApplicationItemResponse {
  @ApiProperty({ enum: ApplicationItemKind }) kind!: ApplicationItemKind;
  @ApiProperty({ example: 'Foto tampak depan warung' }) label!: string;
  @ApiProperty({ enum: ReviewStatus }) status!: ReviewStatus;
  @ApiProperty({ nullable: true, type: String, description: 'Alasan "Perlu diperbaiki"' })
  reason!: string | null;
  @ApiProperty() required!: boolean;
  @ApiProperty({ description: 'Data/berkas sudah diisi' }) provided!: boolean;
  @ApiProperty({ description: 'Boleh diubah sekarang (DRAFT, atau item ini NEEDS_FIX)' })
  editable!: boolean;
  @ApiProperty({
    description:
      'NEEDS_FIX: item yang ditandai admin sudah diperbaiki (diubah setelah ditinjau, menunggu kirim ulang)',
  })
  fixed!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Untuk dokumen: URL privat berumur ≤10 menit (hanya pemilik/admin)',
  })
  documentUrl!: string | null;
}

export class ShopSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() address!: string;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: String }) description!: string | null;
  @ApiProperty({ type: LatLngDto }) location!: LatLngDto;
  @ApiProperty({ type: [ShopCategoryResponse] }) categories!: ShopCategoryResponse[];
  @ApiProperty({ type: [ShopHoursResponse] }) hours!: ShopHoursResponse[];
}

export class AreaRefResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Coblong' }) name!: string;
}

export class VehicleResponse {
  @ApiProperty({ enum: VehicleType }) vehicleType!: VehicleType;
  @ApiProperty() brand!: string;
  @ApiProperty() year!: number;
  @ApiProperty() plate!: string;
  @ApiProperty() color!: string;
}

export class WorkAreasSummaryResponse {
  @ApiProperty({ type: AreaRefResponse, nullable: true }) primary!: AreaRefResponse | null;
  @ApiProperty({ type: [AreaRefResponse] }) additional!: AreaRefResponse[];
}

/** Layar M14/M15/K10/K11 – status pendaftaran + linimasa. */
export class PartnerApplicationResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PartnerType }) type!: PartnerType;
  @ApiProperty({ enum: ApplicationStatus }) status!: ApplicationStatus;
  @ApiProperty({ nullable: true, type: Date, description: '"Pendaftaran terkirim"' })
  submittedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date, description: '"Email terverifikasi"' })
  emailVerifiedAt!: Date | null;
  @ApiProperty({ nullable: true, type: Date }) reviewedAt!: Date | null;
  @ApiProperty({ type: [ApplicationItemResponse] }) items!: ApplicationItemResponse[];
  @ApiProperty({
    type: [String],
    description:
      'Item wajib yang belum diisi (jenis item, atau WORK_AREA untuk wilayah kerja kurir)',
  })
  missing!: (ApplicationItemKind | 'WORK_AREA')[];
  @ApiPropertyOptional({ type: ShopSummaryResponse, nullable: true })
  shop!: ShopSummaryResponse | null;
  @ApiPropertyOptional({ type: VehicleResponse, nullable: true }) vehicle!: VehicleResponse | null;
  @ApiPropertyOptional({ type: WorkAreasSummaryResponse, nullable: true, description: 'Kurir' })
  workAreas!: WorkAreasSummaryResponse | null;
  @ApiPropertyOptional({ type: BankAccountResponse, nullable: true })
  bankAccount!: BankAccountResponse | null;
}

// ───────────── Admin (A02) ─────────────

export class ListApplicationsQueryDto {
  @ApiPropertyOptional({ enum: ApplicationStatus, default: ApplicationStatus.REVIEW })
  @IsOptional()
  @IsEnum(ApplicationStatus)
  status: ApplicationStatus = ApplicationStatus.REVIEW;

  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Nama warung, atau nama/email/telepon pemilik',
  })
  @IsOptional()
  @IsTrimmedString(1, 100)
  q?: string;

  @ApiPropertyOptional({ enum: PartnerType })
  @IsOptional()
  @IsEnum(PartnerType)
  type?: PartnerType;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}

export class ItemDecisionDto {
  @ApiProperty({ enum: ApplicationItemKind })
  @IsEnum(ApplicationItemKind)
  kind!: ApplicationItemKind;

  @ApiProperty({
    enum: [ReviewStatus.ACCEPTED, ReviewStatus.NEEDS_FIX],
    description: 'Sesuai / Tidak sesuai',
  })
  @IsIn([ReviewStatus.ACCEPTED, ReviewStatus.NEEDS_FIX])
  status!: 'ACCEPTED' | 'NEEDS_FIX';

  @ApiPropertyOptional({
    example: 'Papan nama warung tidak terlihat.',
    description: 'Wajib bila NEEDS_FIX',
  })
  @IsOptional()
  @IsTrimmedString(5, 200)
  reason?: string;
}

export class ReviewApplicationDto {
  @ApiProperty({ type: [ItemDecisionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ItemDecisionDto)
  decisions!: ItemDecisionDto[];

  @ApiProperty({
    enum: ['APPROVE', 'REQUEST_FIX'],
    description: '"Setujui & aktifkan" (semua item harus Sesuai) atau "Minta perbaikan"',
  })
  @IsIn(['APPROVE', 'REQUEST_FIX'])
  action!: 'APPROVE' | 'REQUEST_FIX';
}

export class ApplicationListItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PartnerType }) type!: PartnerType;
  @ApiProperty({ enum: ApplicationStatus }) status!: ApplicationStatus;
  @ApiProperty({ example: 'Bakso Mas Joko' }) displayName!: string;
  @ApiProperty({ example: 'Joko Santoso' }) ownerName!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Foto profil pendaftar' })
  avatarUrl!: string | null;
  @ApiProperty({ nullable: true, type: Date }) submittedAt!: Date | null;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty({ example: '0/4', description: 'Item dinilai / total' }) reviewProgress!: string;
}

export class OwnerResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ nullable: true, type: String }) phone!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Foto profil' })
  avatarUrl!: string | null;
}

export class AdminApplicationDetailResponse extends PartnerApplicationResponse {
  @ApiProperty({ type: OwnerResponse }) owner!: OwnerResponse;
}
