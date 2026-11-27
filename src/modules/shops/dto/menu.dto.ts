import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsTrimmedString } from '@/common/validators';

export class CreateMenuCategoryDto {
  @ApiProperty({ example: 'Mie & bakso' })
  @IsTrimmedString(1, 40)
  name!: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  sortOrder?: number;
}

export class UpdateMenuCategoryDto extends PartialType(CreateMenuCategoryDto) {}

/** Layar M05 – tambah/edit menu. Harga spesial diatur lewat Promo (Fase 4). */
export class CreateMenuItemDto {
  @ApiProperty()
  @IsString()
  categoryId!: string;

  @ApiProperty({ example: 'Bakmi ayam pangsit' })
  @IsTrimmedString(2, 80)
  name!: string;

  @ApiPropertyOptional({ example: 'Bakmi kenyal, ayam kecap, pangsit rebus dan goreng.' })
  @IsOptional()
  @IsTrimmedString(0, 300)
  description?: string;

  @ApiProperty({ example: 27500, description: 'Harga normal, integer rupiah' })
  @IsInt({ message: 'Harga harus bilangan bulat rupiah.' })
  @Min(500, { message: 'Harga minimal Rp500.' })
  @Max(10_000_000)
  price!: number;

  @ApiPropertyOptional({ default: true, description: 'false = "Habis"' })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Tampil di bagian Rekomendasi' })
  @IsOptional()
  @IsBoolean()
  isRecommended?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  sortOrder?: number;

  @ApiPropertyOptional({
    description: 'publicId hasil unggah purpose MENU_PHOTO; null untuk menghapus foto',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/)
  photoPublicId?: string | null;
}

export class UpdateMenuItemDto extends PartialType(CreateMenuItemDto) {}

export class SetAvailabilityDto {
  @ApiProperty({ description: 'Toggle "Tersedia" — matikan kalau stok habis hari ini' })
  @IsBoolean()
  isAvailable!: boolean;
}
