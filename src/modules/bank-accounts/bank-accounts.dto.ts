import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEnum, IsString, Matches } from 'class-validator';
import { BankCode } from '@/infrastructure/prisma/generated/enums';

export const E_WALLETS: ReadonlySet<BankCode> = new Set([
  BankCode.DANA,
  BankCode.GOPAY,
  BankCode.OVO,
]);

export const BANK_LABELS: Record<BankCode, string> = {
  BCA: 'BCA',
  BRI: 'BRI',
  BNI: 'BNI',
  MANDIRI: 'Mandiri',
  BSI: 'BSI',
  SEABANK: 'SeaBank',
  JAGO: 'Bank Jago',
  DANA: 'DANA',
  GOPAY: 'GoPay',
  OVO: 'OVO',
};

/** Layar 12e – rekening baru. Nama pemilik TIDAK diterima dari input: selalu nama akun. */
export class CreateBankAccountDto {
  @ApiProperty({ enum: BankCode, example: BankCode.BCA, description: 'Bank atau e-wallet' })
  @IsEnum(BankCode)
  bank!: BankCode;

  @ApiProperty({
    example: '1234567890',
    description:
      'Bank: 6–20 digit. E-wallet: nomor HP terdaftar (08…). Spasi/tanda hubung dibuang.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s.-]/g, '') : value,
  )
  @IsString()
  @Matches(/^\d{6,20}$/, { message: 'Nomor rekening harus 6–20 digit angka.' })
  accountNumber!: string;
}

export class BankAccountResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: BankCode }) bank!: BankCode;
  @ApiProperty({ example: 'BCA' }) bankName!: string;
  @ApiProperty({ enum: ['BANK', 'EWALLET'] }) type!: 'BANK' | 'EWALLET';
  @ApiProperty({ example: '••••7890', description: 'Nomor lengkap tidak pernah dikirim' })
  accountNumberMasked!: string;
  @ApiProperty({ example: 'Sinta Maharani' }) holderName!: string;
  @ApiProperty() isPrimary!: boolean;
  @ApiProperty() createdAt!: Date;
}
