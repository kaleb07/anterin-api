import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { hmacSha256, randomNumericCode, safeEqual } from '@/common/utils/crypto';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import type { OtpCode, Prisma } from '@/infrastructure/prisma/generated/client';
import type { OtpPurpose } from '@/infrastructure/prisma/generated/enums';
import { AuthPolicy } from './auth.constants';
import { OtpRepository } from './otp.repository';

/**
 * OTP 6 digit. Kode asli hanya ada di memori saat dibuat & dikirim lewat email (terenkripsi
 * di queue) — DB menyimpan HMAC-SHA256(OTP_HMAC_SECRET). Tidak pernah dicatat di log.
 */
@Injectable()
export class OtpService {
  constructor(
    private readonly repo: OtpRepository,
    private readonly limiter: RateLimiterService,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  /** Hash email untuk key Redis (tanpa email polos). */
  emailKey(email: string): string {
    return hmacSha256(this.cfg.otpHmacSecret, `email:${email.toLowerCase()}`).slice(0, 32);
  }

  /**
   * Cooldown kirim ulang 45 dtk per email+tujuan dan kuota 3/15 menit per email.
   * Dipanggil SEBELUM mencari user, berlaku juga untuk email tak terdaftar (anti-enumerasi).
   */
  async assertCanSend(purpose: OtpPurpose, email: string): Promise<void> {
    const key = this.emailKey(email);
    const cooldownKey = `otp:cooldown:${purpose}:${key}`;
    if (!(await this.limiter.setOnce(cooldownKey, AuthPolicy.OTP_RESEND_COOLDOWN_SEC))) {
      throw new AppException(
        ErrorCode.OTP_COOLDOWN,
        'Tunggu sebentar sebelum meminta kode baru.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSec: await this.limiter.ttl(cooldownKey) },
      );
    }
    const quota = await this.limiter.hit(
      `otp:quota:${key}`,
      AuthPolicy.OTP_SEND_QUOTA,
      AuthPolicy.OTP_SEND_WINDOW_SEC,
    );
    if (!quota.allowed) {
      throw new AppException(
        ErrorCode.OTP_QUOTA_EXCEEDED,
        'Terlalu banyak permintaan kode. Coba lagi nanti.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSec: quota.retryAfterSec },
      );
    }
  }

  /** OTP yang belum dipakai (bisa sudah kedaluwarsa/terkunci) – untuk tampilan admin. */
  findActive(userId: string, purpose: OtpPurpose): Promise<OtpCode | null> {
    return this.repo.findActive(userId, purpose);
  }

  /** Buat OTP baru (menggantikan yang aktif). Mengembalikan kode asli untuk dikirim via email. */
  async issue(
    userId: string,
    purpose: OtpPurpose,
    target: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const code = randomNumericCode(AuthPolicy.OTP_LENGTH);
    await this.repo.replaceActive(
      {
        userId,
        purpose,
        target: target.toLowerCase(),
        codeHash: this.hash(userId, purpose, target, code),
        expiresAt: new Date(Date.now() + AuthPolicy.OTP_TTL_SEC * 1000),
      },
      tx,
    );
    return code;
  }

  /**
   * Verifikasi & konsumsi OTP. Mengembalikan `target` (mis. email baru untuk CHANGE_EMAIL).
   * 5 kali salah → kode terkunci; percobaan ke-6 ditolak walau kodenya benar.
   */
  async verify(userId: string, purpose: OtpPurpose, code: string): Promise<{ target: string }> {
    const otp = await this.repo.findActive(userId, purpose);
    if (!otp || otp.expiresAt.getTime() <= Date.now()) {
      throw new AppException(
        ErrorCode.OTP_EXPIRED,
        'Kode sudah kedaluwarsa. Minta kode baru.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (otp.attempts >= AuthPolicy.OTP_MAX_ATTEMPTS) {
      throw new AppException(
        ErrorCode.OTP_LOCKED,
        'Terlalu banyak kode salah. Minta kode baru.',
        HttpStatus.LOCKED,
      );
    }

    if (safeEqual(otp.codeHash, this.hash(userId, purpose, otp.target, code))) {
      if (!(await this.repo.consume(otp.id))) {
        throw new AppException(
          ErrorCode.OTP_EXPIRED,
          'Kode sudah dipakai.',
          HttpStatus.BAD_REQUEST,
        );
      }
      return { target: otp.target };
    }

    const attempts = await this.repo.incrementAttempts(otp.id, AuthPolicy.OTP_MAX_ATTEMPTS);
    throw new AppException(
      ErrorCode.OTP_INVALID,
      'Kode verifikasi salah.',
      HttpStatus.BAD_REQUEST,
      {
        remainingAttempts: Math.max(0, AuthPolicy.OTP_MAX_ATTEMPTS - attempts),
      },
    );
  }

  private hash(userId: string, purpose: OtpPurpose, target: string, code: string): string {
    return hmacSha256(
      this.cfg.otpHmacSecret,
      `${purpose}:${userId}:${target.toLowerCase()}:${code}`,
    );
  }
}
