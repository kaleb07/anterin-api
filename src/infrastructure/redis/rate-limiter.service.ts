import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

export interface RateLimitResult {
  allowed: boolean;
  /** Jumlah hit di jendela saat ini (termasuk hit ini). */
  count: number;
  remaining: number;
  /** Detik sampai jendela berakhir. */
  retryAfterSec: number;
}

/**
 * Rate limit fixed-window di Redis (atomik via MULTI). Dipakai untuk batas yang kuncinya
 * berasal dari body (mis. per email), yang tidak bisa ditangani ThrottlerGuard (per IP).
 * Key harus sudah di-hash bila memuat data pribadi.
 */
@Injectable()
export class RateLimiterService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
    const res = await this.redis.multi().incr(key).expire(key, windowSec, 'NX').ttl(key).exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    const ttl = Number(res?.[2]?.[1] ?? windowSec);
    return {
      allowed: count <= limit,
      count,
      remaining: Math.max(0, limit - count),
      retryAfterSec: ttl > 0 ? ttl : windowSec,
    };
  }

  async count(key: string): Promise<number> {
    return Number((await this.redis.get(key)) ?? 0);
  }

  async ttl(key: string): Promise<number> {
    return Math.max(0, await this.redis.ttl(key));
  }

  /** SET NX EX — true bila berhasil memasang (mis. cooldown). */
  async setOnce(key: string, ttlSec: number, value = '1'): Promise<boolean> {
    return (await this.redis.set(key, value, 'EX', ttlSec, 'NX')) === 'OK';
  }

  async reset(...keys: string[]): Promise<void> {
    if (keys.length) await this.redis.del(...keys);
  }
}
