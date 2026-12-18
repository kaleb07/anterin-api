import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CurrentUser, Public } from '@/common/decorators';
import { TrustedOriginGuard } from '@/common/guards/trusted-origin.guard';
import type { AuthUser } from '@/common/types/auth-user';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { PushDevicesService } from '@/modules/push/push-devices.service';
import { AuthService } from './auth.service';
import {
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResendOtpDto,
  ResetPasswordDto,
  VerifyEmailDto,
  VerifyResetOtpDto,
} from './dto/auth.dto';
import { AuthTokensResponse, OtpSentResponse, ResetTokenResponse } from './dto/auth.response';
import {
  clearRefreshCookie,
  readRefreshCookie,
  sessionMeta,
  setRefreshCookie,
  toTokensResponse,
} from './session-http';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
    private readonly pushDevices: PushDevicesService,
  ) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Daftar pelanggan (08) → kode OTP dikirim ke email' })
  @ApiCreatedResponse({ type: OtpSentResponse })
  register(@Body() dto: RegisterDto): Promise<OtpSentResponse> {
    return this.auth.register(dto);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verifikasi email dengan OTP → akun aktif & langsung masuk' })
  @ApiOkResponse({ type: AuthTokensResponse })
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokensResponse> {
    const session = await this.auth.verifyEmail(dto, sessionMeta(req));
    setRefreshCookie(res, session, this.cfg.refreshCookieSameSite);
    return toTokensResponse(session);
  }

  @Public()
  @Post('otp/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Kirim ulang OTP (cooldown 45 dtk, 3/15 menit per email)',
    description: 'Respons selalu sama walau email tidak terdaftar (anti-enumerasi).',
  })
  @ApiAcceptedResponse({ type: OtpSentResponse })
  resend(@Body() dto: ResendOtpDto): Promise<OtpSentResponse> {
    return this.auth.resendOtp(dto);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Masuk sesuai peran (00, 00f, 00g)',
    description:
      'Error: 401 INVALID_CREDENTIALS {remainingAttempts}, 423 ACCOUNT_LOCKED {retryAfterSec}, ' +
      '403 EMAIL_UNVERIFIED {email}, 403 ROLE_MISMATCH {accountRole}, 403 ACCOUNT_SUSPENDED.',
  })
  @ApiOkResponse({ type: AuthTokensResponse })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokensResponse> {
    const session = await this.auth.login(dto, sessionMeta(req));
    setRefreshCookie(res, session, this.cfg.refreshCookieSameSite);
    return toTokensResponse(session);
  }

  @Public()
  @UseGuards(TrustedOriginGuard)
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiCookieAuth('refresh-token')
  @ApiOperation({
    summary: 'Tukar refresh token (cookie) dengan access token baru — rotasi',
    description: 'Refresh token lama yang dipakai ulang → 401 REFRESH_REUSED & semua sesi dicabut.',
  })
  @ApiOkResponse({ type: AuthTokensResponse })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokensResponse> {
    try {
      const session = await this.auth.refresh(readRefreshCookie(req), sessionMeta(req));
      setRefreshCookie(res, session, this.cfg.refreshCookieSameSite);
      return toTokensResponse(session);
    } catch (err) {
      clearRefreshCookie(res, this.cfg.refreshCookieSameSite);
      throw err;
    }
  }

  @Public()
  @UseGuards(TrustedOriginGuard)
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth('refresh-token')
  @ApiOperation({ summary: 'Keluar dari perangkat ini (12i)' })
  @ApiNoContentResponse()
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(readRefreshCookie(req));
    clearRefreshCookie(res, this.cfg.refreshCookieSameSite);
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Keluar dari semua perangkat lain (12) — perangkat ini tetap masuk' })
  @ApiNoContentResponse()
  async logoutAll(@CurrentUser() user: AuthUser): Promise<void> {
    await this.auth.logoutOthers(user);
    // Cabut semua perangkat push; perangkat ini mendaftarkan tokennya lagi saat app dibuka.
    await this.pushDevices.revokeAllForUser(user.id);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Lupa sandi (00b) → OTP ke email. Respons selalu sama.' })
  @ApiAcceptedResponse({ type: OtpSentResponse })
  forgot(@Body() dto: ForgotPasswordDto): Promise<OtpSentResponse> {
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @Post('password/verify-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cek kode lupa sandi (00c) → resetToken sekali pakai (10 menit)' })
  @ApiOkResponse({ type: ResetTokenResponse })
  verifyResetOtp(@Body() dto: VerifyResetOtpDto): Promise<ResetTokenResponse> {
    return this.auth.verifyResetOtp(dto);
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Simpan sandi baru (00d) — semua sesi dicabut' })
  @ApiNoContentResponse()
  reset(@Body() dto: ResetPasswordDto): Promise<void> {
    return this.auth.resetPassword(dto);
  }
}
