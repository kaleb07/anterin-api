import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsIndonesianPhone, IsTrimmedString } from '@/common/validators';
import { ShopOperationalStatus } from '@/infrastructure/prisma/generated/enums';
import { LatLngDto } from '@/modules/addresses/dto/address.dto';

/** Admin: perbarui alamat & titik lokasi warung (verifikasi mitra). */
export class AdminShopLocationDto {
  @ApiProperty({ example: 'Jl. Dipatiukur No. 30, Coblong, Bandung' })
  @IsTrimmedString(5, 255)
  address!: string;

  @ApiProperty({ type: LatLngDto })
  @ValidateNested()
  @Type(() => LatLngDto)
  location!: LatLngDto;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class ShopHoursDto {
  @ApiProperty({ minimum: 1, maximum: 7, description: '1 = Senin … 7 = Minggu', example: 1 })
  @IsInt()
  @Min(1)
  @Max(7)
  dayOfWeek!: number;

  @ApiProperty({ example: '08:00', description: 'WIB' })
  @Matches(HHMM, { message: 'Format jam HH:mm.' })
  open!: string;

  @ApiProperty({
    example: '21:00',
    description: 'WIB. Lebih kecil dari `open` = tutup lewat tengah malam.',
  })
  @Matches(HHMM, { message: 'Format jam HH:mm.' })
  close!: string;
}

export class ShopHoursListDto {
  @ApiProperty({ type: [ShopHoursDto], description: 'Hari yang tidak dicantumkan = tutup' })
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => ShopHoursDto)
  hours!: ShopHoursDto[];
}

/** Layar 09 langkah 2 "Data warung" (juga dipakai perbaikan data saat NEEDS_FIX). */
export class UpsertShopDto extends ShopHoursListDto {
  @ApiProperty({ example: 'Bakmi Jaya' })
  @IsTrimmedString(2, 60)
  name!: string;

  @ApiProperty({ example: ['mie-bakso'], description: 'Slug kategori, 1–3' })
  @IsArray()
  @ArrayMinSize(1, { message: 'Pilih minimal 1 kategori.' })
  @ArrayMaxSize(3, { message: 'Pilih hingga 3 kategori.' })
  @ArrayUnique()
  @IsString({ each: true })
  categorySlugs!: string[];

  @ApiProperty({ example: 'Jl. Dipatiukur No. 30, Coblong, Bandung' })
  @IsTrimmedString(5, 255)
  address!: string;

  @ApiProperty({ type: LatLngDto })
  @ValidateNested()
  @Type(() => LatLngDto)
  location!: LatLngDto;

  @ApiPropertyOptional({ description: 'Nomor telepon warung (opsional)' })
  @IsOptional()
  @IsIndonesianPhone()
  phone?: string;

  @ApiPropertyOptional({ example: 'Bakmi rumahan sejak 1998.' })
  @IsOptional()
  @IsTrimmedString(0, 300)
  description?: string;
}

/** M10 – merchant mengubah profil. Alamat/titik peta hanya lewat perbaikan pendaftaran (ditinjau admin). */
export class UpdateShopProfileDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsTrimmedString(2, 60)
  name?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsString({ each: true })
  categorySlugs?: string[];

  @IsOptional()
  @IsIndonesianPhone()
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsTrimmedString(0, 300)
  description?: string;
}

export class UpdateShopStatusDto {
  @ApiProperty({ enum: ShopOperationalStatus, description: 'Tombol Buka / Tutup / Istirahat' })
  @IsEnum(ShopOperationalStatus)
  opStatus!: ShopOperationalStatus;
}

const toNumber = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Number(value);
const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';
/** "a,b,c" atau ?x=a&x=b → ['a','b','c'] (kosong → undefined). */
const toList = ({ value }: { value: unknown }) => {
  if (value === undefined || value === '') return undefined;
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return parts.length ? [...new Set(parts)] : undefined;
};
const CUID = /^c[a-z0-9]{20,32}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Titik pelanggan + radius — dipakai bersama daftar warung (02) & "Pilihan terlaris" (01). */
export class NearbyQueryDto {
  @ApiProperty({ example: -6.8915 })
  @Transform(toNumber)
  @IsNumber()
  @Min(-11.5)
  @Max(6.5)
  lat!: number;

  @ApiProperty({ example: 107.6107 })
  @Transform(toNumber)
  @IsNumber()
  @Min(94)
  @Max(141.5)
  lng!: number;

  @ApiPropertyOptional({ default: 5, minimum: 0.5, maximum: 15, description: 'Radius km' })
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(0.5)
  @Max(15)
  radiusKm: number = 5;
}

/** Layar 02 – jelajahi warung terdekat. */
export class ListShopsQueryDto extends NearbyQueryDto {
  @ApiPropertyOptional({ example: 'mie-bakso' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  category?: string;

  @ApiPropertyOptional({
    type: String,
    example: 'mie-bakso,kopi',
    description:
      'Beberapa kategori warung (slug, pisahkan koma; maks 10). Warung yang masuk SALAH SATU kategori.',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(SLUG, { each: true, message: 'Slug kategori tidak valid.' })
  categories?: string[];

  @ApiPropertyOptional({
    type: String,
    description:
      'Beberapa kategori menu global (id, pisahkan koma; maks 10). Warung yang punya menu di SALAH SATU kategori.',
  })
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(CUID, { each: true, message: 'Kategori menu tidak valid.' })
  menuCategories?: string[];

  @ApiPropertyOptional({
    enum: [1, 2, 3, 4, 5],
    description:
      'Rentang bintang: 1 = rata-rata 1,0–1,99 · … · 4 = 4,0–4,99 · 5 = 5,0. Warung tanpa ulasan tidak ikut.',
  })
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ enum: [3.5, 4, 4.5], description: 'Rating minimum (lama)' })
  @IsOptional()
  @Transform(toNumber)
  @IsIn([3.5, 4, 4.5])
  minRating?: number;

  @ApiPropertyOptional({ description: 'Cari nama warung atau menu' })
  @IsOptional()
  @IsTrimmedString(2, 60)
  q?: string;

  @ApiPropertyOptional({ description: 'Hanya warung favorit (wajib login)' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  favorites?: boolean;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

/** Layar 01 – "Pilihan terlaris" (tab Menu / Warung). */
export class BestSellersQueryDto extends NearbyQueryDto {
  @ApiPropertyOptional({
    default: 6,
    minimum: 1,
    maximum: 20,
    description: 'Jumlah maksimal per daftar (menu & warung masing-masing)',
  })
  @IsOptional()
  @Transform(toNumber)
  @IsInt()
  @Min(1)
  @Max(20)
  limit: number = 6;
}

export class ShopDetailQueryDto {
  @ApiPropertyOptional({ description: 'Posisi pelanggan untuk menghitung jarak' })
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(-11.5)
  @Max(6.5)
  lat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(94)
  @Max(141.5)
  lng?: number;
}

// ───────────── Pengaturan operasional (M10) ─────────────

export const PREP_MINUTES = [10, 15, 20, 30] as const;
export const PAUSE_MINUTES = [30, 60, 120] as const;

export class UpdateShopSettingsDto {
  @ApiPropertyOptional({ description: 'Terima pesanan baru otomatis' })
  @IsOptional()
  @IsBoolean()
  autoAccept?: boolean;

  @ApiPropertyOptional({ enum: PREP_MINUTES, description: '"Siap dalam" untuk terima otomatis' })
  @IsOptional()
  @IsIn(PREP_MINUTES)
  defaultPrepMinutes?: number;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    minimum: 1,
    maximum: 50,
    description: 'Maks. pesanan berjalan (baru/diterima/dimasak). Kirim null = tanpa batas.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxActiveOrders?: number | null;
}

/** "Tutup sementara": isi tepat satu dari `minutes` atau `untilEndOfDay`. */
export class PauseShopDto {
  @ApiPropertyOptional({ enum: PAUSE_MINUTES })
  @IsOptional()
  @IsIn(PAUSE_MINUTES)
  minutes?: number;

  @ApiPropertyOptional({
    enum: [true],
    description:
      'Tutup sampai jadwal hari ini berakhir (atau tengah malam WIB bila sedang di luar jam)',
  })
  @IsOptional()
  @IsIn([true])
  untilEndOfDay?: true;
}

export class CreateShopHolidayDto {
  @ApiProperty({ example: '2026-12-25', description: 'Tanggal WIB, hari ini s.d. +366 hari' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Format tanggal YYYY-MM-DD.' })
  date!: string;

  @ApiPropertyOptional({ example: 'Natal', maxLength: 60 })
  @IsOptional()
  @IsTrimmedString(1, 60)
  note?: string;

  @ApiPropertyOptional({
    example: '15:00',
    description: 'WIB. Kosongkan = tutup seharian; diisi = tutup lebih awal mulai jam ini.',
  })
  @IsOptional()
  @Matches(HHMM, { message: 'Format jam HH:mm.' })
  closesEarlyAt?: string;
}
