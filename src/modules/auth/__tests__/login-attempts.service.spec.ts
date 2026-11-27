import { AppException } from '@/common/exceptions/app.exception';
import type { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import { LoginAttemptsService } from '../login-attempts.service';
import type { OtpService } from '../otp.service';
import { FakeRateLimiter } from './fakes';

async function err(p: Promise<unknown>): Promise<AppException> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException) return e;
    throw e;
  }
  throw new Error('seharusnya gagal');
}

describe('LoginAttemptsService', () => {
  let limiter: FakeRateLimiter;
  let svc: LoginAttemptsService;
  const otp = { emailKey: (e: string) => `h(${e.toLowerCase()})` } as unknown as OtpService;

  beforeEach(() => {
    limiter = new FakeRateLimiter();
    svc = new LoginAttemptsService(limiter as unknown as RateLimiterService, otp);
  });

  it('gagal 1–4 → INVALID_CREDENTIALS dengan sisa 4..1 (layar 00), ke-5 → ACCOUNT_LOCKED 15 menit', async () => {
    const remaining: number[] = [];
    for (let i = 0; i < 4; i++) {
      const e = await err(svc.failed('sinta@contoh.id'));
      expect(e.code).toBe('INVALID_CREDENTIALS');
      expect(e.getStatus()).toBe(401);
      remaining.push((e.details as { remainingAttempts: number }).remainingAttempts);
    }
    expect(remaining).toEqual([4, 3, 2, 1]);

    const fifth = await err(svc.failed('sinta@contoh.id'));
    expect(fifth.code).toBe('ACCOUNT_LOCKED');
    expect(fifth.getStatus()).toBe(423);
    expect(fifth.details).toEqual({ retryAfterSec: 900 });

    // Selama terkunci, sandi benar pun ditolak sebelum diverifikasi.
    expect((await err(svc.assertAllowed('sinta@contoh.id', '1.1.1.1'))).code).toBe(
      'ACCOUNT_LOCKED',
    );
    limiter.advance(900);
    await expect(svc.assertAllowed('sinta@contoh.id', '1.1.1.1')).resolves.toBeUndefined();
  });

  it('login berhasil mereset hitungan gagal', async () => {
    await err(svc.failed('a@b.id'));
    await err(svc.failed('a@b.id'));
    await svc.succeeded('a@b.id');
    const e = await err(svc.failed('a@b.id'));
    expect(e.details).toEqual({ remainingAttempts: 4 });
  });

  it('rate limit 5/menit per IP+email', async () => {
    for (let i = 0; i < 5; i++) await svc.assertAllowed('a@b.id', '9.9.9.9');
    const e = await err(svc.assertAllowed('a@b.id', '9.9.9.9'));
    expect(e.code).toBe('TOO_MANY_REQUESTS');
    expect(e.getStatus()).toBe(429);
    // IP lain / email lain tidak terpengaruh.
    await expect(svc.assertAllowed('a@b.id', '8.8.8.8')).resolves.toBeUndefined();
    await expect(svc.assertAllowed('c@d.id', '9.9.9.9')).resolves.toBeUndefined();
  });

  it('unlock (setelah reset sandi) membuka kunci', async () => {
    for (let i = 0; i < 5; i++) await err(svc.failed('a@b.id'));
    await svc.unlock('a@b.id');
    await expect(svc.assertAllowed('a@b.id', '1.1.1.1')).resolves.toBeUndefined();
  });
});
