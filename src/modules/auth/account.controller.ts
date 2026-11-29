import { Body, Controller, Delete, HttpCode, HttpStatus, Inject, Post, Res } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser } from '@/common/decorators';
import type { AuthUser } from '@/common/types/auth-user';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { UserResponse } from '@/modules/users/dto/user.response';
import { AccountService } from './account.service';
import { ChangePasswordDto, OtpCodeDto, RequestEmailChangeDto } from './dto/auth.dto';
import { OtpSentResponse } from './dto/auth.response';
import { clearRefreshCookie } from './session-http';

@ApiTags('me')
@ApiBearerAuth('access-token')
@Controller('me')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  @Post('email-change')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Ganti email (12b) → OTP dikirim ke email BARU' })
  @ApiAcceptedResponse({ type: OtpSentResponse })
  requestEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestEmailChangeDto,
  ): Promise<OtpSentResponse> {
    return this.account.requestEmailChange(user, dto);
  }

  @Post('email-change/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Konfirmasi email baru dengan OTP; email lama diberi notifikasi' })
  @ApiOkResponse({ type: UserResponse })
  confirmEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: OtpCodeDto,
  ): Promise<UserResponse> {
    return this.account.confirmEmailChange(user, dto.code);
  }

  @Post('password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Ubah kata sandi (12f) — perangkat lain dikeluarkan' })
  @ApiNoContentResponse()
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto): Promise<void> {
    return this.account.changePassword(user, dto);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Hapus akun (12j)',
    description: '409 ACCOUNT_DELETE_BLOCKED {reasons} bila saldo > 0 / ada pesanan berjalan.',
  })
  @ApiNoContentResponse()
  async deleteMe(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.account.deleteAccount(user);
    clearRefreshCookie(res, this.cfg.refreshCookieSameSite);
  }
}
