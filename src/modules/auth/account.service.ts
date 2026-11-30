import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import type { AuthUser } from '@/common/types/auth-user';
import { randomToken } from '@/common/utils/crypto';
import { maskEmail } from '@/common/utils/mask';
import { MailService } from '@/infrastructure/mail/mail.service';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { OtpPurpose } from '@/infrastructure/prisma/generated/enums';
import { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import { AccountDeletionRegistry } from '@/modules/users/account-deletion.registry';
import { UserResponse } from '@/modules/users/dto/user.response';
import { UsersService } from '@/modules/users/users.service';
import { AuthPolicy } from './auth.constants';
import type { ChangePasswordDto, RequestEmailChangeDto } from './dto/auth.dto';
import type { OtpSentResponse } from './dto/auth.response';
import { OtpService } from './otp.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

/** Operasi keamanan akun milik user yang sedang login (layar 12b, 12f, 12j). */
@Injectable()
export class AccountService {
  constructor(
    private readonly users: UsersService,
    private readonly passwords: PasswordService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly mail: MailService,
    private readonly limiter: RateLimiterService,
    private readonly deletion: AccountDeletionRegistry,
    private readonly prisma: PrismaService,
  ) {}

  /** Kirim OTP ke email BARU (membuktikan kepemilikan email baru). */
  async requestEmailChange(auth: AuthUser, dto: RequestEmailChangeDto): Promise<OtpSentResponse> {
    const user = await this.users.getActive(auth.id);
    if (dto.newEmail === user.email) {
      throw new AppException(
        ErrorCode.BAD_REQUEST,
        'Email baru sama dengan email saat ini.',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.otp.assertCanSend(OtpPurpose.CHANGE_EMAIL, dto.newEmail);
    if (await this.users.emailExists(dto.newEmail)) throw this.emailTaken();

    const code = await this.otp.issue(user.id, OtpPurpose.CHANGE_EMAIL, dto.newEmail);
    await this.mail.enqueue(
      'auth.change_email',
      { email: dto.newEmail, name: user.name },
      { name: user.name, code, expiresInMinutes: AuthPolicy.OTP_TTL_SEC / 60 },
      { priority: 'high' },
    );
    return {
      email: maskEmail(dto.newEmail),
      expiresInSec: AuthPolicy.OTP_TTL_SEC,
      resendAfterSec: AuthPolicy.OTP_RESEND_COOLDOWN_SEC,
    };
  }

  /** Kode benar → email diganti; email LAMA diberi tahu (deteksi pengambilalihan akun). */
  async confirmEmailChange(auth: AuthUser, code: string): Promise<UserResponse> {
    const user = await this.users.getActive(auth.id);
    const { target } = await this.otp.verify(user.id, OtpPurpose.CHANGE_EMAIL, code);
    try {
      const updated = await this.users.update(user.id, {
        email: target,
        emailVerifiedAt: new Date(),
      });
      await this.mail.enqueue(
        'auth.email_changed',
        { email: user.email, name: user.name },
        {
          name: user.name,
          newEmailMasked: maskEmail(target),
        },
      );
      return this.users.toResponse(updated);
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002') throw this.emailTaken();
      throw err;
    }
  }

  /** Layar 12f: "Perangkat lain sudah dikeluarkan otomatis" — sesi ini tetap aktif. */
  async changePassword(auth: AuthUser, dto: ChangePasswordDto): Promise<void> {
    const rate = await this.limiter.hit(
      `rl:password-change:${auth.id}`,
      AuthPolicy.PASSWORD_CHANGE_RATE_LIMIT,
      AuthPolicy.PASSWORD_CHANGE_WINDOW_SEC,
    );
    if (!rate.allowed) {
      throw new AppException(
        ErrorCode.TOO_MANY_REQUESTS,
        'Terlalu banyak percobaan. Coba lagi nanti.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSec: rate.retryAfterSec },
      );
    }

    const user = await this.users.getActive(auth.id);
    if (!(await this.passwords.verify(user.passwordHash, dto.currentPassword))) {
      throw new AppException(
        ErrorCode.PASSWORD_INCORRECT,
        'Kata sandi saat ini salah.',
        HttpStatus.BAD_REQUEST,
        [{ field: 'currentPassword', messages: ['Kata sandi saat ini salah.'] }],
      );
    }
    if (dto.newPassword === dto.currentPassword) {
      throw new AppException(
        ErrorCode.PASSWORD_REUSED,
        'Kata sandi baru harus berbeda dari kata sandi saat ini.',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.users.update(user.id, {
      passwordHash: await this.passwords.hash(dto.newPassword),
      passwordChangedAt: new Date(),
    });
    await this.tokens.revokeAllSessions(user.id, auth.sessionId);
    await this.mail.enqueue(
      'auth.password_changed',
      { email: user.email, name: user.name },
      {
        name: user.name,
      },
    );
  }

  /**
   * Layar 12j: hanya bila saldo Rp0 & tidak ada pesanan berjalan (dicek modul terkait lewat
   * registry). Data pribadi dianonimkan; alamat & rekening dihapus; semua sesi dicabut.
   * Baris user tetap ada (status DELETED) agar riwayat transaksi/ledger tetap konsisten.
   */
  async deleteAccount(auth: AuthUser): Promise<void> {
    const user = await this.users.getActive(auth.id);
    const reasons = await this.deletion.blockingReasons(user.id);
    if (user.role === 'ADMIN') reasons.push('Akun admin tidak bisa dihapus sendiri.');
    if (reasons.length) {
      throw new AppException(
        ErrorCode.ACCOUNT_DELETE_BLOCKED,
        'Akun belum bisa dihapus.',
        HttpStatus.CONFLICT,
        { reasons },
      );
    }

    await this.tokens.revokeAllSessions(user.id);
    const unusablePassword = await this.passwords.hash(randomToken());
    await this.prisma.$transaction(async (tx) => {
      await this.deletion.purge(user.id, tx);
      await tx.otpCode.deleteMany({ where: { userId: user.id } });
      await this.users.update(
        user.id,
        {
          status: 'DELETED',
          deletedAt: new Date(),
          name: 'Pengguna dihapus',
          email: `deleted-${user.id}@deleted.antarin.invalid`,
          phone: null,
          passwordHash: unusablePassword,
        },
        tx,
      );
    });
  }

  private emailTaken(): AppException {
    return new AppException(
      ErrorCode.EMAIL_TAKEN,
      'Email sudah dipakai akun lain.',
      HttpStatus.CONFLICT,
    );
  }
}
