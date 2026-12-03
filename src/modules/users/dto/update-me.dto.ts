import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { IsIndonesianPhone, IsTrimmedString } from '@/common/validators';

export class UpdateMeDto {
  @ApiPropertyOptional({
    example: 'Sinta Maharani',
    description: 'Dipakai untuk mencocokkan nama pemilik rekening saat tarik saldo.',
  })
  @IsOptional()
  @IsTrimmedString(2, 100)
  name?: string;

  @IsOptional()
  @IsIndonesianPhone({ mobileOnly: true })
  phone?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Foto profil: publicId hasil unggah purpose AVATAR (pasang/ganti), null = hapus, tidak dikirim = tetap.',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(255)
  avatarPublicId?: string | null;
}
