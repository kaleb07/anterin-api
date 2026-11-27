import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import { PasswordService } from '@/modules/auth/password.service';
import type { MailCapture } from '../utils/mail-capture';
import { createTestApp } from '../utils/create-test-app';
import { TEST_PASSWORD, cookieFrom, registerAndVerify, uniqueEmail } from '../utils/auth-helpers';

const ADDRESS = {
  label: 'Kos',
  address: 'Jl. Tubagus Ismail VIII No. 21, Coblong, Bandung',
  detail: 'Kamar 4, lantai 2',
  note: 'Pagar hijau',
  receiverName: 'Sinta',
  receiverPhone: '022 420 1234',
  location: { lat: -6.8853, lng: 107.6132 },
};

describe('Akun: profil, alamat, rekening (e2e)', () => {
  let app: NestExpressApplication;
  let mail: MailCapture;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    ({ app, mail } = await createTestApp());
  });

  afterAll(async () => {
    await app?.close();
  });

  async function customer(prefix: string) {
    const { email, login } = await registerAndVerify(http, mail, prefix);
    return { email, token: `Bearer ${login.body.accessToken as string}`, login };
  }

  describe('profil', () => {
    it('PATCH /me: nama & HP dinormalisasi; field asing ditolak', async () => {
      const { token } = await customer('profil');
      const r = await http()
        .patch('/api/v1/me')
        .set('Authorization', token)
        .send({ name: '  Sinta M ', phone: '+62 812-0000-1111' })
        .expect(200);
      expect(r.body).toMatchObject({ name: 'Sinta M', phone: '+6281200001111' });

      const bad = await http()
        .patch('/api/v1/me')
        .set('Authorization', token)
        .send({ role: 'ADMIN' })
        .expect(400);
      expect(bad.body.code).toBe('VALIDATION_ERROR');
    });

    it('ganti email: OTP ke email baru, email lama diberi notifikasi', async () => {
      const { email, token } = await customer('gantiemail');
      const newEmail = uniqueEmail('emailbaru');
      await http()
        .post('/api/v1/me/email-change')
        .set('Authorization', token)
        .send({ newEmail })
        .expect(202);
      const code = await mail.otpFor(newEmail, 'auth.change_email');
      const r = await http()
        .post('/api/v1/me/email-change/verify')
        .set('Authorization', token)
        .send({ code })
        .expect(200);
      expect(r.body.email).toBe(newEmail);
      await mail.waitFor(email, 'auth.email_changed');
      await http()
        .post('/api/v1/auth/login')
        .send({ email: newEmail, password: TEST_PASSWORD, role: 'CUSTOMER' })
        .expect(200);
    });

    it('ubah sandi: sandi lama wajib benar; perangkat lain dikeluarkan, perangkat ini tetap', async () => {
      const { email, token } = await customer('ubahsandi');
      const other = await http()
        .post('/api/v1/auth/login')
        .send({ email, password: TEST_PASSWORD, role: 'CUSTOMER' })
        .expect(200);

      const wrong = await http()
        .post('/api/v1/me/password')
        .set('Authorization', token)
        .send({ currentPassword: 'Salah1234', newPassword: 'SandiBaru99' })
        .expect(400);
      expect(wrong.body.code).toBe('PASSWORD_INCORRECT');

      await http()
        .post('/api/v1/me/password')
        .set('Authorization', token)
        .send({ currentPassword: TEST_PASSWORD, newPassword: 'SandiBaru99' })
        .expect(204);
      await http().get('/api/v1/me').set('Authorization', token).expect(200);
      await http()
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${other.body.accessToken}`)
        .expect(401);
    });
  });

  describe('alamat', () => {
    it('CRUD: alamat pertama otomatis utama, koordinat tersimpan di PostGIS', async () => {
      const { token } = await customer('alamat');
      const a = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send(ADDRESS)
        .expect(201);
      expect(a.body).toMatchObject({
        isPrimary: true,
        receiverPhone: '+62224201234',
        location: { lat: -6.8853, lng: 107.6132 },
      });

      const b = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send({ ...ADDRESS, label: 'Kantor', location: { lat: -6.9175, lng: 107.6191 } })
        .expect(201);
      expect(b.body.isPrimary).toBe(false);

      await http()
        .post(`/api/v1/me/addresses/${b.body.id}/primary`)
        .set('Authorization', token)
        .expect(200);
      const list = await http().get('/api/v1/me/addresses').set('Authorization', token).expect(200);
      expect(
        (list.body as { id: string; isPrimary: boolean }[]).map((x) => [x.id, x.isPrimary]),
      ).toEqual([
        [b.body.id, true],
        [a.body.id, false],
      ]);

      const upd = await http()
        .patch(`/api/v1/me/addresses/${a.body.id}`)
        .set('Authorization', token)
        .send({ note: 'Depan warung', location: { lat: -6.89, lng: 107.61 } })
        .expect(200);
      expect(upd.body).toMatchObject({
        note: 'Depan warung',
        location: { lat: -6.89, lng: 107.61 },
      });

      // Hapus alamat utama → alamat lain otomatis jadi utama
      await http()
        .delete(`/api/v1/me/addresses/${b.body.id}`)
        .set('Authorization', token)
        .expect(204);
      const after = await http()
        .get('/api/v1/me/addresses')
        .set('Authorization', token)
        .expect(200);
      expect(after.body).toEqual([expect.objectContaining({ id: a.body.id, isPrimary: true })]);
    });

    it('maksimal 5 alamat → 409 ADDRESS_LIMIT', async () => {
      const { token } = await customer('alamatmax');
      for (let i = 0; i < 5; i++) {
        await http()
          .post('/api/v1/me/addresses')
          .set('Authorization', token)
          .send({ ...ADDRESS, label: `A${i}` })
          .expect(201);
      }
      const r = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send(ADDRESS)
        .expect(409);
      expect(r.body.code).toBe('ADDRESS_LIMIT');
    });

    it('anti-IDOR: alamat user lain → 404', async () => {
      const owner = await customer('pemilik');
      const intruder = await customer('penyusup');
      const a = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', owner.token)
        .send(ADDRESS)
        .expect(201);
      await http()
        .patch(`/api/v1/me/addresses/${a.body.id}`)
        .set('Authorization', intruder.token)
        .send({ note: 'x' })
        .expect(404);
      await http()
        .delete(`/api/v1/me/addresses/${a.body.id}`)
        .set('Authorization', intruder.token)
        .expect(404);
      await http()
        .post(`/api/v1/me/addresses/${a.body.id}/primary`)
        .set('Authorization', intruder.token)
        .expect(404);
      const list = await http()
        .get('/api/v1/me/addresses')
        .set('Authorization', intruder.token)
        .expect(200);
      expect(list.body).toEqual([]);
    });

    it('lokasi di luar Indonesia ditolak', async () => {
      const { token } = await customer('luarnegeri');
      const r = await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send({ ...ADDRESS, location: { lat: 1.3521, lng: 90.0 } })
        .expect(400);
      expect(r.body.details).toEqual([expect.objectContaining({ field: 'location.lng' })]);
    });
  });

  describe('rekening penarikan', () => {
    it('nomor tersamar di respons, terenkripsi di DB; nama pemilik = nama akun', async () => {
      const { token } = await customer('rekening');
      const r = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BCA', accountNumber: '1234 5678 90' })
        .expect(201);
      expect(r.body).toMatchObject({
        bank: 'BCA',
        type: 'BANK',
        accountNumberMasked: '••••7890',
        holderName: 'Pengguna Uji',
        isPrimary: true,
      });
      expect(JSON.stringify(r.body)).not.toContain('1234567890');

      const row = await app
        .get(PrismaService)
        .bankAccount.findUniqueOrThrow({ where: { id: r.body.id } });
      expect(row.accountNumberEnc).not.toContain('1234567890');
      expect(row.accountNumberHash).not.toContain('1234567890');

      // Nama akun berubah → nama pemilik rekening ikut
      await http()
        .patch('/api/v1/me')
        .set('Authorization', token)
        .send({ name: 'Sinta Maharani' })
        .expect(200);
      const list = await http()
        .get('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .expect(200);
      expect(list.body[0].holderName).toBe('Sinta Maharani');
    });

    it('duplikat → 409; maksimal 3 → 409; e-wallet wajib nomor HP', async () => {
      const { token } = await customer('rekmax');
      await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BCA', accountNumber: '1111111111' })
        .expect(201);
      const dup = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BCA', accountNumber: '1111111111' })
        .expect(409);
      expect(dup.body.code).toBe('BANK_ACCOUNT_DUPLICATE');

      const ew = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'GOPAY', accountNumber: '123456' })
        .expect(400);
      expect(ew.body.details).toEqual([expect.objectContaining({ field: 'accountNumber' })]);
      const gopay = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'GOPAY', accountNumber: '0812-3456-7890' })
        .expect(201);
      expect(gopay.body).toMatchObject({ type: 'EWALLET', accountNumberMasked: '••••7890' });

      await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BRI', accountNumber: '2222222222' })
        .expect(201);
      const max = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BNI', accountNumber: '3333333333' })
        .expect(409);
      expect(max.body.code).toBe('BANK_ACCOUNT_LIMIT');
    });

    it('anti-IDOR: rekening user lain → 404', async () => {
      const owner = await customer('rekpemilik');
      const intruder = await customer('rekpenyusup');
      const r = await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', owner.token)
        .send({ bank: 'BCA', accountNumber: '9999999999' })
        .expect(201);
      await http()
        .delete(`/api/v1/me/bank-accounts/${r.body.id}`)
        .set('Authorization', intruder.token)
        .expect(404);
      await http()
        .post(`/api/v1/me/bank-accounts/${r.body.id}/primary`)
        .set('Authorization', intruder.token)
        .expect(404);
    });
  });

  describe('otorisasi per peran', () => {
    it('merchant tidak bisa mengakses alamat pelanggan (403), tapi bisa rekening', async () => {
      const prisma = app.get(PrismaService);
      const email = uniqueEmail('merchant');
      await prisma.user.create({
        data: {
          role: 'MERCHANT',
          status: 'ACTIVE',
          name: 'Bakmi Jaya',
          email,
          passwordHash: await app.get(PasswordService).hash(TEST_PASSWORD),
          emailVerifiedAt: new Date(),
        },
      });
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ email, password: TEST_PASSWORD, role: 'MERCHANT' })
        .expect(200);
      const token = `Bearer ${login.body.accessToken as string}`;
      await http().get('/api/v1/me/addresses').set('Authorization', token).expect(403);
      await http().get('/api/v1/me/bank-accounts').set('Authorization', token).expect(200);
    });
  });

  describe('hapus akun', () => {
    it('data pribadi dianonimkan, alamat & rekening dihapus, sesi dicabut, tidak bisa login', async () => {
      const { email, token, login } = await customer('hapus');
      await http()
        .post('/api/v1/me/addresses')
        .set('Authorization', token)
        .send(ADDRESS)
        .expect(201);
      await http()
        .post('/api/v1/me/bank-accounts')
        .set('Authorization', token)
        .send({ bank: 'BCA', accountNumber: '5555555555' })
        .expect(201);

      await http().delete('/api/v1/me').set('Authorization', token).expect(204);

      await http().get('/api/v1/me').set('Authorization', token).expect(401);
      await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', `refresh_token=${cookieFrom(login)}`)
        .expect(401);
      await http()
        .post('/api/v1/auth/login')
        .send({ email, password: TEST_PASSWORD, role: 'CUSTOMER' })
        .expect(401);

      const prisma = app.get(PrismaService);
      const user = await prisma.user.findFirstOrThrow({ where: { id: login.body.user.id } });
      expect(user).toMatchObject({ status: 'DELETED', phone: null, name: 'Pengguna dihapus' });
      expect(user.email).not.toBe(email);
      expect(await prisma.address.count({ where: { userId: user.id } })).toBe(0);
      expect(await prisma.bankAccount.count({ where: { userId: user.id } })).toBe(0);

      // Email bebas dipakai lagi (tidak ada akun lain yang memegangnya)
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
      // Daftar ulang tidak ditolak EMAIL_TAKEN; di sini masih kena cooldown OTP 45 dtk
      // dari pendaftaran pertama — perilaku yang memang diharapkan.
      const again = await http().post('/api/v1/auth/register').send({
        name: 'Baru',
        email,
        phone: '081299998888',
        password: TEST_PASSWORD,
        acceptTerms: true,
      });
      expect(again.body.code).not.toBe('EMAIL_TAKEN');
      expect([201, 429]).toContain(again.status);
    });
  });
});
