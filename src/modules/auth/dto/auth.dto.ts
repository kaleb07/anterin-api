import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsEnum, IsIn, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import {
  IsAppEmail,
  IsAppPassword,
  IsIndonesianPhone,
  IsTrimmedString,
  PASSWORD_MAX,
} from '@/common/validators';
import { OtpPurpose, UserRole } from '@/infrastructure/prisma/generated/enums';

const OTP_CODE = /^\d{6}$/;
const OTP_MESSAGE = 'Kode verifikasi harus 6 digit angka.';

/** Layar 08 – daftar pelanggan. */
export class RegisterDto {
  @ApiProperty({ example: 'Sinta Maharani' })
  @IsTrimmedString(2, 100)
  name!: string;

  @IsAppEmail()
  email!: string;

  @IsIndonesianPhone({ mobileOnly: true })
  phone!: string;

  @IsAppPassword()
  password!: string;

  @ApiProperty({
    description: 'Menyetujui Syarat & Ketentuan dan Kebijakan Privasi',
    example: true,
  })
  @Equals(true, { message: 'Kamu harus menyetujui Syarat & Ketentuan.' })
  acceptTerms!: boolean;
}

/** Layar 00/00f/00g – masuk sesuai peran yang dipilih. */
export class LoginDto {
  @IsAppEmail()
  email!: string;

  // Aturan kekuatan sandi tidak dicek saat login (hanya panjang maksimum).
  @ApiProperty({ format: 'password' })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  password!: string;

  @ApiProperty({ enum: UserRole, example: UserRole.CUSTOMER })
  @IsEnum(UserRole)
  role!: UserRole;
}

export class OtpCodeDto {
  @ApiProperty({ example: '482913' })
  @IsString()
  @Matches(OTP_CODE, { message: OTP_MESSAGE })
  code!: string;
}

/** Verifikasi email setelah daftar / dari layar 00a. */
export class VerifyEmailDto extends OtpCodeDto {
  @IsAppEmail()
  email!: string;
}

const RESENDABLE = [OtpPurpose.VERIFY_EMAIL, OtpPurpose.RESET_PASSWORD] as const;

export class ResendOtpDto {
  @IsAppEmail()
  email!: string;

  @ApiProperty({ enum: RESENDABLE, example: OtpPurpose.VERIFY_EMAIL })
  @IsIn(RESENDABLE)
  purpose!: (typeof RESENDABLE)[number];
}

/** Layar 00b. */
export class ForgotPasswordDto {
  @IsAppEmail()
  email!: string;
}

/** Layar 00c – cek kode sebelum layar sandi baru. */
export class VerifyResetOtpDto extends OtpCodeDto {
  @IsAppEmail()
  email!: string;
}

/** Layar 00d. */
export class ResetPasswordDto {
  @ApiProperty({ description: 'Dari POST /auth/password/verify-otp' })
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  resetToken!: string;

  @IsAppPassword()
  newPassword!: string;
}

/** Layar 12f. */
export class ChangePasswordDto {
  @ApiProperty({ format: 'password' })
  @IsString()
  @MinLength(1)
  @MaxLength(PASSWORD_MAX)
  currentPassword!: string;

  @IsAppPassword()
  newPassword!: string;
}

/** Layar 12b – ganti email (OTP dikirim ke email baru). */
export class RequestEmailChangeDto {
  @IsAppEmail()
  newEmail!: string;
}
