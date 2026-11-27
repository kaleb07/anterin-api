import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { hmacSha256, randomToken } from '@/common/utils/crypto';
import { authConfig, type AuthConfig } from '@/config/auth.config';
import { REDIS_CLIENT } from '@/infrastructure/redis/redis.constants';

export const REGISTRATION_TTL_SEC = 24 * 60 * 60;
export const REGISTRATION_HEADER = 'x-registration-token';

/**
 * Token pendaftaran mitra (draft, 24 jam) — dipakai langkah 2–4 sebelum akun diverifikasi.
 * Hanya HMAC token yang disimpan di Redis. Hangus saat pendaftaran dikirim.
 */
@Injectable()
export class RegistrationTokenService {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(authConfig.KEY) private readonly cfg: AuthConfig,
  ) {}

  async issue(userId: string): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken();
    await this.redis
      .multi()
      .set(this.key(token), userId, 'EX', REGISTRATION_TTL_SEC)
      .set(this.userKey(userId), this.hash(token), 'EX', REGISTRATION_TTL_SEC)
      .exec();
    return { token, expiresAt: new Date(Date.now() + REGISTRATION_TTL_SEC * 1000) };
  }

  resolve(token: string): Promise<string | null> {
    return this.redis.get(this.key(token));
  }

  async revokeForUser(userId: string): Promise<void> {
    const hash = await this.redis.get(this.userKey(userId));
    if (hash) await this.redis.del(`partner:reg:${hash}`, this.userKey(userId));
  }

  private hash(token: string): string {
    return hmacSha256(this.cfg.otpHmacSecret, `partner-reg:${token}`);
  }

  private key(token: string): string {
    return `partner:reg:${this.hash(token)}`;
  }

  private userKey(userId: string): string {
    return `partner:reg-user:${userId}`;
  }
}
