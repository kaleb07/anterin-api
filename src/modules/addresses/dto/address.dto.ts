import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsIndonesianPhone, IsTrimmedString } from '@/common/validators';

const OUTSIDE = 'Lokasi harus berada di Indonesia.';

/** Titik dari pin peta (WGS84). Dibatasi kotak wilayah Indonesia. */
export class LatLngDto {
  @ApiProperty({ example: -6.8853 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-11.5, { message: OUTSIDE })
  @Max(6.5, { message: OUTSIDE })
  lat!: number;

  @ApiProperty({ example: 107.6132 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(94, { message: OUTSIDE })
  @Max(141.5, { message: OUTSIDE })
  lng!: number;
}

/** Layar 12d – tambah alamat. */
export class CreateAddressDto {
  @ApiProperty({ example: 'Kos', description: 'Rumah / Kos / Kantor / bebas' })
  @IsTrimmedString(1, 30)
  label!: string;

  @ApiProperty({ example: 'Jl. Tubagus Ismail VIII No. 21, Dago, Coblong, Bandung' })
  @IsTrimmedString(5, 255)
  address!: string;

  @ApiPropertyOptional({ example: 'Kamar 4, lantai 2' })
  @IsOptional()
  @IsTrimmedString(0, 255)
  detail?: string;

  @ApiPropertyOptional({ example: 'Pagar hijau', description: 'Patokan untuk kurir' })
  @IsOptional()
  @IsTrimmedString(0, 255)
  note?: string;

  @ApiProperty({ example: 'Sinta' })
  @IsTrimmedString(2, 100)
  receiverName!: string;

  @IsIndonesianPhone()
  receiverPhone!: string;

  @ApiProperty({ type: LatLngDto })
  @ValidateNested()
  @Type(() => LatLngDto)
  location!: LatLngDto;

  @ApiPropertyOptional({ description: 'Google place_id (opsional)' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  placeId?: string;

  @ApiPropertyOptional({ description: 'Jadikan alamat utama. Alamat pertama otomatis utama.' })
  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

/** Alamat utama diganti lewat POST /me/addresses/:id/primary. */
export class UpdateAddressDto extends PartialType(CreateAddressDto) {}
