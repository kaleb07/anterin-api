import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { IsTrimmedString } from '@/common/validators';
import { CATEGORY_NAME_MAX, CATEGORY_SLUG_MAX, SLUG_PATTERN } from '../category-rules';

// ───────────── Admin: kategori menu global ─────────────

const IMAGE_DESC =
  'publicId hasil unggah purpose CATEGORY_IMAGE (POST /uploads/signature, JPG/PNG/WEBP, maks 5 MB). ' +
  '400 UPLOAD_INVALID bila tidak valid.';

export class CreateMenuCategoryDto {
  @ApiProperty({ example: 'Minuman', maxLength: CATEGORY_NAME_MAX })
  @IsTrimmedString(1, CATEGORY_NAME_MAX)
  name!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ description: `Gambar kategori (opsional). ${IMAGE_DESC}` })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/)
  imagePublicId?: string;
}

export class UpdateMenuCategoryDto {
  @ApiPropertyOptional({ example: 'Minuman', maxLength: CATEGORY_NAME_MAX })
  @IsOptional()
  @IsTrimmedString(1, CATEGORY_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({ description: 'false = tidak bisa dipilih untuk menu baru' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: `Ganti gambar; null = hapus gambar; tidak dikirim = tetap. ${IMAGE_DESC}`,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/)
  imagePublicId?: string | null;
}

export class CategoryOrderDto {
  @ApiProperty({
    type: [String],
    description: 'SEMUA id kategori, masing-masing tepat sekali, sesuai urutan baru',
  })
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  ids!: string[];
}

export class AdminMenuCategoryResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Minuman' }) name!: string;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'URL gambar (CDN), null bila belum ada',
  })
  imageUrl!: string | null;
  @ApiProperty({ description: 'Jumlah menu (belum dihapus) di kategori ini' }) itemCount!: number;
  @ApiProperty({ description: 'Jumlah warung yang punya menu (belum dihapus) di kategori ini' })
  shopCount!: number;
}

// ───────────── Admin: kategori warung ─────────────

export class CreateShopCategoryDto {
  @ApiProperty({ example: 'Mie & bakso', maxLength: CATEGORY_NAME_MAX })
  @IsTrimmedString(1, CATEGORY_NAME_MAX)
  name!: string;

  @ApiPropertyOptional({
    example: 'mie-dan-bakso',
    maxLength: CATEGORY_SLUG_MAX,
    description:
      'kebab-case; bila kosong dibuat dari nama ("&" → "dan"). Bisa diganti manual lewat PATCH.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(CATEGORY_SLUG_MAX, { message: `Maksimal ${CATEGORY_SLUG_MAX} karakter.` })
  @Matches(SLUG_PATTERN, {
    message: 'Slug hanya huruf kecil, angka, dan tanda hubung (mis. mie-bakso).',
  })
  slug?: string;

  @ApiPropertyOptional({ description: `Gambar kategori (opsional). ${IMAGE_DESC}` })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/)
  imagePublicId?: string;
}

export class UpdateShopCategoryDto {
  @ApiPropertyOptional({ example: 'Mie & bakso', maxLength: CATEGORY_NAME_MAX })
  @IsOptional()
  @IsTrimmedString(1, CATEGORY_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({
    example: 'mie-bakso',
    maxLength: CATEGORY_SLUG_MAX,
    description:
      'Ganti slug secara manual (kebab-case; tidak dibuat ulang dari nama). Warung yang memakai ' +
      'kategori ini tetap terpasang; filter/tautan yang menyimpan slug lama harus memakai slug baru.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(CATEGORY_SLUG_MAX, { message: `Maksimal ${CATEGORY_SLUG_MAX} karakter.` })
  @Matches(SLUG_PATTERN, {
    message: 'Slug hanya huruf kecil, angka, dan tanda hubung (mis. mie-bakso).',
  })
  slug?: string;

  @ApiPropertyOptional({
    description: 'false = tidak tampil di filter & tidak bisa dipilih warung',
  })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: `Ganti gambar; null = hapus gambar; tidak dikirim = tetap. ${IMAGE_DESC}`,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/)
  imagePublicId?: string | null;
}

export class AdminShopCategoryResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'mie-bakso' }) slug!: string;
  @ApiProperty({ example: 'Mie & bakso' }) name!: string;
  @ApiProperty() sortOrder!: number;
  @ApiProperty() isActive!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'URL gambar (CDN), null bila belum ada',
  })
  imageUrl!: string | null;
  @ApiProperty({ description: 'Jumlah warung yang memakai kategori ini' }) shopCount!: number;
}
