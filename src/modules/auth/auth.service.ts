import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import type { AuthUser } from '@/common/types/auth-user';
import { hmacSha256, randomToken } from '@/common/utils/crypto';
import { maskEmail } from '@/common/utils/mask';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { MailService } from '@/infrastructure/mail/mail.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma, User } from '@/infrastructure/prisma/generated/client';
import { OtpPurpose } from '@/infrastructure/prisma/generated/enums';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';
import { AuditService } from '@/modules/audit/audit.service';
import { UserResponse } from '@/modules/users/dto/user.response';
import { UsersService } from '@/modules/users/users.service';
import { AuthPolicy } from './auth.constants';
import type {
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResendOtpDto,
  ResetPasswordDto,
  VerifyEmailDto,
  VerifyResetOtpDto,
} from './dto/auth.dto';
import type { OtpSentResponse, ResetTokenResponse } from './dto/auth.response';
import { LoginAttemptsService } from './login-attempts.service';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { type IssuedTokens, type SessionMeta, TokenService } from './token.service';

export type SessionResult = IssuedTokens & { user: UserResponse };

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly mail: MailService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  /**
   * Daftar akun → status UNVERIFIED + OTP verifikasi ke email. Dipakai pelanggan (`POST
   * /auth/register`) dan mitra (`POST /partners/registrations`, `role` MERCHANT/COURIER dengan
   * `onCreated` membuat `PartnerApplication` DRAFT di transaksi yang sama). Data mitra dilengkapi
   * setelah masuk.
   */
  async register(
    dto: RegisterDto,
    opts: {
      role?: 'CUSTOMER' | 'MERCHANT' | 'COURIER';
      onCreated?: (user: User, tx: Prisma.TransactionClient) => Promise<unknown>;
    } = {},
  ): Promise<OtpSentResponse> {
    if (await this.users.emailExists(dto.email)) throw this.emailTaken();
    await this.otp.assertCanSend(OtpPurpose.VERIFY_EMAIL, dto.email);

    const passwordHash = await this.passwords.hash(dto.password);
    let user: User;
    let code: string;
    try {
      ({ user, code } = await this.prisma.$transaction(async (tx) => {
        const created = await this.users.create(
          {
            role: opts.role ?? 'CUSTOMER',
            name: dto.name,
            email: dto.email,
            phone: dto.phone,
            passwordHash,
          },
          tx,
        );
        await opts.onCreated?.(created, tx);
        return {
          user: created,
          code: await this.otp.issue(created.id, OtpPurpose.VERIFY_EMAIL, created.email, tx),
        };
      }));
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') throw this.emailTaken();
      throw err;
    }
    await this.sendOtpMail('auth.verify_email', user, user.email, code);
    return this.otpSent(user.email);
  }

  /** Verifikasi email → akun ACTIVE dan langsung masuk. */
  async verifyEmail(dto: VerifyEmailDto, meta: SessionMeta): Promise<SessionResult> {
    const user = await this.users.findByEmail(dto.email);
    if (!user || user.status === 'DELETED') throw this.otpExpired();
    if (user.status !== 'UNVERIFIED') {
      throw new AppException(
        ErrorCode.ALREADY_VERIFIED,
        'Email sudah terverifikasi. Silakan masuk.',
        HttpStatus.CONFLICT,
      );
    }
    await this.otp.verify(user.id, OtpPurpose.VERIFY_EMAIL, dto.code);
    const active = await this.users.update(user.id, {
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    });
    await this.loginAttempts.succeeded(active.email);
    return this.startSession(active, meta);
  }

  /**
   * Kirim ulang OTP. Respons SELALU sama (anti-enumerasi): email tak terdaftar / status
   * tidak sesuai tidak dikirimi apa pun, tapi tetap terkena cooldown & kuota.
   */
  async resendOtp(dto: ResendOtpDto): Promise<OtpSentResponse> {
    await this.otp.assertCanSend(dto.purpose, dto.email);
    const user = await this.users.findByEmail(dto.email);

    if (dto.purpose === OtpPurpose.VERIFY_EMAIL && user?.status === 'UNVERIFIED') {
      const code = await this.otp.issue(user.id, OtpPurpose.VERIFY_EMAIL, user.email);
      await this.sendOtpMail('auth.verify_email', user, user.email, code);
    }
    if (
      dto.purpose === OtpPurpose.RESET_PASSWORD &&
      (user?.status === 'ACTIVE' || user?.status === 'UNVERIFIED')
    ) {
      const code = await this.otp.issue(user.id, OtpPurpose.RESET_PASSWORD, user.email);
      await this.sendOtpMail('auth.reset_password', user, user.email, code);
    }
    return this.otpSent(dto.email);
  }

  forgotPassword(dto: ForgotPasswordDto): Promise<OtpSentResponse> {
    return this.resendOtp({ email: dto.email, purpose: OtpPurpose.RESET_PASSWORD });
  }

  /**
   * Admin "bypass OTP" (A07): buat kode baru untuk user lalu kembalikan nilainya ke admin — untuk
   * kondisi email user tidak sampai. Melewati cooldown/kuota kirim, selalu dicatat di audit log
   * (tanpa kodenya). Opsional kirim ulang email ke user. Kode lama user otomatis tidak berlaku.
   * Hanya VERIFY_EMAIL & RESET_PASSWORD (CHANGE_EMAIL butuh email baru yang hanya user tahu).
   */
  async adminIssueOtp(
    adminId: string,
    user: Pick<User, 'id' | 'name' | 'email' | 'status'>,
    purpose: 'VERIFY_EMAIL' | 'RESET_PASSWORD',
    sendEmail: boolean,
  ): Promise<{
    code: string;
    email: string;
    purpose: OtpPurpose;
    expiresInSec: number;
    sent: boolean;
  }> {
    if (purpose === OtpPurpose.VERIFY_EMAIL && user.status !== 'UNVERIFIED') {
      throw new AppException(
        ErrorCode.ALREADY_VERIFIED,
        'Email user sudah terverifikasi.',
        HttpStatus.CONFLICT,
      );
    }
    if (
      purpose === OtpPurpose.RESET_PASSWORD &&
      user.status !== 'ACTIVE' &&
      user.status !== 'UNVERIFIED'
    ) {
      throw new AppException(
        ErrorCode.USER_ACTION_NOT_ALLOWED,
        'Akun user tidak aktif.',
        HttpStatus.CONFLICT,
      );
    }

    const code = await this.otp.issue(user.id, purpose, user.email);
    if (sendEmail) {
      const template =
        purpose === OtpPurpose.VERIFY_EMAIL ? 'auth.verify_email' : 'auth.reset_password';
      await this.sendOtpMail(template, user, user.email, code);
    }
    await this.audit.record({
      actorId: adminId,
      action: 'user.otp_issue',
      entityType: 'user',
      entityId: user.id,
      after: { purpose, sent: sendEmail, email: maskEmail(user.email) },
    });
    return {
      code,
      email: user.email,
      purpose,
      expiresInSec: AuthPolicy.OTP_TTL_SEC,
      sent: sendEmail,
    };
  }

  /** Layar 00c: kode benar → token reset sekali pakai (10 menit) untuk layar 00d. */
  async verifyResetOtp(dto: VerifyResetOtpDto): Promise<ResetTokenResponse> {
    const user = await this.users.findByEmail(dto.email);
    if (!user || (user.status !== 'ACTIVE' && user.status !== 'UNVERIFIED')) {
      throw this.otpExpired();
    }
    await this.otp.verify(user.id, OtpPurpose.RESET_PASSWORD, dto.code);
    const resetToken = randomToken();
    await this.redis.set(this.resetKey(resetToken), user.id, 'EX', AuthPolicy.RESET_TOKEN_TTL_SEC);
    return { resetToken, expiresInSec: AuthPolicy.RESET_TOKEN_TTL_SEC };
  }

  /** Simpan sandi baru → semua sesi dicabut. Email ikut terverifikasi (kepemilikan terbukti via OTP). */
  async resetPassword(dto: ResetPasswordDto): Promise<void> {
    const key = this.resetKey(dto.resetToken);
    const userId = await this.redis.get(key);
    const user = userId ? await this.users.findById(userId) : null;
    if (!user || (user.status !== 'ACTIVE' && user.status !== 'UNVERIFIED')) {
      throw this.resetTokenInvalid();
    }
    if (await this.passwords.verify(user.passwordHash, dto.newPassword)) {
      throw new AppException(
        ErrorCode.PASSWORD_REUSED,
        'Gunakan kata sandi yang belum pernah dipakai di akun ini.',
        HttpStatus.BAD_REQUEST,
      );
    }
    // Konsumsi token secara atomik (cegah dipakai dua kali secara paralel).
    if ((await this.redis.del(key)) !== 1) throw this.resetTokenInvalid();

    const now = new Date();
    await this.users.update(user.id, {
      passwordHash: await this.passwords.hash(dto.newPassword),
      passwordChangedAt: now,
      ...(user.status === 'UNVERIFIED' && { status: 'ACTIVE', emailVerifiedAt: now }),
    });
    await this.tokens.revokeAllSessions(user.id);
    await this.loginAttempts.unlock(user.email);
    await this.mail.enqueue(
      'auth.password_changed',
      { email: user.email, name: user.name },
      {
        name: user.name,
      },
    );
  }

  /** Masuk sesuai peran yang dipilih di layar (pelanggan / merchant / kurir / admin). */
  async login(dto: LoginDto, meta: SessionMeta & { ip: string }): Promise<SessionResult> {
    await this.loginAttempts.assertAllowed(dto.email, meta.ip);

    const user = await this.users.findByEmail(dto.email);
    const valid =
      user && user.status !== 'DELETED'
        ? await this.passwords.verify(user.passwordHash, dto.password)
        : await this.passwords.verifyDummy(dto.password);
    if (!user || !valid) return this.loginAttempts.failed(dto.email);
    await this.loginAttempts.succeeded(dto.email);

    // Sandi benar → aman untuk memberi tahu alasan spesifik.
    if (user.role !== dto.role) {
      throw new AppException(
        ErrorCode.ROLE_MISMATCH,
        'Akun ini tidak terdaftar untuk peran yang dipilih.',
        HttpStatus.FORBIDDEN,
        { accountRole: user.role },
      );
    }
    if (user.status === 'SUSPENDED') {
      throw new AppException(
        ErrorCode.ACCOUNT_SUSPENDED,
        'Akun sedang ditangguhkan. Hubungi Pusat Bantuan.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (user.status === 'UNVERIFIED') {
      throw new AppException(
        ErrorCode.EMAIL_UNVERIFIED,
        'Email belum diverifikasi.',
        HttpStatus.FORBIDDEN,
        { email: maskEmail(user.email) },
      );
    }
    return this.startSession(user, meta);
  }

  async refresh(refreshToken: string | undefined, meta: SessionMeta): Promise<SessionResult> {
    if (!refreshToken) {
      throw new AppException(
        ErrorCode.REFRESH_INVALID,
        'Sesi berakhir, silakan masuk kembali.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    const { user, ...tokens } = await this.tokens.rotate(refreshToken, meta);
    return { ...tokens, user: await this.users.toResponse(user) };
  }

  /** Keluar dari perangkat ini. Idempoten. */
  async logout(refreshToken: string | undefined): Promise<void> {
    if (refreshToken) await this.tokens.revokeByRefreshToken(refreshToken);
  }

  /** Layar 12: "Keluar dari semua perangkat" — perangkat ini tetap masuk. */
  async logoutOthers(user: AuthUser): Promise<void> {
    await this.tokens.revokeAllSessions(user.id, user.sessionId);
  }

  private async startSession(user: User, meta: SessionMeta): Promise<SessionResult> {
    return {
      ...(await this.tokens.createSession(user, meta)),
      user: await this.users.toResponse(user),
    };
  }

  private async sendOtpMail(
    template: 'auth.verify_email' | 'auth.reset_password' | 'auth.change_email',
    user: Pick<User, 'name'>,
    to: string,
    code: string,
  ): Promise<void> {
    await this.mail.enqueue(
      template,
      { email: to, name: user.name },
      { name: user.name, code, expiresInMinutes: AuthPolicy.OTP_TTL_SEC / 60 },
      { priority: 'high' },
    );
  }

  private otpSent(email: string): OtpSentResponse {
    return {
      email: maskEmail(email),
      expiresInSec: AuthPolicy.OTP_TTL_SEC,
      resendAfterSec: AuthPolicy.OTP_RESEND_COOLDOWN_SEC,
    };
  }

  private resetKey(token: string): string {
    return `auth:reset:${hmacSha256(this.cfg.otpHmacSecret, token)}`;
  }

  private emailTaken(): AppException {
    return new AppException(
      ErrorCode.EMAIL_TAKEN,
      'Email sudah terdaftar. Silakan masuk.',
      HttpStatus.CONFLICT,
    );
  }

  private otpExpired(): AppException {
    return new AppException(
      ErrorCode.OTP_EXPIRED,
      'Kode sudah kedaluwarsa. Minta kode baru.',
      HttpStatus.BAD_REQUEST,
    );
  }

  private resetTokenInvalid(): AppException {
    return new AppException(
      ErrorCode.RESET_TOKEN_INVALID,
      'Sesi atur ulang kata sandi berakhir. Ulangi dari awal.',
      HttpStatus.BAD_REQUEST,
    );
  }
}
