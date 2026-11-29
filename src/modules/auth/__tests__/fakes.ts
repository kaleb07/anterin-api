import type { RateLimitResult } from '@/infrastructure/redis/rate-limiter.service';

/** RateLimiterService in-memory (jam bisa dimajukan) untuk unit test. */
export class FakeRateLimiter {
  now = 0;
  private store = new Map<string, { value: number; expiresAt: number }>();

  private live(key: string) {
    const e = this.store.get(key);
    if (e && e.expiresAt <= this.now) {
      this.store.delete(key);
      return undefined;
    }
    return e;
  }

  advance(sec: number): void {
    this.now += sec * 1000;
  }

  hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
    const e = this.live(key) ?? { value: 0, expiresAt: this.now + windowSec * 1000 };
    e.value += 1;
    this.store.set(key, e);
    const ttl = Math.ceil((e.expiresAt - this.now) / 1000);
    return Promise.resolve({
      allowed: e.value <= limit,
      count: e.value,
      remaining: Math.max(0, limit - e.value),
      retryAfterSec: ttl,
    });
  }

  count(key: string): Promise<number> {
    return Promise.resolve(this.live(key)?.value ?? 0);
  }

  ttl(key: string): Promise<number> {
    const e = this.live(key);
    return Promise.resolve(e ? Math.ceil((e.expiresAt - this.now) / 1000) : 0);
  }

  setOnce(key: string, ttlSec: number): Promise<boolean> {
    if (this.live(key)) return Promise.resolve(false);
    this.store.set(key, { value: 1, expiresAt: this.now + ttlSec * 1000 });
    return Promise.resolve(true);
  }

  reset(...keys: string[]): Promise<void> {
    keys.forEach((k) => this.store.delete(k));
    return Promise.resolve();
  }
}

/** Redis minimal (get/set/del/exists/pipeline) untuk TokenService/AuthService. */
export class FakeRedis {
  data = new Map<string, string>();

  set(key: string, value: string): Promise<'OK'> {
    this.data.set(key, value);
    return Promise.resolve('OK');
  }

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.data.get(key) ?? null);
  }

  del(key: string): Promise<number> {
    return Promise.resolve(this.data.delete(key) ? 1 : 0);
  }

  exists(key: string): Promise<number> {
    return Promise.resolve(this.data.has(key) ? 1 : 0);
  }

  pipeline() {
    const ops: Array<() => Promise<unknown>> = [];
    const p = {
      set: (k: string, v: string) => {
        ops.push(() => this.set(k, v));
        return p;
      },
      exec: async () => Promise.all(ops.map((o) => o())),
    };
    return p;
  }
}

export const testAuthConfig = {
  accessSecret: 'a'.repeat(48),
  refreshSecret: 'r'.repeat(48),
  accessTtlSec: 900,
  refreshTtlDays: 30,
  refreshCookieSameSite: 'lax' as const,
  otpHmacSecret: 'o'.repeat(48),
  encryptionKey: Buffer.alloc(32, 7),
};
