import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional } from 'class-validator';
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
}
