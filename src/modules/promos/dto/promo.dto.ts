import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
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
  PromoCustomerLimit,
  PromoScope,
  PromoStatus,
  PromoType,
} from '@/infrastructure/prisma/generated/enums';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class PromoItemDto {
  @ApiProperty()
  @IsString()
  menuItemId!: string;

  @ApiPropertyOptional({
    example: 22000,
    description: 'Wajib untuk ITEM_PRICE; harus < harga normal',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  specialPrice?: number;
}

/** Bagian bersama: periode, hari, jam, kuota (M06). */
class PromoScheduleDto {
  @ApiProperty({ example: 'Promo makan siang', description: 'Judul kupon (≤40)' })
  @IsTrimmedString(3, 40)
  title!: string;

  @ApiPropertyOptional({
    example: 'Tidak berlaku untuk menu minuman',
    description: 'Syarat tambahan',
  })
  @IsOptional()
  @IsTrimmedString(0, 200)
  terms?: string;

  @ApiProperty({ minimum: 0, example: 30000, description: 'Isi 0 jika tanpa minimum' })
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  minSubtotal!: number;

  @ApiProperty({ example: '2026-11-27', description: 'Tanggal mulai (WIB)' })
  @Matches(DATE, { message: 'Format tanggal YYYY-MM-DD.' })
  startDate!: string;

  @ApiProperty({ example: '2026-12-10', description: 'Tanggal berakhir (WIB, termasuk)' })
  @Matches(DATE, { message: 'Format tanggal YYYY-MM-DD.' })
  endDate!: string;

  @ApiProperty({ example: [1, 2, 3, 4, 5], description: 'Hari berlaku: 1 = Senin … 7 = Minggu' })
  @IsArray()
  @ArrayMinSize(1, { message: 'Pilih minimal 1 hari.' })
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  daysOfWeek!: number[];

  @ApiPropertyOptional({ example: '14:00', description: 'Hanya jam tertentu (happy hour) — mulai' })
  @IsOptional()
  @Matches(HHMM, { message: 'Format jam HH:mm.' })
  startTime?: string;

  @ApiPropertyOptional({ example: '17:00' })
  @IsOptional()
  @Matches(HHMM, { message: 'Format jam HH:mm.' })
  endTime?: string;

  @ApiPropertyOptional({ example: 100, description: 'Kuota total; kosongkan jika tanpa batas' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quotaTotal?: number;

  @ApiPropertyOptional({ enum: PromoCustomerLimit, default: PromoCustomerLimit.UNLIMITED })
  @IsOptional()
  @IsEnum(PromoCustomerLimit)
  customerLimit?: PromoCustomerLimit;

  @ApiPropertyOptional({
    description: 'true = "Terbitkan promo" (ACTIVE); false/kosong = "Simpan draf"',
  })
  @IsOptional()
  @IsBoolean()
  publish?: boolean;
}

/** M06 – promo warung: Persen / Potongan / Harga spesial. */
export class UpsertShopPromoDto extends PromoScheduleDto {
  @ApiProperty({ enum: [PromoType.PCT, PromoType.NOMINAL, PromoType.ITEM_PRICE] })
  @IsIn([PromoType.PCT, PromoType.NOMINAL, PromoType.ITEM_PRICE])
  type!: 'PCT' | 'NOMINAL' | 'ITEM_PRICE';

  @ApiPropertyOptional({ example: 15, description: 'PCT: 1–90' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  percent?: number;

  @ApiPropertyOptional({ example: 5000, description: 'NOMINAL: potongan rupiah' })
  @IsOptional()
  @IsInt()
  @Min(500)
  @Max(10_000_000)
  amount?: number;

  @ApiPropertyOptional({ example: 10000, description: 'PCT: batas potongan per pesanan' })
  @IsOptional()
  @IsInt()
  @Min(500)
  @Max(10_000_000)
  maxDiscount?: number;

  @ApiPropertyOptional({
    enum: PromoScope,
    default: PromoScope.ALL,
    description: 'Semua menu / Menu pilihan',
  })
  @IsOptional()
  @IsEnum(PromoScope)
  scope?: PromoScope;

  @ApiPropertyOptional({
    type: [PromoItemDto],
    description: 'Menu pilihan, atau daftar harga spesial (ITEM_PRICE)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PromoItemDto)
  items?: PromoItemDto[];

  @ApiPropertyOptional({ default: false, description: 'Boleh digabung dengan harga spesial' })
  @IsOptional()
  @IsBoolean()
  stackWithSpecialPrice?: boolean;
}

/** Admin – promo platform potongan ongkir (biaya ditanggung platform). */
export class UpsertDeliveryPromoDto extends PromoScheduleDto {
  @ApiProperty({ example: 3000, description: 'Potongan ongkir (rupiah), tidak melebihi ongkir' })
  @IsInt()
  @Min(500)
  @Max(1_000_000)
  amount!: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'Wilayah layanan (ServiceArea.id) tempat warung berada; kosong = semua wilayah',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsString({ each: true })
  areaIds?: string[];
}

export class SetPromoActiveDto {
  @ApiProperty({ description: 'Toggle aktif/nonaktif promo yang sudah diterbitkan' })
  @IsBoolean()
  active!: boolean;
}

export class PromoItemResponse {
  @ApiProperty() menuItemId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Harga normal' }) price!: number;
  @ApiProperty({ nullable: true, type: Number }) specialPrice!: number | null;
}

export class PromoResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: PromoType }) type!: PromoType;
  @ApiProperty({ enum: PromoStatus }) status!: PromoStatus;
  @ApiProperty() title!: string;
  @ApiProperty({ nullable: true, type: String }) terms!: string | null;
  @ApiProperty({ nullable: true, type: Number }) percent!: number | null;
  @ApiProperty({ nullable: true, type: Number }) amount!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maxDiscount!: number | null;
  @ApiProperty() minSubtotal!: number;
  @ApiProperty({ enum: PromoScope }) scope!: PromoScope;
  @ApiProperty() stackWithSpecialPrice!: boolean;
  @ApiProperty({ example: '2026-11-27' }) startDate!: string;
  @ApiProperty({ example: '2026-12-10' }) endDate!: string;
  @ApiProperty({ type: [Number] }) daysOfWeek!: number[];
  @ApiProperty({ nullable: true, type: String, example: '14:00' }) startTime!: string | null;
  @ApiProperty({ nullable: true, type: String, example: '17:00' }) endTime!: string | null;
  @ApiProperty({ nullable: true, type: Number }) quotaTotal!: number | null;
  @ApiProperty({ description: '"dipakai 184/300×"' }) usedCount!: number;
  @ApiProperty({ enum: PromoCustomerLimit }) customerLimit!: PromoCustomerLimit;
  @ApiProperty({ type: [PromoItemResponse] }) items!: PromoItemResponse[];
  @ApiProperty({ type: [String], description: 'Promo platform: wilayah; kosong = semua wilayah' })
  areaIds!: string[];
  @ApiProperty({ description: 'Sedang berlaku saat ini (periode, hari, jam, kuota)' })
  isLiveNow!: boolean;
  @ApiProperty() createdAt!: Date;
}
