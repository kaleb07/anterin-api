import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import { AuthPolicy } from './auth.constants';
import { OtpService } from './otp.service';

/**
 * Proteksi brute-force login:
 * - Rate limit 5/menit per IP+email (task.md).
 * - Lockout per email: 5 kali gagal → dikunci 15 menit (layar 00 "Sisa N percobaan").
 * Dihitung per email (di-hash) TERMASUK email yang tidak terdaftar, sehingga respons
 * tidak membocorkan apakah sebuah email punya akun.
 */
@Injectable()
export class LoginAttemptsService {
  constructor(
    private readonly limiter: RateLimiterService,
    private readonly otp: OtpService,
  ) {}

  async assertAllowed(email: string, ip: string): Promise<void> {
    const key = this.otp.emailKey(email);

    const lockTtl = await this.limiter.ttl(this.lockKey(key));
    if (lockTtl > 0) throw this.locked(lockTtl);

    const rate = await this.limiter.hit(
      `rl:login:${ip}:${key}`,
      AuthPolicy.LOGIN_RATE_LIMIT,
      AuthPolicy.LOGIN_RATE_WINDOW_SEC,
    );
    if (!rate.allowed) {
      throw new AppException(
        ErrorCode.TOO_MANY_REQUESTS,
        'Terlalu banyak percobaan masuk. Coba lagi sebentar lagi.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfterSec: rate.retryAfterSec },
      );
    }
  }

  /** Catat gagal & lempar error yang sesuai (sisa percobaan / terkunci). */
  async failed(email: string): Promise<never> {
    const key = this.otp.emailKey(email);
    const fails = await this.limiter.hit(
      this.failKey(key),
      AuthPolicy.LOGIN_MAX_FAILURES,
      AuthPolicy.LOGIN_LOCK_SEC,
    );
    if (fails.count >= AuthPolicy.LOGIN_MAX_FAILURES) {
      await this.limiter.setOnce(this.lockKey(key), AuthPolicy.LOGIN_LOCK_SEC);
      await this.limiter.reset(this.failKey(key));
      throw this.locked(AuthPolicy.LOGIN_LOCK_SEC);
    }
    throw new AppException(
      ErrorCode.INVALID_CREDENTIALS,
      'Email atau kata sandi salah.',
      HttpStatus.UNAUTHORIZED,
      { remainingAttempts: AuthPolicy.LOGIN_MAX_FAILURES - fails.count },
    );
  }

  async succeeded(email: string): Promise<void> {
    await this.limiter.reset(this.failKey(this.otp.emailKey(email)));
  }

  /** Dipakai setelah reset sandi berhasil: buka kunci login. */
  async unlock(email: string): Promise<void> {
    const key = this.otp.emailKey(email);
    await this.limiter.reset(this.failKey(key), this.lockKey(key));
  }

  private locked(retryAfterSec: number): AppException {
    return new AppException(
      ErrorCode.ACCOUNT_LOCKED,
      'Terlalu banyak percobaan gagal. Akun dikunci sementara.',
      HttpStatus.LOCKED,
      { retryAfterSec },
    );
  }

  private failKey(key: string): string {
    return `auth:login-fail:${key}`;
  }

  private lockKey(key: string): string {
    return `auth:login-lock:${key}`;
  }
}
