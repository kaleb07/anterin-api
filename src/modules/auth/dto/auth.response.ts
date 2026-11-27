import { ApiProperty } from '@nestjs/swagger';
import { UserResponse } from '@/modules/users/dto/user.response';

/** Refresh token TIDAK ada di body — dikirim sebagai cookie httpOnly `refresh_token`. */
export class AuthTokensResponse {
  @ApiProperty() accessToken!: string;
  @ApiProperty({ example: 'Bearer' }) tokenType!: 'Bearer';
  @ApiProperty({ description: 'Umur access token (detik)', example: 900 }) expiresIn!: number;
  @ApiProperty({ type: UserResponse }) user!: UserResponse;
}

export class OtpSentResponse {
  @ApiProperty({ description: 'Email tujuan (tersamar)', example: 's•••a@contoh.id' })
  email!: string;

  @ApiProperty({ example: 600 }) expiresInSec!: number;
  @ApiProperty({ example: 45 }) resendAfterSec!: number;
}

export class ResetTokenResponse {
  @ApiProperty({ description: 'Token sekali pakai untuk POST /auth/password/reset' })
  resetToken!: string;

  @ApiProperty({ example: 600 }) expiresInSec!: number;
}
