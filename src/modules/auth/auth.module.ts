import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ACCESS_TOKEN_VERIFIER } from '@/common/guards/access-token-verifier';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { RolesGuard } from '@/common/guards/roles.guard';
import { PushModule } from '@/modules/push/push.module';
import { UsersModule } from '@/modules/users/users.module';
import { AccountController } from './account.controller';
import { AccountService } from './account.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginAttemptsService } from './login-attempts.service';
import { OtpRepository } from './otp.repository';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { RefreshTokenRepository } from './refresh-token.repository';
import { TokenService } from './token.service';

@Module({
  // Secret & opsi diberikan per panggilan sign/verify (dari authConfig).
  imports: [JwtModule.register({}), UsersModule, PushModule],
  controllers: [AuthController, AccountController],
  providers: [
    AuthService,
    AccountService,
    PasswordService,
    OtpRepository,
    OtpService,
    RefreshTokenRepository,
    TokenService,
    LoginAttemptsService,
    { provide: ACCESS_TOKEN_VERIFIER, useExisting: TokenService },
    // Urutan global guard: ThrottlerGuard (AppModule) → JwtAuthGuard → RolesGuard.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [TokenService, PasswordService, AuthService, ACCESS_TOKEN_VERIFIER],
})
export class AuthModule {}
