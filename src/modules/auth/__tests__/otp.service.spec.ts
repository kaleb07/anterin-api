import { AppException } from '@/common/exceptions/app.exception';
import type { OtpCode } from '@/infrastructure/prisma/generated/client';
import type { RateLimiterService } from '@/infrastructure/redis/rate-limiter.service';
import type { OtpRepository } from '../otp.repository';
import { OtpService } from '../otp.service';
import { FakeRateLimiter, testAuthConfig } from './fakes';

/** Repo OTP in-memory yang meniru perilaku SQL (satu aktif per user+tujuan, increment atomik). */
class FakeOtpRepo {
  rows: OtpCode[] = [];

  replaceActive(data: Omit<OtpCode, 'id' | 'attempts' | 'consumedAt' | 'createdAt'>) {
    for (const r of this.rows) {
      if (r.userId === data.userId && r.purpose === data.purpose && !r.consumedAt)
        r.consumedAt = new Date();
    }
    this.rows.push({
      ...data,
      id: `otp${this.rows.length}`,
      attempts: 0,
      consumedAt: null,
      createdAt: new Date(),
    });
    return Promise.resolve();
  }

  findActive(userId: string, purpose: string) {
    return Promise.resolve(
      this.rows.find((r) => r.userId === userId && r.purpose === purpose && !r.consumedAt) ?? null,
    );
  }

  consume(id: string) {
    const r = this.rows.find((x) => x.id === id && !x.consumedAt);
    if (r) r.consumedAt = new Date();
    return Promise.resolve(!!r);
  }

  incrementAttempts(id: string, max: number) {
    const r = this.rows.find((x) => x.id === id)!;
    if (r.attempts < max) r.attempts += 1;
    return Promise.resolve(r.attempts);
  }
}

async function codeOf(
  p: Promise<unknown>,
): Promise<{ code: string; status: number; details: unknown }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppException)
      return { code: e.code, status: e.getStatus(), details: e.details };
    throw e;
  }
  throw new Error('seharusnya gagal');
}

describe('OtpService', () => {
  let repo: FakeOtpRepo;
  let limiter: FakeRateLimiter;
  let otp: OtpService;

  beforeEach(() => {
    repo = new FakeOtpRepo();
    limiter = new FakeRateLimiter();
    otp = new OtpService(
      repo as unknown as OtpRepository,
      limiter as unknown as RateLimiterService,
      testAuthConfig,
    );
  });

  it('menyimpan hash, bukan kode asli; kode 6 digit', async () => {
    const code = await otp.issue('u1', 'VERIFY_EMAIL', 'Sinta@Contoh.id');
    expect(code).toMatch(/^\d{6}$/);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].codeHash).not.toContain(code);
    expect(repo.rows[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(repo.rows[0].target).toBe('sinta@contoh.id');
  });

  it('kode benar → terkonsumsi dan tidak bisa dipakai dua kali', async () => {
    const code = await otp.issue('u1', 'CHANGE_EMAIL', 'baru@contoh.id');
    await expect(otp.verify('u1', 'CHANGE_EMAIL', code)).resolves.toEqual({
      target: 'baru@contoh.id',
    });
    expect((await codeOf(otp.verify('u1', 'CHANGE_EMAIL', code))).code).toBe('OTP_EXPIRED');
  });

  it('5x salah → sisa percobaan turun 4..0, percobaan ke-6 terkunci walau kode benar (AC)', async () => {
    const code = await otp.issue('u1', 'VERIFY_EMAIL', 'a@b.id');
    const wrong = code === '000000' ? '111111' : '000000';
    const remaining: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await codeOf(otp.verify('u1', 'VERIFY_EMAIL', wrong));
      expect(r.code).toBe('OTP_INVALID');
      remaining.push((r.details as { remainingAttempts: number }).remainingAttempts);
    }
    expect(remaining).toEqual([4, 3, 2, 1, 0]);

    const sixth = await codeOf(otp.verify('u1', 'VERIFY_EMAIL', code));
    expect(sixth).toMatchObject({ code: 'OTP_LOCKED', status: 423 });
  });

  it('kode baru menggantikan kode lama', async () => {
    const first = await otp.issue('u1', 'RESET_PASSWORD', 'a@b.id');
    const second = await otp.issue('u1', 'RESET_PASSWORD', 'a@b.id');
    if (first !== second) {
      expect((await codeOf(otp.verify('u1', 'RESET_PASSWORD', first))).code).toBe('OTP_INVALID');
    }
    await expect(otp.verify('u1', 'RESET_PASSWORD', second)).resolves.toBeDefined();
  });

  it('kode kedaluwarsa (10 menit) ditolak', async () => {
    const code = await otp.issue('u1', 'VERIFY_EMAIL', 'a@b.id');
    repo.rows[0].expiresAt = new Date(Date.now() - 1);
    expect((await codeOf(otp.verify('u1', 'VERIFY_EMAIL', code))).code).toBe('OTP_EXPIRED');
  });

  it('kode untuk tujuan lain tidak berlaku', async () => {
    const code = await otp.issue('u1', 'VERIFY_EMAIL', 'a@b.id');
    expect((await codeOf(otp.verify('u1', 'RESET_PASSWORD', code))).code).toBe('OTP_EXPIRED');
  });

  describe('assertCanSend', () => {
    it('cooldown 45 detik per email+tujuan', async () => {
      await otp.assertCanSend('VERIFY_EMAIL', 'a@b.id');
      const r = await codeOf(otp.assertCanSend('VERIFY_EMAIL', 'A@B.id'));
      expect(r).toMatchObject({
        code: 'OTP_COOLDOWN',
        status: 429,
        details: { retryAfterSec: 45 },
      });
      limiter.advance(45);
      await expect(otp.assertCanSend('VERIFY_EMAIL', 'a@b.id')).resolves.toBeUndefined();
    });

    it('kuota 3 kiriman / 15 menit per email (lintas tujuan)', async () => {
      for (let i = 0; i < 3; i++) {
        await otp.assertCanSend('RESET_PASSWORD', 'a@b.id');
        limiter.advance(46);
      }
      expect((await codeOf(otp.assertCanSend('RESET_PASSWORD', 'a@b.id'))).code).toBe(
        'OTP_QUOTA_EXCEEDED',
      );
      limiter.advance(15 * 60);
      await expect(otp.assertCanSend('RESET_PASSWORD', 'a@b.id')).resolves.toBeUndefined();
    });

    it('key Redis tidak memuat email polos', () => {
      expect(otp.emailKey('sinta@contoh.id')).not.toContain('sinta');
    });
  });
});
