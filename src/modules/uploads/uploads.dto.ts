import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsString, Matches, MaxLength } from 'class-validator';
import { UploadPurpose } from '@/infrastructure/prisma/generated/enums';

export class CreateUploadSignatureDto {
  @ApiProperty({ enum: UploadPurpose, example: UploadPurpose.MENU_PHOTO })
  @IsEnum(UploadPurpose)
  purpose!: UploadPurpose;
}

/** Dipakai endpoint domain untuk menempelkan aset yang sudah diunggah FE. */
export class AttachAssetDto {
  @ApiProperty({ example: 'antarin/dev/shops/menu_photo/cxxx/k3j2h1' })
  @IsString()
  @MaxLength(255)
  @Matches(/^[A-Za-z0-9/_-]+$/, { message: 'publicId tidak valid.' })
  publicId!: string;
}

export class UploadSignatureResponse {
  @ApiProperty({ example: 'https://api.cloudinary.com/v1_1/demo/image/upload' })
  uploadUrl!: string;

  @ApiProperty() cloudName!: string;
  @ApiProperty() apiKey!: string;

  @ApiProperty({
    description:
      'Kirim PERSIS field ini (multipart) bersama `file`, `api_key`, dan `signature`. ' +
      'Field lain akan membuat signature tidak valid.',
    example: {
      timestamp: 1764230000,
      public_id: 'antarin/dev/shops/menu_photo/cxxx/k3j2h1',
      asset_folder: 'antarin/dev/shops/menu_photo',
      type: 'upload',
      allowed_formats: 'jpg,jpeg,png,webp',
    },
  })
  params!: Record<string, string | number>;

  @ApiProperty() signature!: string;
  @ApiProperty({
    example: 'antarin/dev/shops/menu_photo',
    description: 'Folder Media Library: antarin/<env>/<modul>/<purpose>',
  })
  folder!: string;
  @ApiProperty() publicId!: string;
  @ApiProperty({ enum: ['upload', 'authenticated'] }) type!: string;
  @ApiProperty({ example: 5242880 }) maxFileBytes!: number;
  @ApiProperty({ example: 3600, description: 'Signature berlaku (detik)' }) expiresInSec!: number;
}
