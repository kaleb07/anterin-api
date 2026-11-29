import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { MailCapture } from '../utils/mail-capture';
import { createTestApp } from '../utils/create-test-app';
import { cookieFrom, registerAndVerify, uniqueEmail } from '../utils/auth-helpers';

const PASSWORD = 'Rahasia123';

describe('Auth (e2e)', () => {
  let app: NestExpressApplication;
  let mail: MailCapture;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app, mail } = await createTestApp());
  });

  afterAll(async () => {
    await app?.close();
  });

  it('AC: daftar → verifikasi → masuk → refresh (rotasi) → keluar', async () => {
    const email = uniqueEmail('alur');

    // 1. Daftar → OTP dikirim, respons tanpa kode
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({ name: 'Sinta', email, phone: '081234567890', password: PASSWORD, acceptTerms: true })
      .expect(201);
    expect(reg.body).toEqual({
      email: expect.stringContaining('•••'),
      expiresInSec: 600,
      resendAfterSec: 45,
    });

    // Belum terverifikasi → masuk ditolak dengan kode untuk layar 00a
    const unverified = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(403);
    expect(unverified.body.code).toBe('EMAIL_UNVERIFIED');

    // 2. Verifikasi → akun aktif & langsung masuk
    const code = await mail.otpFor(email, 'auth.verify_email');
    const verified = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(200);
    expect(verified.body).toMatchObject({
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { email, status: 'ACTIVE' },
    });
    expect(verified.body.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(verified.body)).not.toContain(cookieFrom(verified));

    // 3. Masuk
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(200);
    const setCookie = (login.headers['set-cookie'] as unknown as string[]).join(';');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\/api\/v1\/auth/);
    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    // 4. Refresh → token & cookie baru
    const rt1 = cookieFrom(login);
    const refreshed = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${rt1}`)
      .expect(200);
    const rt2 = cookieFrom(refreshed);
    expect(rt2).not.toBe(rt1);

    // 5. Keluar → refresh token tidak berlaku, access token sesi itu langsung mati
    await http().post('/api/v1/auth/logout').set('Cookie', `refresh_token=${rt2}`).expect(204);
    const after = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${rt2}`)
      .expect(401);
    expect(after.body.code).toBe('REFRESH_INVALID');
    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${refreshed.body.accessToken}`)
      .expect(401);
  });

  it('refresh token lama dipakai ulang → 401 REFRESH_REUSED & semua sesi dicabut', async () => {
    const { email } = await registerAndVerify(http, mail, 'reuse');
    const a = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(200);
    const b = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(200);

    const old = cookieFrom(a);
    const rotated = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${old}`)
      .expect(200);
    const reuse = await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${old}`)
      .expect(401);
    expect(reuse.body.code).toBe('REFRESH_REUSED');

    await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${cookieFrom(rotated)}`)
      .expect(401);
    await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${cookieFrom(b)}`)
      .expect(401);
    await http().get('/api/v1/me').set('Authorization', `Bearer ${b.body.accessToken}`).expect(401);
  });

  it('AC: OTP salah 5x → percobaan ke-6 terkunci (423) walau kode benar', async () => {
    const email = uniqueEmail('otplock');
    await http()
      .post('/api/v1/auth/register')
      .send({ name: 'Budi', email, phone: '081234567891', password: PASSWORD, acceptTerms: true })
      .expect(201);
    const code = await mail.otpFor(email, 'auth.verify_email');
    const wrong = code === '000000' ? '111111' : '000000';

    for (let i = 4; i >= 0; i--) {
      const r = await http()
        .post('/api/v1/auth/otp/verify')
        .send({ email, code: wrong })
        .expect(400);
      expect(r.body).toEqual({
        code: 'OTP_INVALID',
        message: expect.any(String),
        details: { remainingAttempts: i },
      });
    }
    const sixth = await http().post('/api/v1/auth/otp/verify').send({ email, code }).expect(423);
    expect(sixth.body.code).toBe('OTP_LOCKED');
  });

  it('AC: OTP tersimpan sebagai hash, tidak ada kode asli di DB', async () => {
    const prisma = app.get(PrismaService);
    const email = uniqueEmail('otphash');
    await http()
      .post('/api/v1/auth/register')
      .send({ name: 'Rina', email, phone: '081234567892', password: PASSWORD, acceptTerms: true })
      .expect(201);
    const code = await mail.otpFor(email, 'auth.verify_email');
    const user = await prisma.user.findUniqueOrThrow({
      where: { email },
      include: { otpCodes: true },
    });
    expect(user.otpCodes).toHaveLength(1);
    expect(user.otpCodes[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(user.otpCodes)).not.toContain(code);
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('kirim ulang OTP: cooldown 45 dtk', async () => {
    const email = uniqueEmail('cooldown');
    await http()
      .post('/api/v1/auth/register')
      .send({ name: 'Andi', email, phone: '081234567893', password: PASSWORD, acceptTerms: true })
      .expect(201);
    const r = await http()
      .post('/api/v1/auth/otp/resend')
      .send({ email, purpose: 'VERIFY_EMAIL' })
      .expect(429);
    expect(r.body.code).toBe('OTP_COOLDOWN');
    expect(r.body.details.retryAfterSec).toBeGreaterThan(0);
  });

  it('login: sandi salah → sisa percobaan; 5x → terkunci 15 menit', async () => {
    const { email } = await registerAndVerify(http, mail, 'lockout');
    const remaining: number[] = [];
    for (let i = 0; i < 4; i++) {
      // IP+email dibatasi 5/menit: gunakan X-Forwarded-For tidak dipercaya (TRUST_PROXY=0), jadi
      // 5 percobaan pertama masih di bawah batas.
      const r = await http()
        .post('/api/v1/auth/login')
        .send({ email, password: 'Salah123', role: 'CUSTOMER' })
        .expect(401);
      remaining.push(r.body.details.remainingAttempts);
    }
    expect(remaining).toEqual([4, 3, 2, 1]);
    const locked = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: 'Salah123', role: 'CUSTOMER' })
      .expect(423);
    expect(locked.body).toMatchObject({ code: 'ACCOUNT_LOCKED', details: { retryAfterSec: 900 } });
  });

  it('login dengan peran yang salah → 403 ROLE_MISMATCH', async () => {
    const { email } = await registerAndVerify(http, mail, 'role');
    const r = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'MERCHANT' })
      .expect(403);
    expect(r.body).toMatchObject({ code: 'ROLE_MISMATCH', details: { accountRole: 'CUSTOMER' } });
  });

  it('email tak terdaftar → respons login sama dengan sandi salah (anti-enumerasi)', async () => {
    const r = await http()
      .post('/api/v1/auth/login')
      .send({ email: uniqueEmail('tidakada'), password: 'Apa12345', role: 'CUSTOMER' })
      .expect(401);
    expect(r.body).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: { remainingAttempts: 4 },
    });
    const forgot = await http()
      .post('/api/v1/auth/password/forgot')
      .send({ email: uniqueEmail('tidakada2') })
      .expect(202);
    expect(forgot.body).toMatchObject({ expiresInSec: 600, resendAfterSec: 45 });
  });

  it('daftar dengan email yang sudah ada → 409 EMAIL_TAKEN', async () => {
    const { email } = await registerAndVerify(http, mail, 'taken');
    const r = await http()
      .post('/api/v1/auth/register')
      .send({ name: 'Xavier', email, phone: '081234567894', password: PASSWORD, acceptTerms: true })
      .expect(409);
    expect(r.body.code).toBe('EMAIL_TAKEN');
  });

  it('lupa sandi: OTP → resetToken → sandi baru; sesi lama dicabut, sandi lama tidak berlaku', async () => {
    const { email, login } = await registerAndVerify(http, mail, 'forgot');
    const before = mail.sent.length;
    await http().post('/api/v1/auth/password/forgot').send({ email }).expect(202);
    await mail.waitFor(email, 'auth.reset_password', before);
    const code = await mail.otpFor(email, 'auth.reset_password');

    const v = await http()
      .post('/api/v1/auth/password/verify-otp')
      .send({ email, code })
      .expect(200);
    await http()
      .post('/api/v1/auth/password/reset')
      .send({ resetToken: v.body.resetToken, newPassword: 'SandiBaru99' })
      .expect(204);
    // Token reset sekali pakai
    await http()
      .post('/api/v1/auth/password/reset')
      .send({ resetToken: v.body.resetToken, newPassword: 'SandiLain99' })
      .expect(400);

    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(401);
    await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(401);
    await http()
      .post('/api/v1/auth/login')
      .send({ email, password: 'SandiBaru99', role: 'CUSTOMER' })
      .expect(200);
  });

  it('keluar dari semua perangkat: perangkat lain dicabut, perangkat ini tetap masuk', async () => {
    const { email, login: here } = await registerAndVerify(http, mail, 'logoutall');
    const other = await http()
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, role: 'CUSTOMER' })
      .expect(200);
    await http()
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${here.body.accessToken}`)
      .expect(204);
    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${here.body.accessToken}`)
      .expect(200);
    await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${other.body.accessToken}`)
      .expect(401);
    await http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', `refresh_token=${cookieFrom(other)}`)
      .expect(401);
  });

  it('refresh & logout ber-cookie hanya dari origin di CORS_ORIGINS (CSRF, perlu saat SameSite=None)', async () => {
    const { login } = await registerAndVerify(http, mail, 'origin');
    const cookie = `refresh_token=${cookieFrom(login)}`;

    // Origin asing → 403 sebelum cookie diproses (token tidak dirotasi / dicabut).
    for (const path of ['/api/v1/auth/refresh', '/api/v1/auth/logout']) {
      const r: Response = await http()
        .post(path)
        .set('Origin', 'https://situs-jahat.example')
        .set('Cookie', cookie)
        .expect(403);
      expect(r.body.code).toBe('FORBIDDEN');
    }

    // Origin FE terdaftar → tetap bisa refresh dengan cookie yang sama.
    await http()
      .post('/api/v1/auth/refresh')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', cookie)
      .expect(200);
  });

  it('endpoint terlindungi tanpa token → 401 TOKEN_INVALID', async () => {
    const r: Response = await http().get('/api/v1/me').expect(401);
    expect(r.body.code).toBe('TOKEN_INVALID');
  });
});
